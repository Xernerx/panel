import { z } from 'zod';

export const PanelRoleSchema = z.enum(['owner', 'admin', 'operator', 'viewer']);
export type PanelRole = z.infer<typeof PanelRoleSchema>;

export const PanelAuthTypeSchema = z.enum(['local', 'pulse', 'oauth']);
export type PanelAuthType = z.infer<typeof PanelAuthTypeSchema>;

export const PanelPermissionsSchema = z.object({
	manageUsers: z.boolean().default(false),
	manageSettings: z.boolean().default(false),
	manageProjects: z.boolean().default(false),
	manageEnv: z.boolean().default(false),
	manageContainers: z.boolean().default(false),
	viewLogs: z.boolean().default(true),
	manageFiles: z.boolean().default(false),
	manageResources: z.boolean().default(false),
});
export type PanelPermissions = z.infer<typeof PanelPermissionsSchema>;
export type PanelPermissionKey = keyof PanelPermissions;

export function getDefaultPermissionsForRole(role: PanelRole): PanelPermissions {
	if (role === 'owner' || role === 'admin') {
		return {
			manageUsers: true,
			manageSettings: true,
			manageProjects: true,
			manageEnv: true,
			manageContainers: true,
			viewLogs: true,
			manageFiles: true,
			manageResources: true,
		};
	}
	if (role === 'operator') {
		return {
			manageUsers: false,
			manageSettings: false,
			manageProjects: true,
			manageEnv: true,
			manageContainers: true,
			viewLogs: true,
			manageFiles: true,
			manageResources: true,
		};
	}
	return {
		manageUsers: false,
		manageSettings: false,
		manageProjects: false,
		manageEnv: false,
		manageContainers: false,
		viewLogs: true,
		manageFiles: false,
		manageResources: false,
	};
}

export const PanelUserSchema = z.object({
	id: z.string(),
	username: z.string().min(2).max(64),
	displayName: z.string().max(100).optional(),
	authType: PanelAuthTypeSchema,
	role: PanelRoleSchema,
	permissions: PanelPermissionsSchema,
	pulseUserId: z.string().optional(),
	pulseApiBaseUrl: z.string().optional(),
	createdAt: z.string(),
	updatedAt: z.string(),
	lastLoginAt: z.string().nullable().optional(),
});
export type PanelUser = z.infer<typeof PanelUserSchema>;

export const CreateUserInputSchema = z.object({
	username: z
		.string()
		.trim()
		.min(2, 'Username must be at least 2 characters')
		.max(64)
		.regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, ., _, or -'),
	displayName: z.string().trim().max(100).optional(),
	authType: z.enum(['local', 'pulse']).default('local'),
	password: z.string().min(8, 'Password must be at least 8 characters').max(128).optional(),
	pulseApiBaseUrl: z.string().url().optional(),
	role: z.enum(['admin', 'operator', 'viewer']).default('operator'),
	permissions: PanelPermissionsSchema.partial().optional(),
});
export type CreateUserInput = z.infer<typeof CreateUserInputSchema>;

export const UpdateUserInputSchema = z.object({
	displayName: z.string().trim().max(100).optional(),
	role: z.enum(['admin', 'operator', 'viewer']).optional(),
	permissions: PanelPermissionsSchema.partial().optional(),
	password: z.string().min(8, 'Password must be at least 8 characters').max(128).optional(),
});
export type UpdateUserInput = z.infer<typeof UpdateUserInputSchema>;

export const PanelServerSettingsSchema = z.object({
	serverName: z.string().min(1).max(100),
	cloudflareDomain: z.string().max(255).optional(),
	pulseAdmins: z.array(z.string()).default([]),
	hasDefaultGitToken: z.boolean().default(false),
	defaultGitUsername: z.string().max(100).optional(),
	setupCompleted: z.boolean().default(false),
	setupCompletedAt: z.string().optional(),
});
export type PanelServerSettings = z.infer<typeof PanelServerSettingsSchema>;

export interface PulseAccessEntry {
	username: string;
	isAdmin: boolean;
	projects: Array<{ id: string; name: string }>;
}
