import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PanelAuthService } from '../auth/service.js';
import type { PulseHeadlessSupervisor } from '../bridge/headless-supervisor.js';
import type { PulseBridge } from '../bridge/pulse-bridge.js';
import type { PanelDaemonConfig } from '../config.js';

interface PulseSetupSession {
	token: string;
	username: string;
	password: string;
	userId: string;
	displayName?: string;
	apiBaseUrl: string;
	relayWsUrl: string;
	expiresAt: number;
}

function detectLanIp(): string | undefined {
	const ifaces = os.networkInterfaces();
	for (const entries of Object.values(ifaces)) {
		for (const item of entries || []) {
			if (item.family === 'IPv4' && !item.internal) return item.address;
		}
	}
	return undefined;
}

export async function registerPulseRoutes(
	app: FastifyInstance,
	deps: {
		config: PanelDaemonConfig;
		auth: PanelAuthService;
		pulseBridge: PulseBridge;
		headlessSupervisor: PulseHeadlessSupervisor;
	}
): Promise<void> {
	let setupSession: PulseSetupSession | null = null;

	const getSession = (): PulseSetupSession | null => {
		if (!setupSession) return null;
		if (Date.now() > setupSession.expiresAt) {
			setupSession = null;
			return null;
		}
		return setupSession;
	};

	app.get('/api/v1/pulse/status', async (req, reply) => {
		if (!(await deps.auth.requireAuth(req, reply))) return;
		return {
			pulse: deps.pulseBridge.getStatus(),
			headless: await deps.headlessSupervisor.getStatus(),
		};
	});

	app.post('/api/v1/pulse/login', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		const parsed = z
			.object({
				username: z.string().trim().min(1),
				password: z.string().min(1),
			})
			.safeParse(req.body);

		if (!parsed.success) {
			return reply.code(400).send({ error: 'Username and password are required' });
		}

		// Always use server-configured Pulse endpoints (official Pulse Cloud by default; PULSE_API_URL / PULSE_RELAY_URL for internal dev/staging)
		const apiBaseUrl = deps.config.defaultPulseApiUrl.replace(/\/+$/, '');
		const relayWsUrl = deps.config.defaultPulseRelayUrl.trim();

		try {
			const loginRes = await fetch(`${apiBaseUrl}/api/auth/login`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ username: parsed.data.username, password: parsed.data.password }),
				signal: AbortSignal.timeout(10_000),
			});
			const loginData = (await loginRes.json().catch(() => ({}))) as {
				token?: string;
				user?: { id: string; username: string; displayName?: string };
				relayUrl?: string;
				error?: string;
			};

			if (!loginRes.ok || !loginData.token || !loginData.user) {
				return reply.code(loginRes.status || 401).send({ error: loginData.error || 'Pulse sign-in failed' });
			}

			const sitesRes = await fetch(`${apiBaseUrl}/api/sites`, {
				headers: { Authorization: `Bearer ${loginData.token}` },
				signal: AbortSignal.timeout(10_000),
			});
			const sitesData = (await sitesRes.json().catch(() => ({ sites: [] }))) as { sites?: Array<{ id: string; name: string }> };

			setupSession = {
				token: loginData.token,
				username: parsed.data.username,
				password: parsed.data.password,
				userId: loginData.user.id,
				displayName: loginData.user.displayName || loginData.user.username,
				apiBaseUrl,
				relayWsUrl: loginData.relayUrl || relayWsUrl,
				expiresAt: Date.now() + 15 * 60_000,
			};

			return {
				user: loginData.user,
				sites: sitesData.sites || [],
				apiBaseUrl: setupSession.apiBaseUrl,
				relayWsUrl: setupSession.relayWsUrl,
			};
		} catch (err) {
			return reply.code(502).send({ error: err instanceof Error ? `Could not reach Pulse at ${apiBaseUrl}: ${err.message}` : 'Pulse unreachable' });
		}
	});

	app.post('/api/v1/pulse/enroll', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		const session = getSession();
		if (!session) {
			return reply.code(401).send({ error: 'Pulse login session expired. Sign in again.' });
		}

		const parsed = z
			.object({
				serverName: z.string().trim().min(1).max(100).optional(),
				siteId: z.string().optional(),
				siteName: z.string().optional(),
				panelPublicUrl: z.string().trim().max(255).optional(),
				alsoEnrollHeadless: z.boolean().default(true),
			})
			.safeParse(req.body);

		if (!parsed.success) {
			return reply.code(400).send({ error: 'Invalid enrollment options' });
		}

		const serverName = parsed.data.serverName || os.hostname();
		const lanIp = detectLanIp();

		try {
			const enrollRes = await fetch(`${session.apiBaseUrl}/api/servers/enroll`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${session.token}`,
				},
				body: JSON.stringify({
					name: serverName,
					hostname: os.hostname(),
					siteId: parsed.data.siteId || undefined,
					hostIp: lanIp,
					lanIp,
					panelPort: deps.config.port,
					panelPublicUrl: parsed.data.panelPublicUrl || undefined,
					headlessPort: deps.config.pulseHeadlessPort,
					os: process.platform === 'linux' ? 'linux' : process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'unknown',
					osVersion: os.release(),
				}),
				signal: AbortSignal.timeout(10_000),
			});

			const enrolled = (await enrollRes.json().catch(() => ({}))) as {
				server?: { id: string; name: string; siteId?: string };
				serverToken?: string;
				relayUrl?: string;
				error?: string;
			};

			if (!enrollRes.ok || !enrolled.server) {
				return reply.code(enrollRes.status || 500).send({ error: enrolled.error || 'Server enrollment failed on Pulse' });
			}

			const effectiveRelay = enrolled.relayUrl || session.relayWsUrl;

			deps.pulseBridge.saveLink({
				apiBaseUrl: session.apiBaseUrl,
				relayWsUrl: effectiveRelay,
				userId: session.userId,
				username: session.displayName || session.username,
				serverId: enrolled.server.id,
				siteId: parsed.data.siteId || enrolled.server.siteId,
				siteName: parsed.data.siteName,
				serverName: enrolled.server.name,
				panelPort: deps.config.port,
				panelPublicUrl: parsed.data.panelPublicUrl || undefined,
				serverToken: enrolled.serverToken,
			});

			let headlessEnroll: { ok: boolean; error?: string } | undefined;
			if (parsed.data.alsoEnrollHeadless && parsed.data.siteId) {
				headlessEnroll = await deps.headlessSupervisor.enrollCompanion({
					username: session.username,
					password: session.password,
					apiBaseUrl: session.apiBaseUrl,
					relayWsUrl: effectiveRelay,
					siteId: parsed.data.siteId,
					siteName: parsed.data.siteName,
					name: serverName,
				});
			}

			setupSession = null;

			return {
				ok: true,
				pulse: deps.pulseBridge.getStatus(),
				headlessEnroll,
			};
		} catch (err) {
			return reply.code(502).send({ error: err instanceof Error ? err.message : 'Failed to enroll with Pulse' });
		}
	});

	app.post('/api/v1/pulse/reconnect', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		deps.pulseBridge.restart();
		return { ok: true, pulse: deps.pulseBridge.getStatus() };
	});

	app.post('/api/v1/pulse/unlink', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		deps.pulseBridge.unlink();
		return { ok: true, pulse: deps.pulseBridge.getStatus() };
	});

	// Companion Pulse Headless (:4050) lifecycle endpoints
	app.get('/api/v1/pulse/headless/status', async (req, reply) => {
		if (!(await deps.auth.requireAuth(req, reply))) return;
		return { headless: await deps.headlessSupervisor.getStatus() };
	});

	app.post('/api/v1/pulse/headless/start', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		void deps.headlessSupervisor.start();
		return { ok: true, headless: await deps.headlessSupervisor.getStatus() };
	});

	app.post('/api/v1/pulse/headless/restart', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		void deps.headlessSupervisor.restart();
		return { ok: true, headless: await deps.headlessSupervisor.getStatus() };
	});

	app.post('/api/v1/pulse/headless/stop', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		deps.headlessSupervisor.stop();
		return { ok: true, headless: await deps.headlessSupervisor.getStatus() };
	});

	app.get('/api/v1/pulse/headless/update', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		const update = await deps.headlessSupervisor.getUpdateStatus();
		return { update };
	});

	app.post('/api/v1/pulse/headless/update', async (req, reply) => {
		if (!(await deps.auth.requirePermission(req, reply, 'manageSettings'))) return;
		const result = deps.headlessSupervisor.triggerUpdate();
		return reply.code(result.ok ? 202 : 400).send(result);
	});
}
