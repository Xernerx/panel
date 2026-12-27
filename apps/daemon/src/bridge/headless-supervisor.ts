import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { PulseHeadlessStatus } from '@xernerx/panel-shared';
import type { PanelDaemonConfig } from '../config.js';

const execFileAsync = promisify(execFile);

export interface PulseHeadlessUpdateStatus {
	reachable: boolean;
	version?: string;
	localCommit?: string | null;
	remoteCommit?: string | null;
	updateAvailable: boolean;
	canSelfUpdate: boolean;
	updating: boolean;
	lastMessage?: string;
	lastError?: string;
}

interface RemoteHeadlessStatusPayload {
	enrolled?: boolean;
	config?: {
		name?: string;
		siteName?: string;
	};
	agentStatus?: {
		connected?: boolean;
	};
}

/**
 * Automatically ensures Xernerx Pulse Headless is installed and running on port 4050.
 * - If `:4050` is already active (e.g. systemd service or Docker Compose sidecar), monitors it as `external`.
 * - Otherwise resolves a sibling `../pulse` repo or auto-clones & builds `Xernerx/pulse` into `<dataDir>/pulse-headless`,
 *   and supervises `node clients/headless/dist/index.js` on `PULSE_WEB_PORT=4050`.
 */
export class PulseHeadlessSupervisor {
	private readonly config: PanelDaemonConfig;
	private child: ChildProcess | null = null;
	private state: PulseHeadlessStatus['state'] = 'stopped';
	private mode: PulseHeadlessStatus['mode'] = 'disabled';
	private installDir?: string;
	private lastError?: string;
	private logs: string[] = [];
	private stoppedByUser = false;
	private restartTimer: ReturnType<typeof setTimeout> | null = null;
	private startingPromise: Promise<void> | null = null;
	private updating = false;
	private lastUpdateMessage?: string;
	private lastUpdateError?: string;

	constructor(config: PanelDaemonConfig) {
		this.config = config;
		this.mode = config.autoPulseHeadless ? 'managed' : config.pulseHeadlessUrl ? 'external' : 'disabled';
	}

	public getBaseUrl(): string {
		if (this.config.pulseHeadlessUrl) {
			return this.config.pulseHeadlessUrl.replace(/\/+$/, '');
		}
		return `http://127.0.0.1:${this.config.pulseHeadlessPort}`;
	}

	private pushLog(line: string): void {
		const ts = new Date().toISOString().slice(11, 19);
		this.logs.push(`[${ts}] ${line}`);
		if (this.logs.length > 150) {
			this.logs = this.logs.slice(-150);
		}
	}

	private async probeRemoteStatus(): Promise<RemoteHeadlessStatusPayload | null> {
		try {
			const res = await fetch(`${this.getBaseUrl()}/api/status`, {
				signal: AbortSignal.timeout(1500),
			});
			if (!res.ok) return null;
			return (await res.json()) as RemoteHeadlessStatusPayload;
		} catch {
			return null;
		}
	}

	private findExistingPulseRepo(): string | null {
		const candidates: string[] = [];
		if (this.config.pulseHeadlessDir) candidates.push(this.config.pulseHeadlessDir);

		// Sibling `../pulse` workspace (great for local Xernerx Studios monorepo dev)
		const thisDir = path.dirname(fileURLToPath(import.meta.url));
		candidates.push(path.resolve(thisDir, '../../../../../pulse'));
		candidates.push(path.resolve(process.cwd(), '../pulse'));
		candidates.push(path.join(this.config.dataDir, 'pulse-headless'));
		candidates.push('/opt/xernerx-pulse', '/opt/pulse', '/opt/xernerx-pulse-headless');

		for (const candidate of candidates) {
			if (fs.existsSync(path.join(candidate, 'clients', 'headless', 'package.json'))) {
				return candidate;
			}
		}
		return null;
	}

	private runSubprocess(cmd: string, args: string[], cwd: string): Promise<void> {
		return new Promise((resolve, reject) => {
			const proc = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
			const wire = (s: NodeJS.ReadableStream | null) => {
				if (!s) return;
				let buf = '';
				s.on('data', (chunk: Buffer) => {
					buf += chunk.toString('utf8');
					const lines = buf.split(/\r?\n/);
					buf = lines.pop() ?? '';
					for (const l of lines) {
						if (l.trim()) this.pushLog(l.trim());
					}
				});
			};
			wire(proc.stdout);
			wire(proc.stderr);
			proc.on('error', reject);
			proc.on('close', (code) => {
				if (code === 0) resolve();
				else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
			});
		});
	}

	public async start(): Promise<void> {
		if (this.startingPromise) return this.startingPromise;
		this.stoppedByUser = false;
		this.startingPromise = this.startInternal().finally(() => {
			this.startingPromise = null;
		});
		return this.startingPromise;
	}

	private async startInternal(): Promise<void> {
		const existing = await this.probeRemoteStatus();
		if (existing) {
			this.mode = this.child ? 'managed' : 'external';
			this.state = 'running';
			this.lastError = undefined;
			this.pushLog(`Detected active Pulse Headless on ${this.getBaseUrl()}`);
			return;
		}

		if (!this.config.autoPulseHeadless) {
			this.mode = this.config.pulseHeadlessUrl ? 'external' : 'disabled';
			this.state = 'stopped';
			return;
		}

		this.mode = 'managed';
		try {
			let repoDir = this.findExistingPulseRepo();
			const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

			if (!repoDir) {
				repoDir = path.join(this.config.dataDir, 'pulse-headless');
				this.state = 'installing';
				this.pushLog(`Cloning Xernerx Pulse (${this.config.pulseRepoUrl}) into ${repoDir}...`);
				fs.mkdirSync(path.dirname(repoDir), { recursive: true });
				await this.runSubprocess('git', ['clone', '--depth', '1', '--branch', this.config.pulseRepoBranch, this.config.pulseRepoUrl, repoDir], path.dirname(repoDir));
			}

			this.installDir = repoDir;
			const entryJs = path.join(repoDir, 'clients', 'headless', 'dist', 'index.js');

			if (!fs.existsSync(entryJs)) {
				this.state = 'installing';
				this.pushLog(`Installing & building @xernerx/pulse-headless in ${repoDir}...`);
				if (!fs.existsSync(path.join(repoDir, 'node_modules'))) {
					await this.runSubprocess(pnpmCmd, ['install', '--filter', '@xernerx/pulse-headless...'], repoDir);
				}
				await this.runSubprocess(pnpmCmd, ['--filter', '@xernerx/pulse-shared', 'build'], repoDir);
				await this.runSubprocess(pnpmCmd, ['--filter', '@xernerx/pulse-device-core', 'build'], repoDir);
				await this.runSubprocess(pnpmCmd, ['--filter', '@xernerx/pulse-headless', 'build'], repoDir);
			}

			if (!fs.existsSync(entryJs)) {
				throw new Error(`Expected built entry at ${entryJs} after build`);
			}

			this.spawnManagedProcess(repoDir, entryJs);
		} catch (err) {
			this.state = 'error';
			this.lastError = err instanceof Error ? err.message : String(err);
			this.pushLog(`Error starting Pulse Headless: ${this.lastError}`);
		}
	}

	private spawnManagedProcess(repoDir: string, entryJs: string): void {
		if (this.child) {
			try {
				this.child.kill();
			} catch {
				// ignore
			}
			this.child = null;
		}

		this.state = 'starting';
		this.lastError = undefined;
		this.pushLog(`Starting Pulse Headless on port ${this.config.pulseHeadlessPort}...`);

		const child = spawn(process.execPath, [entryJs], {
			cwd: path.join(repoDir, 'clients', 'headless'),
			env: {
				...process.env,
				PULSE_WEB_UI: 'true',
				PULSE_WEB_HOST: '0.0.0.0',
				PULSE_WEB_PORT: String(this.config.pulseHeadlessPort),
				PULSE_REPO_DIR: repoDir,
				PULSE_CLOUD_API_URL: this.config.defaultPulseApiUrl,
				PULSE_RELAY_WS_URL: this.config.defaultPulseRelayUrl,
			},
			stdio: ['ignore', 'pipe', 'pipe'],
			shell: false,
		});

		this.child = child;
		const wire = (s: NodeJS.ReadableStream | null) => {
			if (!s) return;
			let buf = '';
			s.on('data', (chunk: Buffer) => {
				buf += chunk.toString('utf8');
				const lines = buf.split(/\r?\n/);
				buf = lines.pop() ?? '';
				for (const l of lines) {
					if (l.trim()) {
						this.pushLog(l.trim());
						if (l.includes('Setup & Status Web UI listening')) {
							this.state = 'running';
						}
					}
				}
			});
		};
		wire(child.stdout);
		wire(child.stderr);

		child.on('error', (err) => {
			this.state = 'error';
			this.lastError = err.message;
			this.pushLog(`Process error: ${err.message}`);
		});

		child.on('exit', (code, signal) => {
			if (this.child === child) this.child = null;
			this.pushLog(`Pulse Headless exited (code=${code}, signal=${signal})`);
			if (!this.stoppedByUser) {
				this.state = 'stopped';
				this.restartTimer = setTimeout(() => {
					void this.start();
				}, 5000);
				this.restartTimer.unref?.();
			} else {
				this.state = 'stopped';
			}
		});

		// Confirm readiness via probe
		setTimeout(async () => {
			const probed = await this.probeRemoteStatus();
			if (probed && this.child === child) {
				this.state = 'running';
			}
		}, 1500).unref?.();
	}

	public stop(): void {
		this.stoppedByUser = true;
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = null;
		}
		if (this.child) {
			try {
				this.child.kill('SIGTERM');
			} catch {
				// ignore
			}
			this.child = null;
		}
		if (this.mode === 'managed') {
			this.state = 'stopped';
		}
	}

	public async restart(): Promise<void> {
		if (!this.child && this.mode === 'external') {
			const serviceName = process.env.PULSE_SYSTEMD_SERVICE || 'xernerx-pulse-headless';
			try {
				await execFileAsync('systemctl', ['restart', serviceName], { timeout: 15_000 });
				this.pushLog(`Restarted systemd service ${serviceName}`);
				return;
			} catch {
				// fall back to relay reconnect
				try {
					await fetch(`${this.getBaseUrl()}/api/reconnect`, { method: 'POST', signal: AbortSignal.timeout(4000) });
					this.pushLog('Triggered Pulse Headless relay reconnect');
				} catch {
					// ignore
				}
			}
			return;
		}
		this.stop();
		await new Promise((r) => setTimeout(r, 400));
		await this.start();
	}

	public async getUpdateStatus(): Promise<PulseHeadlessUpdateStatus> {
		const baseUrl = this.getBaseUrl();
		try {
			const res = await fetch(`${baseUrl}/api/update/check`, {
				signal: AbortSignal.timeout(10_000),
			});
			if (res.ok) {
				const data = (await res.json()) as {
					version?: string;
					localCommit?: string | null;
					remoteCommit?: string | null;
					updateAvailable?: boolean;
					canSelfUpdate?: boolean;
				};
				return {
					reachable: true,
					version: data.version,
					localCommit: data.localCommit ?? null,
					remoteCommit: data.remoteCommit ?? null,
					updateAvailable: Boolean(data.updateAvailable),
					canSelfUpdate: Boolean(data.canSelfUpdate || this.findExistingPulseRepo()),
					updating: this.updating,
					lastMessage: this.lastUpdateMessage,
					lastError: this.lastUpdateError,
				};
			}
		} catch {
			// Fall back to local repo inspection below
		}

		const repoDir = this.findExistingPulseRepo();
		const reachable = Boolean(await this.probeRemoteStatus());
		let version: string | undefined;
		let localCommit: string | null = null;
		let remoteCommit: string | null = null;

		if (repoDir) {
			try {
				const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'clients', 'headless', 'package.json'), 'utf8')) as { version?: string };
				version = pkg.version;
			} catch {}
			try {
				const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoDir, timeout: 5000 });
				localCommit = stdout.trim() || null;
			} catch {}
			try {
				const { stdout } = await execFileAsync('git', ['ls-remote', 'origin', `refs/heads/${this.config.pulseRepoBranch}`], { cwd: repoDir, timeout: 8000 });
				const sha = stdout.trim().split(/\s+/)[0];
				if (sha) remoteCommit = sha.slice(0, 7);
			} catch {}
		}

		return {
			reachable,
			version,
			localCommit,
			remoteCommit,
			updateAvailable: Boolean(localCommit && remoteCommit && localCommit !== remoteCommit),
			canSelfUpdate: Boolean(repoDir && fs.existsSync(path.join(repoDir, '.git'))),
			updating: this.updating,
			lastMessage: this.lastUpdateMessage,
			lastError: this.lastUpdateError,
		};
	}

	private async runLocalRepoFallbackUpdate(repoDir: string): Promise<{ fromCommit?: string | null; toCommit?: string | null }> {
		const branch = this.config.pulseRepoBranch || 'main';
		const fromCommit = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoDir, timeout: 5000 })
			.then((r) => r.stdout.trim() || null)
			.catch(() => null);

		await this.runSubprocess('git', ['fetch', 'origin', branch], repoDir);
		await this.runSubprocess('git', ['reset', '--hard', `origin/${branch}`], repoDir);

		const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
		try {
			await this.runSubprocess(pnpmCmd, ['install', '--frozen-lockfile'], repoDir);
		} catch {
			await this.runSubprocess(pnpmCmd, ['install'], repoDir);
		}

		await this.runSubprocess(pnpmCmd, ['--filter', '@xernerx/pulse-shared', 'build'], repoDir);
		await this.runSubprocess(pnpmCmd, ['--filter', '@xernerx/pulse-device-core', 'build'], repoDir);
		await this.runSubprocess(pnpmCmd, ['--filter', '@xernerx/pulse-headless', 'build'], repoDir);

		const toCommit = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoDir, timeout: 5000 })
			.then((r) => r.stdout.trim() || null)
			.catch(() => null);

		await this.restart();
		return { fromCommit, toCommit };
	}

	public triggerUpdate(): { ok: boolean; updating: boolean; message: string } {
		if (this.updating) {
			return { ok: true, updating: true, message: this.lastUpdateMessage || 'Pulse Headless update already in progress...' };
		}

		this.updating = true;
		this.lastUpdateError = undefined;
		this.lastUpdateMessage = 'Updating Pulse Headless and restarting...';
		this.pushLog('Triggered remote Pulse Headless update via Panel...');

		void (async () => {
			const baseUrl = this.getBaseUrl();
			try {
				let handledByCompanion = false;
				try {
					const res = await fetch(`${baseUrl}/api/update`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({}),
						signal: AbortSignal.timeout(300_000),
					});
					if (res.ok) {
						const data = (await res.json().catch(() => ({}))) as { fromCommit?: string | null; toCommit?: string | null };
						handledByCompanion = true;
						this.lastUpdateMessage =
							data.fromCommit && data.toCommit && data.fromCommit !== data.toCommit
								? `Updated Pulse Headless (${data.fromCommit} → ${data.toCommit}). Waiting for restart...`
								: 'Pulse Headless rebuilt. Waiting for restart...';
						this.pushLog(this.lastUpdateMessage);
					} else if (res.status !== 404) {
						const errBody = (await res.json().catch(() => ({}))) as { error?: string };
						throw new Error(errBody.error || `Companion update failed (HTTP ${res.status})`);
					}
				} catch (companionErr) {
					// If companion dropped connection right after triggering restart, treat as in-flight; otherwise try local repo fallback
					const repoDir = this.findExistingPulseRepo();
					if (repoDir && fs.existsSync(path.join(repoDir, '.git'))) {
						this.pushLog(`Companion HTTP update unavailable (${companionErr instanceof Error ? companionErr.message : String(companionErr)}); running local repo update in ${repoDir}...`);
						const result = await this.runLocalRepoFallbackUpdate(repoDir);
						handledByCompanion = true;
						this.lastUpdateMessage =
							result.fromCommit && result.toCommit && result.fromCommit !== result.toCommit
								? `Updated Pulse Headless (${result.fromCommit} → ${result.toCommit})`
								: 'Pulse Headless rebuilt & restarted';
						this.pushLog(this.lastUpdateMessage);
					} else {
						throw companionErr;
					}
				}

				if (!handledByCompanion) {
					const repoDir = this.findExistingPulseRepo();
					if (!repoDir || !fs.existsSync(path.join(repoDir, '.git'))) {
						throw new Error('Pulse Headless self-update requires a git checkout (or a newer companion with /api/update).');
					}
					const result = await this.runLocalRepoFallbackUpdate(repoDir);
					this.lastUpdateMessage =
						result.fromCommit && result.toCommit && result.fromCommit !== result.toCommit
							? `Updated Pulse Headless (${result.fromCommit} → ${result.toCommit})`
							: 'Pulse Headless rebuilt & restarted';
				}

				// Wait briefly for :4050 to come back online after restart
				const deadline = Date.now() + 25_000;
				while (Date.now() < deadline) {
					await new Promise((r) => setTimeout(r, 1500));
					if (await this.probeRemoteStatus()) break;
				}
			} catch (err) {
				this.lastUpdateError = err instanceof Error ? err.message : 'Pulse Headless update failed';
				this.pushLog(`Update failed: ${this.lastUpdateError}`);
			} finally {
				this.updating = false;
			}
		})();

		return { ok: true, updating: true, message: this.lastUpdateMessage };
	}

	public async getStatus(): Promise<PulseHeadlessStatus> {
		const remote = await this.probeRemoteStatus();
		if (remote) {
			return {
				enabled: this.mode !== 'disabled',
				mode: this.child ? 'managed' : 'external',
				state: 'running',
				port: this.config.pulseHeadlessPort,
				url: this.getBaseUrl(),
				installDir: this.installDir,
				enrolled: Boolean(remote.enrolled),
				connectedToRelay: Boolean(remote.agentStatus?.connected),
				deviceName: remote.config?.name,
				siteName: remote.config?.siteName,
				lastError: this.lastError,
				logs: this.logs.slice(-40),
			};
		}

		return {
			enabled: this.mode !== 'disabled',
			mode: this.mode,
			state: this.state === 'running' ? 'stopped' : this.state,
			port: this.config.pulseHeadlessPort,
			url: this.getBaseUrl(),
			installDir: this.installDir,
			enrolled: false,
			connectedToRelay: false,
			lastError: this.lastError,
			logs: this.logs.slice(-40),
		};
	}

	/**
	 * Forwards account credentials + selected Site to the companion Pulse Headless (:4050)
	 * so 1-click dual enrollment connects both Panel (Servers tab) and Headless (Devices tab).
	 */
	public async enrollCompanion(params: {
		username: string;
		password: string;
		apiBaseUrl: string;
		relayWsUrl: string;
		siteId: string;
		siteName?: string;
		name?: string;
	}): Promise<{ ok: boolean; error?: string }> {
		const baseUrl = this.getBaseUrl();
		try {
			const loginRes = await fetch(`${baseUrl}/api/setup/login`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					username: params.username,
					password: params.password,
					apiBaseUrl: params.apiBaseUrl,
					relayWsUrl: params.relayWsUrl,
				}),
				signal: AbortSignal.timeout(10_000),
			});
			if (!loginRes.ok) {
				const errBody = (await loginRes.json().catch(() => ({}))) as { error?: string };
				return { ok: false, error: errBody.error || `Headless login failed (${loginRes.status})` };
			}

			const enrollRes = await fetch(`${baseUrl}/api/setup/enroll`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					siteId: params.siteId,
					siteName: params.siteName,
					name: params.name,
					deviceType: 'server',
				}),
				signal: AbortSignal.timeout(10_000),
			});
			if (!enrollRes.ok) {
				const errBody = (await enrollRes.json().catch(() => ({}))) as { error?: string };
				return { ok: false, error: errBody.error || `Headless enroll failed (${enrollRes.status})` };
			}
			return { ok: true };
		} catch (err) {
			return { ok: false, error: err instanceof Error ? err.message : 'Companion unreachable on :4050' };
		}
	}
}
