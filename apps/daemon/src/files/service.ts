import fs from 'node:fs';
import path from 'node:path';
import type { FileContentResponse, FileEntry, FileListResponse, FileRoot } from '@xernerx/panel-shared';
import type { GitDeployEngine } from '../git/engine.js';

const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const BLOCKED_SEGMENTS = new Set(['master.key', 'jwt.key', 'auth.json', 'env-vars.json']);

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

export class FileBrowserService {
	private readonly gitEngine: GitDeployEngine;
	private readonly mountRoots: Array<{ id: string; label: string; absPath: string }>;

	constructor(gitEngine: GitDeployEngine, mountRoots: Array<{ id: string; label: string; absPath: string }>) {
		this.gitEngine = gitEngine;
		this.mountRoots = mountRoots;
	}

	public listRoots(): FileRoot[] {
		const roots: FileRoot[] = [];
		const projectsById = new Map(this.gitEngine.listProjects().map((p) => [p.id, p]));
		for (const service of this.gitEngine.listServices()) {
			const parent = projectsById.get(service.projectId);
			roots.push({
				id: `service:${service.id}`,
				label: parent ? `${parent.name} / ${service.name}` : service.name,
				kind: 'project',
				projectId: service.projectId,
			});
		}
		for (const mount of this.mountRoots) {
			roots.push({
				id: mount.id,
				label: mount.label,
				kind: 'mount',
			});
		}
		return roots;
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
			const dir = this.gitEngine.getServiceDir(service.projectId, service.id);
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

		// Block explicit traversal segments and sensitive files
		const segments = cleaned.split('/').filter(Boolean);
		for (const seg of segments) {
			if (seg === '..' || seg === '.') {
				throw new PathAccessError('Path traversal is not permitted');
			}
			if (BLOCKED_SEGMENTS.has(seg)) {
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

		// Verify nearest existing parent doesn't escape via symlink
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

	public list(rootId: string, relPath = ''): FileListResponse {
		const { absPath, normalizedRel } = this.resolveSafePath(rootId, relPath, { mustExist: true });
		const stat = fs.statSync(absPath);
		if (!stat.isDirectory()) {
			throw new PathAccessError('Target path is not a directory', 400);
		}

		const items = fs.readdirSync(absPath, { withFileTypes: true });
		const entries: FileEntry[] = [];

		for (const dirent of items) {
			if (BLOCKED_SEGMENTS.has(dirent.name)) continue;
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

	public readFile(rootId: string, relPath: string): FileContentResponse {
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

	public readRawBuffer(rootId: string, relPath: string): { filename: string; buffer: Buffer } {
		const { absPath } = this.resolveSafePath(rootId, relPath, { mustExist: true });
		const stat = fs.statSync(absPath);
		if (!stat.isFile()) throw new PathAccessError('Target path is not a regular file', 400);
		return { filename: path.basename(absPath), buffer: fs.readFileSync(absPath) };
	}

	public writeFile(rootId: string, relPath: string, content: string | Buffer): void {
		const { absPath } = this.resolveSafePath(rootId, relPath, { mustExist: false });
		fs.mkdirSync(path.dirname(absPath), { recursive: true });
		fs.writeFileSync(absPath, content);
	}

	public createDir(rootId: string, relPath: string): void {
		const { absPath } = this.resolveSafePath(rootId, relPath, { mustExist: false });
		fs.mkdirSync(absPath, { recursive: true });
	}

	public rename(rootId: string, fromPath: string, toPath: string): void {
		const src = this.resolveSafePath(rootId, fromPath, { mustExist: true });
		const dst = this.resolveSafePath(rootId, toPath, { mustExist: false });
		fs.mkdirSync(path.dirname(dst.absPath), { recursive: true });
		fs.renameSync(src.absPath, dst.absPath);
	}

	public deletePath(rootId: string, relPath: string): void {
		const { baseDir, absPath } = this.resolveSafePath(rootId, relPath, { mustExist: true });
		if (absPath === baseDir) {
			throw new PathAccessError('Cannot delete root directory');
		}
		fs.rmSync(absPath, { recursive: true, force: true });
	}
}
