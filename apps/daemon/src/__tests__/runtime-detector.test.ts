import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectServiceRuntime, synthesizeRuntimeDockerfile } from '../git/runtime-detector.js';

const tempDirs: string[] = [];

function makeTempDir(files: Record<string, string>): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xernerx-rt-'));
	tempDirs.push(dir);
	for (const [rel, content] of Object.entries(files)) {
		const full = path.join(dir, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, content, 'utf8');
	}
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe('runtime-detector', () => {
	it('detects Node.js engine, version, packageManager, and scripts from package.json', () => {
		const workDir = makeTempDir({
			'package.json': JSON.stringify({
				name: 'demo-app',
				packageManager: 'pnpm@10.12.1',
				engines: { node: '>=24' },
				scripts: { build: 'tsc', start: 'node dist/index.js' },
				main: 'dist/index.js',
			}),
			'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
		});

		const detected = detectServiceRuntime(workDir);
		expect(detected.engine).toBe('node');
		expect(detected.engineVersion).toBe('24');
		expect(detected.packageManager).toBe('pnpm');
		expect(detected.installCommand).toBe('pnpm install --frozen-lockfile');
		expect(detected.buildCommand).toBe('pnpm run build');
		expect(detected.startCommand).toBe('pnpm start');

		const metaDir = makeTempDir({});
		const synth = synthesizeRuntimeDockerfile(workDir, metaDir);
		expect(synth).not.toBeNull();
		const df = fs.readFileSync(synth!.filePath, 'utf8');
		expect(df).toContain('FROM node:24-alpine');
		expect(df).toContain('RUN corepack enable');
		expect(df).toContain('RUN pnpm install --frozen-lockfile || pnpm install');
		expect(df).toContain('RUN pnpm run build');
		expect(df).toContain('exec pnpm start');
	});

	it('falls back to package.json main field when scripts.start is absent', () => {
		const workDir = makeTempDir({
			'package.json': JSON.stringify({
				name: 'main-only',
				main: 'src/server.js',
			}),
		});

		const detected = detectServiceRuntime(workDir);
		expect(detected.engine).toBe('node');
		expect(detected.packageManager).toBe('npm');
		expect(detected.installCommand).toBe('npm install');
		expect(detected.buildCommand).toBeUndefined();
		expect(detected.startCommand).toBe('node src/server.js');
	});

	it('detects standalone JS script without package.json', () => {
		const workDir = makeTempDir({
			'main.js': "console.log('hello');\n",
		});

		const detected = detectServiceRuntime(workDir);
		expect(detected.engine).toBe('node');
		expect(detected.installCommand).toBeUndefined();
		expect(detected.startCommand).toBe('node main.js');
	});

	it('detects Python project with uv and requirements.txt', () => {
		const workDir = makeTempDir({
			'pyproject.toml': '[project]\nname = "py-app"\nrequires-python = ">=3.11"\n',
			'uv.lock': '# uv lock\n',
			'app.py': 'print("hi")\n',
		});

		const detected = detectServiceRuntime(workDir);
		expect(detected.engine).toBe('python');
		expect(detected.engineVersion).toBe('3.11');
		expect(detected.packageManager).toBe('uv');
		expect(detected.installCommand).toBe('uv sync --no-dev');
		expect(detected.startCommand).toBe('uv run python -u app.py');

		const metaDir = makeTempDir({});
		const synth = synthesizeRuntimeDockerfile(workDir, metaDir);
		const df = fs.readFileSync(synth!.filePath, 'utf8');
		expect(df).toContain('FROM python:3.11-slim');
		expect(df).toContain('ENV PYTHONUNBUFFERED=1');
		expect(df).toContain('RUN pip install --no-cache-dir uv');
		expect(df).toContain('RUN uv sync --no-dev');
	});

	it('respects explicit engine, version, package manager, and script overrides', () => {
		const workDir = makeTempDir({
			'package.json': JSON.stringify({ name: 'override-test', main: 'index.js' }),
		});
		const metaDir = makeTempDir({});
		const synth = synthesizeRuntimeDockerfile(workDir, metaDir, {
			runtimeEngine: 'bun',
			runtimeVersion: '1',
			packageManager: 'bun',
			installCommand: 'bun install --production',
			buildCommand: 'bun run compile',
			startCommand: 'bun run dist/app.js',
		});

		expect(synth).not.toBeNull();
		const df = fs.readFileSync(synth!.filePath, 'utf8');
		expect(df).toContain('FROM oven/bun:1-alpine');
		expect(df).toContain('RUN bun install --production');
		expect(df).toContain('RUN bun run compile');
		expect(df).toContain('exec bun run dist/app.js');
	});
});
