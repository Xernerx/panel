import type { FastifyInstance } from 'fastify';
import { CreateDirInputSchema, RenameFileInputSchema, WriteFileInputSchema } from '@xernerx/panel-shared';
import type { PanelAuthService } from '../auth/service.js';
import { PathAccessError, type FileBrowserService } from '../files/service.js';

function handleFileError(err: unknown): { code: number; error: string } {
	if (err instanceof PathAccessError) {
		return { code: err.statusCode, error: err.message };
	}
	return { code: 500, error: err instanceof Error ? err.message : 'File operation failed' };
}

export async function registerFileRoutes(app: FastifyInstance, auth: PanelAuthService, files: FileBrowserService): Promise<void> {
	app.get('/api/v1/files/roots', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		const query = req.query as { projectId?: string } | undefined;
		return { roots: files.listRoots(query?.projectId) };
	});

	app.get('/api/v1/files/shortcuts', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		const query = req.query as { rootId?: string } | undefined;
		if (!query?.rootId) return { shortcuts: [] };
		return { shortcuts: await files.getShortcuts(query.rootId) };
	});

	app.get('/api/v1/files/list', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId) return reply.code(400).send({ error: 'rootId is required' });
		try {
			return await files.list(query.rootId, query.path || '');
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.get('/api/v1/files/read', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId || !query?.path) return reply.code(400).send({ error: 'rootId and path are required' });
		try {
			return await files.readFile(query.rootId, query.path);
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.get('/api/v1/files/download', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId || !query?.path) return reply.code(400).send({ error: 'rootId and path are required' });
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
		if (!(await auth.requirePermission(req, reply, 'manageFiles'))) return;
		const parsed = WriteFileInputSchema.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid write payload' });
		try {
			await files.writeFile(parsed.data.rootId, parsed.data.path, parsed.data.content);
			return { ok: true };
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/files/mkdir', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageFiles'))) return;
		const parsed = CreateDirInputSchema.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid mkdir payload' });
		try {
			await files.createDir(parsed.data.rootId, parsed.data.path);
			return reply.code(201).send({ ok: true });
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/files/rename', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageFiles'))) return;
		const parsed = RenameFileInputSchema.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid rename payload' });
		try {
			await files.rename(parsed.data.rootId, parsed.data.fromPath, parsed.data.toPath);
			return { ok: true };
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/files/upload', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageFiles'))) return;
		const query = req.query as { rootId?: string; dir?: string } | undefined;
		if (!query?.rootId) return reply.code(400).send({ error: 'rootId is required' });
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

	app.delete('/api/v1/files', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageFiles'))) return;
		const query = req.query as { rootId?: string; path?: string } | undefined;
		if (!query?.rootId || !query?.path) return reply.code(400).send({ error: 'rootId and path are required' });
		try {
			await files.deletePath(query.rootId, query.path);
			return { ok: true };
		} catch (err) {
			const e = handleFileError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});
}
