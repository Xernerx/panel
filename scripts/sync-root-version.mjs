/** @format */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const rootPkgPath = path.join(ROOT, 'package.json');
const packagePaths = [path.join(ROOT, 'apps', 'daemon', 'package.json'), path.join(ROOT, 'apps', 'web', 'package.json'), path.join(ROOT, 'packages', 'shared', 'package.json')];

function parseSemver(version) {
	const [major = 0, minor = 0, patch = 0] = String(version || '0.0.0')
		.split('-')[0]
		.split('.')
		.map((part) => Number.parseInt(part, 10) || 0);
	return [major, minor, patch];
}

function compareSemver(a, b) {
	const pa = parseSemver(a);
	const pb = parseSemver(b);
	for (let i = 0; i < 3; i += 1) {
		if (pa[i] !== pb[i]) return pa[i] - pb[i];
	}
	return 0;
}

const versions = packagePaths
	.filter((pkgPath) => fs.existsSync(pkgPath))
	.map((pkgPath) => JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version)
	.filter(Boolean);

if (versions.length === 0) {
	process.exit(0);
}

const targetVersion = versions.sort(compareSemver).at(-1);
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));

if (rootPkg.version !== targetVersion) {
	const previousVersion = rootPkg.version;
	rootPkg.version = targetVersion;
	fs.writeFileSync(rootPkgPath, `${JSON.stringify(rootPkg, null, '\t')}\n`, 'utf8');
	console.log(`[panel] Synced root package.json version: ${previousVersion} -> ${targetVersion}`);
} else {
	console.log(`[panel] Root package.json already at v${targetVersion}`);
}
