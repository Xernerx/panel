import crypto from 'node:crypto';
import os from 'node:os';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import {
	getDefaultPermissionsForRole,
	type CreateUserInput,
	type PanelAuthType,
	type PanelPermissionKey,
	type PanelPermissions,
	type PanelRole,
	type PanelServerSettings,
	type PanelUser,
	type UpdateUserInput,
} from '@xernerx/panel-shared';
import type { EncryptedBlob, PanelVault } from '../store/vault.js';
import { canVerifySystemSshPassword, verifySystemSshPassword } from './ssh-verify.js';

interface StoredPanelUser {
	id: string;
	username: string;
	displayName?: string;
	authType: PanelAuthType;
	role: PanelRole;
	permissions: PanelPermissions;
	passwordHash?: string;
	salt?: string;
	pulseUserId?: string;
	pulseApiBaseUrl?: string;
	createdAt: string;
	updatedAt: string;
	lastLoginAt?: string | null;
}

export const SESSION_COOKIE_NAME = 'xernerx_panel_session';
export const INTERNAL_BRIDGE_HEADER = 'x-panel-bridge-internal';

interface StoredServerSettings extends Omit<PanelServerSettings, 'hasDefaultGitToken'> {
	encryptedDefaultGitToken?: EncryptedBlob;
}

const USERS_FILE = 'users.json';
const SETTINGS_FILE = 'server-settings.json';

function hashPassword(password: string): { passwordHash: string; salt: string } {
	const salt = crypto.randomBytes(16).toString('hex');
	const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex');
	return { passwordHash, salt };
}

function verifyPasswordHash(password: string, salt?: string, passwordHash?: string): boolean {
	if (!salt || !passwordHash) return false;
	const derived = crypto.scryptSync(password, salt, 64);
	const stored = Buffer.from(passwordHash, 'hex');
	if (derived.length !== stored.length) return false;
	return crypto.timingSafeEqual(derived, stored);
}

const SYNTHETIC_BRIDGE_OWNER: PanelUser = {
	id: 'pulse-bridge-owner',
	username: 'pulse-master',
	displayName: 'Xernerx Pulse Master',
	authType: 'pulse',
	role: 'owner',
	permissions: getDefaultPermissionsForRole('owner'),
	createdAt: new Date(0).toISOString(),
	updatedAt: new Date(0).toISOString(),
};

export class PanelAuthService {
	private readonly vault: PanelVault;
	public readonly internalBridgeToken: string;
	public readonly fallbackBootstrapSecret: string;
	private pulseProjectAccessChecker: (username: string) => boolean = () => false;

	public setPulseProjectAccessChecker(checker: (username: string) => boolean): void {
		this.pulseProjectAccessChecker = checker;
	}

	private buildVirtualPulseMember(username: string, isAdmin: boolean, displayName?: string, pulseUserId?: string, pulseApiBaseUrl?: string): PanelUser {
		const lower = username.trim().toLowerCase();
		const now = new Date().toISOString();
		const role: PanelRole = isAdmin ? 'admin' : 'operator';
		return {
			id: `pulse-member:${lower}`,
			username: username.trim(),
			displayName: displayName?.trim() || username.trim(),
			authType: 'pulse',
			role,
			permissions: isAdmin
				? getDefaultPermissionsForRole('admin')
				: {
						manageContainers: true,
						viewLogs: true,
						manageProjects: true,
						manageEnv: true,
						manageFiles: true,
						manageResources: false,
						manageSettings: false,
						manageUsers: false,
					},
			pulseUserId,
			pulseApiBaseUrl,
			createdAt: now,
			updatedAt: now,
			lastLoginAt: now,
		};
	}

	public getPulseAdmins(): string[] {
		const raw = this.getServerSettings().pulseAdmins ?? [];
		return Array.from(new Set(raw.map((u) => u.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))).sort();
	}

	public isPulseAdmin(username: string): boolean {
		const lower = username.trim().toLowerCase().replace(/^@/, '');
		if (!lower) return false;
		return this.getPulseAdmins().includes(lower);
	}

	public setPulseAdmin(username: string, isAdmin: boolean): string[] {
		const lower = username.trim().toLowerCase().replace(/^@/, '');
		if (!lower) return this.getPulseAdmins();
		const current = this.getPulseAdmins();
		const next = isAdmin ? Array.from(new Set([...current, lower])).sort() : current.filter((u) => u !== lower);
		this.saveServerSettings({ pulseAdmins: next });
		return next;
	}

	private resolveVirtualPulseRole(username: string): 'admin' | 'member' | null {
		if (this.isPulseAdmin(username)) return 'admin';
		if (this.pulseProjectAccessChecker(username)) return 'member';
		return null;
	}

	constructor(vault: PanelVault, seedPassword?: string) {
		this.vault = vault;
		this.internalBridgeToken = crypto.randomBytes(24).toString('hex');
		this.fallbackBootstrapSecret = process.env.PANEL_BOOTSTRAP_SECRET || crypto.randomBytes(12).toString('hex');

		// Optional headless/test seed password automatically initializes an Owner user
		if (seedPassword && this.listUsersRaw().length === 0) {
			this.createOwnerLocal({ username: 'admin', displayName: 'Administrator', password: seedPassword });
			this.saveServerSettings({
				serverName: os.hostname(),
				setupCompleted: true,
				setupCompletedAt: new Date().toISOString(),
			});
		}
	}

	private listUsersRaw(): StoredPanelUser[] {
		return this.vault.readJson<StoredPanelUser[]>(USERS_FILE, []);
	}

	private writeUsersRaw(users: StoredPanelUser[]): void {
		this.vault.writeJson(USERS_FILE, users);
	}

	private toPublicUser(raw: StoredPanelUser): PanelUser {
		return {
			id: raw.id,
			username: raw.username,
			displayName: raw.displayName,
			authType: raw.authType,
			role: raw.role,
			permissions: {
				...getDefaultPermissionsForRole(raw.role),
				...raw.permissions,
			},
			pulseUserId: raw.pulseUserId,
			pulseApiBaseUrl: raw.pulseApiBaseUrl,
			createdAt: raw.createdAt,
			updatedAt: raw.updatedAt,
			lastLoginAt: raw.lastLoginAt ?? null,
		};
	}

	private readServerSettingsRaw(): Partial<StoredServerSettings> {
		return this.vault.readJson<Partial<StoredServerSettings>>(SETTINGS_FILE, {});
	}

	public getServerSettings(): PanelServerSettings {
		const saved = this.readServerSettingsRaw();
		return {
			serverName: saved.serverName || os.hostname(),
			cloudflareDomain: saved.cloudflareDomain || undefined,
			pulseAdmins: Array.isArray(saved.pulseAdmins) ? saved.pulseAdmins : [],
			hasDefaultGitToken: Boolean(saved.encryptedDefaultGitToken),
			defaultGitUsername: saved.defaultGitUsername || undefined,
			setupCompleted: Boolean(saved.setupCompleted),
			setupCompletedAt: saved.setupCompletedAt,
		};
	}

	public saveServerSettings(patch: Partial<Omit<PanelServerSettings, 'hasDefaultGitToken'>>): PanelServerSettings {
		const raw = this.readServerSettingsRaw();
		const current = this.getServerSettings();
		const nextRaw: StoredServerSettings = {
			serverName: patch.serverName ?? current.serverName,
			cloudflareDomain: 'cloudflareDomain' in patch ? patch.cloudflareDomain : current.cloudflareDomain,
			pulseAdmins: patch.pulseAdmins ?? current.pulseAdmins,
			defaultGitUsername: 'defaultGitUsername' in patch ? patch.defaultGitUsername : current.defaultGitUsername,
			setupCompleted: patch.setupCompleted ?? current.setupCompleted,
			setupCompletedAt: patch.setupCompletedAt ?? current.setupCompletedAt,
			encryptedDefaultGitToken: raw.encryptedDefaultGitToken,
		};
		this.vault.writeJson(SETTINGS_FILE, nextRaw);
		return this.getServerSettings();
	}

	public setDefaultGitCredentials(opts: { token?: string | null; username?: string | null }): PanelServerSettings {
		const raw = this.readServerSettingsRaw();
		const current = this.getServerSettings();
		let encryptedDefaultGitToken = raw.encryptedDefaultGitToken;
		if (opts.token !== undefined) {
			const clean = typeof opts.token === 'string' ? opts.token.trim() : '';
			encryptedDefaultGitToken = clean ? this.vault.encrypt(clean) : undefined;
		}
		let defaultGitUsername = current.defaultGitUsername;
		if (opts.username !== undefined) {
			const cleanUser = typeof opts.username === 'string' ? opts.username.trim() : '';
			defaultGitUsername = cleanUser || undefined;
		}
		const nextRaw: StoredServerSettings = {
			serverName: current.serverName,
			cloudflareDomain: current.cloudflareDomain,
			pulseAdmins: current.pulseAdmins,
			defaultGitUsername,
			setupCompleted: current.setupCompleted,
			setupCompletedAt: current.setupCompletedAt,
			encryptedDefaultGitToken,
		};
		this.vault.writeJson(SETTINGS_FILE, nextRaw);
		return this.getServerSettings();
	}

	public getDefaultGitCredentials(): { token?: string; username?: string } {
		const raw = this.readServerSettingsRaw();
		if (!raw.encryptedDefaultGitToken) {
			return { username: raw.defaultGitUsername || undefined };
		}
		try {
			return {
				token: this.vault.decrypt(raw.encryptedDefaultGitToken),
				username: raw.defaultGitUsername || undefined,
			};
		} catch {
			return { username: raw.defaultGitUsername || undefined };
		}
	}

	public hasOwner(): boolean {
		return this.listUsersRaw().some((u) => u.role === 'owner');
	}

	public isSetupCompleted(): boolean {
		return this.hasOwner() && this.getServerSettings().setupCompleted;
	}

	public isInitialized(): boolean {
		return this.isSetupCompleted();
	}

	public canUseSshBootstrap(): boolean {
		return canVerifySystemSshPassword();
	}

	public async verifyBootstrapCredentials(username: string, password: string): Promise<{ ok: boolean; error?: string }> {
		if (canVerifySystemSshPassword()) {
			return verifySystemSshPassword(username || 'root', password);
		}
		// Fallback on Windows/macOS/non-root containers: match fallbackBootstrapSecret / PANEL_BOOTSTRAP_SECRET
		const a = Buffer.from(password);
		const b = Buffer.from(this.fallbackBootstrapSecret);
		if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
			return { ok: true };
		}
		return { ok: false, error: 'Invalid bootstrap token (check server console logs for setup token)' };
	}

	public async issueBootstrapToken(sshUser: string): Promise<string> {
		return new SignJWT({ purpose: 'setup-bootstrap', sshUser })
			.setProtectedHeader({ alg: 'HS256' })
			.setIssuedAt()
			.setSubject('panel-bootstrap')
			.setExpirationTime('20m')
			.sign(this.vault.getJwtSecret());
	}

	public async verifyBootstrapToken(token: string): Promise<boolean> {
		try {
			const { payload } = await jwtVerify(token, this.vault.getJwtSecret());
			return payload.sub === 'panel-bootstrap' && payload.purpose === 'setup-bootstrap';
		} catch {
			return false;
		}
	}

	public createOwnerLocal(input: { username: string; displayName?: string; password: string }): PanelUser {
		const users = this.listUsersRaw().filter((u) => u.role !== 'owner');
		const now = new Date().toISOString();
		const { passwordHash, salt } = hashPassword(input.password);
		const owner: StoredPanelUser = {
			id: crypto.randomUUID(),
			username: input.username.trim(),
			displayName: input.displayName?.trim() || input.username.trim(),
			authType: 'local',
			role: 'owner',
			permissions: getDefaultPermissionsForRole('owner'),
			passwordHash,
			salt,
			createdAt: now,
			updatedAt: now,
			lastLoginAt: now,
		};
		users.unshift(owner);
		this.writeUsersRaw(users);
		return this.toPublicUser(owner);
	}

	public createOwnerPulse(input: { username: string; displayName?: string; pulseUserId: string; pulseApiBaseUrl: string }): PanelUser {
		const users = this.listUsersRaw().filter((u) => u.role !== 'owner');
		const now = new Date().toISOString();
		const owner: StoredPanelUser = {
			id: crypto.randomUUID(),
			username: input.username.trim(),
			displayName: input.displayName?.trim() || input.username.trim(),
			authType: 'pulse',
			role: 'owner',
			permissions: getDefaultPermissionsForRole('owner'),
			pulseUserId: input.pulseUserId,
			pulseApiBaseUrl: input.pulseApiBaseUrl.replace(/\/+$/, ''),
			createdAt: now,
			updatedAt: now,
			lastLoginAt: now,
		};
		users.unshift(owner);
		this.writeUsersRaw(users);
		return this.toPublicUser(owner);
	}

	public getOwner(): PanelUser | null {
		const found = this.listUsersRaw().find((u) => u.role === 'owner');
		return found ? this.toPublicUser(found) : null;
	}

	public listUsers(): PanelUser[] {
		return this.listUsersRaw().map((u) => this.toPublicUser(u));
	}

	public getUserById(id: string): PanelUser | null {
		const found = this.listUsersRaw().find((u) => u.id === id);
		return found ? this.toPublicUser(found) : null;
	}

	public createUser(input: CreateUserInput): PanelUser {
		const users = this.listUsersRaw();
		if (users.some((u) => u.username.toLowerCase() === input.username.trim().toLowerCase())) {
			throw new Error(`Username "${input.username}" already exists`);
		}
		if (input.authType === 'local' && (!input.password || input.password.length < 8)) {
			throw new Error('Password (min 8 characters) is required for local users');
		}
		const now = new Date().toISOString();
		const perms: PanelPermissions = {
			...getDefaultPermissionsForRole(input.role),
			...(input.permissions || {}),
		};
		const creds = input.authType === 'local' && input.password ? hashPassword(input.password) : {};
		const record: StoredPanelUser = {
			id: crypto.randomUUID(),
			username: input.username.trim(),
			displayName: input.displayName?.trim() || input.username.trim(),
			authType: input.authType,
			role: input.role,
			permissions: perms,
			...creds,
			pulseApiBaseUrl: input.authType === 'pulse' ? (input.pulseApiBaseUrl || 'https://pulse.xernerx.com').replace(/\/+$/, '') : undefined,
			createdAt: now,
			updatedAt: now,
			lastLoginAt: null,
		};
		users.push(record);
		this.writeUsersRaw(users);
		return this.toPublicUser(record);
	}

	public updateUser(id: string, input: UpdateUserInput): PanelUser | null {
		const users = this.listUsersRaw();
		const idx = users.findIndex((u) => u.id === id);
		if (idx < 0) return null;
		const current = users[idx]!;
		const nextRole: PanelRole = current.role === 'owner' ? 'owner' : (input.role ?? current.role);
		const nextPerms: PanelPermissions =
			current.role === 'owner'
				? getDefaultPermissionsForRole('owner')
				: {
						...(input.role ? getDefaultPermissionsForRole(input.role) : current.permissions),
						...(input.permissions || {}),
					};
		const creds = input.password && current.authType === 'local' ? hashPassword(input.password) : {};
		users[idx] = {
			...current,
			displayName: input.displayName !== undefined ? input.displayName : current.displayName,
			role: nextRole,
			permissions: nextPerms,
			...creds,
			updatedAt: new Date().toISOString(),
		};
		this.writeUsersRaw(users);
		return this.toPublicUser(users[idx]!);
	}

	public deleteUser(id: string, actorUserId: string): void {
		const users = this.listUsersRaw();
		const target = users.find((u) => u.id === id);
		if (!target) throw new Error('User not found');
		if (target.role === 'owner') throw new Error('The Owner account cannot be deleted');
		if (target.id === actorUserId) throw new Error('You cannot delete your own active account');
		this.writeUsersRaw(users.filter((u) => u.id !== id));
	}

	public async authenticateUser(username: string, password: string): Promise<{ ok: true; user: PanelUser } | { ok: false; error: string }> {
		const users = this.listUsersRaw();
		const trimmed = username.trim();
		const idx = users.findIndex((u) => u.username.toLowerCase() === trimmed.toLowerCase());
		if (idx < 0) {
			// Allow Pulse admins or users granted per-project visibility without creating local user entries for them
			const virtualRole = this.resolveVirtualPulseRole(trimmed);
			if (virtualRole) {
				const pulseBases = Array.from(
					new Set(users.filter((u) => u.authType === 'pulse').map((u) => (u.pulseApiBaseUrl || 'https://pulse.xernerx.com').replace(/\/+$/, '')))
				);
				if (pulseBases.length === 0) pulseBases.push('https://pulse.xernerx.com');
				for (const apiBase of pulseBases) {
					try {
						const res = await fetch(`${apiBase}/api/auth/login`, {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({ username: trimmed, password }),
							signal: AbortSignal.timeout(10_000),
						});
						const data = (await res.json().catch(() => ({}))) as { user?: { id?: string; username?: string; displayName?: string }; error?: string };
						if (res.ok && data.user) {
							return {
								ok: true,
								user: this.buildVirtualPulseMember(data.user.username || trimmed, virtualRole === 'admin', data.user.displayName, data.user.id, apiBase),
							};
						}
					} catch {
						// try next
					}
				}
			}
			return { ok: false, error: 'Invalid username or password' };
		}
		const target = users[idx]!;

		if (target.authType === 'local') {
			if (!verifyPasswordHash(password, target.salt, target.passwordHash)) {
				return { ok: false, error: 'Invalid username or password' };
			}
		} else if (target.authType === 'pulse') {
			const apiBase = (target.pulseApiBaseUrl || 'https://pulse.xernerx.com').replace(/\/+$/, '');
			try {
				const res = await fetch(`${apiBase}/api/auth/login`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ username: target.username, password }),
					signal: AbortSignal.timeout(10_000),
				});
				const data = (await res.json().catch(() => ({}))) as { user?: { id: string; displayName?: string }; error?: string };
				if (!res.ok || !data.user) {
					return { ok: false, error: data.error || 'Pulse authentication failed' };
				}
				if (target.pulseUserId && data.user.id !== target.pulseUserId) {
					return { ok: false, error: 'Pulse account mismatch' };
				}
				target.pulseUserId = data.user.id;
				if (data.user.displayName && !target.displayName) target.displayName = data.user.displayName;
			} catch (err) {
				return { ok: false, error: err instanceof Error ? `Pulse server unreachable: ${err.message}` : 'Pulse server unreachable' };
			}
		} else {
			return { ok: false, error: 'Unsupported authentication method' };
		}

		target.lastLoginAt = new Date().toISOString();
		users[idx] = target;
		this.writeUsersRaw(users);
		return { ok: true, user: this.toPublicUser(target) };
	}

	/**
	 * Verifies a Pulse session JWT (sent via postMessage from Pulse Desktop/Cloud) against
	 * the configured Pulse server's `/api/auth/me` endpoint and signs in the matching Panel user.
	 */
	public async authenticatePulseToken(pulseToken: string): Promise<{ ok: true; user: PanelUser } | { ok: false; error: string }> {
		const users = this.listUsersRaw();
		const pulseUsers = users.filter((u) => u.authType === 'pulse');
		const pulseLink = this.vault.readJson<{ apiBaseUrl?: string; userId?: string; username?: string }>('pulse-link.json', {});
		const hasLinkedOwner = Boolean(pulseLink.userId);
		const hasVirtualPulseAccess = this.getPulseAdmins().length > 0;

		if (pulseUsers.length === 0 && !hasLinkedOwner && !hasVirtualPulseAccess) {
			return { ok: false, error: 'No Pulse-linked users configured on this Panel server' };
		}

		// Deduplicate trusted Pulse API base URLs from enrolled Pulse users and pulse-link.json
		const baseSet = new Set<string>(pulseUsers.map((u) => (u.pulseApiBaseUrl || 'https://pulse.xernerx.com').replace(/\/+$/, '')));
		if (pulseLink.apiBaseUrl) {
			baseSet.add(pulseLink.apiBaseUrl.replace(/\/+$/, ''));
		}
		if (baseSet.size === 0) {
			baseSet.add('https://pulse.xernerx.com');
		}
		const trustedBases = Array.from(baseSet);

		for (const apiBase of trustedBases) {
			try {
				const res = await fetch(`${apiBase}/api/auth/me`, {
					headers: { Authorization: `Bearer ${pulseToken}` },
					signal: AbortSignal.timeout(8_000),
				});
				if (!res.ok) continue;
				const data = (await res.json().catch(() => ({}))) as { user?: { id?: string; username?: string; displayName?: string } };
				if (!data.user?.id && !data.user?.username) continue;

				const idx = users.findIndex((u) => {
					if (u.authType !== 'pulse') return false;
					const userBase = (u.pulseApiBaseUrl || 'https://pulse.xernerx.com').replace(/\/+$/, '');
					if (userBase !== apiBase) return false;
					if (u.pulseUserId && data.user?.id && u.pulseUserId === data.user.id) return true;
					if (data.user?.username && u.username.toLowerCase() === data.user.username.toLowerCase()) return true;
					return false;
				});

				if (idx < 0) {
					// If this server was set up with a Local owner and linked to Pulse Master in Settings,
					// allow the linked Pulse owner to sign in via Pulse SSO seamlessly.
					if (pulseLink.userId && data.user.id && pulseLink.userId === data.user.id) {
						const owner = users.find((u) => u.role === 'owner');
						if (owner) {
							owner.lastLoginAt = new Date().toISOString();
							this.writeUsersRaw(users);
							return { ok: true, user: this.toPublicUser(owner) };
						}
					}
					const verifiedName = data.user.username || '';
					const virtualRole = verifiedName ? this.resolveVirtualPulseRole(verifiedName) : null;
					if (verifiedName && virtualRole) {
						return {
							ok: true,
							user: this.buildVirtualPulseMember(verifiedName, virtualRole === 'admin', data.user.displayName, data.user.id, apiBase),
						};
					}
					return { ok: false, error: `Pulse user "@${verifiedName || 'unknown'}" does not have access to this Panel` };
				}

				const target = users[idx]!;
				if (data.user.id && !target.pulseUserId) target.pulseUserId = data.user.id;
				if (data.user.displayName && !target.displayName) target.displayName = data.user.displayName;
				target.lastLoginAt = new Date().toISOString();
				users[idx] = target;
				this.writeUsersRaw(users);
				return { ok: true, user: this.toPublicUser(target) };
			} catch {
				// try next trusted base
			}
		}

		return { ok: false, error: 'Pulse SSO token could not be verified' };
	}

	public changeLocalPassword(userId: string, currentPassword: string, newPassword: string): { ok: boolean; error?: string } {
		const users = this.listUsersRaw();
		const idx = users.findIndex((u) => u.id === userId);
		if (idx < 0) return { ok: false, error: 'User not found' };
		const target = users[idx]!;
		if (target.authType !== 'local') {
			return { ok: false, error: 'Password changes for Pulse-linked accounts are managed in Xernerx Pulse' };
		}
		if (newPassword.length < 8) {
			return { ok: false, error: 'New password must be at least 8 characters' };
		}
		if (!verifyPasswordHash(currentPassword, target.salt, target.passwordHash)) {
			return { ok: false, error: 'Current password is incorrect' };
		}
		const { passwordHash, salt } = hashPassword(newPassword);
		users[idx] = { ...target, passwordHash, salt, updatedAt: new Date().toISOString() };
		this.writeUsersRaw(users);
		return { ok: true };
	}

	public async issueUserToken(user: PanelUser, ttl = '7d'): Promise<string> {
		return new SignJWT({ role: user.role, username: user.username, displayName: user.displayName, authType: user.authType })
			.setProtectedHeader({ alg: 'HS256' })
			.setIssuedAt()
			.setSubject(user.id)
			.setExpirationTime(ttl)
			.sign(this.vault.getJwtSecret());
	}

	public async verifyUserToken(token: string): Promise<PanelUser | null> {
		try {
			const { payload } = await jwtVerify(token, this.vault.getJwtSecret());
			if (!payload.sub || typeof payload.sub !== 'string') return null;
			if (payload.sub.startsWith('pulse-member:')) {
				const uname = typeof payload.username === 'string' ? payload.username : payload.sub.slice('pulse-member:'.length);
				const virtualRole = this.resolveVirtualPulseRole(uname);
				if (!virtualRole) return null;
				const displayName = typeof payload.displayName === 'string' ? payload.displayName : uname;
				return this.buildVirtualPulseMember(uname, virtualRole === 'admin', displayName);
			}
			return this.getUserById(payload.sub);
		} catch {
			return null;
		}
	}

	public extractToken(req: FastifyRequest): string | null {
		const authHeader = req.headers.authorization;
		if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
			return authHeader.slice(7).trim();
		}
		const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
		if (cookieToken) return cookieToken;
		const query = req.query as { token?: string } | undefined;
		if (query?.token) return query.token;
		return null;
	}

	public isTrustedBridgeRequest(req: FastifyRequest): boolean {
		const header = req.headers[INTERNAL_BRIDGE_HEADER];
		if (typeof header !== 'string') return false;
		const a = Buffer.from(header);
		const b = Buffer.from(this.internalBridgeToken);
		if (a.length !== b.length) return false;
		return crypto.timingSafeEqual(a, b);
	}

	public async resolveUser(req: FastifyRequest): Promise<PanelUser | null> {
		if (this.isTrustedBridgeRequest(req)) return SYNTHETIC_BRIDGE_OWNER;
		const token = this.extractToken(req);
		if (!token) return null;
		return this.verifyUserToken(token);
	}

	public async requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<PanelUser | null> {
		if (this.isTrustedBridgeRequest(req)) return SYNTHETIC_BRIDGE_OWNER;
		if (!this.isSetupCompleted()) {
			reply.code(401).send({ error: 'Panel setup required', setupRequired: true });
			return null;
		}
		const user = await this.resolveUser(req);
		if (!user) {
			reply.code(401).send({ error: 'Unauthorized' });
			return null;
		}
		return user;
	}

	public async requirePermission(req: FastifyRequest, reply: FastifyReply, perm: PanelPermissionKey): Promise<PanelUser | null> {
		const user = await this.requireAuth(req, reply);
		if (!user) return null;
		if (user.role === 'owner' || user.permissions[perm]) {
			return user;
		}
		reply.code(403).send({ error: `Permission denied: requires "${perm}"` });
		return null;
	}
}
