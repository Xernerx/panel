import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PanelAuthService } from '../auth/service.js';
import type { DockerAdapter } from '../docker/adapter.js';

export async function registerResourceRoutes(app: FastifyInstance, auth: PanelAuthService, docker: DockerAdapter): Promise<void> {
	app.get('/api/v1/images', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		try {
			return { images: await docker.listImages() };
		} catch (err) {
			return reply.code(503).send({ error: err instanceof Error ? err.message : 'Docker unavailable', images: [] });
		}
	});

	app.post('/api/v1/images/pull', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageResources'))) return;
		const parsed = z.object({ image: z.string().trim().min(1).max(255) }).safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: 'Image name is required' });
		try {
			await docker.pullImage(parsed.data.image);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to pull image' });
		}
	});

	app.delete('/api/v1/images/:id', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageResources'))) return;
		const { id } = req.params as { id: string };
		const query = req.query as { force?: string } | undefined;
		try {
			await docker.removeImage(decodeURIComponent(id), query?.force === 'true');
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to remove image' });
		}
	});

	app.post('/api/v1/images/prune', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageResources'))) return;
		try {
			return await docker.pruneImages();
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to prune images' });
		}
	});

	app.get('/api/v1/volumes', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		try {
			return { volumes: await docker.listVolumes() };
		} catch (err) {
			return reply.code(503).send({ error: err instanceof Error ? err.message : 'Docker unavailable', volumes: [] });
		}
	});

	app.post('/api/v1/volumes', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageResources'))) return;
		const parsed = z.object({ name: z.string().trim().min(1).max(128) }).safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: 'Volume name is required' });
		try {
			const volume = await docker.createVolume(parsed.data.name);
			return reply.code(201).send({ volume });
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to create volume' });
		}
	});

	app.delete('/api/v1/volumes/:name', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageResources'))) return;
		const { name } = req.params as { name: string };
		const query = req.query as { force?: string } | undefined;
		try {
			await docker.removeVolume(decodeURIComponent(name), query?.force === 'true');
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to remove volume' });
		}
	});

	app.post('/api/v1/volumes/prune', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageResources'))) return;
		try {
			return await docker.pruneVolumes();
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to prune volumes' });
		}
	});

	app.get('/api/v1/networks', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		try {
			return { networks: await docker.listNetworks() };
		} catch (err) {
			return reply.code(503).send({ error: err instanceof Error ? err.message : 'Docker unavailable', networks: [] });
		}
	});

	app.delete('/api/v1/networks/:id', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageResources'))) return;
		const { id } = req.params as { id: string };
		try {
			await docker.removeNetwork(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to remove network' });
		}
	});
}
