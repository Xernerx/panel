import crypto from 'node:crypto';
import type {
	CloudflareAccount,
	CloudflareTunnelStatus,
	CloudflareTunnelSummary,
	CloudflareZone,
	CreateServiceDomainInput,
	ServiceDomain,
	SetupCloudflareTunnelInput,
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
	zones?: CloudflareZone[];
	lastSyncedAt?: string;
	lastError?: string;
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

	constructor(options: { vault: PanelVault; docker: DockerAdapter; gitEngine: GitDeployEngine; panelPort: number; fetchImpl?: FetchLike }) {
		this.vault = options.vault;
		this.docker = options.docker;
		this.gitEngine = options.gitEngine;
		this.panelPort = options.panelPort;
		this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
	}

	private readConfig(): StoredCloudflareConfig {
		return this.vault.readJson<StoredCloudflareConfig>(CF_CONFIG_FILE, {});
	}

	private writeConfig(cfg: StoredCloudflareConfig): void {
		this.vault.writeJson(CF_CONFIG_FILE, cfg);
	}

	private readDomains(): ServiceDomain[] {
		return this.vault.readJson<ServiceDomain[]>(CF_DOMAINS_FILE, []);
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

	public async getStatus(): Promise<CloudflareTunnelStatus> {
		const cfg = this.readConfig();
		const domains = this.readDomains();
		const activeDomainsCount = domains.filter((d) => d.enabled).length;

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

	private async deleteDnsCname(apiToken: string, zoneId: string, dnsRecordId: string): Promise<void> {
		await this.cfRequest<unknown>(apiToken, 'DELETE', `/zones/${zoneId}/dns_records/${dnsRecordId}`);
	}

	public buildIngressRules(): Array<Record<string, unknown>> {
		const cfg = this.readConfig();
		const domains = this.readDomains().filter((d) => d.enabled);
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

		const serviceDomains = this.listDomains(serviceId).filter((d) => d.enabled);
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
		const domains = this.readDomains().filter((d) => d.enabled);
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
		if (!apiToken || !cfg.accountId || !cfg.tunnelId) {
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
		const domain: ServiceDomain = {
			id: crypto.randomUUID(),
			serviceId: service.id,
			projectId: service.projectId,
			hostname,
			zoneId: zone.id,
			zoneName: zone.name,
			containerPort: input.containerPort,
			protocol: input.protocol || 'http',
			pathPrefix: input.pathPrefix || undefined,
			noTlsVerify: Boolean(input.noTlsVerify),
			enabled: true,
			status: 'pending',
			createdAt: now,
			updatedAt: now,
		};

		try {
			domain.dnsRecordId = await this.upsertDnsCname(apiToken, zone.id, hostname, cfg.tunnelId);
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
			protocol: input.protocol ?? current.protocol,
			pathPrefix: input.pathPrefix === null ? undefined : (input.pathPrefix ?? current.pathPrefix),
			noTlsVerify: input.noTlsVerify ?? current.noTlsVerify,
			enabled: input.enabled ?? current.enabled,
			updatedAt: new Date().toISOString(),
		};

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
		if (apiToken && target.dnsRecordId) {
			await this.deleteDnsCname(apiToken, target.zoneId, target.dnsRecordId).catch(() => {});
		}

		this.writeDomains(list.filter((d) => d.id !== domainId));
		await this.reconcileIngress().catch(() => {});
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
			}
		}

		this.writeDomains(list.filter((d) => d.serviceId !== serviceId));
		await this.reconcileIngress().catch(() => {});
	}
}
