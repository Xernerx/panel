import os from 'node:os';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getClientIp, getSessionCookieOptions, SlidingWindowRateLimiter } from '../auth/security.js';
import { SESSION_COOKIE_NAME, type PanelAuthService } from '../auth/service.js';
import type { PulseHeadlessSupervisor } from '../bridge/headless-supervisor.js';
import type { PulseBridge } from '../bridge/pulse-bridge.js';
import type { PanelDaemonConfig } from '../config.js';

interface TransientSetupPulseSession {
	token: string;
	username: string;
	password: string;
	userId: string;
	displayName: string;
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

function normalizeCloudflareDomain(raw?: string): string | undefined {
	if (!raw?.trim()) return undefined;
	return raw
		.trim()
		.replace(/^https?:\/\//i, '')
		.replace(/\/.*$/, '')
		.toLowerCase();
}

export async function registerSetupRoutes(
	app: FastifyInstance,
	deps: {
		config: PanelDaemonConfig;
		auth: PanelAuthService;
		pulseBridge: PulseBridge;
		headlessSupervisor: PulseHeadlessSupervisor;
	}
): Promise<void> {
	let setupPulseSession: TransientSetupPulseSession | null = null;
	const verifySshRateLimiter = new SlidingWindowRateLimiter(5, 15 * 60_000);

	const getSetupPulseSession = (): TransientSetupPulseSession | null => {
		if (!setupPulseSession) return null;
		if (Date.now() > setupPulseSession.expiresAt) {
			setupPulseSession = null;
			return null;
		}
		return setupPulseSession;
	};

	const requireBootstrap = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
		if (deps.auth.isSetupCompleted()) {
			reply.code(409).send({ error: 'Panel setup is already completed' });
			return false;
		}
		const token = deps.auth.extractToken(req);
		if (!token || !(await deps.auth.verifyBootstrapToken(token))) {
			reply.code(401).send({ error: 'SSH verification required first' });
			return false;
		}
		return true;
	};

	app.get('/api/v1/setup/status', async () => {
		const settings = deps.auth.getServerSettings();
		const owner = deps.auth.getOwner();
		return {
			setupCompleted: deps.auth.isSetupCompleted(),
			hasOwner: Boolean(owner),
			ownerAuthType: owner?.authType ?? null,
			sshAuthAvailable: deps.auth.canUseSshBootstrap(),
			defaultSshUser: 'root',
			defaultServerName: settings.serverName || os.hostname(),
			cloudflareDomain: settings.cloudflareDomain || '',
			defaultPulseApiUrl: deps.config.defaultPulseApiUrl,
			defaultPulseRelayUrl: deps.config.defaultPulseRelayUrl,
			headlessPort: deps.config.pulseHeadlessPort,
			panelPort: deps.config.port,
		};
	});

	// STEP 1: Verify Host SSH Password (or fallback bootstrap token on non-Linux)
	app.post('/api/v1/setup/verify-ssh', async (req, reply) => {
		if (deps.auth.isSetupCompleted()) {
			return reply.code(409).send({ error: 'Panel setup is already completed' });
		}
		const ip = getClientIp(req);
		const limit = verifySshRateLimiter.consume(ip);
		if (!limit.allowed) {
			reply.header('Retry-After', String(limit.retryAfterSec));
			return reply.code(429).send({ error: `Too many verification attempts. Try again in ${limit.retryAfterSec}s.` });
		}
		const parsed = z
			.object({
				username: z.string().trim().max(64).default('root'),
				password: z.string().min(1, 'SSH password is required').max(256),
			})
			.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Password is required' });
		}

		const verified = await deps.auth.verifyBootstrapCredentials(parsed.data.username, parsed.data.password);
		if (!verified.ok) {
			return reply.code(401).send({ error: verified.error || 'Invalid SSH password' });
		}
		verifySshRateLimiter.reset(ip);

		const bootstrapToken = await deps.auth.issueBootstrapToken(parsed.data.username);
		return {
			ok: true,
			bootstrapToken,
			hasOwner: deps.auth.hasOwner(),
			owner: deps.auth.getOwner(),
		};
	});

	// STEP 2: Create Owner account (Local OR Xernerx Pulse account)
	app.post('/api/v1/setup/create-owner', async (req, reply) => {
		if (!(await requireBootstrap(req, reply))) return;

		const parsed = z
			.discriminatedUnion('authType', [
				z.object({
					authType: z.literal('local'),
					username: z
						.string()
						.trim()
						.min(2, 'Username must be at least 2 characters')
						.max(64)
						.regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, ., _, or -'),
					displayName: z.string().trim().max(100).optional(),
					password: z.string().min(8, 'Password must be at least 8 characters').max(128),
				}),
				z.object({
					authType: z.literal('pulse'),
					username: z.string().trim().min(1, 'Pulse username is required').max(64),
					password: z.string().min(1, 'Pulse password is required').max(128),
				}),
			])
			.safeParse(req.body);

		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid owner details' });
		}

		if (parsed.data.authType === 'local') {
			setupPulseSession = null;
			const owner = deps.auth.createOwnerLocal({
				username: parsed.data.username,
				displayName: parsed.data.displayName,
				password: parsed.data.password,
			});
			return {
				ok: true,
				owner,
				pulseConnected: false,
				pulseSites: [],
			};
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

			setupPulseSession = {
				token: loginData.token,
				username: loginData.user.username,
				password: parsed.data.password,
				userId: loginData.user.id,
				displayName: loginData.user.displayName || loginData.user.username,
				apiBaseUrl,
				relayWsUrl: loginData.relayUrl || relayWsUrl,
				expiresAt: Date.now() + 20 * 60_000,
			};

			const owner = deps.auth.createOwnerPulse({
				username: loginData.user.username,
				displayName: loginData.user.displayName || loginData.user.username,
				pulseUserId: loginData.user.id,
				pulseApiBaseUrl: apiBaseUrl,
			});

			return {
				ok: true,
				owner,
				pulseConnected: true,
				pulseApiBaseUrl: setupPulseSession.apiBaseUrl,
				pulseRelayWsUrl: setupPulseSession.relayWsUrl,
				pulseSites: sitesData.sites || [],
			};
		} catch (err) {
			return reply.code(502).send({ error: err instanceof Error ? `Could not reach Pulse at ${apiBaseUrl}: ${err.message}` : 'Pulse unreachable' });
		}
	});

	// STEP 3 Helper: Allow a Local owner to optionally sign into Pulse during Step 3
	app.post('/api/v1/setup/pulse-login', async (req, reply) => {
		if (!(await requireBootstrap(req, reply))) return;
		const parsed = z
			.object({
				username: z.string().trim().min(1),
				password: z.string().min(1),
			})
			.safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: 'Pulse username and password are required' });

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
				return reply.code(loginRes.status || 401).send({ error: loginData.error || 'Pulse login failed' });
			}
			const sitesRes = await fetch(`${apiBaseUrl}/api/sites`, {
				headers: { Authorization: `Bearer ${loginData.token}` },
				signal: AbortSignal.timeout(10_000),
			});
			const sitesData = (await sitesRes.json().catch(() => ({ sites: [] }))) as { sites?: Array<{ id: string; name: string }> };

			setupPulseSession = {
				token: loginData.token,
				username: loginData.user.username,
				password: parsed.data.password,
				userId: loginData.user.id,
				displayName: loginData.user.displayName || loginData.user.username,
				apiBaseUrl,
				relayWsUrl: loginData.relayUrl || relayWsUrl,
				expiresAt: Date.now() + 20 * 60_000,
			};

			return {
				ok: true,
				user: loginData.user,
				sites: sitesData.sites || [],
				apiBaseUrl: setupPulseSession.apiBaseUrl,
				relayWsUrl: setupPulseSession.relayWsUrl,
			};
		} catch (err) {
			return reply.code(502).send({ error: err instanceof Error ? err.message : 'Pulse unreachable' });
		}
	});

	// STEP 3 Helper: Create a Pulse Site directly from the Setup Wizard
	app.post('/api/v1/setup/pulse-create-site', async (req, reply) => {
		if (!(await requireBootstrap(req, reply))) return;
		const session = getSetupPulseSession();
		if (!session) return reply.code(401).send({ error: 'Sign in to Pulse first' });
		const parsed = z.object({ name: z.string().trim().min(1).max(100) }).safeParse(req.body);
		if (!parsed.success) return reply.code(400).send({ error: 'Site name is required' });

		const res = await fetch(`${session.apiBaseUrl}/api/sites`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
			body: JSON.stringify({ name: parsed.data.name }),
			signal: AbortSignal.timeout(10_000),
		});
		const data = (await res.json().catch(() => ({}))) as { site?: { id: string; name: string }; error?: string };
		if (!res.ok || !data.site) {
			return reply.code(res.status || 500).send({ error: data.error || 'Failed to create site' });
		}
		return reply.code(201).send({ site: data.site });
	});

	// STEP 3: Finalize Setup (Server Name, Cloudflare Domain, Auto-Setup Pulse Headless :4050)
	app.post('/api/v1/setup/complete', async (req, reply) => {
		if (!(await requireBootstrap(req, reply))) return;
		const owner = deps.auth.getOwner();
		if (!owner) {
			return reply.code(400).send({ error: 'Create an owner user first (Step 2)' });
		}

		const parsed = z
			.object({
				serverName: z.string().trim().min(1, 'Server name is required').max(100),
				cloudflareDomain: z.string().trim().max(255).optional(),
				pulseMode: z.enum(['pulse', 'localhost']).default('localhost'),
				siteId: z.string().optional(),
				siteName: z.string().optional(),
			})
			.safeParse(req.body);

		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid setup settings' });
		}

		const serverName = parsed.data.serverName;
		const cloudflareDomain = normalizeCloudflareDomain(parsed.data.cloudflareDomain);
		const panelPublicUrl = cloudflareDomain ? `https://${cloudflareDomain}` : undefined;

		let headlessEnroll: { ok: boolean; error?: string } | undefined;
		let panelEnroll: { ok: boolean; error?: string } | undefined;

		const pulseSession = getSetupPulseSession();
		if (parsed.data.pulseMode === 'pulse' && pulseSession) {
			// 1. Automatically enroll Pulse Headless companion (:4050)
			if (parsed.data.siteId) {
				headlessEnroll = await deps.headlessSupervisor.enrollCompanion({
					username: pulseSession.username,
					password: pulseSession.password,
					apiBaseUrl: pulseSession.apiBaseUrl,
					relayWsUrl: pulseSession.relayWsUrl,
					siteId: parsed.data.siteId,
					siteName: parsed.data.siteName,
					name: serverName,
				});
			}

			// 2. Also enroll Panel directly into Pulse Servers API (gracefully handles older Pulse Cloud instances)
			try {
				const lanIp = detectLanIp();
				const enrollRes = await fetch(`${pulseSession.apiBaseUrl}/api/servers/enroll`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${pulseSession.token}`,
					},
					body: JSON.stringify({
						name: serverName,
						hostname: os.hostname(),
						siteId: parsed.data.siteId || undefined,
						hostIp: lanIp,
						lanIp,
						panelPort: deps.config.port,
						panelPublicUrl,
						headlessPort: deps.config.pulseHeadlessPort,
						os: process.platform === 'linux' ? 'linux' : process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'unknown',
						osVersion: os.release(),
					}),
					signal: AbortSignal.timeout(10_000),
				});
				if (enrollRes.ok) {
					const enrolled = (await enrollRes.json()) as {
						server?: { id: string; name: string; siteId?: string };
						serverToken?: string;
						relayUrl?: string;
					};
					if (enrolled.server) {
						deps.pulseBridge.saveLink({
							apiBaseUrl: pulseSession.apiBaseUrl,
							relayWsUrl: enrolled.relayUrl || pulseSession.relayWsUrl,
							userId: pulseSession.userId,
							username: pulseSession.displayName,
							serverId: enrolled.server.id,
							siteId: parsed.data.siteId || enrolled.server.siteId,
							siteName: parsed.data.siteName,
							serverName: enrolled.server.name,
							panelPort: deps.config.port,
							panelPublicUrl,
							serverToken: enrolled.serverToken,
						});
						panelEnroll = { ok: true };
					}
				} else {
					panelEnroll = { ok: false, error: `Pulse Servers API returned ${enrollRes.status} (Pulse Headless enrolled via Devices)` };
				}
			} catch (err) {
				panelEnroll = { ok: false, error: err instanceof Error ? err.message : 'Panel server enrollment skipped' };
			}
		}

		setupPulseSession = null;

		const settings = deps.auth.saveServerSettings({
			serverName,
			cloudflareDomain,
			setupCompleted: true,
			setupCompletedAt: new Date().toISOString(),
		});

		const token = await deps.auth.issueUserToken(owner);
		reply.setCookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions(req));

		return {
			ok: true,
			token,
			user: owner,
			settings,
			headlessEnroll,
			panelEnroll,
		};
	});
}
