import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { FileContentResponse, FileEntry, FileListResponse, FileRoot } from '@xernerx/panel-shared';
import type { DockerAdapter } from '../docker/adapter.js';
import type { GitDeployEngine } from '../git/engine.js';
import { ArchiveSecurityError, createTarArchive, createTarGzArchive, extractArchiveEntries, type ArchiveEntry } from './archive.js';

const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const BLOCKED_SEGMENTS = new Set([
	'master.key',
	'jwt.key',
	'auth.json',
	'env-vars.json',
	'.panel.env',
	'users.json',
	'pulse-link.json',
	'panel-services.json',
	'panel-projects.json',
	'cloudflare-config.json',
	'cloudflare-domains.json',
]);

export class PathAccessError extends Error {
	public readonly statusCode: number;
	constructor(message: string, statusCode = 403) {
		super(message);
		this.statusCode = statusCode;
	}
}

function isLikelyBinary(buf: Buffer): boolean {
	const checkLen = Math.min(buf.length, 4096);
	for (let i = 0; i < checkLen; i += 1) {
		if (buf[i] === 0) return true;
	}
	return false;
}

function normalizeContainerRelPath(relPath = ''): string {
	const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	const parts: string[] = [];
	for (const seg of cleaned.split('/').filter(Boolean)) {
		if (seg === '.') continue;
		if (seg === '..') {
			parts.pop();
			continue;
		}
		parts.push(seg);
	}
	return parts.join('/');
}

export class FileBrowserService {
	private readonly gitEngine: GitDeployEngine;
	private readonly docker: DockerAdapter;
	private readonly mountRoots: Array<{ id: string; label: string; absPath: string }>;

	constructor(gitEngine: GitDeployEngine, docker: DockerAdapter, mountRoots: Array<{ id: string; label: string; absPath: string }>) {
		this.gitEngine = gitEngine;
		this.docker = docker;
		this.mountRoots = mountRoots;
	}

	public listRoots(projectIdFilter?: string): FileRoot[] {
		const roots: FileRoot[] = [];
		const projectsById = new Map(this.gitEngine.listProjects().map((p) => [p.id, p]));
		const services = projectIdFilter ? this.gitEngine.listServices(projectIdFilter) : this.gitEngine.listServices();

		for (const service of services) {
			const parent = projectsById.get(service.projectId);
			const prefix = projectIdFilter ? service.name : parent ? `${parent.name} / ${service.name}` : service.name;
			roots.push({
				id: `container:${service.id}`,
				label: `${prefix} (Container)`,
				kind: 'project',
				projectId: service.projectId,
			});
			if (service.kind === 'git' || service.kind === 'dockerfile' || service.kind === 'compose' || service.kind === 'folder') {
				roots.push({
					id: `service:${service.id}`,
					label: `${prefix} (Workspace)`,
					kind: 'project',
					projectId: service.projectId,
				});
			}
		}

		if (!projectIdFilter) {
			for (const mount of this.mountRoots) {
				roots.push({
					id: mount.id,
					label: mount.label,
					kind: 'mount',
				});
			}
		}
		return roots;
	}

	private async resolveServiceContainerId(serviceId: string): Promise<string> {
		const service = this.gitEngine.getService(serviceId);
		if (!service) throw new PathAccessError(`Service "${serviceId}" not found`, 404);
		const containers = await this.gitEngine.getServiceContainers(serviceId);
		const running = containers.find((c) => c.state === 'running') ?? containers[0];
		if (!running) {
			throw new PathAccessError(`No container running for "${service.name}" yet — deploy or start this service first.`, 404);
		}
		if (running.state !== 'running') {
			throw new PathAccessError(`Container "${running.name}" is ${running.state} — start it to browse its live filesystem.`, 409);
		}
		return running.id;
	}

	public async getShortcuts(rootId: string): Promise<Array<{ label: string; path: string }>> {
		if (!rootId.startsWith('container:')) return [];
		try {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const info = await this.docker.inspectContainer(containerId);
			const shortcuts: Array<{ label: string; path: string }> = [{ label: '/', path: '' }];
			const seen = new Set<string>(['']);

			const workDir = ((info.Config as { WorkingDir?: string } | undefined)?.WorkingDir || '').trim();
			const normWork = normalizeContainerRelPath(workDir);
			if (normWork && !seen.has(normWork)) {
				seen.add(normWork);
				shortcuts.push({ label: `/${normWork}`, path: normWork });
			}

			const mounts = (info.Mounts as Array<{ Destination?: string }> | undefined) || [];
			for (const m of mounts) {
				const dest = normalizeContainerRelPath(m.Destination || '');
				if (dest && !seen.has(dest)) {
					seen.add(dest);
					shortcuts.push({ label: `/${dest}`, path: dest });
				}
			}
			return shortcuts;
		} catch {
			return [{ label: '/', path: '' }];
		}
	}

	private resolveRootBase(rootId: string): string {
		if (rootId.startsWith('project:')) {
			const projectId = rootId.slice('project:'.length);
			const project = this.gitEngine.getProject(projectId);
			if (!project) throw new PathAccessError(`Project root "${rootId}" not found`, 404);
			const dir = path.join(path.dirname(path.dirname(this.gitEngine.getServiceDir(project.id, '_'))));
			fs.mkdirSync(dir, { recursive: true });
			return fs.realpathSync(dir);
		}
		if (rootId.startsWith('service:')) {
			const serviceId = rootId.slice('service:'.length);
			const service = this.gitEngine.getService(serviceId);
			if (!service) throw new PathAccessError(`Service root "${rootId}" not found`, 404);
			const dir = this.gitEngine.getServiceWorkspaceDir(service.projectId, service.id, service.kind);
			fs.mkdirSync(dir, { recursive: true });
			return fs.realpathSync(dir);
		}
		const mount = this.mountRoots.find((m) => m.id === rootId);
		if (!mount) throw new PathAccessError(`Mount root "${rootId}" not found`, 404);
		if (!fs.existsSync(mount.absPath)) throw new PathAccessError(`Mount directory does not exist`, 404);
		return fs.realpathSync(mount.absPath);
	}

	private resolveSafePath(rootId: string, relPath = '', options?: { mustExist?: boolean }): { baseDir: string; absPath: string; normalizedRel: string } {
		const baseDir = this.resolveRootBase(rootId);
		const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');

		const segments = cleaned.split('/').filter(Boolean);
		for (const seg of segments) {
			if (seg === '..' || seg === '.') {
				throw new PathAccessError('Path traversal is not permitted');
			}
			if (BLOCKED_SEGMENTS.has(seg.toLowerCase())) {
				throw new PathAccessError(`Access to "${seg}" is restricted`);
			}
		}
		if (segments[0] === '.git' && segments[1] === 'config') {
			throw new PathAccessError('Access to .git/config is restricted');
		}

		const candidate = path.resolve(baseDir, cleaned);
		const baseWithSep = baseDir.endsWith(path.sep) ? baseDir : baseDir + path.sep;
		if (candidate !== baseDir && !candidate.startsWith(baseWithSep)) {
			throw new PathAccessError('Resolved path escapes root directory');
		}

		if (fs.existsSync(candidate)) {
			const real = fs.realpathSync(candidate);
			if (real !== baseDir && !real.startsWith(baseWithSep)) {
				throw new PathAccessError('Symlink target escapes root directory');
			}
			return { baseDir, absPath: real, normalizedRel: segments.join('/') };
		}

		if (options?.mustExist) {
			throw new PathAccessError('Path does not exist', 404);
		}

		let parent = path.dirname(candidate);
		while (parent !== baseDir && !fs.existsSync(parent)) {
			parent = path.dirname(parent);
		}
		if (fs.existsSync(parent)) {
			const realParent = fs.realpathSync(parent);
			if (realParent !== baseDir && !realParent.startsWith(baseWithSep)) {
				throw new PathAccessError('Parent symlink escapes root directory');
			}
		}

		return { baseDir, absPath: candidate, normalizedRel: segments.join('/') };
	}

	public async list(rootId: string, relPath = ''): Promise<FileListResponse> {
		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const norm = normalizeContainerRelPath(relPath);
			const entries = await this.docker.listContainerFiles(containerId, norm);
			return { rootId, path: norm, entries };
		}

		const { absPath, normalizedRel } = this.resolveSafePath(rootId, relPath, { mustExist: true });
		const stat = fs.statSync(absPath);
		if (!stat.isDirectory()) {
			throw new PathAccessError('Target path is not a directory', 400);
		}

		const items = fs.readdirSync(absPath, { withFileTypes: true });
		const entries: FileEntry[] = [];

		for (const dirent of items) {
			if (BLOCKED_SEGMENTS.has(dirent.name.toLowerCase())) continue;
			if (normalizedRel === '' && dirent.name === '.git') continue;
			const full = path.join(absPath, dirent.name);
			try {
				const st = fs.lstatSync(full);
				const entryRel = normalizedRel ? `${normalizedRel}/${dirent.name}` : dirent.name;
				entries.push({
					name: dirent.name,
					path: entryRel,
					kind: st.isDirectory() ? 'directory' : st.isSymbolicLink() ? 'symlink' : 'file',
					sizeBytes: st.isDirectory() ? 0 : st.size,
					modifiedAt: st.mtime.toISOString(),
				});
			} catch {
				// skip unreadable entries
			}
		}

		entries.sort((a, b) => {
			if (a.kind === 'directory' && b.kind !== 'directory') return -1;
			if (a.kind !== 'directory' && b.kind === 'directory') return 1;
			return a.name.localeCompare(b.name);
		});

		return { rootId, path: normalizedRel, entries };
	}

	public async readFile(rootId: string, relPath: string): Promise<FileContentResponse> {
		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const norm = normalizeContainerRelPath(relPath);
			const { buffer, sizeBytes } = await this.docker.readContainerFile(containerId, norm);
			const name = path.posix.basename(norm);
			if (sizeBytes > MAX_EDIT_BYTES) {
				return {
					rootId,
					path: norm,
					name,
					sizeBytes,
					modifiedAt: new Date().toISOString(),
					isBinary: true,
					content: null,
				};
			}
			const binary = isLikelyBinary(buffer);
			return {
				rootId,
				path: norm,
				name,
				sizeBytes,
				modifiedAt: new Date().toISOString(),
				isBinary: binary,
				content: binary ? null : buffer.toString('utf8'),
			};
		}

		const { absPath, normalizedRel } = this.resolveSafePath(rootId, relPath, { mustExist: true });
		const stat = fs.statSync(absPath);
		if (!stat.isFile()) {
			throw new PathAccessError('Target path is not a regular file', 400);
		}
		if (stat.size > MAX_EDIT_BYTES) {
			return {
				rootId,
				path: normalizedRel,
				name: path.basename(absPath),
				sizeBytes: stat.size,
				modifiedAt: stat.mtime.toISOString(),
				isBinary: true,
				content: null,
			};
		}
		const buf = fs.readFileSync(absPath);
		const binary = isLikelyBinary(buf);
		return {
			rootId,
			path: normalizedRel,
			name: path.basename(absPath),
			sizeBytes: stat.size,
			modifiedAt: stat.mtime.toISOString(),
			isBinary: binary,
			content: binary ? null : buf.toString('utf8'),
		};
	}

	public async readRawBuffer(rootId: string, relPath: string): Promise<{ filename: string; buffer: Buffer }> {
		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const norm = normalizeContainerRelPath(relPath);
			const { buffer } = await this.docker.readContainerFile(containerId, norm);
			return { filename: path.posix.basename(norm), buffer };
		}

		const { absPath } = this.resolveSafePath(rootId, relPath, { mustExist: true });
		const stat = fs.statSync(absPath);
		if (!stat.isFile()) throw new PathAccessError('Target path is not a regular file', 400);
		return { filename: path.basename(absPath), buffer: fs.readFileSync(absPath) };
	}

	public async writeFile(rootId: string, relPath: string, content: string | Buffer): Promise<void> {
		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const norm = normalizeContainerRelPath(relPath);
			const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
			await this.docker.writeContainerFile(containerId, norm, buf);
			return;
		}

		const { absPath } = this.resolveSafePath(rootId, relPath, { mustExist: false });
		fs.mkdirSync(path.dirname(absPath), { recursive: true });
		fs.writeFileSync(absPath, content);
	}

	public async createDir(rootId: string, relPath: string): Promise<void> {
		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const norm = normalizeContainerRelPath(relPath);
			await this.docker.createContainerDir(containerId, norm);
			return;
		}

		const { absPath } = this.resolveSafePath(rootId, relPath, { mustExist: false });
		fs.mkdirSync(absPath, { recursive: true });
	}

	public async rename(rootId: string, fromPath: string, toPath: string): Promise<void> {
		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			await this.docker.renameContainerPath(containerId, normalizeContainerRelPath(fromPath), normalizeContainerRelPath(toPath));
			return;
		}

		const src = this.resolveSafePath(rootId, fromPath, { mustExist: true });
		const dst = this.resolveSafePath(rootId, toPath, { mustExist: false });
		fs.mkdirSync(path.dirname(dst.absPath), { recursive: true });
		fs.renameSync(src.absPath, dst.absPath);
	}

	public async deletePath(rootId: string, relPath: string): Promise<void> {
		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const norm = normalizeContainerRelPath(relPath);
			if (!norm) throw new PathAccessError('Cannot delete root directory');
			await this.docker.deleteContainerPath(containerId, norm);
			return;
		}

		const { baseDir, absPath } = this.resolveSafePath(rootId, relPath, { mustExist: true });
		if (absPath === baseDir) {
			throw new PathAccessError('Cannot delete root directory');
		}
		fs.rmSync(absPath, { recursive: true, force: true });
	}

	public async extractArchive(rootId: string, targetDir: string, filename: string, archiveBuffer: Buffer): Promise<{ extractedFiles: number; extractedDirs: number }> {
		let entries: ArchiveEntry[];
		try {
			entries = extractArchiveEntries(filename, archiveBuffer, BLOCKED_SEGMENTS);
		} catch (err) {
			if (err instanceof ArchiveSecurityError) {
				throw new PathAccessError(err.message, err.statusCode);
			}
			throw err;
		}

		const extractedFiles = entries.filter((e) => e.kind === 'file').length;
		const extractedDirs = entries.filter((e) => e.kind === 'directory').length;

		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const normDir = normalizeContainerRelPath(targetDir);
			const cleanTar = createTarArchive(entries);
			await this.docker.putContainerArchive(containerId, normDir, cleanTar);
			return { extractedFiles, extractedDirs };
		}

		// Validate target directory and EVERY destination entry before writing anything
		const { normalizedRel: baseTargetRel } = this.resolveSafePath(rootId, targetDir, { mustExist: false });
		const resolvedWrites: Array<{ kind: 'file' | 'directory'; absPath: string; content?: Buffer }> = [];
		for (const entry of entries) {
			const combinedRel = baseTargetRel ? `${baseTargetRel}/${entry.path}` : entry.path;
			const resolved = this.resolveSafePath(rootId, combinedRel, { mustExist: false });
			resolvedWrites.push({ kind: entry.kind, absPath: resolved.absPath, content: entry.content });
		}

		// Perform writes only after all entries pass validation
		const targetResolved = this.resolveSafePath(rootId, targetDir, { mustExist: false });
		fs.mkdirSync(targetResolved.absPath, { recursive: true });
		for (const item of resolvedWrites) {
			if (item.kind === 'directory') {
				fs.mkdirSync(item.absPath, { recursive: true });
			} else {
				fs.mkdirSync(path.dirname(item.absPath), { recursive: true });
				fs.writeFileSync(item.absPath, item.content ?? Buffer.alloc(0));
			}
		}

		return { extractedFiles, extractedDirs };
	}

	public async createArchive(rootId: string, relPath = ''): Promise<{ filename: string; buffer: Buffer }> {
		if (rootId.startsWith('container:')) {
			const serviceId = rootId.slice('container:'.length);
			const containerId = await this.resolveServiceContainerId(serviceId);
			const norm = normalizeContainerRelPath(relPath);
			const tarBuf = await this.docker.getContainerArchive(containerId, norm || '');
			const gz = zlib.gzipSync(tarBuf);
			const baseName = norm ? path.posix.basename(norm) : 'container-root';
			return { filename: `${baseName.replace(/[^a-zA-Z0-9._-]/g, '_')}.tar.gz`, buffer: gz };
		}

		const { absPath, normalizedRel } = this.resolveSafePath(rootId, relPath, { mustExist: true });
		const stat = fs.statSync(absPath);
		const entries: ArchiveEntry[] = [];

		if (stat.isFile()) {
			entries.push({
				path: path.basename(absPath),
				kind: 'file',
				content: fs.readFileSync(absPath),
				mtimeMs: stat.mtimeMs,
			});
			return { filename: `${path.basename(absPath)}.tar.gz`, buffer: createTarGzArchive(entries) };
		}

		const walk = (dirAbs: string, relPrefix: string): void => {
			const items = fs.readdirSync(dirAbs, { withFileTypes: true });
			for (const item of items) {
				if (BLOCKED_SEGMENTS.has(item.name.toLowerCase())) continue;
				if (relPrefix === '' && normalizedRel === '' && item.name === '.git') continue;
				const full = path.join(dirAbs, item.name);
				const st = fs.lstatSync(full);
				if (st.isSymbolicLink()) continue;
				const entryRel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
				if (st.isDirectory()) {
					entries.push({ path: entryRel, kind: 'directory', mtimeMs: st.mtimeMs });
					walk(full, entryRel);
				} else if (st.isFile()) {
					entries.push({
						path: entryRel,
						kind: 'file',
						content: fs.readFileSync(full),
						mtimeMs: st.mtimeMs,
					});
				}
			}
		};

		walk(absPath, '');
		const archiveBase = normalizedRel ? path.posix.basename(normalizedRel) : rootId.replace(/[^a-zA-Z0-9._-]/g, '_');
		return { filename: `${archiveBase}.tar.gz`, buffer: createTarGzArchive(entries) };
	}
}
