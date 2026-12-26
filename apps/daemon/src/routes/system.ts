import crypto from 'node:crypto';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PanelAuthService } from '../auth/service.js';
import type { PulseHeadlessSupervisor } from '../bridge/headless-supervisor.js';
import type { PulseBridge } from '../bridge/pulse-bridge.js';
import type { PanelDaemonConfig } from '../config.js';
import type { DockerAdapter } from '../docker/adapter.js';
import type { GitDeployEngine } from '../git/engine.js';
import type { HostMetricsSampler } from '../metrics/sampler.js';
import type { PanelUpdaterService } from '../updater/service.js';

export async function registerSystemRoutes(
	app: FastifyInstance,
	deps: {
		config: PanelDaemonConfig;
		auth: PanelAuthService;
		docker: DockerAdapter;
		gitEngine: GitDeployEngine;
		metrics: HostMetricsSampler;
		updater: PanelUpdaterService;
		pulseBridge: PulseBridge;
		headlessSupervisor: PulseHeadlessSupervisor;
	}
): Promise<void> {
	const bootId = crypto.randomUUID();

	app.get('/api/v1/health', async () => {
		return {
			ok: true,
			service: 'xernerx-panel',
			version: deps.updater.getCurrentVersion(),
			bootId,
			timestamp: new Date().toISOString(),
		};
	});

	app.get('/api/v1/system/info', async (req, reply) => {
		const user = await deps.auth.requireAuth(req, reply);
		if (!user) return;
		const docker = await deps.docker.getHostInfo();
		const totalMem = os.totalmem();
		const freeMem = os.freemem();
		const usedMem = Math.max(0, totalMem - freeMem);
		const projects = deps.gitEngine.listProjects();
		const services = deps.gitEngine.listServices();
		const deployments = deps.gitEngine.listDeployments().slice(0, 10);
		const pulse = deps.pulseBridge.getStatus();
		const headless = await deps.headlessSupervisor.getStatus();
		const settings = deps.auth.getServerSettings();

		return {
			version: deps.updater.getCurrentVersion(),
			user,
			settings,
			host: {
				hostname: settings.serverName || os.hostname(),
				rawHostname: os.hostname(),
				platform: process.platform,
				arch: process.arch,
				release: os.release(),
				uptimeSeconds: Math.round(os.uptime()),
				cpus: os.cpus().length,
				loadAvg: os.loadavg(),
				memoryTotalBytes: totalMem,
				memoryUsedBytes: usedMem,
				memoryPercent: totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0,
				panelPort: deps.config.port,
				headlessPort: deps.config.pulseHeadlessPort,
			},
			docker,
			metrics: deps.metrics.getSnapshot(),
			projectsCount: projects.length,
			servicesCount: services.length,
			projects: projects.slice(0, 6),
			recentDeployments: deployments,
			pulse,
			headless,
		};
	});

	app.get('/api/v1/system/metrics', async (req, reply) => {
		if (!(await deps.auth.requireAuth(req, reply))) return;
		return { metrics: deps.metrics.getSnapshot() };
	});

	app.get('/api/v1/system/update', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		const query = req.query as { check?: string } | undefined;
		const status = await deps.updater.getStatus({ fetchRemote: query?.check === '1' || query?.check === 'true' });
		return { update: status };
	});

	app.post('/api/v1/system/update', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		const body = (req.body || {}) as { force?: boolean };
		const result = await deps.updater.triggerUpdate({ force: Boolean(body.force) });
		return reply.code(result.ok ? 202 : 400).send(result);
	});

	app.patch('/api/v1/system/settings', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		const parsed = z
			.object({
				serverName: z.string().trim().min(1).max(100).optional(),
				cloudflareDomain: z.string().trim().max(255).nullable().optional(),
			})
			.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: 'Invalid server settings' });
		const next = deps.auth.saveServerSettings({
			...(parsed.data.serverName ? { serverName: parsed.data.serverName } : {}),
			...(parsed.data.cloudflareDomain !== undefined
				? {
						cloudflareDomain: parsed.data.cloudflareDomain
							? parsed.data.cloudflareDomain
									.replace(/^https?:\/\//i, '')
									.replace(/\/.*$/, '')
									.toLowerCase()
							: undefined,
					}
				: {}),
		});
		deps.pulseBridge.updateLinkedServerMeta({
			serverName: next.serverName,
			panelPublicUrl: next.cloudflareDomain ? `https://${next.cloudflareDomain}` : null,
		});
		return { ok: true, settings: next };
	});
}
