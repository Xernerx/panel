import { z } from 'zod';
import { ServiceDomainSchema } from './cloudflare.js';

export const ProjectBuildModeSchema = z.enum(['auto', 'compose', 'dockerfile']);
export type ProjectBuildMode = z.infer<typeof ProjectBuildModeSchema>;

export const RuntimeEngineSchema = z.enum(['auto', 'node', 'bun', 'deno', 'python', 'static', 'shell']);
export type RuntimeEngine = z.infer<typeof RuntimeEngineSchema>;

export const PackageManagerSchema = z.enum(['auto', 'pnpm', 'npm', 'yarn', 'bun', 'pip', 'uv', 'poetry']);
export type PackageManager = z.infer<typeof PackageManagerSchema>;

export const DetectedRuntimeInfoSchema = z.object({
	hasDockerfile: z.boolean(),
	hasCompose: z.boolean(),
	engine: z.enum(['node', 'bun', 'deno', 'python', 'static', 'shell', 'unknown']),
	engineSource: z.string().optional(),
	engineVersion: z.string().optional(),
	packageManager: z.enum(['pnpm', 'npm', 'yarn', 'bun', 'pip', 'uv', 'poetry']).optional(),
	packageManagerSource: z.string().optional(),
	installCommand: z.string().optional(),
	buildCommand: z.string().optional(),
	startCommand: z.string().optional(),
	entryFile: z.string().optional(),
});
export type DetectedRuntimeInfo = z.infer<typeof DetectedRuntimeInfoSchema>;

export const ServiceKindSchema = z.enum(['git', 'image', 'dockerfile', 'compose', 'folder']);
export type ServiceKind = z.infer<typeof ServiceKindSchema>;

export const ServicePresetSchema = z.enum(['custom', 'postgres', 'redis', 'mysql', 'mariadb', 'mongo']);
export type ServicePreset = z.infer<typeof ServicePresetSchema>;

export const ProjectPortMappingSchema = z.object({
	hostPort: z.number().int().min(1).max(65535),
	containerPort: z.number().int().min(1).max(65535),
	protocol: z.enum(['tcp', 'udp']).default('tcp'),
});
export type ProjectPortMapping = z.infer<typeof ProjectPortMappingSchema>;

export const ProjectVolumeMountSchema = z.object({
	source: z.string().trim().min(1).max(255),
	target: z.string().trim().min(1).max(255),
	readOnly: z.boolean().default(false),
});
export type ProjectVolumeMount = z.infer<typeof ProjectVolumeMountSchema>;

export const DeploymentStatusSchema = z.enum(['queued', 'cloning', 'building', 'deploying', 'running', 'stopped', 'failed', 'rolled_back']);
export type DeploymentStatus = z.infer<typeof DeploymentStatusSchema>;

export const DeploymentTriggerSchema = z.enum(['manual', 'webhook', 'api', 'initial']);
export type DeploymentTrigger = z.infer<typeof DeploymentTriggerSchema>;

export const DeploymentRecordSchema = z.object({
	id: z.string(),
	projectId: z.string(),
	serviceId: z.string(),
	status: DeploymentStatusSchema,
	trigger: DeploymentTriggerSchema.default('manual'),
	branch: z.string().optional(),
	image: z.string().optional(),
	commitSha: z.string().optional(),
	commitMessage: z.string().optional(),
	commitAuthor: z.string().optional(),
	detectedMode: z.enum(['compose', 'dockerfile', 'image']).optional(),
	rolledBack: z.boolean().optional(),
	error: z.string().optional(),
	errorStack: z.string().optional(),
	startedAt: z.string(),
	finishedAt: z.string().optional(),
	durationMs: z.number().nonnegative().optional(),
});
export type DeploymentRecord = z.infer<typeof DeploymentRecordSchema>;

export const PanelProjectSchema = z.object({
	id: z.string(),
	name: z.string().min(1).max(100),
	slug: z.string().min(1).max(100),
	description: z.string().max(300).optional(),
	networkName: z.string().min(1).max(128),
	allowedUserIds: z.array(z.string()).default([]),
	allowedPulseUsernames: z.array(z.string()).default([]),
	servicesCount: z.number().int().nonnegative().default(0),
	runningServicesCount: z.number().int().nonnegative().default(0),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type PanelProject = z.infer<typeof PanelProjectSchema>;

export const CreatePanelProjectInputSchema = z.object({
	name: z.string().trim().min(1, 'Project name is required').max(100),
	description: z.string().trim().max(300).optional(),
});
export type CreatePanelProjectInput = z.infer<typeof CreatePanelProjectInputSchema>;

export const UpdatePanelProjectInputSchema = z.object({
	name: z.string().trim().min(1).max(100).optional(),
	description: z.string().trim().max(300).nullable().optional(),
	allowedUserIds: z.array(z.string()).optional(),
	allowedPulseUsernames: z.array(z.string()).optional(),
});
export type UpdatePanelProjectInput = z.infer<typeof UpdatePanelProjectInputSchema>;

export const ProjectServiceSchema = z.object({
	id: z.string(),
	projectId: z.string(),
	name: z.string().min(1).max(100),
	slug: z.string().min(1).max(100),
	kind: ServiceKindSchema,
	preset: ServicePresetSchema.optional(),
	// Git source fields (when kind === 'git')
	repoUrl: z.string().url().optional(),
	branch: z.string().min(1).max(128).default('main'),
	rootDir: z.string().max(255).default('.'),
	buildMode: ProjectBuildModeSchema.default('auto'),
	runtimeEngine: RuntimeEngineSchema.default('auto'),
	runtimeVersion: z.string().max(32).optional(),
	packageManager: PackageManagerSchema.default('auto'),
	installCommand: z.string().max(512).optional(),
	buildCommand: z.string().max(512).optional(),
	startCommand: z.string().max(512).optional(),
	composeFile: z.string().max(255).optional(),
	dockerfilePath: z.string().max(255).optional(),
	hasGitToken: z.boolean().default(false),
	githubCommitStatus: z.boolean().default(false),
	webhookSecret: z.string().optional(),
	autoDeployWebhook: z.boolean().default(true),
	// Docker image fields (when kind === 'image')
	image: z.string().max(255).optional(),
	command: z.array(z.string()).default([]),
	// Inline build definitions (when kind === 'dockerfile' | 'compose')
	inlineDockerfile: z.string().max(100_000).optional(),
	inlineCompose: z.string().max(100_000).optional(),
	// Shared Docker networking & runtime
	ports: z.array(ProjectPortMappingSchema).default([]),
	volumes: z.array(ProjectVolumeMountSchema).default([]),
	restartPolicy: z.enum(['no', 'always', 'unless-stopped', 'on-failure']).default('unless-stopped'),
	containerName: z.string(),
	networkName: z.string(),
	networkAlias: z.string(),
	// Deployment state
	lastDeploymentId: z.string().optional(),
	lastDeploymentStatus: DeploymentStatusSchema.optional(),
	lastCommitSha: z.string().optional(),
	lastCommitMessage: z.string().optional(),
	lastDeployedAt: z.string().optional(),
	envDirtySince: z.string().nullable().optional(),
	configDirtySince: z.string().nullable().optional(),
	envCount: z.number().int().nonnegative().default(0),
	domains: z.array(ServiceDomainSchema).default([]),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type ProjectService = z.infer<typeof ProjectServiceSchema>;

export const CreateProjectServiceInputSchema = z
	.object({
		name: z.string().trim().min(1, 'Service name is required').max(100),
		kind: ServiceKindSchema.default('git'),
		preset: ServicePresetSchema.optional(),
		repoUrl: z.string().trim().url('Enter a valid Git repository URL').optional(),
		branch: z.string().trim().min(1).max(128).default('main'),
		rootDir: z.string().trim().max(255).default('.'),
		buildMode: ProjectBuildModeSchema.default('auto'),
		runtimeEngine: RuntimeEngineSchema.optional(),
		runtimeVersion: z.string().trim().max(32).optional(),
		packageManager: PackageManagerSchema.optional(),
		installCommand: z.string().trim().max(512).optional(),
		buildCommand: z.string().trim().max(512).optional(),
		startCommand: z.string().trim().max(512).optional(),
		composeFile: z.string().trim().max(255).optional(),
		dockerfilePath: z.string().trim().max(255).optional(),
		gitToken: z.string().trim().max(512).optional(),
		githubCommitStatus: z.boolean().optional(),
		autoDeployWebhook: z.boolean().default(true),
		image: z.string().trim().min(1).max(255).optional(),
		command: z.array(z.string()).default([]),
		inlineDockerfile: z.string().max(100_000).optional(),
		inlineCompose: z.string().max(100_000).optional(),
		ports: z.array(ProjectPortMappingSchema).default([]),
		volumes: z.array(ProjectVolumeMountSchema).default([]),
		restartPolicy: z.enum(['no', 'always', 'unless-stopped', 'on-failure']).default('unless-stopped'),
		initialEnv: z
			.array(
				z.object({
					key: z.string().trim().min(1).max(128),
					value: z.string(),
					secret: z.boolean().default(true),
				})
			)
			.default([]),
		deployNow: z.boolean().default(false),
	})
	.superRefine((val, ctx) => {
		if (val.kind === 'git' && !val.repoUrl) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Git repository URL is required for Git services', path: ['repoUrl'] });
		}
		if (val.kind === 'image' && !val.image) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Docker image reference is required for Image services', path: ['image'] });
		}
		if (val.kind === 'dockerfile' && !val.inlineDockerfile?.trim()) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Dockerfile content is required for Dockerfile services', path: ['inlineDockerfile'] });
		}
		if (val.kind === 'compose' && !val.inlineCompose?.trim()) {
			ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Docker Compose YAML content is required for Compose services', path: ['inlineCompose'] });
		}
	});
export type CreateProjectServiceInput = z.infer<typeof CreateProjectServiceInputSchema>;

export const UpdateProjectServiceInputSchema = z.object({
	name: z.string().trim().min(1).max(100).optional(),
	kind: ServiceKindSchema.optional(),
	repoUrl: z.string().trim().url().optional(),
	branch: z.string().trim().min(1).max(128).optional(),
	rootDir: z.string().trim().max(255).optional(),
	buildMode: ProjectBuildModeSchema.optional(),
	runtimeEngine: RuntimeEngineSchema.optional(),
	runtimeVersion: z.string().trim().max(32).nullable().optional(),
	packageManager: PackageManagerSchema.optional(),
	installCommand: z.string().trim().max(512).nullable().optional(),
	buildCommand: z.string().trim().max(512).nullable().optional(),
	startCommand: z.string().trim().max(512).nullable().optional(),
	composeFile: z.string().trim().max(255).nullable().optional(),
	dockerfilePath: z.string().trim().max(255).nullable().optional(),
	image: z.string().trim().min(1).max(255).optional(),
	command: z.array(z.string()).optional(),
	inlineDockerfile: z.string().max(100_000).optional(),
	inlineCompose: z.string().max(100_000).optional(),
	ports: z.array(ProjectPortMappingSchema).optional(),
	volumes: z.array(ProjectVolumeMountSchema).optional(),
	restartPolicy: z.enum(['no', 'always', 'unless-stopped', 'on-failure']).optional(),
	gitToken: z.string().trim().max(512).nullable().optional(),
	githubCommitStatus: z.boolean().optional(),
	autoDeployWebhook: z.boolean().optional(),
});
export type UpdateProjectServiceInput = z.infer<typeof UpdateProjectServiceInputSchema>;

// Backwards-compatible alias
export type GitProject = ProjectService;

export function slugifyProjectName(name: string): string {
	const cleaned = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 48);
	return cleaned || 'project';
}

export function projectNetworkName(projectSlug: string): string {
	return `xernerx-proj-${projectSlug}`;
}
