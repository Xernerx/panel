import type { FastifyInstance } from 'fastify';
import { BulkUpsertEnvInputSchema, ImportDotEnvInputSchema } from '@xernerx/panel-shared';
import type { PanelAuthService } from '../auth/service.js';
import type { EnvVaultService } from '../env/service.js';
import type { GitDeployEngine } from '../git/engine.js';

export async function registerEnvRoutes(app: FastifyInstance, auth: PanelAuthService, envService: EnvVaultService, gitEngine: GitDeployEngine): Promise<void> {
	app.get('/api/v1/services/:id/env', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageEnv'))) return;
		const { id } = req.params as { id: string };
		if (!gitEngine.getService(id)) return reply.code(404).send({ error: 'Service not found' });
		const query = req.query as { reveal?: string } | undefined;
		return { variables: envService.list(id, query?.reveal === 'true') };
	});

	app.post('/api/v1/services/:id/env/:envId/reveal', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageEnv'))) return;
		const { id, envId } = req.params as { id: string; envId: string };
		const item = envService.revealOne(id, envId);
		if (!item) return reply.code(404).send({ error: 'Variable not found' });
		return { variable: item };
	});

	app.put('/api/v1/services/:id/env', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageEnv'))) return;
		const { id } = req.params as { id: string };
		if (!gitEngine.getService(id)) return reply.code(404).send({ error: 'Service not found' });
		const parsed = BulkUpsertEnvInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid env variables', details: parsed.error.flatten() });
		}
		const variables = envService.upsertMany(id, parsed.data.items);
		gitEngine.markEnvDirty(id);
		return { variables };
	});

	app.post('/api/v1/services/:id/env/import', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageEnv'))) return;
		const { id } = req.params as { id: string };
		if (!gitEngine.getService(id)) return reply.code(404).send({ error: 'Service not found' });
		const parsed = ImportDotEnvInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid .env payload' });
		}
		const result = envService.importDotEnv(id, parsed.data.content, {
			defaultSecret: parsed.data.defaultSecret,
			defaultScope: parsed.data.defaultScope,
			overwrite: parsed.data.overwrite,
		});
		if (result.imported > 0) gitEngine.markEnvDirty(id);
		return result;
	});

	app.get('/api/v1/services/:id/env/export', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageEnv'))) return;
		const { id } = req.params as { id: string };
		const service = gitEngine.getService(id);
		if (!service) return reply.code(404).send({ error: 'Service not found' });
		const content = envService.exportDotEnv(id, 'all');
		return { filename: `${service.slug}.env`, content };
	});

	app.delete('/api/v1/services/:id/env/:envId', async (req, reply) => {
		if (!(await auth.requirePermission(req, reply, 'manageEnv'))) return;
		const { id, envId } = req.params as { id: string; envId: string };
		const deleted = envService.deleteOne(id, envId);
		if (!deleted) return reply.code(404).send({ error: 'Variable not found' });
		gitEngine.markEnvDirty(id);
		return { ok: true };
	});
}
