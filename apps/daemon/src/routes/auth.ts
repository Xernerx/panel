import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getClientIp, getSessionCookieOptions, isHttpsRequest, SlidingWindowRateLimiter } from '../auth/security.js';
import { SESSION_COOKIE_NAME, type PanelAuthService } from '../auth/service.js';

const LoginSchema = z.object({
	username: z.string().trim().min(1, 'Username is required').max(64),
	password: z.string().min(1, 'Password is required').max(128),
});

const ChangePasswordSchema = z.object({
	currentPassword: z.string().min(1),
	newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});

export async function registerAuthRoutes(app: FastifyInstance, auth: PanelAuthService): Promise<void> {
	const loginRateLimiter = new SlidingWindowRateLimiter(10, 15 * 60_000);
	app.get('/api/v1/auth/status', async (req) => {
		const setupCompleted = auth.isSetupCompleted();
		const hasOwner = auth.hasOwner();
		const sshAuthAvailable = auth.canUseSshBootstrap();
		const settings = auth.getServerSettings();

		if (!setupCompleted) {
			return {
				initialized: false,
				setupCompleted: false,
				hasOwner,
				sshAuthAvailable,
				authenticated: false,
				user: null,
				settings,
			};
		}

		const user = await auth.resolveUser(req);
		return {
			initialized: true,
			setupCompleted: true,
			hasOwner,
			sshAuthAvailable,
			authenticated: Boolean(user),
			user,
			settings,
		};
	});

	app.post('/api/v1/auth/login', async (req, reply) => {
		if (!auth.isSetupCompleted()) {
			return reply.code(400).send({ error: 'Setup required before login', setupRequired: true });
		}
		const ip = getClientIp(req);
		const limit = loginRateLimiter.consume(ip);
		if (!limit.allowed) {
			reply.header('Retry-After', String(limit.retryAfterSec));
			return reply.code(429).send({ error: `Too many login attempts. Try again in ${limit.retryAfterSec}s.` });
		}
		const parsed = LoginSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Username and password are required' });
		}
		const result = await auth.authenticateUser(parsed.data.username, parsed.data.password);
		if (!result.ok) {
			return reply.code(401).send({ error: result.error });
		}
		loginRateLimiter.reset(ip);
		const token = await auth.issueUserToken(result.user);
		reply.setCookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions(req));
		return { ok: true, token, user: result.user };
	});

	app.post('/api/v1/auth/pulse-sso', async (req, reply) => {
		if (!auth.isSetupCompleted()) {
			return reply.code(400).send({ error: 'Setup required before SSO', setupRequired: true });
		}
		const parsed = z.object({ pulseToken: z.string().min(10).max(4096) }).safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: 'Missing Pulse token' });
		}
		const result = await auth.authenticatePulseToken(parsed.data.pulseToken);
		if (!result.ok) {
			return reply.code(401).send({ error: result.error });
		}
		const token = await auth.issueUserToken(result.user);
		reply.setCookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions(req));
		return { ok: true, token, user: result.user };
	});

	app.post('/api/v1/auth/logout', async (req, reply) => {
		reply.clearCookie(SESSION_COOKIE_NAME, { path: '/', secure: isHttpsRequest(req) });
		return { ok: true };
	});

	app.post('/api/v1/auth/change-password', async (req, reply) => {
		const user = await auth.requireAuth(req, reply);
		if (!user) return;
		const parsed = ChangePasswordSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid input' });
		}
		const res = auth.changeLocalPassword(user.id, parsed.data.currentPassword, parsed.data.newPassword);
		if (!res.ok) {
			return reply.code(400).send({ error: res.error });
		}
		return { ok: true };
	});
}
