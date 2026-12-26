import crypto from 'node:crypto';
import os from 'node:os';
import type {
	CloudflareAccount,
	CloudflareTunnelStatus,
	CloudflareTunnelSummary,
	CloudflareZone,
	CreateServiceDomainInput,
	ServiceDomain,
	ServiceDomainSrvConfig,
	SetupCloudflareTunnelInput,
	UpdateCloudflareDirectDnsInput,
	UpdateServiceDomainInput,
} from '@xernerx/panel-shared';
import type { DockerAdapter } from '../docker/adapter.js';
import type { GitDeployEngine } from '../git/engine.js';
import type { EncryptedBlob, PanelVault } from '../store/vault.js';

export const CLOUDFLARE_TUNNEL_NETWORK = 'xernerx-tunnel';
export const CLOUDFLARED_CONTAINER_NAME = 'xernerx-cloudflared';
export const CLOUDFLARED_IMAGE = 'cloudflare/cloudflared:latest';

const CF_CONFIG_FILE = 'cloudflare-config.json';
const CF_DOMAINS_FILE = 'cloudflare-domains.json';
const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

interface StoredCloudflareConfig {
	encryptedApiToken?: EncryptedBlob;
	encryptedTunnelToken?: EncryptedBlob;
	accountId?: string;
	accountName?: string;
	defaultZoneId?: string;
	defaultZoneName?: string;
	tunnelId?: string;
	tunnelName?: string;
	exposePanelHost?: string;
	exposePanelZoneId?: string;
	exposePanelDnsRecordId?: string;
	directDnsEnabled?: boolean;
	publicIpOverride?: string;
	zones?: CloudflareZone[];
	lastSyncedAt?: string;
	lastError?: string;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
	const parts = ip.split('.').map(Number);
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
	const [a, b] = parts as [number, number, number, number];
	if (a === 10) return true; // 10.0.0.0/8
	if (a === 127) return true; // 127.0.0.0/8 loopback
	if (a === 169 && b === 254) return true; // link-local
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
	if (a === 192 && b === 168) return true; // 192.168.0.0/16
	if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
	if (a === 0 || a >= 224) return true;
	return false;
}

function detectPublicNicIpv4(): string | undefined {
	const ifaces = os.networkInterfaces();
	for (const entries of Object.values(ifaces)) {
		for (const item of entries || []) {
			if (item.family === 'IPv4' && !item.internal && !isPrivateOrReservedIpv4(item.address)) {
				return item.address;
			}
		}
	}
	return undefined;
}

interface CfApiResponse<T> {
	success: boolean;
	result: T;
	errors?: Array<{ code?: number; message?: string }>;
}

export interface CloudflareConnectResult {
	accounts: CloudflareAccount[];
	zones: CloudflareZone[];
	tunnelsByAccount: Record<string, CloudflareTunnelSummary[]>;
	status: CloudflareTunnelStatus;
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class CloudflareTunnelError extends Error {
	public readonly statusCode: number;
	constructor(message: string, statusCode = 400) {
		super(message);
		this.statusCode = statusCode;
	}
}

export class CloudflareTunnelService {
	private readonly vault: PanelVault;
	private readonly docker: DockerAdapter;
	private readonly gitEngine: GitDeployEngine;
	private readonly panelPort: number;
	private readonly fetchImpl: FetchLike;
	private cachedTraceIp?: string;
	private cachedTraceAt = 0;

	constructor(options: { vault: PanelVault; docker: DockerAdapter; gitEngine: GitDeployEngine; panelPort: number; fetchImpl?: FetchLike }) {
		this.vault = options.vault;
		this.docker = options.docker;
		this.gitEngine = options.gitEngine;
		this.panelPort = options.panelPort;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
	}

	private async resolvePublicIp(): Promise<{ hasPublicNic: boolean; detectedPublicIp?: string }> {
		const nicIp = detectPublicNicIpv4();
		if (nicIp) {
			return { hasPublicNic: true, detectedPublicIp: nicIp };
		}
		const now = Date.now();
		if (this.cachedTraceIp && now - this.cachedTraceAt < 10 * 60_000) {
			return { hasPublicNic: false, detectedPublicIp: this.cachedTraceIp };
		}
		try {
			const res = await this.fetchImpl('https://1.1.1.1/cdn-cgi/trace', {
				method: 'GET',
				signal: AbortSignal.timeout(3000),
			});
			if (res.ok) {
				const text = await res.text();
				const match = text.match(/^ip=(\d{1,3}(?:\.\d{1,3}){3})$/m);
				if (match?.[1] && !isPrivateOrReservedIpv4(match[1])) {
					this.cachedTraceIp = match[1];
					this.cachedTraceAt = now;
					return { hasPublicNic: false, detectedPublicIp: match[1] };
				}
			}
		} catch {
			// offline or mocked fetch without trace handler
		}
		return { hasPublicNic: false, detectedPublicIp: this.cachedTraceIp };
	}

	private readConfig(): StoredCloudflareConfig {
		return this.vault.readJson<StoredCloudflareConfig>(CF_CONFIG_FILE, {});
	}

	private writeConfig(cfg: StoredCloudflareConfig): void {
		this.vault.writeJson(CF_CONFIG_FILE, cfg);
	}

	private readDomains(): ServiceDomain[] {
		return this.vault.readJson<ServiceDomain[]>(CF_DOMAINS_FILE, []).map((d) => ({
			...d,
			mode: d.mode || 'tunnel',
		}));
	}

	private writeDomains(list: ServiceDomain[]): void {
		this.vault.writeJson(CF_DOMAINS_FILE, list);
	}

	private getApiToken(cfg: StoredCloudflareConfig): string | null {
		if (!cfg.encryptedApiToken) return null;
		try {
			return this.vault.decrypt(cfg.encryptedApiToken);
		} catch {
			return null;
		}
	}

	private getTunnelToken(cfg: StoredCloudflareConfig): string | null {
		if (!cfg.encryptedTunnelToken) return null;
		try {
			return this.vault.decrypt(cfg.encryptedTunnelToken);
		} catch {
			return null;
		}
	}

	private async cfRequest<T>(apiToken: string, method: string, apiPath: string, body?: unknown): Promise<T> {
		const url = `${CF_API_BASE}${apiPath}`;
		const res = await this.fetchImpl(url, {
			method,
			headers: {
				Authorization: `Bearer ${apiToken}`,
				'Content-Type': 'application/json',
			},
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});

		let parsed: CfApiResponse<T> | null = null;
		try {
			parsed = (await res.json()) as CfApiResponse<T>;
		} catch {
			// non-json response
		}

		if (!res.ok || !parsed || parsed.success === false) {
			const msg =
				parsed?.errors
					?.map((e) => e.message)
					.filter(Boolean)
					.join('; ') || `Cloudflare API error (${res.status})`;
			throw new CloudflareTunnelError(msg, res.status >= 400 && res.status < 500 ? res.status : 502);
		}
		return parsed.result;
	}

	// -------------------------------------------------------------------------
	// Connection & Tunnel Lifecycle
	// -------------------------------------------------------------------------

	public async connect(apiTokenRaw: string): Promise<CloudflareConnectResult> {
		const apiToken = apiTokenRaw.trim();
		if (!apiToken) {
			throw new CloudflareTunnelError('Cloudflare API Token is required', 400);
		}

		// Verify token & fetch accounts + zones
		const [rawAccounts, rawZones] = await Promise.all([
			this.cfRequest<Array<{ id: string; name: string }>>(apiToken, 'GET', '/accounts?per_page=50'),
			this.cfRequest<Array<{ id: string; name: string; status?: string }>>(apiToken, 'GET', '/zones?per_page=50&status=active'),
		]);

		const accounts: CloudflareAccount[] = (rawAccounts || []).map((a) => ({ id: a.id, name: a.name }));
		const zones: CloudflareZone[] = (rawZones || []).map((z) => ({
			id: z.id,
			name: z.name,
			status: z.status || 'active',
		}));

		if (accounts.length === 0) {
			throw new CloudflareTunnelError('No Cloudflare accounts visible for this token. Ensure it includes Account: Cloudflare Tunnel (Edit) and Zone: DNS (Edit).', 403);
		}

		const tunnelsByAccount: Record<string, CloudflareTunnelSummary[]> = {};
		for (const account of accounts) {
			try {
				const rawTunnels = await this.cfRequest<Array<{ id: string; name: string; status?: string; created_at?: string }>>(
					apiToken,
					'GET',
					`/accounts/${account.id}/cfd_tunnel?is_deleted=false&per_page=50`
				);
				tunnelsByAccount[account.id] = (rawTunnels || []).map((t) => ({
					id: t.id,
					name: t.name,
					status: t.status,
					createdAt: t.created_at,
				}));
			} catch {
				tunnelsByAccount[account.id] = [];
			}
		}

		const prev = this.readConfig();
		const next: StoredCloudflareConfig = {
			...prev,
			encryptedApiToken: this.vault.encrypt(apiToken),
			zones,
			lastError: undefined,
		};
		this.writeConfig(next);

		return {
			accounts,
			zones,
			tunnelsByAccount,
			status: await this.getStatus(),
		};
	}

	public async listConnectedResources(): Promise<{
		accounts: CloudflareAccount[];
		zones: CloudflareZone[];
		tunnelsByAccount: Record<string, CloudflareTunnelSummary[]>;
	}> {
		const cfg = this.readConfig();
		const apiToken = this.getApiToken(cfg);
		if (!apiToken) {
			return { accounts: [], zones: cfg.zones || [], tunnelsByAccount: {} };
		}
		const [rawAccounts, rawZones] = await Promise.all([
			this.cfRequest<Array<{ id: string; name: string }>>(apiToken, 'GET', '/accounts?per_page=50'),
			this.cfRequest<Array<{ id: string; name: string; status?: string }>>(apiToken, 'GET', '/zones?per_page=50&status=active'),
		]);
		const accounts: CloudflareAccount[] = (rawAccounts || []).map((a) => ({ id: a.id, name: a.name }));
		const zones: CloudflareZone[] = (rawZones || []).map((z) => ({
			id: z.id,
			name: z.name,
			status: z.status || 'active',
		}));
		const tunnelsByAccount: Record<string, CloudflareTunnelSummary[]> = {};
		for (const account of accounts) {
			try {
				const rawTunnels = await this.cfRequest<Array<{ id: string; name: string; status?: string; created_at?: string }>>(
					apiToken,
					'GET',
					`/accounts/${account.id}/cfd_tunnel?is_deleted=false&per_page=50`
				);
				tunnelsByAccount[account.id] = (rawTunnels || []).map((t) => ({
					id: t.id,
					name: t.name,
					status: t.status,
					createdAt: t.created_at,
				}));
			} catch {
				tunnelsByAccount[account.id] = [];
			}
		}
		this.writeConfig({ ...cfg, zones });
		return { accounts, zones, tunnelsByAccount };
	}

	public async setupTunnel(input: SetupCloudflareTunnelInput): Promise<CloudflareTunnelStatus> {
		const cfg = this.readConfig();
		const apiToken = this.getApiToken(cfg);
		if (!apiToken) {
			throw new CloudflareTunnelError('Connect a Cloudflare API Token first', 400);
		}

		let tunnelId = input.tunnelId?.trim();
		let tunnelName = input.tunnelName?.trim();

		if (!tunnelId) {
			const name = tunnelName || `xernerx-panel-${crypto.randomBytes(3).toString('hex')}`;
			const secret = crypto.randomBytes(32).toString('base64');
			const created = await this.cfRequest<{ id: string; name: string }>(apiToken, 'POST', `/accounts/${input.accountId}/cfd_tunnel`, {
				name,
				tunnel_secret: secret,
				config_src: 'cloudflare',
			});
			tunnelId = created.id;
			tunnelName = created.name || name;
		} else if (!tunnelName) {
			try {
				const info = await this.cfRequest<{ id: string; name: string }>(apiToken, 'GET', `/accounts/${input.accountId}/cfd_tunnel/${tunnelId}`);
				tunnelName = info.name;
			} catch {
				tunnelName = tunnelId.slice(0, 12);
			}
		}

		const tunnelToken = await this.cfRequest<string>(apiToken, 'GET', `/accounts/${input.accountId}/cfd_tunnel/${tunnelId}/token`);
		if (!tunnelToken || typeof tunnelToken !== 'string') {
			throw new CloudflareTunnelError('Failed to retrieve Cloudflare Tunnel token', 502);
		}

		// Handle optional Panel UI hostname DNS
		const cleanExposeHost = input.exposePanelHost ? input.exposePanelHost.trim().toLowerCase() : undefined;
		let exposePanelZoneId = cfg.exposePanelZoneId;
		let exposePanelDnsRecordId = cfg.exposePanelDnsRecordId;

		if (cleanExposeHost) {
			const zone = (cfg.zones || []).find((z) => cleanExposeHost === z.name.toLowerCase() || cleanExposeHost.endsWith(`.${z.name.toLowerCase()}`));
			if (zone) {
				exposePanelZoneId = zone.id;
				exposePanelDnsRecordId = await this.upsertDnsCname(apiToken, zone.id, cleanExposeHost, tunnelId, exposePanelDnsRecordId);
			}
		} else if (cfg.exposePanelZoneId && cfg.exposePanelDnsRecordId) {
			await this.deleteDnsCname(apiToken, cfg.exposePanelZoneId, cfg.exposePanelDnsRecordId).catch(() => {});
			exposePanelZoneId = undefined;
			exposePanelDnsRecordId = undefined;
		}

		const next: StoredCloudflareConfig = {
			...cfg,
			accountId: input.accountId,
			accountName: input.accountName ?? cfg.accountName,
			defaultZoneId: input.defaultZoneId ?? cfg.defaultZoneId,
			defaultZoneName: input.defaultZoneName ?? cfg.defaultZoneName,
			tunnelId,
			tunnelName,
			encryptedTunnelToken: this.vault.encrypt(tunnelToken),
			exposePanelHost: cleanExposeHost,
			exposePanelZoneId,
			exposePanelDnsRecordId,
			lastError: undefined,
		};
		this.writeConfig(next);

		await this.ensureCloudflaredContainer(true);
		await this.reconcileIngress();
		await this.attachAllRoutedServices();

		return this.getStatus();
	}

	public async setPanelHost(hostname: string | null): Promise<CloudflareTunnelStatus> {
		const cfg = this.readConfig();
		const cleanHost = hostname
			? hostname
					.trim()
					.replace(/^https?:\/\//i, '')
					.replace(/\/.*$/, '')
					.replace(/:\d+$/, '')
					.toLowerCase() || undefined
			: undefined;

		const apiToken = this.getApiToken(cfg);
		let exposePanelZoneId = cfg.exposePanelZoneId;
		let exposePanelDnsRecordId = cfg.exposePanelDnsRecordId;

		if (apiToken && cfg.tunnelId) {
			if (cleanHost) {
				const hostChanged = Boolean(cfg.exposePanelHost && cfg.exposePanelHost !== cleanHost);
				if (hostChanged && cfg.exposePanelZoneId && cfg.exposePanelDnsRecordId) {
					await this.deleteDnsCname(apiToken, cfg.exposePanelZoneId, cfg.exposePanelDnsRecordId).catch(() => {});
					exposePanelZoneId = undefined;
					exposePanelDnsRecordId = undefined;
				}
				const zone = (cfg.zones || []).find((z) => cleanHost === z.name.toLowerCase() || cleanHost.endsWith(`.${z.name.toLowerCase()}`));
				if (zone) {
					exposePanelZoneId = zone.id;
					exposePanelDnsRecordId = await this.upsertDnsCname(apiToken, zone.id, cleanHost, cfg.tunnelId, exposePanelDnsRecordId);
				}
			} else if (cfg.exposePanelZoneId && cfg.exposePanelDnsRecordId) {
				await this.deleteDnsCname(apiToken, cfg.exposePanelZoneId, cfg.exposePanelDnsRecordId).catch(() => {});
				exposePanelZoneId = undefined;
				exposePanelDnsRecordId = undefined;
			}
		}

		const next: StoredCloudflareConfig = {
			...cfg,
			exposePanelHost: cleanHost,
			exposePanelZoneId,
			exposePanelDnsRecordId,
			lastError: undefined,
		};
		this.writeConfig(next);

		if (apiToken && cfg.accountId && cfg.tunnelId) {
			await this.reconcileIngress();
		}

		return this.getStatus();
	}

	public async ensureCloudflaredContainer(forceRecreate = false): Promise<{ id: string }> {
		const cfg = this.readConfig();
		const tunnelToken = this.getTunnelToken(cfg);
		if (!cfg.tunnelId || !tunnelToken) {
			throw new CloudflareTunnelError('Cloudflare Tunnel is not configured yet', 400);
		}

		await this.docker.ensureNetwork(CLOUDFLARE_TUNNEL_NETWORK, {
			'xernerx.panel.managed': 'true',
			'xernerx.panel.role': 'cloudflare-tunnel',
		});

		const containers = await this.docker.listContainers(true);
		const existing = containers.find((c) => c.name === CLOUDFLARED_CONTAINER_NAME || c.labels['xernerx.panel.role'] === 'cloudflare-tunnel');

		if (existing && !forceRecreate) {
			if (existing.state !== 'running') {
				await this.docker.startContainer(existing.id);
			}
			await this.docker.connectContainerToNetwork(CLOUDFLARE_TUNNEL_NETWORK, existing.id);
			return { id: existing.id };
		}

		if (existing) {
			await this.docker.removeContainer(existing.id, true).catch(() => {});
		}

		// Pull image only if not locally available
		const images = await this.docker.listImages().catch(() => []);
		const hasImage = images.some((img) => img.repoTags.includes(CLOUDFLARED_IMAGE));
		if (!hasImage) {
			await this.docker.pullImage(CLOUDFLARED_IMAGE);
		}

		const created = await this.docker.createAndStartContainer({
			name: CLOUDFLARED_CONTAINER_NAME,
			image: CLOUDFLARED_IMAGE,
			command: ['tunnel', '--no-autoupdate', 'run', '--token', tunnelToken],
			restartPolicy: 'unless-stopped',
			networkName: CLOUDFLARE_TUNNEL_NETWORK,
			extraHosts: ['host.docker.internal:host-gateway'],
			labels: {
				'xernerx.panel.managed': 'true',
				'xernerx.panel.role': 'cloudflare-tunnel',
				'xernerx.panel.cloudflare.tunnel': cfg.tunnelId,
			},
		});
		return created;
	}

	public async restartTunnel(): Promise<CloudflareTunnelStatus> {
		await this.ensureCloudflaredContainer(true);
		await this.attachAllRoutedServices();
		return this.getStatus();
	}

	public async syncTunnel(): Promise<CloudflareTunnelStatus> {
		await this.ensureCloudflaredContainer(false);
		await this.attachAllRoutedServices();
		await this.reconcileIngress();
		return this.getStatus();
	}

	public async disconnect(): Promise<void> {
		try {
			const containers = await this.docker.listContainers(true);
			for (const c of containers) {
				if (c.name === CLOUDFLARED_CONTAINER_NAME || c.labels['xernerx.panel.role'] === 'cloudflare-tunnel') {
					await this.docker.removeContainer(c.id, true).catch(() => {});
				}
			}
		} catch {
			// Docker may be offline
		}
		this.writeConfig({});
	}

	public async updateDirectDnsSettings(input: UpdateCloudflareDirectDnsInput): Promise<CloudflareTunnelStatus> {
		const cfg = this.readConfig();
		const cleanOverride = input.publicIpOverride === null ? undefined : input.publicIpOverride?.trim() || cfg.publicIpOverride;
		const next: StoredCloudflareConfig = {
			...cfg,
			directDnsEnabled: input.enabled,
			publicIpOverride: input.publicIpOverride === undefined ? cfg.publicIpOverride : cleanOverride,
		};
		this.writeConfig(next);

		// If effective public IP changed and we have active Direct DNS domains, reconcile their A-records
		const apiToken = this.getApiToken(next);
		if (apiToken && input.enabled) {
			const { detectedPublicIp } = await this.resolvePublicIp();
			const effectiveIp = next.publicIpOverride || detectedPublicIp;
			if (effectiveIp) {
				const domains = this.readDomains();
				let changed = false;
				for (const d of domains) {
					if (d.mode === 'dns' && d.enabled && d.targetIp !== effectiveIp) {
						try {
							d.dnsRecordId = await this.upsertDnsARecord(apiToken, d.zoneId, d.hostname, effectiveIp, d.dnsRecordId);
							d.targetIp = effectiveIp;
							d.status = 'active';
							d.lastError = undefined;
							d.updatedAt = new Date().toISOString();
							changed = true;
						} catch (err) {
							d.status = 'error';
							d.lastError = err instanceof Error ? err.message : String(err);
							changed = true;
						}
					}
				}
				if (changed) this.writeDomains(domains);
			}
		}

		return this.getStatus();
	}

	public async getStatus(): Promise<CloudflareTunnelStatus> {
		const cfg = this.readConfig();
		const domains = this.readDomains();
		const activeDomainsCount = domains.filter((d) => d.enabled).length;
		const { hasPublicNic, detectedPublicIp } = await this.resolvePublicIp();
		const directDnsEnabled = cfg.directDnsEnabled !== undefined ? cfg.directDnsEnabled : hasPublicNic;
		const effectivePublicIp = cfg.publicIpOverride || detectedPublicIp;

		let containerStatus: CloudflareTunnelStatus['containerStatus'] = 'missing';
		let containerId: string | undefined;
		try {
			const hostInfo = await this.docker.getHostInfo();
			if (!hostInfo.connected) {
				containerStatus = 'offline';
			} else {
				const containers = await this.docker.listContainers(true);
				const existing = containers.find((c) => c.name === CLOUDFLARED_CONTAINER_NAME || c.labels['xernerx.panel.role'] === 'cloudflare-tunnel');
				if (existing) {
					containerId = existing.id;
					containerStatus = existing.state === 'running' ? 'running' : 'stopped';
				}
			}
		} catch {
			containerStatus = 'offline';
		}

		const configured = Boolean(cfg.encryptedApiToken && cfg.accountId && cfg.tunnelId && cfg.encryptedTunnelToken);
		return {
			configured,
			hasApiToken: Boolean(cfg.encryptedApiToken),
			accountId: cfg.accountId,
			accountName: cfg.accountName,
			defaultZoneId: cfg.defaultZoneId,
			defaultZoneName: cfg.defaultZoneName,
			tunnelId: cfg.tunnelId,
			tunnelName: cfg.tunnelName,
			tunnelCnameTarget: cfg.tunnelId ? `${cfg.tunnelId}.cfargotunnel.com` : undefined,
			containerStatus,
			containerId,
			exposePanelHost: cfg.exposePanelHost,
			zones: cfg.zones || [],
			activeDomainsCount,
			directDnsEnabled,
			hasPublicNic,
			detectedPublicIp,
			publicIpOverride: cfg.publicIpOverride,
			effectivePublicIp,
			lastSyncedAt: cfg.lastSyncedAt,
			lastError: cfg.lastError,
		};
	}

	// -------------------------------------------------------------------------
	// DNS & Ingress Reconciliation
	// -------------------------------------------------------------------------

	private async upsertDnsCname(apiToken: string, zoneId: string, hostname: string, tunnelId: string, existingRecordId?: string): Promise<string> {
		const target = `${tunnelId}.cfargotunnel.com`;
		const payload = {
			type: 'CNAME',
			name: hostname,
			content: target,
			proxied: true,
			ttl: 1,
		};

		let recordId = existingRecordId;
		if (!recordId) {
			try {
				const existing = await this.cfRequest<Array<{ id: string; type: string; name: string }>>(
					apiToken,
					'GET',
					`/zones/${zoneId}/dns_records?type=CNAME&name=${encodeURIComponent(hostname)}`
				);
				recordId = existing?.[0]?.id;
			} catch {
				// continue to create
			}
		}

		if (recordId) {
			const updated = await this.cfRequest<{ id: string }>(apiToken, 'PUT', `/zones/${zoneId}/dns_records/${recordId}`, payload);
			return updated.id || recordId;
		}

		const created = await this.cfRequest<{ id: string }>(apiToken, 'POST', `/zones/${zoneId}/dns_records`, payload);
		return created.id;
	}

	private async upsertDnsARecord(apiToken: string, zoneId: string, hostname: string, targetIp: string, existingRecordId?: string): Promise<string> {
		const payload = {
			type: 'A',
			name: hostname,
			content: targetIp,
			proxied: false,
			ttl: 1,
		};

		let recordId = existingRecordId;
		if (!recordId) {
			try {
				const existing = await this.cfRequest<Array<{ id: string; type: string; name: string }>>(
					apiToken,
					'GET',
					`/zones/${zoneId}/dns_records?type=A&name=${encodeURIComponent(hostname)}`
				);
				recordId = existing?.[0]?.id;
			} catch {
				// continue to create
			}
		}

		if (recordId) {
			const updated = await this.cfRequest<{ id: string }>(apiToken, 'PUT', `/zones/${zoneId}/dns_records/${recordId}`, payload);
			return updated.id || recordId;
		}

		const created = await this.cfRequest<{ id: string }>(apiToken, 'POST', `/zones/${zoneId}/dns_records`, payload);
		return created.id;
	}

	private async upsertDnsSrvRecord(apiToken: string, zoneId: string, hostname: string, port: number, srv: ServiceDomainSrvConfig, existingRecordId?: string): Promise<string> {
		const srvName = `${srv.service.toLowerCase()}.${srv.proto.toLowerCase()}.${hostname}`;
		const payload = {
			type: 'SRV',
			name: srvName,
			ttl: 1,
			data: {
				priority: srv.priority,
				weight: srv.weight,
				port,
				target: hostname,
			},
		};

		let recordId = existingRecordId;
		if (!recordId) {
			try {
				const existing = await this.cfRequest<Array<{ id: string; type: string; name: string }>>(
					apiToken,
					'GET',
					`/zones/${zoneId}/dns_records?type=SRV&name=${encodeURIComponent(srvName)}`
				);
				recordId = existing?.[0]?.id;
			} catch {
				// continue to create
			}
		}

		if (recordId) {
			const updated = await this.cfRequest<{ id: string }>(apiToken, 'PUT', `/zones/${zoneId}/dns_records/${recordId}`, payload);
			return updated.id || recordId;
		}

		const created = await this.cfRequest<{ id: string }>(apiToken, 'POST', `/zones/${zoneId}/dns_records`, payload);
		return created.id;
	}

	private async deleteDnsCname(apiToken: string, zoneId: string, dnsRecordId: string): Promise<void> {
		await this.cfRequest<unknown>(apiToken, 'DELETE', `/zones/${zoneId}/dns_records/${dnsRecordId}`);
	}

	public buildIngressRules(): Array<Record<string, unknown>> {
		const cfg = this.readConfig();
		const domains = this.readDomains().filter((d) => d.enabled && d.mode === 'tunnel');
		const servicesById = new Map(this.gitEngine.listServices().map((s) => [s.id, s]));

		const ingress: Array<Record<string, unknown>> = [];
		for (const d of domains) {
			const svc = servicesById.get(d.serviceId);
			if (!svc) continue;
			const originService = `${d.protocol}://${svc.containerName}:${d.containerPort}`;
			const rule: Record<string, unknown> = {
				hostname: d.hostname,
				service: originService,
			};
			if (d.pathPrefix && d.pathPrefix.trim()) {
				rule.path = d.pathPrefix.trim();
			}
			if (d.noTlsVerify) {
				rule.originRequest = { noTLSVerify: true };
			}
			ingress.push(rule);
		}

		if (cfg.exposePanelHost) {
			ingress.push({
				hostname: cfg.exposePanelHost,
				service: `http://host.docker.internal:${this.panelPort}`,
			});
		}

		// Mandatory catch-all rule required by Cloudflare Tunnel API
		ingress.push({ service: 'http_status:404' });
		return ingress;
	}

	public async reconcileIngress(): Promise<void> {
		const cfg = this.readConfig();
		const apiToken = this.getApiToken(cfg);
		if (!apiToken || !cfg.accountId || !cfg.tunnelId) return;

		const ingress = this.buildIngressRules();
		try {
			await this.cfRequest<unknown>(apiToken, 'PUT', `/accounts/${cfg.accountId}/cfd_tunnel/${cfg.tunnelId}/configurations`, { config: { ingress } });
			this.writeConfig({
				...cfg,
				lastSyncedAt: new Date().toISOString(),
				lastError: undefined,
			});
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.writeConfig({ ...cfg, lastError: msg });
			throw err;
		}
	}

	// -------------------------------------------------------------------------
	// Service Attachment & Domain CRUD
	// -------------------------------------------------------------------------

	public async attachServiceToTunnel(serviceId: string, containerIds?: string[], log?: (line: string) => void): Promise<void> {
		const cfg = this.readConfig();
		if (!cfg.tunnelId) return;

		const service = this.gitEngine.getService(serviceId);
		if (!service) return;

		const serviceDomains = this.listDomains(serviceId).filter((d) => d.enabled && d.mode === 'tunnel');
		if (serviceDomains.length === 0) return;

		try {
			await this.docker.ensureNetwork(CLOUDFLARE_TUNNEL_NETWORK, {
				'xernerx.panel.managed': 'true',
				'xernerx.panel.role': 'cloudflare-tunnel',
			});

			let targets = containerIds;
			if (!targets || targets.length === 0) {
				const containers = await this.gitEngine.getServiceContainers(serviceId);
				targets = containers.filter((c) => c.state === 'running').map((c) => c.id);
			}
			for (const id of targets) {
				await this.docker.connectContainerToNetwork(CLOUDFLARE_TUNNEL_NETWORK, id, [service.containerName]);
			}
			if (targets.length > 0) {
				log?.(`Attached ${service.containerName} to Cloudflare Tunnel network "${CLOUDFLARE_TUNNEL_NETWORK}".`);
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			log?.(`Warning: could not attach to "${CLOUDFLARE_TUNNEL_NETWORK}": ${msg}`);
		}
	}

	private async attachAllRoutedServices(): Promise<void> {
		const domains = this.readDomains().filter((d) => d.enabled && d.mode === 'tunnel');
		const uniqueServiceIds = Array.from(new Set(domains.map((d) => d.serviceId)));
		for (const serviceId of uniqueServiceIds) {
			await this.attachServiceToTunnel(serviceId);
		}
	}

	public listDomains(serviceId?: string): ServiceDomain[] {
		const all = this.readDomains();
		return serviceId ? all.filter((d) => d.serviceId === serviceId) : all;
	}

	public async createDomain(serviceId: string, input: CreateServiceDomainInput): Promise<ServiceDomain> {
		const cfg = this.readConfig();
		const apiToken = this.getApiToken(cfg);
		const mode = input.mode || 'tunnel';

		if (!apiToken) {
			throw new CloudflareTunnelError('Connect a Cloudflare API Token in Server Settings first', 400);
		}
		if (mode === 'tunnel' && (!cfg.accountId || !cfg.tunnelId)) {
			throw new CloudflareTunnelError('Configure a Cloudflare Tunnel in Server Settings first', 400);
		}

		const service = this.gitEngine.getService(serviceId);
		if (!service) {
			throw new CloudflareTunnelError('Service not found', 404);
		}

		const zone = (cfg.zones || []).find((z) => z.id === input.zoneId);
		if (!zone) {
			throw new CloudflareTunnelError('Selected Cloudflare zone not found — reconnect or refresh Cloudflare settings', 400);
		}

		const hostname = input.hostname.trim().toLowerCase();
		if (hostname !== zone.name.toLowerCase() && !hostname.endsWith(`.${zone.name.toLowerCase()}`)) {
			throw new CloudflareTunnelError(`Hostname "${hostname}" does not belong to zone "${zone.name}"`, 400);
		}

		const existingDomains = this.readDomains();
		if (existingDomains.some((d) => d.hostname.toLowerCase() === hostname && (d.pathPrefix || '') === (input.pathPrefix || ''))) {
			throw new CloudflareTunnelError(`Hostname "${hostname}" is already configured on another route`, 409);
		}

		const now = new Date().toISOString();

		if (mode === 'dns') {
			const { hasPublicNic, detectedPublicIp } = await this.resolvePublicIp();
			const directDnsEnabled = cfg.directDnsEnabled !== undefined ? cfg.directDnsEnabled : hasPublicNic;
			const targetIp = cfg.publicIpOverride || detectedPublicIp;
			if (!directDnsEnabled) {
				throw new CloudflareTunnelError('Enable Direct DNS (A-records) in Server Settings → Cloudflare first', 400);
			}
			if (!targetIp) {
				throw new CloudflareTunnelError('No public IPv4 detected — set a Public IP override in Server Settings → Cloudflare', 400);
			}
			const hostPort = input.hostPort!;
			const domain: ServiceDomain = {
				id: crypto.randomUUID(),
				serviceId: service.id,
				projectId: service.projectId,
				mode: 'dns',
				hostname,
				zoneId: zone.id,
				zoneName: zone.name,
				containerPort: input.containerPort || hostPort,
				hostPort,
				targetIp,
				protocol: input.protocol === 'udp' ? 'udp' : 'tcp',
				noTlsVerify: false,
				srv: input.srv,
				enabled: true,
				status: 'pending',
				createdAt: now,
				updatedAt: now,
			};

			try {
				domain.dnsRecordId = await this.upsertDnsARecord(apiToken, zone.id, hostname, targetIp);
				if (domain.srv) {
					domain.srvRecordId = await this.upsertDnsSrvRecord(apiToken, zone.id, hostname, hostPort, domain.srv);
				}
				domain.status = 'active';
				domain.lastError = undefined;
				domain.updatedAt = new Date().toISOString();
				existingDomains.unshift(domain);
				this.writeDomains(existingDomains);
				return domain;
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				if (domain.dnsRecordId && !domain.srvRecordId && domain.srv) {
					await this.deleteDnsCname(apiToken, zone.id, domain.dnsRecordId).catch(() => {});
				}
				throw new CloudflareTunnelError(msg, err instanceof CloudflareTunnelError ? err.statusCode : 502);
			}
		}

		const domain: ServiceDomain = {
			id: crypto.randomUUID(),
			serviceId: service.id,
			projectId: service.projectId,
			mode: 'tunnel',
			hostname,
			zoneId: zone.id,
			zoneName: zone.name,
			containerPort: input.containerPort!,
			protocol: input.protocol === 'https' || input.protocol === 'tcp' ? input.protocol : 'http',
			pathPrefix: input.pathPrefix || undefined,
			noTlsVerify: Boolean(input.noTlsVerify),
			enabled: true,
			status: 'pending',
			createdAt: now,
			updatedAt: now,
		};

		try {
			domain.dnsRecordId = await this.upsertDnsCname(apiToken, zone.id, hostname, cfg.tunnelId!);
			existingDomains.unshift(domain);
			this.writeDomains(existingDomains);

			await this.reconcileIngress();
			await this.attachServiceToTunnel(serviceId);

			domain.status = 'active';
			domain.lastError = undefined;
			domain.updatedAt = new Date().toISOString();
			this.writeDomains(existingDomains.map((d) => (d.id === domain.id ? domain : d)));
			return domain;
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			// Roll back if DNS was never created, otherwise keep error visible
			if (!domain.dnsRecordId) {
				throw new CloudflareTunnelError(msg, err instanceof CloudflareTunnelError ? err.statusCode : 502);
			}
			domain.status = 'error';
			domain.lastError = msg;
			domain.updatedAt = new Date().toISOString();
			this.writeDomains(existingDomains.map((d) => (d.id === domain.id ? domain : d)));
			throw new CloudflareTunnelError(msg, err instanceof CloudflareTunnelError ? err.statusCode : 502);
		}
	}

	public async updateDomain(serviceId: string, domainId: string, input: UpdateServiceDomainInput): Promise<ServiceDomain> {
		const list = this.readDomains();
		const idx = list.findIndex((d) => d.id === domainId && d.serviceId === serviceId);
		if (idx < 0) {
			throw new CloudflareTunnelError('Domain not found', 404);
		}

		const current = list[idx]!;
		const next: ServiceDomain = {
			...current,
			containerPort: input.containerPort ?? current.containerPort,
			hostPort: input.hostPort ?? current.hostPort,
			protocol: input.protocol ?? current.protocol,
			pathPrefix: input.pathPrefix === null ? undefined : (input.pathPrefix ?? current.pathPrefix),
			noTlsVerify: input.noTlsVerify ?? current.noTlsVerify,
			srv: input.srv === null ? undefined : (input.srv ?? current.srv),
			enabled: input.enabled ?? current.enabled,
			updatedAt: new Date().toISOString(),
		};

		if (next.mode === 'dns') {
			const cfg = this.readConfig();
			const apiToken = this.getApiToken(cfg);
			if (!apiToken) throw new CloudflareTunnelError('Cloudflare API Token not configured', 400);

			if (!next.enabled) {
				if (next.dnsRecordId) {
					await this.deleteDnsCname(apiToken, next.zoneId, next.dnsRecordId).catch(() => {});
					next.dnsRecordId = undefined;
				}
				if (next.srvRecordId) {
					await this.deleteDnsCname(apiToken, next.zoneId, next.srvRecordId).catch(() => {});
					next.srvRecordId = undefined;
				}
				next.status = 'pending';
			} else {
				const { detectedPublicIp } = await this.resolvePublicIp();
				const targetIp = cfg.publicIpOverride || detectedPublicIp || next.targetIp;
				if (!targetIp) throw new CloudflareTunnelError('No public IP available for Direct DNS record', 400);
				next.targetIp = targetIp;
				next.dnsRecordId = await this.upsertDnsARecord(apiToken, next.zoneId, next.hostname, targetIp, next.dnsRecordId);
				if (next.srv) {
					next.srvRecordId = await this.upsertDnsSrvRecord(apiToken, next.zoneId, next.hostname, next.hostPort || next.containerPort, next.srv, next.srvRecordId);
				} else if (next.srvRecordId) {
					await this.deleteDnsCname(apiToken, next.zoneId, next.srvRecordId).catch(() => {});
					next.srvRecordId = undefined;
				}
				next.status = 'active';
			}
			next.lastError = undefined;
			list[idx] = next;
			this.writeDomains(list);
			return next;
		}

		list[idx] = next;
		this.writeDomains(list);

		await this.reconcileIngress();
		if (next.enabled) {
			await this.attachServiceToTunnel(serviceId);
		}
		next.status = next.enabled ? 'active' : 'pending';
		next.lastError = undefined;
		list[idx] = next;
		this.writeDomains(list);
		return next;
	}

	public async deleteDomain(serviceId: string, domainId: string): Promise<boolean> {
		const list = this.readDomains();
		const target = list.find((d) => d.id === domainId && d.serviceId === serviceId);
		if (!target) return false;

		const cfg = this.readConfig();
		const apiToken = this.getApiToken(cfg);
		if (apiToken) {
			if (target.dnsRecordId) {
				await this.deleteDnsCname(apiToken, target.zoneId, target.dnsRecordId).catch(() => {});
			}
			if (target.srvRecordId) {
				await this.deleteDnsCname(apiToken, target.zoneId, target.srvRecordId).catch(() => {});
			}
		}

		this.writeDomains(list.filter((d) => d.id !== domainId));
		if (target.mode === 'tunnel') {
			await this.reconcileIngress().catch(() => {});
		}
		return true;
	}

	public async handleServiceDeleted(serviceId: string): Promise<void> {
		const list = this.readDomains();
		const owned = list.filter((d) => d.serviceId === serviceId);
		if (owned.length === 0) return;

		const cfg = this.readConfig();
		const apiToken = this.getApiToken(cfg);
		if (apiToken) {
			for (const d of owned) {
				if (d.dnsRecordId) {
					await this.deleteDnsCname(apiToken, d.zoneId, d.dnsRecordId).catch(() => {});
				}
				if (d.srvRecordId) {
					await this.deleteDnsCname(apiToken, d.zoneId, d.srvRecordId).catch(() => {});
				}
			}
		}

		this.writeDomains(list.filter((d) => d.serviceId !== serviceId));
		if (owned.some((d) => d.mode === 'tunnel')) {
			await this.reconcileIngress().catch(() => {});
		}
	}
}
