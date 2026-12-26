/** @format */

import { spawnSync } from 'node:child_process';

const target = process.argv[2] || process.env.PANEL_DEPLOY_TARGET;
const remoteDir = process.env.PANEL_REMOTE_DIR || '/opt/xernerx-panel';
const serviceName = process.env.PANEL_SYSTEMD_SERVICE || 'xernerx-panel';
const webOnly = process.argv.includes('--web-only');

if (!target) {
	console.error('Usage: pnpm deploy:local <user@host> [--web-only]');
	console.error('   or: PANEL_DEPLOY_TARGET=root@192.168.1.x pnpm deploy:local');
	process.exit(1);
}

function run(cmd, args, opts = {}) {
	const res = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
	if ((res.status ?? 1) !== 0) {
		process.exit(res.status ?? 1);
	}
}

console.log(webOnly ? '[deploy:local] Building @xernerx/panel-web...' : '[deploy:local] Building shared, daemon & web...');
if (webOnly) {
	run('pnpm', ['--filter', '@xernerx/panel-web', 'build']);
} else {
	run('pnpm', ['build']);
}

const pathsToSync = webOnly ? ['apps/web/dist'] : ['packages/shared/dist', 'apps/daemon/dist', 'apps/web/dist'];

console.log(`[deploy:local] Streaming ${pathsToSync.join(', ')} -> ${target}:${remoteDir} ...`);
const tarRes = spawnSync('tar', ['-czf', '-', ...pathsToSync], {
	stdio: ['ignore', 'pipe', 'inherit'],
	maxBuffer: 1024 * 1024 * 64,
});
if ((tarRes.status ?? 1) !== 0) {
	process.exit(tarRes.status ?? 1);
}

const remoteCmd = webOnly
	? `mkdir -p "${remoteDir}" && tar -xzf - -C "${remoteDir}"`
	: `mkdir -p "${remoteDir}" && tar -xzf - -C "${remoteDir}" && (systemctl restart "${serviceName}" 2>/dev/null || sudo systemctl restart "${serviceName}")`;

const sshRes = spawnSync('ssh', [target, remoteCmd], {
	input: tarRes.stdout,
	stdio: ['pipe', 'inherit', 'inherit'],
});
if ((sshRes.status ?? 1) !== 0) {
	process.exit(sshRes.status ?? 1);
}

console.log(`[deploy:local] Deployed to ${target} (${webOnly ? 'web assets updated immediately' : `${serviceName} restarted`}) — zero git commits!`);
