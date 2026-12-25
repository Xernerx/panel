import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { PanelVault } from '../store/vault.js';

const execFileAsync = promisify(execFile);

export interface PanelUpdateStatus {
	currentVersion: string;
	currentCommit?: string;
	latestCommit?: string;
	latestCommitMessage?: string;
	latestCommitDate?: string;
	behindCount: number;
	updateAvailable: boolean;
	updating: boolean;
	branch: string;
	repoUrl: string;
	repoDir: string | null;
	hasGitRepo: boolean;
	canSelfUpdate: boolean;
	lastLog?: string;
	checkedAt?: string;
	error?: string;
}

export interface TriggerUpdateResult {
	ok: boolean;
	updated: boolean;
	updating?: boolean;
	message: string;
	fromCommit?: string;
	toCommit?: string;
}

export function resolvePanelRepoDir(): string | null {
	if (process.env.PANEL_REPO_DIR && fs.existsSync(path.join(process.env.PANEL_REPO_DIR, 'pnpm-workspace.yaml'))) {
		return path.resolve(process.env.PANEL_REPO_DIR);
	}

	const startDirs = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))];
	for (const start of startDirs) {
		let dir = path.resolve(start);
		for (let i = 0; i < 8; i += 1) {
			if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')) && fs.existsSync(path.join(dir, 'apps', 'daemon'))) {
				return dir;
			}
			const parent = path.dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	}
	return null;
}

function readPackageVersion(repoDir: string | null): string {
	if (repoDir) {
		try {
			const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8')) as { version?: string };
			if (pkg.version) return pkg.version;
		} catch {
			// ignore
		}
	}
	return '0.1.0';
}

export class PanelUpdaterService {
	private readonly vault: PanelVault;
	private readonly repoDir: string | null;
	private readonly branch: string;
	private readonly repoUrl: string;
	private readonly serviceName: string;
	private updateInProgress = false;
	private cachedStatus: PanelUpdateStatus | null = null;

	constructor(vault: PanelVault) {
		this.vault = vault;
		this.repoDir = resolvePanelRepoDir();
		this.branch = process.env.PANEL_UPDATE_BRANCH || 'main';
		this.repoUrl = process.env.PANEL_REPO_URL || 'https://github.com/Xernerx/panel.git';
		this.serviceName = process.env.PANEL_SYSTEMD_SERVICE || 'xernerx-panel';
	}

	private getLogPath(): string {
		return path.join(this.vault.dataDir, 'logs', 'panel-update.log');
	}

	private readLogTail(maxChars = 4000): string | undefined {
		const logPath = this.getLogPath();
		if (!fs.existsSync(logPath)) return undefined;
		try {
			const content = fs.readFileSync(logPath, 'utf8');
			return content.length > maxChars ? content.slice(-maxChars) : content;
		} catch {
			return undefined;
		}
	}

	public getCurrentVersion(): string {
		return readPackageVersion(this.repoDir);
	}

	public async getStatus(options?: { fetchRemote?: boolean }): Promise<PanelUpdateStatus> {
		const currentVersion = this.getCurrentVersion();
		const hasGitRepo = Boolean(this.repoDir && fs.existsSync(path.join(this.repoDir, '.git')));

		if (!options?.fetchRemote && this.cachedStatus) {
			return {
				...this.cachedStatus,
				currentVersion,
				updating: this.updateInProgress,
				lastLog: this.readLogTail(),
			};
		}

		const status: PanelUpdateStatus = {
			currentVersion,
			behindCount: 0,
			updateAvailable: false,
			updating: this.updateInProgress,
			branch: this.branch,
			repoUrl: this.repoUrl,
			repoDir: this.repoDir,
			hasGitRepo,
			canSelfUpdate: Boolean(this.repoDir),
			lastLog: this.readLogTail(),
			checkedAt: new Date().toISOString(),
		};

		if (!this.repoDir) {
			status.error = 'Panel installation directory not found (set PANEL_REPO_DIR).';
			this.cachedStatus = status;
			return status;
		}

		if (!hasGitRepo) {
			// Still allow checking remote HEAD via `git ls-remote` so users installed via tarball can see updates & self-update
			if (options?.fetchRemote) {
				try {
					const { stdout } = await execFileAsync('git', ['ls-remote', this.repoUrl, `refs/heads/${this.branch}`], { timeout: 10_000 });
					const sha = stdout.trim().split(/\s+/)[0]?.slice(0, 7);
					if (sha) {
						status.latestCommit = sha;
						status.updateAvailable = true;
					}
				} catch (err) {
					status.error = err instanceof Error ? err.message : 'Unable to reach update repository';
				}
			}
			this.cachedStatus = status;
			return status;
		}

		try {
			try {
				const { stdout: headOut } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: this.repoDir, timeout: 4000 });
				status.currentCommit = headOut.trim();
			} catch {
				// Unborn HEAD (e.g. initialized from tarball before first checkout)
				status.currentCommit = undefined;
			}

			if (options?.fetchRemote) {
				await execFileAsync('git', ['fetch', 'origin', this.branch, '--quiet'], { cwd: this.repoDir, timeout: 15_000 });
			}

			try {
				const { stdout: remoteOut } = await execFileAsync('git', ['rev-parse', '--short', `origin/${this.branch}`], {
					cwd: this.repoDir,
					timeout: 4000,
				});
				status.latestCommit = remoteOut.trim();

				if (status.currentCommit) {
					const { stdout: countOut } = await execFileAsync('git', ['rev-list', '--count', `HEAD..origin/${this.branch}`], {
						cwd: this.repoDir,
						timeout: 4000,
					});
					status.behindCount = Number.parseInt(countOut.trim(), 10) || 0;
					status.updateAvailable = status.behindCount > 0;
				} else {
					status.behindCount = 1;
					status.updateAvailable = true;
				}

				const { stdout: metaOut } = await execFileAsync('git', ['log', '-1', '--pretty=format:%s%n%cI', `origin/${this.branch}`], {
					cwd: this.repoDir,
					timeout: 4000,
				});
				const [msg, date] = metaOut.split('\n');
				if (msg?.trim()) status.latestCommitMessage = msg.trim();
				if (date?.trim()) status.latestCommitDate = date.trim();
			} catch {
				// origin/<branch> hasn't been fetched yet
			}
		} catch (err) {
			status.error = err instanceof Error ? err.message : 'Failed to inspect git repository';
		}

		this.cachedStatus = status;
		return status;
	}

	public async triggerUpdate(options?: { force?: boolean }): Promise<TriggerUpdateResult> {
		if (this.updateInProgress) {
			return {
				ok: true,
				updated: false,
				updating: true,
				message: 'Update is already running in the background...',
			};
		}

		if (!this.repoDir) {
			return {
				ok: false,
				updated: false,
				message: 'Panel installation directory not found. Set PANEL_REPO_DIR to enable self-update.',
			};
		}

		const status = await this.getStatus({ fetchRemote: true });
		if (status.error) {
			return { ok: false, updated: false, message: status.error };
		}

		if (status.hasGitRepo && !status.updateAvailable && !options?.force && !process.env.PANEL_UPDATE_CMD) {
			return {
				ok: true,
				updated: false,
				fromCommit: status.currentCommit,
				toCommit: status.latestCommit,
				message: `Already up to date (${status.currentCommit || status.currentVersion})`,
			};
		}

		this.updateInProgress = true;
		const pid = process.pid;
		const logPath = this.getLogPath();
		fs.mkdirSync(path.dirname(logPath), { recursive: true });
		fs.writeFileSync(
			logPath,
			`[${new Date().toISOString()}] Starting Xernerx Panel update (${status.currentCommit || 'tarball'} -> ${status.latestCommit || this.branch})...\n`,
			'utf8'
		);

		const gitSyncSteps =
			status.hasGitRepo && status.currentCommit
				? [`git fetch origin "${this.branch}"`, `git reset --hard "origin/${this.branch}"`]
				: [
						`git init`,
						`(git remote set-url origin "${this.repoUrl}" 2>/dev/null || git remote add origin "${this.repoUrl}")`,
						`git fetch --depth 1 origin "${this.branch}"`,
						`git checkout -f -B "${this.branch}" FETCH_HEAD`,
						`git reset --hard FETCH_HEAD`,
					];

		const defaultScript = [
			`cd "${this.repoDir}"`,
			...gitSyncSteps,
			`pnpm install`,
			`pnpm build`,
			`(systemctl restart "${this.serviceName}" 2>/dev/null || sudo -n systemctl restart "${this.serviceName}" 2>/dev/null || kill -TERM ${pid})`,
		].join(' && ');

		const script = process.env.PANEL_UPDATE_CMD || defaultScript;
		const outFd = fs.openSync(logPath, 'a');

		try {
			const child =
				process.platform === 'win32'
					? spawn('cmd.exe', ['/c', script], { cwd: this.repoDir, detached: true, stdio: ['ignore', outFd, outFd] })
					: spawn('sh', ['-lc', script], { cwd: this.repoDir, detached: true, stdio: ['ignore', outFd, outFd] });

			child.unref();
			fs.closeSync(outFd);
		} catch (err) {
			fs.closeSync(outFd);
			this.updateInProgress = false;
			return { ok: false, updated: false, message: err instanceof Error ? err.message : 'Failed to spawn updater' };
		}

		// Clear lock after 4 minutes in case build fails before restart
		setTimeout(() => {
			this.updateInProgress = false;
		}, 240_000).unref();

		return {
			ok: true,
			updated: true,
			updating: true,
			fromCommit: status.currentCommit,
			toCommit: status.latestCommit,
			message:
				status.currentCommit && status.latestCommit
					? `Updating Xernerx Panel (${status.currentCommit} → ${status.latestCommit}) and restarting...`
					: `Updating Xernerx Panel from ${this.branch} and restarting...`,
		};
	}
}
