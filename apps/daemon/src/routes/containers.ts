import type { FastifyInstance } from 'fastify';
import type { PanelAuthService } from '../auth/service.js';
import type { DockerAdapter } from '../docker/adapter.js';

export async function registerContainerRoutes(app: FastifyInstance, auth: PanelAuthService, docker: DockerAdapter): Promise<void> {
	app.get('/api/v1/containers', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		const query = req.query as { all?: string } | undefined;
		try {
			const containers = await docker.listContainers(query?.all !== 'false');
			return { containers };
		} catch (err) {
			return reply.code(503).send({ error: err instanceof Error ? err.message : 'Docker unavailable', containers: [] });
		}
	});

	app.get('/api/v1/containers/:id', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		const { id } = req.params as { id: string };
		try {
			const detail = await docker.inspectContainer(id);
			return { container: detail };
		} catch (err) {
			return reply.code(404).send({ error: err instanceof Error ? err.message : 'Container not found' });
		}
	});

	app.post('/api/v1/containers/:id/start', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageContainers'))) return;
		const { id } = req.params as { id: string };
		try {
			await docker.startContainer(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to start container' });
		}
	});

	app.post('/api/v1/containers/:id/stop', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageContainers'))) return;
		const { id } = req.params as { id: string };
		try {
			await docker.stopContainer(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to stop container' });
		}
	});

	app.post('/api/v1/containers/:id/restart', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageContainers'))) return;
		const { id } = req.params as { id: string };
		try {
			await docker.restartContainer(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to restart container' });
		}
	});

	app.post('/api/v1/containers/:id/kill', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageContainers'))) return;
		const { id } = req.params as { id: string };
		try {
			await docker.killContainer(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to kill container' });
		}
	});

	app.delete('/api/v1/containers/:id', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageContainers'))) return;
		const { id } = req.params as { id: string };
		const query = req.query as { force?: string } | undefined;
		try {
			await docker.removeContainer(id, query?.force === 'true');
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to remove container' });
		}
	});

	app.get('/api/v1/containers/:id/logs', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'viewLogs'))) return;
		const { id } = req.params as { id: string };
		const query = req.query as { tail?: string; timestamps?: string } | undefined;
		try {
			const logs = await docker.getContainerLogs(id, {
				tail: query?.tail ? Number(query.tail) : 200,
				timestamps: query?.timestamps !== 'false',
			});
			return { logs };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to fetch logs' });
		}
	});

	app.get('/api/v1/containers/:id/stats', async (req, reply) => {
		if (!(await auth.requireAuth(req, reply))) return;
		const { id } = req.params as { id: string };
		try {
			const stats = await docker.getContainerStats(id);
			return { stats };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to fetch stats' });
		}
	});

	app.get('/ws/containers/:id/logs', { websocket: true }, async (socket, req) => {
		const token = auth.extractToken(req);
		const user = token ? await auth.verifyUserToken(token) : null;
		if (!user || (user.role !== 'owner' && !user.permissions.viewLogs)) {
			socket.close(4001, 'Unauthorized');
			return;
		}
		const { id } = req.params as { id: string };
		const query = req.query as { tail?: string } | undefined;
		try {
			const handle = await docker.streamContainerLogs(
				id,
				{ tail: query?.tail ? Number(query.tail) : 150, timestamps: true },
				(chunk) => {
					if (socket.readyState === 1) {
						socket.send(JSON.stringify({ type: 'log', chunk }));
					}
				},
				(error) => {
					if (socket.readyState === 1) {
						socket.send(JSON.stringify({ type: 'end', error }));
						socket.close();
					}
				}
			);
			socket.on('close', () => handle.close());
		} catch (err) {
			socket.send(JSON.stringify({ type: 'error', error: err instanceof Error ? err.message : 'Log stream failed' }));
			socket.close();
		}
	});

	app.get('/ws/containers/:id/stats', { websocket: true }, async (socket, req) => {
		const token = auth.extractToken(req);
		const user = token ? await auth.verifyUserToken(token) : null;
		if (!user) {
			socket.close(4001, 'Unauthorized');
			return;
		}
		const { id } = req.params as { id: string };
		try {
			const handle = await docker.streamContainerStats(
				id,
				(stats) => {
					if (socket.readyState === 1) {
						socket.send(JSON.stringify({ type: 'stats', stats }));
					}
				},
				(error) => {
					if (socket.readyState === 1) {
						socket.send(JSON.stringify({ type: 'end', error }));
						socket.close();
					}
				}
			);
			socket.on('close', () => handle.close());
		} catch (err) {
			socket.send(JSON.stringify({ type: 'error', error: err instanceof Error ? err.message : 'Stats stream failed' }));
			socket.close();
		}
	});
}
