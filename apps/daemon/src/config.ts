import os from 'node:os';
import path from 'node:path';

export interface PanelDaemonConfig {
	host: string;
	port: number;
	dataDir: string;
	dockerHost?: string;
	dockerSocketPath?: string;
	mountRoots: Array<{ id: string; label: string; absPath: string }>;
	adminPasswordSeed?: string;
	encryptionKeyHex?: string;
	webDistDir?: string;
	autoPulseHeadless: boolean;
	pulseHeadlessPort: number;
	pulseHeadlessUrl?: string;
	pulseHeadlessDir?: string;
	pulseRepoUrl: string;
	pulseRepoBranch: string;
	defaultPulseApiUrl: string;
	defaultPulseRelayUrl: string;
	panelPublicUrl?: string;
	logger: boolean;
}

export function resolveDefaultDataDir(): string {
	if (process.env.PANEL_DATA_DIR) {
		return path.resolve(process.env.PANEL_DATA_DIR);
	}
	if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() === 0) {
		return '/var/lib/xernerx-panel';
	}
	const configHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
	return path.join(configHome, 'xernerx-panel');
}

function parseMountRoots(raw?: string): Array<{ id: string; label: string; absPath: string }> {
	if (!raw?.trim()) return [];
	return raw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
		.map((entry, idx) => {
			const [maybeLabel, maybePath] = entry.includes('=') ? entry.split('=', 2) : [undefined, entry];
			const absPath = path.resolve(maybePath || entry);
			const label = (maybeLabel || path.basename(absPath) || `Mount ${idx + 1}`).trim();
			return {
				id: `mount:${idx}:${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
				label,
				absPath,
			};
		});
}

export function loadDaemonConfig(overrides?: Partial<PanelDaemonConfig>): PanelDaemonConfig {
	const dataDir = overrides?.dataDir ? path.resolve(overrides.dataDir) : resolveDefaultDataDir();
	return {
		host: process.env.PANEL_HOST || '0.0.0.0',
		port: Number(process.env.PANEL_PORT || 4060),
		dataDir,
		dockerHost: process.env.DOCKER_HOST || undefined,
		dockerSocketPath: process.env.PANEL_DOCKER_SOCKET || undefined,
		mountRoots: parseMountRoots(process.env.PANEL_MOUNT_ROOTS),
		adminPasswordSeed: process.env.PANEL_ADMIN_PASSWORD || undefined,
		encryptionKeyHex: process.env.PANEL_ENCRYPTION_KEY || undefined,
		webDistDir: process.env.PANEL_WEB_DIST_DIR ? path.resolve(process.env.PANEL_WEB_DIST_DIR) : undefined,
		autoPulseHeadless: process.env.PANEL_AUTO_PULSE_HEADLESS !== 'false',
		pulseHeadlessPort: Number(process.env.PANEL_PULSE_HEADLESS_PORT || 4050),
		pulseHeadlessUrl: process.env.PANEL_PULSE_HEADLESS_URL || undefined,
		pulseHeadlessDir: process.env.PANEL_PULSE_HEADLESS_DIR ? path.resolve(process.env.PANEL_PULSE_HEADLESS_DIR) : undefined,
		pulseRepoUrl: process.env.PANEL_PULSE_REPO_URL || 'https://github.com/Xernerx/pulse.git',
		pulseRepoBranch: process.env.PANEL_PULSE_REPO_BRANCH || 'main',
		defaultPulseApiUrl: (process.env.PULSE_API_URL || process.env.PANEL_PULSE_API_URL || 'https://pulse.xernerx.com').replace(/\/+$/, ''),
		defaultPulseRelayUrl: (process.env.PULSE_RELAY_URL || process.env.PANEL_PULSE_RELAY_URL || 'wss://relay.pulse.xernerx.com').trim(),
		panelPublicUrl: process.env.PANEL_PUBLIC_URL || undefined,
		logger: process.env.PANEL_LOG_LEVEL !== 'silent',
		...overrides,
	};
}
