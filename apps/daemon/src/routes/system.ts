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
				defaultGitToken: z.string().trim().max(500).nullable().optional(),
				defaultGitUsername: z.string().trim().max(100).nullable().optional(),
			})
			.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: 'Invalid server settings' });
		let next = deps.auth.saveServerSettings({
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
		if (parsed.data.defaultGitToken !== undefined || parsed.data.defaultGitUsername !== undefined) {
			next = deps.auth.setDefaultGitCredentials({
				token: parsed.data.defaultGitToken,
				username: parsed.data.defaultGitUsername,
			});
		}
		deps.pulseBridge.updateLinkedServerMeta({
			serverName: next.serverName,
			panelPublicUrl: next.cloudflareDomain ? `https://${next.cloudflareDomain}` : null,
		});
		return { ok: true, settings: next };
	});

	app.post('/api/v1/system/git/test', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		const parsed = z
			.object({
				token: z.string().trim().max(500).optional(),
			})
			.safeParse(req.body || {});
		if (!parsed.success) return reply.code(400).send({ error: 'Invalid payload' });
		const token = parsed.data.token || deps.auth.getDefaultGitCredentials().token;
		if (!token) {
			return reply.code(400).send({ ok: false, error: 'No Git PAT provided or configured on this server.' });
		}
		try {
			const res = await fetch('https://api.github.com/user', {
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: 'application/vnd.github+json',
					'User-Agent': 'Xernerx-Panel',
				},
			});
			if (!res.ok) {
				const errBody = (await res.json().catch(() => ({}))) as { message?: string };
				return reply.code(400).send({
					ok: false,
					error: errBody.message ? `GitHub rejected token (${res.status}): ${errBody.message}` : `GitHub returned HTTP ${res.status}`,
				});
			}
			const data = (await res.json()) as { login?: string; name?: string | null };
			const scopes = res.headers.get('x-oauth-scopes') || undefined;
			return {
				ok: true,
				login: data.login || 'authenticated',
				name: data.name || undefined,
				scopes,
			};
		} catch (err) {
			return reply.code(502).send({ ok: false, error: err instanceof Error ? err.message : 'Could not reach api.github.com' });
		}
	});

	app.get('/api/v1/system/git/github/repos', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageProjects'))) return;
		const { token } = deps.auth.getDefaultGitCredentials();
		if (!token) {
			return { configured: false, repos: [] };
		}
		try {
			const res = await fetch('https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page=100', {
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: 'application/vnd.github+json',
					'User-Agent': 'Xernerx-Panel',
				},
			});
			if (!res.ok) {
				const errBody = (await res.json().catch(() => ({}))) as { message?: string };
				return reply.code(502).send({
					configured: true,
					repos: [],
					error: errBody.message ? `GitHub API (${res.status}): ${errBody.message}` : `GitHub returned HTTP ${res.status}`,
				});
			}
			const list = (await res.json()) as Array<{
				full_name: string;
				name: string;
				private: boolean;
				default_branch: string;
				clone_url: string;
				html_url: string;
				updated_at: string;
				owner?: { login?: string };
			}>;
			return {
				configured: true,
				repos: list.map((r) => ({
					fullName: r.full_name,
					owner: r.owner?.login || r.full_name.split('/')[0] || '',
					name: r.name,
					private: Boolean(r.private),
					defaultBranch: r.default_branch || 'main',
					cloneUrl: r.clone_url,
					htmlUrl: r.html_url,
					updatedAt: r.updated_at,
				})),
			};
		} catch (err) {
			return reply.code(502).send({
				configured: true,
				repos: [],
				error: err instanceof Error ? err.message : 'Could not fetch GitHub repositories',
			});
		}
	});

	app.get('/api/v1/system/git/github/branches', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageProjects'))) return;
		const query = req.query as { repo?: string } | undefined;
		const repo = (query?.repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
		if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repo)) {
			return reply.code(400).send({ error: 'Invalid repository format (expected owner/repo)', branches: [] });
		}
		const { token } = deps.auth.getDefaultGitCredentials();
		const headers: Record<string, string> = {
			Accept: 'application/vnd.github+json',
			'User-Agent': 'Xernerx-Panel',
		};
		if (token) headers.Authorization = `Bearer ${token}`;
		try {
			const res = await fetch(`https://api.github.com/repos/${repo}/branches?per_page=100`, { headers });
			if (!res.ok) {
				const errBody = (await res.json().catch(() => ({}))) as { message?: string };
				return reply.code(res.status === 404 ? 404 : 502).send({
					branches: [],
					error: errBody.message || `GitHub returned HTTP ${res.status}`,
				});
			}
			const list = (await res.json()) as Array<{ name: string; protected?: boolean }>;
			return {
				branches: list.map((b) => ({
					name: b.name,
					protected: Boolean(b.protected),
				})),
			};
		} catch (err) {
			return reply.code(502).send({
				branches: [],
				error: err instanceof Error ? err.message : 'Could not fetch branches',
			});
		}
	});
}
