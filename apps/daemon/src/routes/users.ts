import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateUserInputSchema, UpdateUserInputSchema, type PulseAccessEntry } from '@xernerx/panel-shared';
import type { PanelAuthService } from '../auth/service.js';
import type { GitDeployEngine } from '../git/engine.js';

function buildPulseAccessList(auth: PanelAuthService, gitEngine: GitDeployEngine): PulseAccessEntry[] {
	const admins = new Set(auth.getPulseAdmins());
	const projects = gitEngine.listProjects();
	const owners = new Set(
		auth
			.listUsers()
			.filter((u) => u.authType === 'pulse' && u.role === 'owner')
			.map((u) => u.username.toLowerCase())
	);

	const map = new Map<string, { isAdmin: boolean; projects: Array<{ id: string; name: string }> }>();

	for (const adminUsername of admins) {
		if (owners.has(adminUsername)) continue;
		map.set(adminUsername, { isAdmin: true, projects: [] });
	}

	for (const proj of projects) {
		for (const rawU of proj.allowedPulseUsernames ?? []) {
			const uname = rawU.trim().toLowerCase();
			if (!uname || owners.has(uname)) continue;
			const entry = map.get(uname) ?? { isAdmin: admins.has(uname), projects: [] };
			if (!entry.projects.some((p) => p.id === proj.id)) {
				entry.projects.push({ id: proj.id, name: proj.name });
			}
			map.set(uname, entry);
		}
	}

	return Array.from(map.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([username, info]) => ({
			username,
			isAdmin: info.isAdmin,
			projects: info.projects,
		}));
}

export async function registerUserRoutes(
	app: FastifyInstance,
	auth: PanelAuthService,
	gitEngine: GitDeployEngine,
	hooks?: { onSharesChanged?: (sharedPulseUsernames: string[]) => void }
): Promise<void> {
	app.get('/api/v1/users', async (req, reply) => {
		const actor = await auth.requireAuth(req, reply);
		if (!actor) return;
		if (actor.role !== 'owner' && !actor.permissions.manageUsers && !actor.permissions.manageProjects) {
			return reply.code(403).send({ error: 'Insufficient permissions' });
		}
		const projects = gitEngine.listProjects();
		const users = auth.listUsers();
		const pulseAccess = buildPulseAccessList(auth, gitEngine);
		const pulseAdmins = auth.getPulseAdmins();
		const userProjects: Record<string, Array<{ id: string; name: string }>> = {};
		for (const u of users) {
			userProjects[u.id] = projects.filter((p) => gitEngine.canUserAccessProject(u, p)).map((p) => ({ id: p.id, name: p.name }));
		}
		return {
			users,
			userProjects,
			pulseAccess,
			pulseAdmins,
			sharedPulseUsernames: gitEngine.getAllAllowedPulseUsernames(pulseAdmins),
		};
	});

	app.put('/api/v1/users/pulse-access', async (req, reply) => {
		const actor = await auth.requirePermission(req, reply, 'manageUsers');
		if (!actor) return;
		const parsed = z
			.object({
				username: z.string().trim().min(1).max(64),
				isAdmin: z.boolean(),
			})
			.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: 'Invalid Pulse access payload' });
		}
		const clean = parsed.data.username.replace(/^@/, '').toLowerCase();
		const pulseAdmins = auth.setPulseAdmin(clean, parsed.data.isAdmin);
		const sharedPulseUsernames = gitEngine.getAllAllowedPulseUsernames(pulseAdmins);
		hooks?.onSharesChanged?.(sharedPulseUsernames);
		return {
			ok: true,
			pulseAccess: buildPulseAccessList(auth, gitEngine),
			pulseAdmins,
			sharedPulseUsernames,
		};
	});

	app.delete('/api/v1/users/pulse-access/:username', async (req, reply) => {
		const actor = await auth.requirePermission(req, reply, 'manageUsers');
		if (!actor) return;
		const { username } = req.params as { username: string };
		const clean = username.trim().replace(/^@/, '').toLowerCase();
		const pulseAdmins = auth.setPulseAdmin(clean, false);
		gitEngine.removePulseUsernameFromAllProjects(clean);
		const sharedPulseUsernames = gitEngine.getAllAllowedPulseUsernames(pulseAdmins);
		hooks?.onSharesChanged?.(sharedPulseUsernames);
		return {
			ok: true,
			pulseAccess: buildPulseAccessList(auth, gitEngine),
			pulseAdmins,
			sharedPulseUsernames,
		};
	});

	app.post('/api/v1/users', async (req, reply) => {
		const actor = await auth.requirePermission(req, reply, 'manageUsers');
		if (!actor) return;
		const parsed = CreateUserInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid user payload', details: parsed.error.flatten() });
		}
		if (parsed.data.authType === 'pulse') {
			return reply.code(400).send({ error: 'Pulse accounts cannot be created locally — grant project or admin access instead.' });
		}
		try {
			const user = auth.createUser(parsed.data);
			return reply.code(201).send({ user });
		} catch (err) {
			return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to create user' });
		}
	});

	app.patch('/api/v1/users/:id', async (req, reply) => {
		const actor = await auth.requirePermission(req, reply, 'manageUsers');
		if (!actor) return;
		const { id } = req.params as { id: string };
		const target = auth.getUserById(id);
		if (!target) return reply.code(404).send({ error: 'User not found' });
		if (target.role === 'owner' && actor.role !== 'owner') {
			return reply.code(403).send({ error: 'Only the Owner can modify the Owner account' });
		}
		const parsed = UpdateUserInputSchema.safeParse(req.body);
		if (!parsed.success) {
			return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
		}
		const updated = auth.updateUser(id, parsed.data);
		return { user: updated };
	});

	app.delete('/api/v1/users/:id', async (req, reply) => {
		const actor = await auth.requirePermission(req, reply, 'manageUsers');
		if (!actor) return;
		const { id } = req.params as { id: string };
		try {
			auth.deleteUser(id, actor.id);
			return { ok: true };
		} catch (err) {
			return reply.code(400).send({ error: err instanceof Error ? err.message : 'Failed to delete user' });
		}
	});
}
