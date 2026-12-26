/** @format */

import fs from 'node:fs';
import path from 'node:path';
import type { DetectedRuntimeInfo, PackageManager, RuntimeEngine } from '@xernerx/panel-shared';

export interface RuntimeOverrideInput {
	runtimeEngine?: RuntimeEngine;
	runtimeVersion?: string;
	packageManager?: PackageManager;
	installCommand?: string;
	buildCommand?: string;
	startCommand?: string;
	composeFile?: string;
	dockerfilePath?: string;
}

type ConcreteEngine = Exclude<RuntimeEngine, 'auto'>;
type ConcretePackageManager = Exclude<PackageManager, 'auto'>;

interface PackageJsonShape {
	main?: string;
	packageManager?: string;
	engines?: { node?: string; bun?: string };
	scripts?: Record<string, string>;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
}

function readTextSafe(filePath: string): string | null {
	try {
		return fs.readFileSync(filePath, 'utf8');
	} catch {
		return null;
	}
}

function parseNodeMajor(raw?: string): string | undefined {
	if (!raw) return undefined;
	const match = raw.match(/(\d{2})/);
	if (!match) return undefined;
	const major = Number.parseInt(match[1]!, 10);
	if (Number.isNaN(major) || major < 16 || major > 30) return undefined;
	return String(major);
}

function parsePythonVersion(raw?: string): string | undefined {
	if (!raw) return undefined;
	const match = raw.match(/(3\.\d{1,2})/);
	return match?.[1];
}

function parsePackageManagerField(raw?: string): { pm: 'pnpm' | 'npm' | 'yarn' | 'bun'; version?: string } | null {
	if (!raw) return null;
	const cleaned = raw.trim().toLowerCase();
	const match = cleaned.match(/^(pnpm|npm|yarn|bun)(?:@([^\s+]+))?/);
	if (!match) return null;
	return {
		pm: match[1] as 'pnpm' | 'npm' | 'yarn' | 'bun',
		version: match[2],
	};
}

function defaultInstallCommand(
	engine: ConcreteEngine | 'unknown',
	pm: ConcretePackageManager | undefined,
	ctx: { hasPkgJson: boolean; hasPnpmLock: boolean; hasYarnLock: boolean; hasNpmLock: boolean; hasBunLock: boolean; hasReqs: boolean; hasPyproject: boolean }
): string | undefined {
	if (engine === 'node' || engine === 'bun') {
		if (!ctx.hasPkgJson) return undefined;
		if (pm === 'pnpm') return ctx.hasPnpmLock ? 'pnpm install --frozen-lockfile' : 'pnpm install';
		if (pm === 'yarn') return ctx.hasYarnLock ? 'yarn install --frozen-lockfile' : 'yarn install';
		if (pm === 'bun') return ctx.hasBunLock ? 'bun install --frozen-lockfile' : 'bun install';
		return ctx.hasNpmLock ? 'npm ci' : 'npm install';
	}
	if (engine === 'python') {
		if (pm === 'uv') {
			if (ctx.hasPyproject) return 'uv sync --no-dev';
			if (ctx.hasReqs) return 'uv pip install --system --no-cache -r requirements.txt';
			return undefined;
		}
		if (pm === 'poetry') {
			if (ctx.hasPyproject) return 'poetry config virtualenvs.create false && poetry install --no-interaction --no-ansi --only main';
			return undefined;
		}
		if (ctx.hasReqs) return 'pip install --no-cache-dir -r requirements.txt';
		if (ctx.hasPyproject) return 'pip install --no-cache-dir .';
	}
	return undefined;
}

function defaultBuildCommand(engine: ConcreteEngine | 'unknown', pm: ConcretePackageManager | undefined, pkg: PackageJsonShape | null): string | undefined {
	if ((engine === 'node' || engine === 'bun') && pkg?.scripts?.build) {
		if (pm === 'pnpm') return 'pnpm run build';
		if (pm === 'yarn') return 'yarn build';
		if (pm === 'bun') return 'bun run build';
		return 'npm run build';
	}
	return undefined;
}

function defaultStartCommand(
	engine: ConcreteEngine | 'unknown',
	pm: ConcretePackageManager | undefined,
	ctx: {
		pkg: PackageJsonShape | null;
		jsEntry?: string;
		pyEntry?: string;
		shEntry?: string;
		hasManagePy: boolean;
		hasPyproject: boolean;
	}
): string | undefined {
	if (engine === 'node' || engine === 'bun') {
		if (ctx.pkg?.scripts?.start) {
			if (pm === 'pnpm') return 'pnpm start';
			if (pm === 'yarn') return 'yarn start';
			if (pm === 'bun') return 'bun start';
			return 'npm start';
		}
		const target = ctx.pkg?.main?.trim() || ctx.jsEntry;
		if (target) {
			if (engine === 'bun' || pm === 'bun') return `bun run ${target}`;
			return /\.ts$/i.test(target) ? `node --experimental-strip-types ${target}` : `node ${target}`;
		}
		return undefined;
	}
	if (engine === 'deno') {
		const target = ctx.jsEntry || 'main.ts';
		return `deno run --allow-all ${target}`;
	}
	if (engine === 'python') {
		if (ctx.hasManagePy) return 'python -u manage.py runserver 0.0.0.0:8000';
		const target = ctx.pyEntry || 'main.py';
		if (pm === 'uv' && ctx.hasPyproject) return `uv run python -u ${target}`;
		return `python -u ${target}`;
	}
	if (engine === 'shell') {
		return `sh ${ctx.shEntry || 'start.sh'}`;
	}
	return undefined;
}

/**
 * Inspects a service workspace directory (Git checkout or Workspace Folder) and detects
 * engine, version, package manager, and install/build/start scripts — taking any configured
 * service overrides into account when computing effective defaults.
 */
export function detectServiceRuntime(workDir: string, overrides?: RuntimeOverrideInput): DetectedRuntimeInfo {
	let files: string[] = [];
	try {
		files = fs
			.readdirSync(workDir, { withFileTypes: true })
			.filter((d) => d.isFile())
			.map((d) => d.name);
	} catch {
		files = [];
	}

	const has = (name: string) => files.includes(name);
	const findFirst = (candidates: string[]) => candidates.find((c) => has(c));

	const composeCandidates = overrides?.composeFile ? [overrides.composeFile] : ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
	const dockerfileCandidates = overrides?.dockerfilePath ? [overrides.dockerfilePath] : ['Dockerfile', 'dockerfile'];
	const hasCompose = composeCandidates.some((f) => fs.existsSync(path.join(workDir, f)));
	const hasDockerfile = dockerfileCandidates.some((f) => fs.existsSync(path.join(workDir, f)));

	const hasPkgJson = has('package.json');
	let pkg: PackageJsonShape | null = null;
	if (hasPkgJson) {
		try {
			pkg = JSON.parse(fs.readFileSync(path.join(workDir, 'package.json'), 'utf8')) as PackageJsonShape;
		} catch {
			pkg = null;
		}
	}

	const hasPnpmLock = has('pnpm-lock.yaml');
	const hasYarnLock = has('yarn.lock');
	const hasNpmLock = has('package-lock.json');
	const hasBunLock = has('bun.lock') || has('bun.lockb');
	const hasDenoConfig = has('deno.json') || has('deno.jsonc');

	const hasReqs = has('requirements.txt');
	const hasPyproject = has('pyproject.toml');
	const hasUvLock = has('uv.lock');
	const hasPoetryLock = has('poetry.lock');
	const hasManagePy = has('manage.py');
	const pyprojectRaw = hasPyproject ? readTextSafe(path.join(workDir, 'pyproject.toml')) : null;

	const jsEntry =
		findFirst(['main.js', 'index.js', 'server.js', 'app.js', 'main.mjs', 'index.mjs', 'main.cjs', 'index.cjs', 'main.ts', 'index.ts', 'server.ts']) ||
		(fs.existsSync(path.join(workDir, 'src', 'index.js')) ? 'src/index.js' : undefined) ||
		(fs.existsSync(path.join(workDir, 'src', 'main.js')) ? 'src/main.js' : undefined) ||
		(fs.existsSync(path.join(workDir, 'src', 'index.ts')) ? 'src/index.ts' : undefined) ||
		(files.filter((f) => /\.(m?c?js|ts)$/i.test(f)).length === 1 ? files.find((f) => /\.(m?c?js|ts)$/i.test(f)) : undefined);

	const pyEntry =
		findFirst(['main.py', 'app.py', 'server.py', 'bot.py', 'run.py', 'index.py', 'manage.py']) ||
		(files.filter((f) => /\.py$/i.test(f)).length === 1 ? files.find((f) => /\.py$/i.test(f)) : undefined);

	const shEntry = findFirst(['start.sh', 'run.sh', 'main.sh']);

	const pkgPmField = parsePackageManagerField(pkg?.packageManager);

	// 1. Detect engine
	let engine: DetectedRuntimeInfo['engine'] = 'unknown';
	let engineSource: string | undefined;
	let engineVersion: string | undefined;
	let entryFile: string | undefined;

	if (hasBunLock || pkgPmField?.pm === 'bun' || pkg?.engines?.bun) {
		engine = 'bun';
		engineSource = hasBunLock ? 'bun.lock' : 'package.json';
		engineVersion = '1';
		entryFile = pkg?.main || jsEntry;
	} else if (hasDenoConfig) {
		engine = 'deno';
		engineSource = has('deno.json') ? 'deno.json' : 'deno.jsonc';
		engineVersion = '2';
		entryFile = jsEntry;
	} else if (hasPkgJson || jsEntry) {
		engine = 'node';
		engineSource = hasPkgJson ? 'package.json' : jsEntry;
		const nvmrc = readTextSafe(path.join(workDir, '.nvmrc')) || readTextSafe(path.join(workDir, '.node-version'));
		engineVersion = parseNodeMajor(nvmrc ?? undefined) || parseNodeMajor(pkg?.engines?.node) || '22';
		entryFile = pkg?.main || jsEntry;
	} else if (hasPyproject || hasReqs || hasUvLock || hasPoetryLock || pyEntry) {
		engine = 'python';
		engineSource = hasPyproject ? 'pyproject.toml' : hasReqs ? 'requirements.txt' : pyEntry;
		const pyVerFile = readTextSafe(path.join(workDir, '.python-version'));
		const reqPyMatch = pyprojectRaw?.match(/requires-python\s*=\s*["']([^"']+)["']/);
		engineVersion = parsePythonVersion(pyVerFile ?? undefined) || parsePythonVersion(reqPyMatch?.[1]) || '3.12';
		entryFile = pyEntry;
	} else if (has('index.html')) {
		engine = 'static';
		engineSource = 'index.html';
		entryFile = 'index.html';
	} else if (shEntry) {
		engine = 'shell';
		engineSource = shEntry;
		entryFile = shEntry;
	}

	// Effective engine (respecting explicit user override when computing PM & command defaults)
	const effectiveEngine: DetectedRuntimeInfo['engine'] =
		overrides?.runtimeEngine && overrides.runtimeEngine !== 'auto' ? overrides.runtimeEngine : engine;

	// 2. Detect package manager
	let packageManager: DetectedRuntimeInfo['packageManager'];
	let packageManagerSource: string | undefined;

	if (effectiveEngine === 'node' || effectiveEngine === 'bun') {
		if (pkgPmField) {
			packageManager = pkgPmField.pm;
			packageManagerSource = `package.json (${pkg?.packageManager})`;
		} else if (hasBunLock || effectiveEngine === 'bun') {
			packageManager = 'bun';
			packageManagerSource = hasBunLock ? 'bun.lock' : 'Bun runtime';
		} else if (hasPnpmLock) {
			packageManager = 'pnpm';
			packageManagerSource = 'pnpm-lock.yaml';
		} else if (hasYarnLock) {
			packageManager = 'yarn';
			packageManagerSource = 'yarn.lock';
		} else if (hasNpmLock) {
			packageManager = 'npm';
			packageManagerSource = 'package-lock.json';
		} else if (hasPkgJson) {
			packageManager = 'npm';
			packageManagerSource = 'package.json (default)';
		}
	} else if (effectiveEngine === 'python') {
		if (hasUvLock) {
			packageManager = 'uv';
			packageManagerSource = 'uv.lock';
		} else if (hasPoetryLock || (pyprojectRaw && /\[tool\.poetry\]/.test(pyprojectRaw))) {
			packageManager = 'poetry';
			packageManagerSource = hasPoetryLock ? 'poetry.lock' : 'pyproject.toml';
		} else if (hasReqs || hasPyproject) {
			packageManager = 'pip';
			packageManagerSource = hasReqs ? 'requirements.txt' : 'pyproject.toml';
		}
	}

	const effectivePm: ConcretePackageManager | undefined =
		overrides?.packageManager && overrides.packageManager !== 'auto' ? overrides.packageManager : packageManager;

	const installCommand = defaultInstallCommand(effectiveEngine, effectivePm, {
		hasPkgJson,
		hasPnpmLock,
		hasYarnLock,
		hasNpmLock,
		hasBunLock,
		hasReqs,
		hasPyproject,
	});
	const buildCommand = defaultBuildCommand(effectiveEngine, effectivePm, pkg);
	const startCommand = defaultStartCommand(effectiveEngine, effectivePm, {
		pkg,
		jsEntry,
		pyEntry,
		shEntry,
		hasManagePy,
		hasPyproject,
	});

	return {
		hasDockerfile,
		hasCompose,
		engine,
		engineSource,
		engineVersion,
		packageManager,
		packageManagerSource,
		installCommand,
		buildCommand,
		startCommand,
		entryFile,
	};
}

/**
 * Generates an automatic Dockerfile using detected workspace metadata plus any explicit
 * engine, version, package manager, or install/build/start script overrides.
 */
export function synthesizeRuntimeDockerfile(
	workDir: string,
	metaDir: string,
	overrides?: RuntimeOverrideInput
): { filePath: string; summary: string } | null {
	const detected = detectServiceRuntime(workDir, overrides);
	const engine = overrides?.runtimeEngine && overrides.runtimeEngine !== 'auto' ? overrides.runtimeEngine : detected.engine;
	if (engine === 'unknown') return null;

	const version = overrides?.runtimeVersion?.trim() || detected.engineVersion;
	const pm = overrides?.packageManager && overrides.packageManager !== 'auto' ? overrides.packageManager : detected.packageManager;
	const installCmd = overrides?.installCommand?.trim() || detected.installCommand;
	const buildCmd = overrides?.buildCommand?.trim() || detected.buildCommand;
	const startCmd = overrides?.startCommand?.trim() || detected.startCommand;

	const writeAuto = (content: string, summary: string) => {
		fs.mkdirSync(metaDir, { recursive: true });
		const filePath = path.join(metaDir, '.panel.auto.Dockerfile');
		fs.writeFileSync(filePath, content, 'utf8');
		return { filePath, summary };
	};

	if (engine === 'node') {
		const nodeVer = version || '22';
		const lines = [`FROM node:${nodeVer}-alpine`, 'WORKDIR /app'];
		if (pm === 'pnpm' || pm === 'yarn') {
			lines.push('RUN corepack enable');
		} else if (pm === 'bun') {
			lines.push('RUN npm install -g bun');
		}
		lines.push('COPY . .');
		if (installCmd) {
			if (installCmd.includes('--frozen-lockfile') && !overrides?.installCommand?.trim()) {
				const fallback = installCmd.replace(/\s+--frozen-lockfile/, '');
				lines.push(`RUN ${installCmd} || ${fallback}`);
			} else if (installCmd === 'npm ci' && !overrides?.installCommand?.trim()) {
				lines.push('RUN npm ci || npm install');
			} else {
				lines.push(`RUN ${installCmd}`);
			}
		}
		if (buildCmd) {
			lines.push(`RUN ${buildCmd}`);
		}
		const finalStart = startCmd || 'npm start';
		lines.push(`CMD ["sh", "-c", ${JSON.stringify(`exec ${finalStart}`)}]`);
		const detail = pm || detected.entryFile;
		return writeAuto(`${lines.join('\n')}\n`, `Node.js ${nodeVer}${detail ? ` (${detail})` : ''} via node:${nodeVer}-alpine`);
	}

	if (engine === 'bun') {
		const bunVer = version || '1';
		const lines = [`FROM oven/bun:${bunVer}-alpine`, 'WORKDIR /app', 'COPY . .'];
		if (installCmd) {
			lines.push(`RUN ${installCmd}`);
		}
		if (buildCmd) {
			lines.push(`RUN ${buildCmd}`);
		}
		const finalStart = startCmd || 'bun start';
		lines.push(`CMD ["sh", "-c", ${JSON.stringify(`exec ${finalStart}`)}]`);
		return writeAuto(`${lines.join('\n')}\n`, `Bun ${bunVer} via oven/bun:${bunVer}-alpine`);
	}

	if (engine === 'deno') {
		const denoTag = overrides?.runtimeVersion?.trim() ? `alpine-${overrides.runtimeVersion.trim()}` : 'alpine';
		const lines = [`FROM denoland/deno:${denoTag}`, 'WORKDIR /app', 'COPY . .'];
		if (installCmd) lines.push(`RUN ${installCmd}`);
		if (buildCmd) lines.push(`RUN ${buildCmd}`);
		const finalStart = startCmd || 'deno run --allow-all main.ts';
		lines.push(`CMD ["sh", "-c", ${JSON.stringify(`exec ${finalStart}`)}]`);
		return writeAuto(`${lines.join('\n')}\n`, `Deno via denoland/deno:${denoTag}`);
	}

	if (engine === 'python') {
		const pyVer = version || '3.12';
		const lines = [`FROM python:${pyVer}-slim`, 'ENV PYTHONUNBUFFERED=1', 'WORKDIR /app'];
		if (pm === 'uv') {
			lines.push('RUN pip install --no-cache-dir uv');
		} else if (pm === 'poetry') {
			lines.push('RUN pip install --no-cache-dir poetry');
		}
		lines.push('COPY . .');
		if (installCmd) {
			lines.push(`RUN ${installCmd}`);
		}
		if (buildCmd) {
			lines.push(`RUN ${buildCmd}`);
		}
		const finalStart = startCmd || 'python -u main.py';
		lines.push(`CMD ["sh", "-c", ${JSON.stringify(`exec ${finalStart}`)}]`);
		return writeAuto(`${lines.join('\n')}\n`, `Python ${pyVer}${pm ? ` (${pm})` : ''} via python:${pyVer}-slim`);
	}

	if (engine === 'static') {
		const lines = ['FROM nginx:alpine', 'COPY . /usr/share/nginx/html', 'EXPOSE 80'];
		return writeAuto(`${lines.join('\n')}\n`, 'Static site (index.html) via nginx:alpine');
	}

	if (engine === 'shell') {
		const finalStart = startCmd || 'sh start.sh';
		const lines = ['FROM alpine:3.21', 'WORKDIR /app', 'COPY . .', `CMD ["sh", "-c", ${JSON.stringify(`exec ${finalStart}`)}]`];
		return writeAuto(`${lines.join('\n')}\n`, `Shell script via alpine:3.21`);
	}

	return null;
}
