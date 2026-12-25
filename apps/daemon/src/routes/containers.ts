import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PanelUser } from '@xernerx/panel-shared';
import type { PanelAuthService } from '../auth/service.js';
import type { DockerAdapter } from '../docker/adapter.js';
import type { GitDeployEngine } from '../git/engine.js';

async function checkContainerAccess(user: PanelUser, containerId: string, docker: DockerAdapter, gitEngine: GitDeployEngine): Promise<'ok' | 'not_found' | 'forbidden'> {
	if (user.role === 'owner' || user.role === 'admin') return 'ok';
	const list = await docker.listContainers(true);
	const found = list.find((c) => c.id === containerId || c.shortId === containerId || c.name === containerId || c.id.startsWith(containerId));
	if (!found) return 'not_found';
	return gitEngine.canUserAccessContainer(user, found) ? 'ok' : 'forbidden';
}

async function requireContainerAccess(user: PanelUser, containerId: string, docker: DockerAdapter, gitEngine: GitDeployEngine, reply: FastifyReply): Promise<boolean> {
	const res = await checkContainerAccess(user, containerId, docker, gitEngine);
	if (res === 'ok') return true;
	if (res === 'not_found') {
		reply.code(404).send({ error: 'Container not found' });
		return false;
	}
	reply.code(403).send({ error: 'No access to this project' });
	return false;
}

export async function registerContainerRoutes(app: FastifyInstance, auth: PanelAuthService, docker: DockerAdapter, gitEngine: GitDeployEngine): Promise<void> {
	app.get('/api/v1/containers', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const query = req.query as { all?: string } | undefined;
		try {
			const containers = await docker.listContainers(query?.all !== 'false');
			if (user.role === 'owner' || user.role === 'admin') {
				return { containers };
			}
			return { containers: containers.filter((c) => gitEngine.canUserAccessContainer(user, c)) };
		} catch (err) {
			return reply.code(503).send({ error: err instanceof Error ? err.message : 'Docker unavailable', containers: [] });
		}
	});

	app.get('/api/v1/containers/:id', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { id } = req.params as { id: string };
		try {
			if (!(await requireContainerAccess(user, id, docker, gitEngine, reply))) return;
			const detail = await docker.inspectContainer(id);
			return { container: detail };
		} catch (err) {
			return reply.code(404).send({ error: err instanceof Error ? err.message : 'Container not found' });
		}
	});

	app.post('/api/v1/containers/:id/start', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageContainers');
		if (!user) return;
		const { id } = req.params as { id: string };
		try {
			if (!(await requireContainerAccess(user, id, docker, gitEngine, reply))) return;
			await docker.startContainer(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to start container' });
		}
	});

	app.post('/api/v1/containers/:id/stop', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageContainers');
		if (!user) return;
		const { id } = req.params as { id: string };
		try {
			if (!(await requireContainerAccess(user, id, docker, gitEngine, reply))) return;
			await docker.stopContainer(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to stop container' });
		}
	});

	app.post('/api/v1/containers/:id/restart', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageContainers');
		if (!user) return;
		const { id } = req.params as { id: string };
		try {
			if (!(await requireContainerAccess(user, id, docker, gitEngine, reply))) return;
			await docker.restartContainer(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to restart container' });
		}
	});

	app.post('/api/v1/containers/:id/kill', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageContainers');
		if (!user) return;
		const { id } = req.params as { id: string };
		try {
			if (!(await requireContainerAccess(user, id, docker, gitEngine, reply))) return;
			await docker.killContainer(id);
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to kill container' });
		}
	});

	app.delete('/api/v1/containers/:id', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageContainers');
		if (!user) return;
		const { id } = req.params as { id: string };
		const query = req.query as { force?: string } | undefined;
		try {
			if (!(await requireContainerAccess(user, id, docker, gitEngine, reply))) return;
			await docker.removeContainer(id, query?.force === 'true');
			return { ok: true };
		} catch (err) {
			return reply.code(500).send({ error: err instanceof Error ? err.message : 'Failed to remove container' });
		}
	});

	app.get('/api/v1/containers/:id/logs', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'viewLogs');
		if (!user) return;
		const { id } = req.params as { id: string };
		const query = req.query as { tail?: string; timestamps?: string } | undefined;
		try {
			if (!(await requireContainerAccess(user, id, docker, gitEngine, reply))) return;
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
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { id } = req.params as { id: string };
		try {
			if (!(await requireContainerAccess(user, id, docker, gitEngine, reply))) return;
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
		const access = await checkContainerAccess(user, id, docker, gitEngine).catch(() => 'not_found' as const);
		if (access !== 'ok') {
			socket.close(access === 'forbidden' ? 4003 : 4004, access === 'forbidden' ? 'Forbidden' : 'Not found');
			return;
		}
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
		const access = await checkContainerAccess(user, id, docker, gitEngine).catch(() => 'not_found' as const);
		if (access !== 'ok') {
			socket.close(access === 'forbidden' ? 4003 : 4004, access === 'forbidden' ? 'Forbidden' : 'Not found');
			return;
		}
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
