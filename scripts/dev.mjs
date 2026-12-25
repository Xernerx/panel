import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';
const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';

function runSyncLike(cmd, args) {
	return new Promise((resolve, reject) => {
		const p = spawn(cmd, args, { cwd: repoRoot, stdio: 'inherit', shell: isWin });
		p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exited with ${code}`))));
		p.on('error', reject);
	});
}

async function main() {
	if (!fs.existsSync(path.join(repoRoot, 'packages/shared/dist/index.js'))) {
		console.log('[panel] Building @xernerx/panel-shared first...');
		await runSyncLike(pnpmCmd, ['build:shared']);
	}

	const procs = [
		{ name: 'daemon', args: ['--filter', '@xernerx/panel-daemon', 'dev'] },
		{ name: 'web', args: ['--filter', '@xernerx/panel-web', 'dev'] },
	];

	console.log('[panel] Starting Panel Daemon (:4060), Web UI (:4061), and Pulse Headless companion (:4050)...');
	const children = procs.map((svc) =>
		spawn(pnpmCmd, svc.args, {
			cwd: repoRoot,
			stdio: 'inherit',
			shell: isWin,
		})
	);

	const shutdown = () => {
		for (const c of children) {
			try {
				c.kill();
			} catch {}
		}
		process.exit(0);
	};
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
}

main().catch((err) => {
	console.error('[panel] Dev launcher failed:', err);
	process.exit(1);
});
