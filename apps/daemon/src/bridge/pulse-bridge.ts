import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import type { PulseLinkConfig, PulseLinkStatus } from '@xernerx/panel-shared';
import { INTERNAL_BRIDGE_HEADER } from '../auth/service.js';
import type { PanelDaemonConfig } from '../config.js';
import type { DockerAdapter, StreamHandle } from '../docker/adapter.js';
import type { GitDeployEngine } from '../git/engine.js';
import type { EncryptedBlob, PanelVault } from '../store/vault.js';

interface StoredPulseLink {
	apiBaseUrl: string;
	relayWsUrl: string;
	userId?: string;
	username?: string;
	serverId?: string;
	siteId?: string;
	siteName?: string;
	serverName: string;
	panelPort: number;
	panelPublicUrl?: string;
	encryptedServerToken?: EncryptedBlob;
}

const PULSE_LINK_FILE = 'pulse-link.json';

function detectLanIp(): string | undefined {
	const ifaces = os.networkInterfaces();
	for (const entries of Object.values(ifaces)) {
		for (const item of entries || []) {
			if (item.family === 'IPv4' && !item.internal) {
				return item.address;
			}
		}
	}
	return undefined;
}

function detectOsKind(): 'linux' | 'windows' | 'macos' | 'unknown' {
	if (process.platform === 'linux') return 'linux';
	if (process.platform === 'win32') return 'windows';
	if (process.platform === 'darwin') return 'macos';
	return 'unknown';
}

function normalizePublicPanelUrl(raw?: string | null): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim().replace(/\/+$/, '');
	if (!trimmed) return undefined;
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	return `https://${trimmed}`;
}

function getCpuPercentSample(): number {
	const load = os.loadavg()[0] || 0;
	const cores = os.cpus().length || 1;
	if (load <= 0) return 0;
	return Math.min(100, Math.round((load / cores) * 100 * 10) / 10);
}

/**
 * Connects Xernerx Panel (Slave) outbound to Xernerx Pulse Relay (`/ws/panel`),
 * reports host + Docker telemetry, handles `command:panel-rpc` via Fastify `app.inject()`,
 * and multiplexes live container/deployment log & stats streams.
 */
export class PulseBridge {
	private readonly vault: PanelVault;
	private readonly daemonConfig: PanelDaemonConfig;
	private readonly docker: DockerAdapter;
	private readonly gitEngine: GitDeployEngine;
	private readonly internalBridgeToken: string;
	private readonly getServerSettings?: () => { serverName?: string; cloudflareDomain?: string };
	private readonly getSharedPulseUsernames?: () => string[];
	private app: FastifyInstance | null = null;
	private ws: WebSocket | null = null;
	private running = false;
	private connected = false;
	private lastHeartbeatAt?: string;
	private lastError?: string;
	private reconnectAttempt = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	private readonly activeStreams = new Map<string, StreamHandle>();

	constructor(options: {
		vault: PanelVault;
		daemonConfig: PanelDaemonConfig;
		docker: DockerAdapter;
		gitEngine: GitDeployEngine;
		internalBridgeToken: string;
		getServerSettings?: () => { serverName?: string; cloudflareDomain?: string };
		getSharedPulseUsernames?: () => string[];
	}) {
		this.vault = options.vault;
		this.daemonConfig = options.daemonConfig;
		this.docker = options.docker;
		this.gitEngine = options.gitEngine;
		this.internalBridgeToken = options.internalBridgeToken;
		this.getServerSettings = options.getServerSettings;
		this.getSharedPulseUsernames = options.getSharedPulseUsernames;
	}

	public attachApp(app: FastifyInstance): void {
		this.app = app;
	}

	private resolveEffectiveMeta(link: StoredPulseLink): { serverName: string; panelPublicUrl?: string } {
		const settings = this.getServerSettings?.();
		const serverName = settings?.serverName?.trim() || link.serverName || os.hostname();
		const panelPublicUrl = normalizePublicPanelUrl(settings?.cloudflareDomain) ?? normalizePublicPanelUrl(link.panelPublicUrl);
		return { serverName, panelPublicUrl };
	}

	public updateLinkedServerMeta(patch: { serverName?: string; panelPublicUrl?: string | null }): void {
		const current = this.readStored();
		if (!this.isLinked()) return;
		const nextPublicUrl =
			patch.panelPublicUrl === null ? undefined : patch.panelPublicUrl !== undefined ? normalizePublicPanelUrl(patch.panelPublicUrl) : current.panelPublicUrl;
		const nextName = patch.serverName?.trim() || current.serverName;

		const changed = nextName !== current.serverName || nextPublicUrl !== current.panelPublicUrl;
		if (!changed) return;

		this.vault.writeJson(PULSE_LINK_FILE, {
			...current,
			serverName: nextName,
			panelPublicUrl: nextPublicUrl,
		} satisfies StoredPulseLink);

		const shared = this.getSharedPulseUsernames ? this.getSharedPulseUsernames() : [];
		void this.syncSharedUsers(shared);
		this.restart();
	}

	public async syncSharedUsers(sharedWithUsernames: string[]): Promise<void> {
		const link = this.readStored();
		if (!link.apiBaseUrl || !link.encryptedServerToken) return;
		const effective = this.resolveEffectiveMeta(link);
		try {
			const serverToken = this.vault.decrypt(link.encryptedServerToken);
			await fetch(`${link.apiBaseUrl.replace(/\/+$/, '')}/api/servers/sync-shares`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'X-Server-Token': serverToken,
				},
				body: JSON.stringify({
					serverId: link.serverId,
					name: effective.serverName,
					hostname: os.hostname(),
					hostIp: detectLanIp(),
					panelPort: link.panelPort || this.daemonConfig.port,
					panelPublicUrl: effective.panelPublicUrl ?? null,
					os: detectOsKind(),
					osVersion: os.release(),
					sharedWithUsernames,
				}),
				signal: AbortSignal.timeout(8_000),
			});
		} catch {
			// Best-effort sync; Pulse UI also syncs via postMessage when online
		}
	}

	private readStored(): StoredPulseLink {
		const fallback: StoredPulseLink = {
			apiBaseUrl: this.daemonConfig.defaultPulseApiUrl,
			relayWsUrl: this.daemonConfig.defaultPulseRelayUrl,
			serverName: os.hostname(),
			panelPort: this.daemonConfig.port,
			panelPublicUrl: this.daemonConfig.panelPublicUrl,
		};
		const saved = this.vault.readJson<Partial<StoredPulseLink>>(PULSE_LINK_FILE, {});
		return {
			...fallback,
			...saved,
		};
	}

	public getPublicConfig(): PulseLinkConfig {
		const s = this.readStored();
		const effective = this.resolveEffectiveMeta(s);
		return {
			apiBaseUrl: s.apiBaseUrl,
			relayWsUrl: s.relayWsUrl,
			userId: s.userId,
			username: s.username,
			serverId: s.serverId,
			siteId: s.siteId,
			siteName: s.siteName,
			serverName: effective.serverName,
			panelPort: s.panelPort,
			panelPublicUrl: effective.panelPublicUrl,
			hasServerToken: Boolean(s.encryptedServerToken),
		};
	}

	public isLinked(): boolean {
		const s = this.readStored();
		return Boolean(s.userId && s.serverId && s.relayWsUrl);
	}

	public getStatus(): PulseLinkStatus {
		const cfg = this.getPublicConfig();
		return {
			linked: this.isLinked(),
			connected: this.connected,
			relayWsUrl: cfg.relayWsUrl,
			apiBaseUrl: cfg.apiBaseUrl,
			lastHeartbeatAt: this.lastHeartbeatAt,
			lastError: this.lastError,
			config: cfg,
		};
	}

	public saveLink(next: Omit<PulseLinkConfig, 'hasServerToken'> & { serverToken?: string }): void {
		const current = this.readStored();
		const stored: StoredPulseLink = {
			apiBaseUrl: next.apiBaseUrl.replace(/\/+$/, ''),
			relayWsUrl: next.relayWsUrl.trim(),
			userId: next.userId,
			username: next.username,
			serverId: next.serverId,
			siteId: next.siteId,
			siteName: next.siteName,
			serverName: next.serverName,
			panelPort: next.panelPort || this.daemonConfig.port,
			panelPublicUrl: next.panelPublicUrl,
			encryptedServerToken: next.serverToken ? this.vault.encrypt(next.serverToken) : current.encryptedServerToken,
		};
		this.vault.writeJson(PULSE_LINK_FILE, stored);
		this.restart();
	}

	public unlink(): void {
		this.stop();
		this.vault.writeJson(PULSE_LINK_FILE, {
			apiBaseUrl: this.daemonConfig.defaultPulseApiUrl,
			relayWsUrl: this.daemonConfig.defaultPulseRelayUrl,
			serverName: os.hostname(),
			panelPort: this.daemonConfig.port,
			panelPublicUrl: this.daemonConfig.panelPublicUrl,
		} satisfies StoredPulseLink);
		this.lastError = undefined;
		this.lastHeartbeatAt = undefined;
	}

	public start(): void {
		if (!this.isLinked()) return;
		this.running = true;
		this.connect();
	}

	public stop(): void {
		this.running = false;
		this.connected = false;
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		if (this.heartbeatTimer) {
			clearInterval(this.heartbeatTimer);
			this.heartbeatTimer = null;
		}
		this.closeAllStreams();
		if (this.ws) {
			try {
				this.ws.close();
			} catch {
				// ignore
			}
			this.ws = null;
		}
	}

	public restart(): void {
		this.stop();
		this.start();
	}

	private closeAllStreams(): void {
		for (const handle of this.activeStreams.values()) {
			try {
				handle.close();
			} catch {
				// ignore
			}
		}
		this.activeStreams.clear();
	}

	private sendJson(payload: unknown): void {
		if (this.ws && this.ws.readyState === WebSocket.OPEN) {
			this.ws.send(JSON.stringify(payload));
		}
	}

	private connect(): void {
		if (!this.running) return;
		const cfg = this.readStored();
		if (!cfg.userId || !cfg.serverId || !cfg.relayWsUrl) return;

		const baseWs = cfg.relayWsUrl.replace(/\/+$/, '');
		const wsUrl = baseWs.endsWith('/ws/panel') ? baseWs : `${baseWs}/ws/panel`;

		try {
			const ws = new WebSocket(wsUrl);
			this.ws = ws;

			ws.on('open', () => {
				this.connected = true;
				this.reconnectAttempt = 0;
				this.lastError = undefined;
				const effective = this.resolveEffectiveMeta(cfg);
				const token = cfg.encryptedServerToken ? this.vault.decrypt(cfg.encryptedServerToken) : undefined;
				this.sendJson({
					type: 'panel:hello',
					userId: cfg.userId,
					serverId: cfg.serverId,
					siteId: cfg.siteId,
					name: effective.serverName,
					hostname: os.hostname(),
					hostIp: detectLanIp(),
					lanIp: detectLanIp(),
					panelPort: cfg.panelPort,
					panelPublicUrl: effective.panelPublicUrl,
					headlessPort: this.daemonConfig.pulseHeadlessPort,
					os: detectOsKind(),
					osVersion: os.release(),
					appVersion: 'panel-0.1.0',
					serverToken: token,
				});
				if (this.getSharedPulseUsernames) {
					void this.syncSharedUsers(this.getSharedPulseUsernames());
				}
				void this.sendTelemetry();
				if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
				this.heartbeatTimer = setInterval(() => void this.sendTelemetry(), 15_000);
				this.heartbeatTimer.unref?.();
			});

			ws.on('message', (raw) => {
				void this.handleMessage(raw.toString('utf8'));
			});

			ws.on('error', (err) => {
				this.lastError = err.message;
			});

			ws.on('close', () => {
				this.connected = false;
				this.closeAllStreams();
				if (this.heartbeatTimer) {
					clearInterval(this.heartbeatTimer);
					this.heartbeatTimer = null;
				}
				if (this.running) {
					const delay = Math.min(30_000, 1500 * Math.pow(1.6, this.reconnectAttempt));
					this.reconnectAttempt += 1;
					this.reconnectTimer = setTimeout(() => this.connect(), delay);
					this.reconnectTimer.unref?.();
				}
			});
		} catch (err) {
			this.lastError = err instanceof Error ? err.message : String(err);
		}
	}

	private async sendTelemetry(): Promise<void> {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		const totalMem = os.totalmem();
		const freeMem = os.freemem();
		const usedMem = Math.max(0, totalMem - freeMem);
		const dockerInfo = await this.docker.getHostInfo();
		const projects = this.gitEngine.listProjects();
		const timestamp = new Date().toISOString();

		this.sendJson({
			type: 'panel:telemetry',
			telemetry: {
				cpuPercent: getCpuPercentSample(),
				ramPercent: totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0,
				ramUsedMb: Math.round(usedMem / (1024 * 1024)),
				ramTotalMb: Math.round(totalMem / (1024 * 1024)),
				uptimeSeconds: Math.round(os.uptime()),
				lanIp: detectLanIp(),
				os: detectOsKind(),
				osVersion: os.release(),
				dockerConnected: dockerInfo.connected,
				dockerVersion: dockerInfo.dockerVersion,
				containersTotal: dockerInfo.containersTotal,
				containersRunning: dockerInfo.containersRunning,
				projectsCount: projects.length,
				imagesCount: dockerInfo.imagesCount,
				timestamp,
			},
		});
		this.lastHeartbeatAt = timestamp;
	}

	private async handleMessage(raw: string): Promise<void> {
		let msg: Record<string, unknown>;
		try {
			msg = JSON.parse(raw) as Record<string, unknown>;
		} catch {
			return;
		}

		if (msg.type === 'command:panel-rpc') {
			const requestId = String(msg.requestId || '');
			const method = String(msg.method || 'GET').toUpperCase() as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
			const rpcPath = String(msg.path || '/api/v1/system/info');
			const query = (msg.query as Record<string, string> | undefined) || undefined;
			const body = msg.body;

			if (!this.app) {
				this.sendJson({ type: 'command:result', requestId, ok: false, statusCode: 503, error: 'Panel HTTP app not attached' });
				return;
			}
			if (!rpcPath.startsWith('/api/v1/')) {
				this.sendJson({ type: 'command:result', requestId, ok: false, statusCode: 400, error: 'RPC path must begin with /api/v1/' });
				return;
			}

			try {
				const res = await this.app.inject({
					method,
					url: rpcPath,
					query,
					headers: {
						[INTERNAL_BRIDGE_HEADER]: this.internalBridgeToken,
						...(body !== undefined ? { 'content-type': 'application/json' } : {}),
					},
					payload: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
				});

				let parsedBody: unknown = res.body;
				try {
					parsedBody = res.json();
				} catch {
					// keep raw text
				}

				this.sendJson({
					type: 'command:result',
					requestId,
					ok: res.statusCode >= 200 && res.statusCode < 400,
					statusCode: res.statusCode,
					error: res.statusCode >= 400 ? (parsedBody as { error?: string })?.error || `HTTP ${res.statusCode}` : undefined,
					data: parsedBody,
				});
			} catch (err) {
				this.sendJson({
					type: 'command:result',
					requestId,
					ok: false,
					statusCode: 500,
					error: err instanceof Error ? err.message : 'Panel RPC execution failed',
				});
			}
			return;
		}

		if (msg.type === 'panel:stream-open') {
			const streamId = String(msg.streamId || '');
			const channel = String(msg.channel || '');
			const params = (msg.params || {}) as Record<string, unknown>;
			if (!streamId) return;

			this.closeStream(streamId);

			try {
				if (channel === 'container-logs') {
					const containerId = String(params.containerId || '');
					const tail = typeof params.tail === 'number' ? params.tail : 150;
					const handle = await this.docker.streamContainerLogs(
						containerId,
						{ tail, timestamps: true },
						(chunk) => this.sendJson({ type: 'panel:stream-chunk', streamId, payload: chunk }),
						(error) => {
							this.activeStreams.delete(streamId);
							this.sendJson({ type: 'panel:stream-end', streamId, error });
						}
					);
					this.activeStreams.set(streamId, handle);
				} else if (channel === 'container-stats') {
					const containerId = String(params.containerId || '');
					const handle = await this.docker.streamContainerStats(
						containerId,
						(stats) => this.sendJson({ type: 'panel:stream-chunk', streamId, payload: stats }),
						(error) => {
							this.activeStreams.delete(streamId);
							this.sendJson({ type: 'panel:stream-end', streamId, error });
						}
					);
					this.activeStreams.set(streamId, handle);
				} else if (channel === 'deploy-logs') {
					const deploymentId = String(params.deploymentId || '');
					const unsub = this.gitEngine.subscribeDeploymentLogs(
						deploymentId,
						(ev) => this.sendJson({ type: 'panel:stream-chunk', streamId, payload: ev }),
						(record) => {
							this.activeStreams.delete(streamId);
							this.sendJson({ type: 'panel:stream-end', streamId, error: record?.error });
						}
					);
					this.activeStreams.set(streamId, { close: unsub });
				} else {
					this.sendJson({ type: 'panel:stream-end', streamId, error: `Unsupported stream channel "${channel}"` });
				}
			} catch (err) {
				this.sendJson({
					type: 'panel:stream-end',
					streamId,
					error: err instanceof Error ? err.message : 'Failed to open stream',
				});
			}
			return;
		}

		if (msg.type === 'panel:stream-close') {
			const streamId = String(msg.streamId || '');
			if (streamId) this.closeStream(streamId);
		}
	}

	private closeStream(streamId: string): void {
		const existing = this.activeStreams.get(streamId);
		if (existing) {
			this.activeStreams.delete(streamId);
			try {
				existing.close();
			} catch {
				// ignore
			}
		}
	}
}
