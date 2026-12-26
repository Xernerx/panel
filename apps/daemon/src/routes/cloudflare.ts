import type { FastifyInstance } from 'fastify';
import { ConnectCloudflareInputSchema, CreateServiceDomainInputSchema, SetupCloudflareTunnelInputSchema, UpdateServiceDomainInputSchema } from '@xernerx/panel-shared';
import type { PanelAuthService } from '../auth/service.js';
import type { PulseBridge } from '../bridge/pulse-bridge.js';
import { CloudflareTunnelError, type CloudflareTunnelService } from '../cloudflare/service.js';
import type { GitDeployEngine } from '../git/engine.js';

function handleCfError(err: unknown): { code: number; error: string } {
	if (err instanceof CloudflareTunnelError) {
		return { code: err.statusCode, error: err.message };
	}
	return { code: 500, error: err instanceof Error ? err.message : 'Cloudflare Tunnel operation failed' };
}

export async function registerCloudflareRoutes(
	app: FastifyInstance,
	auth: PanelAuthService,
	cloudflare: CloudflareTunnelService,
	gitEngine: GitDeployEngine,
	pulseBridge?: PulseBridge
): Promise<void> {
	// -------------------------------------------------------------------------
	// Server-level Cloudflare Tunnel configuration
	// -------------------------------------------------------------------------

	app.get('/api/v1/cloudflare/status', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const status = await cloudflare.getStatus();
		return { status };
	});

	app.get('/api/v1/cloudflare/resources', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageSettings');
		if (!user) return;
		try {
			return await cloudflare.listConnectedResources();
		} catch (err) {
			const e = handleCfError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/cloudflare/connect', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageSettings');
		if (!user) return;
		const parsed = ConnectCloudflareInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid API token' });
		}
		try {
			return await cloudflare.connect(parsed.data.apiToken);
		} catch (err) {
			const e = handleCfError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/cloudflare/tunnel/setup', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageSettings');
		if (!user) return;
		const parsed = SetupCloudflareTunnelInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid tunnel configuration' });
		}
		try {
			const status = await cloudflare.setupTunnel(parsed.data);
			if (parsed.data.exposePanelHost !== undefined) {
				const cleanHost = status.exposePanelHost?.trim().toLowerCase();
				auth.saveServerSettings({ cloudflareDomain: cleanHost || undefined });
				pulseBridge?.updateLinkedServerMeta({
					panelPublicUrl: cleanHost ? `https://${cleanHost}` : null,
				});
			}
			return { status };
		} catch (err) {
			const e = handleCfError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/cloudflare/tunnel/restart', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageSettings');
		if (!user) return;
		try {
			const status = await cloudflare.restartTunnel();
			return { status };
		} catch (err) {
			const e = handleCfError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/cloudflare/tunnel/sync', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageSettings');
		if (!user) return;
		try {
			const status = await cloudflare.syncTunnel();
			return { status };
		} catch (err) {
			const e = handleCfError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.post('/api/v1/cloudflare/disconnect', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageSettings');
		if (!user) return;
		await cloudflare.disconnect();
		return { ok: true, status: await cloudflare.getStatus() };
	});

	// -------------------------------------------------------------------------
	// Per-Service Domains (routed directly through xernerx-cloudflared)
	// -------------------------------------------------------------------------

	app.get('/api/v1/services/:serviceId/domains', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		return { domains: cloudflare.listDomains(serviceId) };
	});

	app.post('/api/v1/services/:serviceId/domains', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { serviceId } = req.params as { serviceId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		const parsed = CreateServiceDomainInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid domain input' });
		}
		try {
			const domain = await cloudflare.createDomain(serviceId, parsed.data);
			return reply.code(201).send({ domain });
		} catch (err) {
			const e = handleCfError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.patch('/api/v1/services/:serviceId/domains/:domainId', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { serviceId, domainId } = req.params as { serviceId: string; domainId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		const parsed = UpdateServiceDomainInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid domain update' });
		}
		try {
			const domain = await cloudflare.updateDomain(serviceId, domainId, parsed.data);
			return { domain };
		} catch (err) {
			const e = handleCfError(err);
			return reply.code(e.code).send({ error: e.error });
		}
	});

	app.delete('/api/v1/services/:serviceId/domains/:domainId', async (req, reply) => {
		const user = await auth.requirePermission(req, reply, 'manageProjects');
		if (!user) return;
		const { serviceId, domainId } = req.params as { serviceId: string; domainId: string };
		const access = gitEngine.canUserAccessService(user, serviceId);
		if (!access.found) return reply.code(404).send({ error: 'Service not found' });
		if (!access.allowed) return reply.code(403).send({ error: 'No access to this project' });
		const ok = await cloudflare.deleteDomain(serviceId, domainId);
		if (!ok) return reply.code(404).send({ error: 'Domain not found' });
		return { ok: true };
	});
}
