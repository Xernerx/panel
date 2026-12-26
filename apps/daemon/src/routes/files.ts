import type { FastifyInstance } from 'fastify';
import { CreateDirInputSchema, RenameFileInputSchema, WriteFileInputSchema, type PanelUser } from '@xernerx/panel-shared';
import type { PanelAuthService } from '../auth/service.js';
import { PathAccessError, type FileBrowserService } from '../files/service.js';
import type { GitDeployEngine } from '../git/engine.js';

function handleFileError(err: unknown): { code: number; error: string } {
	if (err instanceof PathAccessError) {
		return { code: err.statusCode, error: err.message };
	}
	return { code: 500, error: err instanceof Error ? err.message : 'File operation failed' };
}

function canUserAccessRoot(user: PanelUser, rootId: string, gitEngine: GitDeployEngine): boolean {
	if (user.role === 'owner' || user.role === 'admin') return true;
	if (rootId.startsWith('service:')) {
		return gitEngine.canUserAccessService(user, rootId.slice('service:'.length)).allowed;
	}
	if (rootId.startsWith('container:')) {
		return gitEngine.canUserAccessService(user, rootId.slice('container:'.length)).allowed;
	}
	if (rootId.startsWith('project:')) {
		const project = gitEngine.getProject(rootId.slice('project:'.length));
		return Boolean(project && gitEngine.canUserAccessProject(user, project));
	}
	// Host mount roots require owner/admin role
	return false;
}

export async function registerFileRoutes(app: FastifyInstance, auth: PanelAuthService, files: FileBrowserService, gitEngine: GitDeployEngine): Promise<void> {
	app.get('/api/v1/files/roots', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const query = req.query as { projectId?: string } | undefined;
		if (query?.projectId && user.role !== 'owner' && user.role !== 'admin') {
			const project = gitEngine.getProject(query.projectId);
			if (!project || !gitEngine.canUserAccessProject(user, project)) {
				return reply.code(403).send({ error: 'No access to this project' });
			}
		}
		const allRoots = files.listRoots(query?.projectId);
		if (user.role === 'owner' || user.role === 'admin') {
			return { roots: allRoots };
		}
		const visible = allRoots.filter((r) => canUserAccessRoot(user, r.id, gitEngine));
		return { roots: visible };
	});

	app.get('/api/v1/files/shortcuts', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const query = req.query as { rootId?: string } | undefined;
		if (!query?.rootId) return reply.code(400).send({ error: 'rootId is required' });
		if (!canUserAccessRoot(user, query.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			const shortcuts = await files.getShortcuts(query.rootId);
			return { shortcuts };
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.get('/api/v1/files/list', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId) return reply.code(400).send({ error: 'rootId is required' });
		if (!canUserAccessRoot(user, query.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			return await files.list(query.rootId, query.path || '');
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.get('/api/v1/files/read', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId || !query?.path) return reply.code(400).send({ error: 'rootId and path are required' });
		if (!canUserAccessRoot(user, query.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			return await files.readFile(query.rootId, query.path);
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.get('/api/v1/files/download', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId || !query?.path) return reply.code(400).send({ error: 'rootId and path are required' });
		if (!canUserAccessRoot(user, query.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			const { filename, buffer } = await files.readRawBuffer(query.rootId, query.path);
			reply.header('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
			reply.type('application/octet-stream');
			return reply.send(buffer);
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.put('/api/v1/files/write', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageFiles');
		if (!user) return;
		const parsed = WriteFileInputSchema.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid write payload' });
		if (!canUserAccessRoot(user, parsed.data.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			await files.writeFile(parsed.data.rootId, parsed.data.path, parsed.data.content);
			return { ok: true };
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/files/mkdir', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageFiles');
		if (!user) return;
		const parsed = CreateDirInputSchema.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid mkdir payload' });
		if (!canUserAccessRoot(user, parsed.data.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			await files.createDir(parsed.data.rootId, parsed.data.path);
			return reply.code(201).send({ ok: true });
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/files/rename', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageFiles');
		if (!user) return;
		const parsed = RenameFileInputSchema.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid rename payload' });
		if (!canUserAccessRoot(user, parsed.data.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			await files.rename(parsed.data.rootId, parsed.data.fromPath, parsed.data.toPath);
			return { ok: true };
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/files/upload', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageFiles');
		if (!user) return;
		const query = req.query as { rootId?: string; dir?: string } | undefined;
		if (!query?.rootId) return reply.code(400).send({ error: 'rootId is required' });
		if (!canUserAccessRoot(user, query.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			const part = await req.file();
			if (!part) return reply.code(400).send({ error: 'No file uploaded' });
			const buf = await part.toBuffer();
			const dir = (query.dir || '').replace(/^\/+|\/+$/g, '');
			const targetRel = dir ? `${dir}/${part.filename}` : part.filename;
			await files.writeFile(query.rootId, targetRel, buf);
			return reply.code(201).send({ ok: true, path: targetRel, sizeBytes: buf.length });
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/files/upload-archive', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageFiles');
		if (!user) return;
		const query = req.query as { rootId?: string; dir?: string } | undefined;
		if (!query?.rootId) return reply.code(400).send({ error: 'rootId is required' });
		if (!canUserAccessRoot(user, query.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			const part = await req.file();
			if (!part) return reply.code(400).send({ error: 'No archive file uploaded' });
			const buf = await part.toBuffer();
			const dir = (query.dir || '').replace(/^\/+|\/+$/g, '');
			const result = await files.extractArchive(query.rootId, dir, part.filename || 'archive.tar.gz', buf);
			return reply.code(201).send({ ok: true, dir, ...result });
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.get('/api/v1/files/download-archive', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId) return reply.code(400).send({ error: 'rootId is required' });
		if (!canUserAccessRoot(user, query.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			const { filename, buffer } = await files.createArchive(query.rootId, query.path || '');
			reply.header('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
			reply.type('application/gzip');
			return reply.send(buffer);
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.delete('/api/v1/files', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageFiles');
		if (!user) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId || !query?.path) return reply.code(400).send({ error: 'rootId and path are required' });
		if (!canUserAccessRoot(user, query.rootId, gitEngine)) return reply.code(403).send({ error: 'No access to this project' });
		try {
			await files.deletePath(query.rootId, query.path);
			return { ok: true };
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});
}
