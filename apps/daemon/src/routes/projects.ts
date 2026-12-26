import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreatePanelProjectInputSchema, CreateProjectServiceInputSchema, UpdatePanelProjectInputSchema, UpdateProjectServiceInputSchema } from '@xernerx/panel-shared';
import type { PanelAuthService } from '../auth/service.js';
import type { GitDeployEngine } from '../git/engine.js';
import type { ServiceMetricsSampler } from '../metrics/service-sampler.js';

export async function registerProjectRoutes(
	app: FastifyInstance,
	auth: PanelAuthService,
	gitEngine: GitDeployEngine,
	hooks?: { onSharesChanged?: (sharedPulseUsernames: string[]) => void; serviceMetrics?: ServiceMetricsSampler }
): Promise<void> {
	// -------------------------------------------------------------------------
	// Projects (top-level groups with shared Docker networks)
	// -------------------------------------------------------------------------
	app.get('/api/v1/projects', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const visible = gitEngine.listProjects().filter((p) => gitEngine.canUserAccessProject(user, p));
		const visibleIds = new Set(visible.map((p) => p.id));
		const services = gitEngine.listServices().filter((s) => visibleIds.has(s.projectId));
		const sharedPulseUsernames = user.role === 'owner' || user.role === 'admin' ? gitEngine.getAllAllowedPulseUsernames(auth.getPulseAdmins()) : undefined;
		return { projects: visible, services, sharedPulseUsernames };
	});

	app.post('/api/v1/projects', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const parsed = CreatePanelProjectInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid project input', details: parsed.error.flatten() });
		}
		let project = await gitEngine.createProject(parsed.data);
		if (user.role !== 'owner') {
			project = gitEngine.updateProject(project.id, { allowedUserIds: [user.id] }) ?? project;
		}
		return reply.code(201).send({ project });
	});

	app.get('/api/v1/projects/:id', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { id } = req.params as { id: string };
		const project = gitEngine.getProject(id);
		if (!project) return reply.code(404).send({ error: 'Project not found' });
		if (!gitEngine.canUserAccessProject(user, project)) return reply.code(403).send({ error: 'No access to this project' });
		const services = gitEngine.listServices(id);
		return { project, services };
	});

	app.patch('/api/v1/projects/:id', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { id } = req.params as { id: string };
		const existing = gitEngine.getProject(id);
		if (!existing) return reply.code(404).send({ error: 'Project not found' });
		if (!gitEngine.canUserAccessProject(user, existing)) return reply.code(403).send({ error: 'No access to this project' });
		const parsed = UpdatePanelProjectInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid update input' });
		}
		const updated = gitEngine.updateProject(id, parsed.data);
		const sharedPulseUsernames = gitEngine.getAllAllowedPulseUsernames(auth.getPulseAdmins());
		hooks?.onSharesChanged?.(sharedPulseUsernames);
		return { project: updated, sharedPulseUsernames };
	});

	app.delete('/api/v1/projects/:id', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { id } = req.params as { id: string };
		const existing = gitEngine.getProject(id);
		if (!existing) return reply.code(404).send({ error: 'Project not found' });
		if (!gitEngine.canUserAccessProject(user, existing)) return reply.code(403).send({ error: 'No access to this project' });
		await gitEngine.deleteProject(id, true);
		const sharedPulseUsernames = gitEngine.getAllAllowedPulseUsernames(auth.getPulseAdmins());
		hooks?.onSharesChanged?.(sharedPulseUsernames);
		return { ok: true, sharedPulseUsernames };
	});

	// -------------------------------------------------------------------------
	// Services inside a Project (Git repos & Docker images sharing project net)
	// -------------------------------------------------------------------------
	app.get('/api/v1/projects/:projectId/services', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { projectId } = req.params as { projectId: string };
		const project = gitEngine.getProject(projectId);
		if (!project) return reply.code(404).send({ error: 'Project not found' });
		if (!gitEngine.canUserAccessProject(user, project)) return reply.code(403).send({ error: 'No access to this project' });
		return { services: gitEngine.listServices(projectId) };
	});

	app.post('/api/v1/projects/:projectId/services', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { projectId } = req.params as { projectId: string };
		const project = gitEngine.getProject(projectId);
		if (!project) return reply.code(404).send({ error: 'Project not found' });
		if (!gitEngine.canUserAccessProject(user, project)) return reply.code(403).send({ error: 'No access to this project' });

		const parsed = CreateProjectServiceInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid service input', details: parsed.error.flatten() });
		}
		const service = gitEngine.createService(projectId, parsed.data);
		const deployment = parsed.data.deployNow ? gitEngine.triggerDeploy(service.id, 'initial') : undefined;
		return reply.code(201).send({ service, deployment });
	});

	app.get('/api/v1/services/:serviceId', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const service = gitEngine.getService(serviceId);
		if (!service) return reply.code(404).send({ error: 'Service not found' });
		const project = gitEngine.getProject(service.projectId);
		if (project && !gitEngine.canUserAccessProject(user, project)) return reply.code(403).send({ error: 'No access to this project' });
		const deployments = gitEngine.listDeployments({ serviceId });
		const containers = await gitEngine.getServiceContainers(serviceId);
		const detectedRuntime = gitEngine.inspectServiceRuntime(serviceId);
		return { service, project, deployments, containers, detectedRuntime };
	});

	app.get('/api/v1/services/:serviceId/metrics', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		if (!hooks?.serviceMetrics) return reply.code(503).send({ error: 'Service metrics unavailable' });
		const metrics = await hooks.serviceMetrics.sampleService(serviceId);
		if (!metrics) return reply.code(404).send({ error: 'Service not found' });
		return { metrics };
	});

	app.patch('/api/v1/services/:serviceId', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		const parsed = UpdateProjectServiceInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid update input' });
		}
		const updated = gitEngine.updateService(serviceId, parsed.data);
		if (!updated) return reply.code(404).send({ error: 'Service not found' });
		return { service: updated };
	});

	app.delete('/api/v1/services/:serviceId', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		const ok = await gitEngine.deleteService(serviceId, true);
		if (!ok) return reply.code(404).send({ error: 'Service not found' });
		return { ok: true };
	});

	app.post('/api/v1/services/:serviceId/deploy', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		try {
			const deployment = gitEngine.triggerDeploy(serviceId, 'manual');
			return reply.code(202).send({ deployment });
		} catch (err) {
			return reply.code(404).send({ error: err instanceof Error ? err.message : 'Service not found' });
		}
	});

	app.post('/api/v1/services/:serviceId/action', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageContainers');
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const parsed = z.object({ action: z.enum(['start', 'stop', 'restart']) }).safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: 'Invalid action' });
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		const affected = await gitEngine.runServiceAction(serviceId, parsed.data.action);
		return { ok: true, affected };
	});

	app.get('/api/v1/services/:serviceId/deployments', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		return { deployments: gitEngine.listDeployments({ serviceId }) };
	});

	app.get('/api/v1/deployments/:deployId', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { deployId } = req.params as { deployId: string };
		const deployment = gitEngine.getDeployment(deployId);
		if (!deployment) return reply.code(404).send({ error: 'Deployment not found' });
		const access = gitEngine.canUserAccessService(user, deployment.serviceId);
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		const logs = gitEngine.readDeploymentLogs(deployId);
		return { deployment, logs };
	});

	app.get('/ws/deployments/:deployId/logs', { websocket: true }, async (socket, req) => {
		const token = auth.extractToken(req);
		const user = token ? await auth.verifyUserToken(token) : null;
		if (!user || (user.role !== 'owner' && !user.permissions.viewLogs)) {
			socket.close(4001, 'Unauthorized');
			return;
		}
		const { deployId } = req.params as { deployId: string };
		const deployment = gitEngine.getDeployment(deployId);
		if (deployment && !gitEngine.canUserAccessService(user, deployment.serviceId).allowed) {
			socket.close(4003, 'Forbidden');
			return;
		}
		if (!deployment && user.role !== 'owner' && user.role !== 'admin') {
			socket.close(4004, 'Not found');
			return;
		}
		const unsub = gitEngine.subscribeDeploymentLogs(
			deployId,
			(event) => {
				if (socket.readyState === 1) {
					socket.send(JSON.stringify({ type: 'log', event }));
				}
			},
			(record) => {
				if (socket.readyState === 1) {
					socket.send(JSON.stringify({ type: 'done', deployment: record }));
				}
			}
		);
		socket.on('close', () => unsub());
	});

	// Public Git webhook endpoint (authenticated by per-service HMAC-SHA256 secret)
	app.post('/api/v1/webhooks/git/:serviceId', async (req, reply) => {
		const { serviceId } = req.params as { serviceId: string };
		const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
		const valid = gitEngine.verifyWebhookSignature(serviceId, rawBody, req.headers);
		if (!valid) {
			return reply.code(401).send({ error: 'Invalid webhook signature' });
		}
		const deployment = gitEngine.triggerDeploy(serviceId, 'webhook');
		return reply.code(202).send({ ok: true, deployment });
	});
}
