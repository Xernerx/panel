import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
	projectNetworkName,
	slugifyProjectName,
	type ContainerLogChunk,
	type CreatePanelProjectInput,
	type CreateProjectServiceInput,
	type DeploymentRecord,
	type DeploymentTrigger,
	type DetectedRuntimeInfo,
	type PanelProject,
	type ProjectService,
	type ServiceDomain,
	type ServiceKind,
	type UpdatePanelProjectInput,
	type UpdateProjectServiceInput,
} from '@xernerx/panel-shared';
import type { DockerAdapter } from '../docker/adapter.js';
import type { EnvVaultService } from '../env/service.js';
import type { EncryptedBlob, PanelVault } from '../store/vault.js';
import { detectServiceRuntime, synthesizeRuntimeDockerfile } from './runtime-detector.js';

const execFileAsync = promisify(execFile);

const ANSI_ESCAPE_RE = /\x1B\[[0-?]*[ -/]*[@-~]/g;

class OptimisticRollbackError extends Error {
	public readonly errorStack?: string;
	public readonly keptPreviousProcess: boolean;

	constructor(message: string, options: { errorStack?: string; keptPreviousProcess: boolean }) {
		super(message);
		this.name = 'OptimisticRollbackError';
		this.errorStack = options.errorStack;
		this.keptPreviousProcess = options.keptPreviousProcess;
	}
}

function extractCrashDetails(
	logs: ContainerLogChunk[],
	exitCode: number,
	oomKilled: boolean,
	dockerError?: string
): { summary: string; stack?: string } {
	const strip = (s: string) => s.replace(ANSI_ESCAPE_RE, '').replace(/\r/g, '');
	const stderrLines = logs.filter((l) => !l.event && l.stream === 'stderr').map((l) => strip(l.line));
	const allLines = logs.filter((l) => !l.event).map((l) => strip(l.line));
	const sourceLines = stderrLines.length > 0 ? stderrLines : allLines;
	const trimmed = sourceLines.slice(-60);
	const nonEmpty = trimmed.map((l) => l.trim()).filter(Boolean);
	const stack = trimmed.length > 0 ? trimmed.join('\n').trim() : undefined;

	if (oomKilled) {
		return {
			summary: `New process killed by OOM (exit code ${exitCode || 137})`,
			stack,
		};
	}

	const explicitErr = nonEmpty.find((l) =>
		/\b(SyntaxError|ReferenceError|TypeError|RangeError|URIError|EvalError|AggregateError|Error|Exception|Traceback|FATAL|panic|Cannot find module|ERR_[\w]+)\b/i.test(l)
	);
	if (explicitErr) {
		const clipped = explicitErr.length > 180 ? `${explicitErr.slice(0, 177)}...` : explicitErr;
		return { summary: clipped, stack };
	}

	if (dockerError?.trim()) {
		return { summary: dockerError.trim(), stack };
	}

	if (nonEmpty[0]) {
		const clipped = nonEmpty[0].length > 180 ? `${nonEmpty[0].slice(0, 177)}...` : nonEmpty[0];
		return { summary: `${clipped} (exit code ${exitCode})`, stack };
	}

	return {
		summary: `New process crashed during startup (exit code ${exitCode})`,
		stack,
	};
}

interface StoredProject {
	id: string;
	name: string;
	slug: string;
	description?: string;
	networkName: string;
	allowedUserIds?: string[];
	allowedPulseUsernames?: string[];
	createdAt: string;
	updatedAt: string;
}

interface StoredService extends Omit<ProjectService, 'hasGitToken' | 'envCount' | 'networkName' | 'domains'> {
	encryptedGitToken?: EncryptedBlob;
}

export interface ServiceCloudflareHooks {
	listDomains: (serviceId: string) => ServiceDomain[];
	onServiceDeployed: (serviceId: string, containerIds: string[], log: (line: string) => void) => Promise<void>;
	onServiceDeleted: (serviceId: string) => Promise<void>;
}

export interface DeployLogEvent {
	deploymentId: string;
	stream: 'stdout' | 'stderr' | 'system';
	line: string;
	timestamp: string;
}

const PROJECTS_FILE = 'panel-projects.json';
const SERVICES_FILE = 'panel-services.json';
const DEPLOYMENTS_FILE = 'deployments.json';

export class GitDeployEngine {
	private readonly vault: PanelVault;
	private readonly envService: EnvVaultService;
	private readonly docker: DockerAdapter;
	private readonly logBus = new EventEmitter();
	private readonly activeDeployments = new Set<string>();
	private readonly dryRunDocker: boolean;
	private cloudflareHooks?: ServiceCloudflareHooks;
	private defaultGitCredentialsProvider?: () => { token?: string; username?: string };

	constructor(vault: PanelVault, envService: EnvVaultService, docker: DockerAdapter, options?: { dryRunDocker?: boolean }) {
		this.vault = vault;
		this.envService = envService;
		this.docker = docker;
		this.dryRunDocker = Boolean(options?.dryRunDocker);
		this.logBus.setMaxListeners(100);
	}

	public setCloudflareHooks(hooks: ServiceCloudflareHooks): void {
		this.cloudflareHooks = hooks;
	}

	public setDefaultGitCredentialsProvider(provider: () => { token?: string; username?: string }): void {
		this.defaultGitCredentialsProvider = provider;
	}

	public getServiceDir(projectId: string, serviceId: string): string {
		return path.join(this.vault.dataDir, 'projects', projectId, 'services', serviceId, 'repo');
	}

	public getServiceInlineDir(projectId: string, serviceId: string): string {
		return path.join(this.vault.dataDir, 'projects', projectId, 'services', serviceId, 'inline');
	}

	public getServiceFolderDir(projectId: string, serviceId: string): string {
		return path.join(this.vault.dataDir, 'projects', projectId, 'services', serviceId, 'workspace');
	}

	public getServiceWorkspaceDir(projectId: string, serviceId: string, kind: ServiceKind): string {
		if (kind === 'dockerfile' || kind === 'compose') {
			return this.getServiceInlineDir(projectId, serviceId);
		}
		if (kind === 'folder') {
			return this.getServiceFolderDir(projectId, serviceId);
		}
		return this.getServiceDir(projectId, serviceId);
	}

	private getServiceMetaDir(projectId: string, serviceId: string): string {
		return path.join(this.vault.dataDir, 'projects', projectId, 'services', serviceId);
	}

	private getProjectMetaDir(projectId: string): string {
		return path.join(this.vault.dataDir, 'projects', projectId);
	}

	private getDeployLogPath(deploymentId: string): string {
		return path.join(this.vault.dataDir, 'logs', 'deployments', `${deploymentId}.log`);
	}

	private readProjectsRaw(): StoredProject[] {
		return this.vault.readJson<StoredProject[]>(PROJECTS_FILE, []);
	}

	private writeProjectsRaw(list: StoredProject[]): void {
		this.vault.writeJson(PROJECTS_FILE, list);
	}

	private readServicesRaw(): StoredService[] {
		return this.vault.readJson<StoredService[]>(SERVICES_FILE, []);
	}

	private writeServicesRaw(list: StoredService[]): void {
		this.vault.writeJson(SERVICES_FILE, list);
	}

	private readDeploymentsRaw(): DeploymentRecord[] {
		return this.vault.readJson<DeploymentRecord[]>(DEPLOYMENTS_FILE, []);
	}

	private writeDeploymentsRaw(list: DeploymentRecord[]): void {
		this.vault.writeJson(DEPLOYMENTS_FILE, list.slice(0, 250));
	}

	private toPublicProject(raw: StoredProject, allServices: StoredService[]): PanelProject {
		const svcs = allServices.filter((s) => s.projectId === raw.id);
		const running = svcs.filter((s) => s.lastDeploymentStatus === 'running').length;
		return {
			...raw,
			allowedUserIds: raw.allowedUserIds ?? [],
			allowedPulseUsernames: raw.allowedPulseUsernames ?? [],
			servicesCount: svcs.length,
			runningServicesCount: running,
		};
	}

	public canUserAccessProject(
		user: { id: string; username?: string; role: string; authType?: string },
		project: { allowedUserIds?: string[]; allowedPulseUsernames?: string[] }
	): boolean {
		if (user.role === 'owner' || user.role === 'admin') return true;
		if ((project.allowedUserIds ?? []).includes(user.id)) return true;
		if (user.authType === 'pulse' && user.username) {
			return (project.allowedPulseUsernames ?? []).some((u) => u.toLowerCase() === user.username!.toLowerCase());
		}
		return false;
	}

	public canUserAccessService(user: { id: string; username?: string; role: string; authType?: string }, serviceId: string): { found: boolean; allowed: boolean } {
		const service = this.getService(serviceId);
		if (!service) return { found: false, allowed: false };
		if (user.role === 'owner' || user.role === 'admin') return { found: true, allowed: true };
		const project = this.getProject(service.projectId);
		if (!project) return { found: true, allowed: false };
		return { found: true, allowed: this.canUserAccessProject(user, project) };
	}

	public canUserAccessContainer(
		user: { id: string; username?: string; role: string; authType?: string },
		container: { name?: string; labels?: Record<string, string> }
	): boolean {
		if (user.role === 'owner' || user.role === 'admin') return true;
		const labels = container.labels ?? {};
		const labeledProjectId = labels['xernerx.panel.project'];
		if (labeledProjectId) {
			const project = this.getProject(labeledProjectId);
			return Boolean(project && this.canUserAccessProject(user, project));
		}
		const labeledServiceId = labels['xernerx.panel.service'];
		if (labeledServiceId) {
			return this.canUserAccessService(user, labeledServiceId).allowed;
		}
		const cleanName = (container.name || '').replace(/^\/+/, '');
		const composeProj = labels['com.docker.compose.project'];
		for (const svc of this.listServices()) {
			if (cleanName && svc.containerName === cleanName) {
				return this.canUserAccessService(user, svc.id).allowed;
			}
			if (composeProj && composeProj === `xernerx-${svc.id.slice(0, 8)}`) {
				return this.canUserAccessService(user, svc.id).allowed;
			}
		}
		return false;
	}

	public getAllAllowedPulseUsernames(extraAdmins: string[] = []): string[] {
		const set = new Set<string>();
		for (const u of extraAdmins) {
			const clean = u.trim().toLowerCase().replace(/^@/, '');
			if (clean) set.add(clean);
		}
		for (const p of this.readProjectsRaw()) {
			for (const u of p.allowedPulseUsernames ?? []) {
				const clean = u.trim().toLowerCase();
				if (clean) set.add(clean);
			}
		}
		return Array.from(set).sort();
	}

	public removePulseUsernameFromAllProjects(username: string): void {
		const lower = username.trim().toLowerCase().replace(/^@/, '');
		if (!lower) return;
		const list = this.readProjectsRaw();
		let changed = false;
		const next = list.map((p) => {
			const prev = p.allowedPulseUsernames ?? [];
			const filtered = prev.filter((u) => u.toLowerCase() !== lower);
			if (filtered.length !== prev.length) {
				changed = true;
				return { ...p, allowedPulseUsernames: filtered, updatedAt: new Date().toISOString() };
			}
			return p;
		});
		if (changed) this.writeProjectsRaw(next);
	}

	public hasPulseUsernameAccess(username: string): boolean {
		const lower = username.trim().toLowerCase();
		if (!lower) return false;
		return this.readProjectsRaw().some((p) => (p.allowedPulseUsernames ?? []).some((u) => u.toLowerCase() === lower));
	}

	private toPublicService(raw: StoredService, project?: StoredProject): ProjectService {
		const { encryptedGitToken, ...rest } = raw;
		const resolvedProject = project ?? this.readProjectsRaw().find((p) => p.id === raw.projectId);
		return {
			...rest,
			runtimeEngine: raw.runtimeEngine ?? 'auto',
			packageManager: raw.packageManager ?? 'auto',
			networkName: resolvedProject?.networkName ?? projectNetworkName('default'),
			hasGitToken: Boolean(encryptedGitToken),
			githubCommitStatus: raw.githubCommitStatus ?? false,
			configDirtySince: raw.configDirtySince ?? null,
			envCount: this.envService.countForProject(raw.id),
			domains: this.cloudflareHooks ? this.cloudflareHooks.listDomains(raw.id) : [],
		};
	}

	// ---------------------------------------------------------------------------
	// Projects (Easypanel-style groups with a shared Docker network)
	// ---------------------------------------------------------------------------

	public listProjects(): PanelProject[] {
		const services = this.readServicesRaw();
		return this.readProjectsRaw().map((p) => this.toPublicProject(p, services));
	}

	public getProject(projectId: string): PanelProject | null {
		const found = this.readProjectsRaw().find((p) => p.id === projectId);
		if (!found) return null;
		return this.toPublicProject(found, this.readServicesRaw());
	}

	public async createProject(input: CreatePanelProjectInput): Promise<PanelProject> {
		const list = this.readProjectsRaw();
		const now = new Date().toISOString();
		const baseSlug = slugifyProjectName(input.name);
		let slug = baseSlug;
		let suffix = 2;
		while (list.some((p) => p.slug === slug)) {
			slug = `${baseSlug}-${suffix++}`;
		}

		const networkName = projectNetworkName(slug);
		const project: StoredProject = {
			id: crypto.randomUUID(),
			name: input.name,
			slug,
			description: input.description || undefined,
			networkName,
			allowedUserIds: [],
			allowedPulseUsernames: [],
			createdAt: now,
			updatedAt: now,
		};

		list.unshift(project);
		this.writeProjectsRaw(list);
		fs.mkdirSync(this.getProjectMetaDir(project.id), { recursive: true });

		// Proactively create the project's shared Docker bridge network if Docker is reachable
		try {
			await this.docker.ensureNetwork(networkName, {
				'xernerx.panel.project': project.id,
				'xernerx.panel.project.slug': project.slug,
			});
		} catch {
			// Will be retried automatically on first service deploy if Docker is currently offline
		}

		return this.toPublicProject(project, this.readServicesRaw());
	}

	public updateProject(projectId: string, input: UpdatePanelProjectInput): PanelProject | null {
		const list = this.readProjectsRaw();
		const idx = list.findIndex((p) => p.id === projectId);
		if (idx < 0) return null;

		const current = list[idx]!;
		const next: StoredProject = {
			...current,
			name: input.name ?? current.name,
			description: input.description === null ? undefined : (input.description ?? current.description),
			allowedUserIds: input.allowedUserIds !== undefined ? Array.from(new Set(input.allowedUserIds)) : (current.allowedUserIds ?? []),
			allowedPulseUsernames:
				input.allowedPulseUsernames !== undefined
					? Array.from(new Set(input.allowedPulseUsernames.map((u) => u.trim().toLowerCase()).filter(Boolean)))
					: (current.allowedPulseUsernames ?? []),
			updatedAt: new Date().toISOString(),
		};

		list[idx] = next;
		this.writeProjectsRaw(list);
		return this.toPublicProject(next, this.readServicesRaw());
	}

	public async deleteProject(projectId: string, removeFiles = true): Promise<boolean> {
		const projects = this.readProjectsRaw();
		const target = projects.find((p) => p.id === projectId);
		if (!target) return false;

		// Cascade delete all services inside this project
		const services = this.readServicesRaw().filter((s) => s.projectId === projectId);
		for (const svc of services) {
			await this.deleteService(svc.id, removeFiles);
		}

		this.writeProjectsRaw(projects.filter((p) => p.id !== projectId));

		if (removeFiles) {
			try {
				fs.rmSync(this.getProjectMetaDir(projectId), { recursive: true, force: true });
			} catch {
				// ignore
			}
		}

		// Clean up the project's shared Docker network (best-effort)
		try {
			const nets = await this.docker.listNetworks();
			const net = nets.find((n) => n.name === target.networkName);
			if (net) await this.docker.removeNetwork(net.id);
		} catch {
			// ignore if still referenced or Docker offline
		}

		return true;
	}

	// ---------------------------------------------------------------------------
	// Services (Git repo apps & Docker image services inside a Project)
	// ---------------------------------------------------------------------------

	public listServices(projectId?: string): ProjectService[] {
		const projectsById = new Map(this.readProjectsRaw().map((p) => [p.id, p]));
		const all = this.readServicesRaw();
		const filtered = projectId ? all.filter((s) => s.projectId === projectId) : all;
		return filtered.map((s) => this.toPublicService(s, projectsById.get(s.projectId)));
	}

	public getService(serviceId: string): ProjectService | null {
		const found = this.readServicesRaw().find((s) => s.id === serviceId);
		return found ? this.toPublicService(found) : null;
	}

	public createService(projectId: string, input: CreateProjectServiceInput): ProjectService {
		const project = this.readProjectsRaw().find((p) => p.id === projectId);
		if (!project) {
			throw new Error(`Project "${projectId}" not found`);
		}

		const list = this.readServicesRaw();
		const siblings = list.filter((s) => s.projectId === projectId);
		const now = new Date().toISOString();
		const baseSlug = slugifyProjectName(input.name);
		let slug = baseSlug;
		let suffix = 2;
		while (siblings.some((s) => s.slug === slug)) {
			slug = `${baseSlug}-${suffix++}`;
		}

		const serviceId = crypto.randomUUID();
		const service: StoredService = {
			id: serviceId,
			projectId: project.id,
			name: input.name,
			slug,
			kind: input.kind,
			preset: input.preset,
			repoUrl: input.kind === 'git' ? input.repoUrl : undefined,
			branch: input.branch || 'main',
			rootDir: input.rootDir || '.',
			buildMode: input.buildMode || 'auto',
			runtimeEngine: input.runtimeEngine || 'auto',
			runtimeVersion: input.runtimeVersion || undefined,
			packageManager: input.packageManager || 'auto',
			installCommand: input.installCommand || undefined,
			buildCommand: input.buildCommand || undefined,
			startCommand: input.startCommand || undefined,
			composeFile: input.composeFile,
			dockerfilePath: input.dockerfilePath,
			encryptedGitToken: input.gitToken ? this.vault.encrypt(input.gitToken) : undefined,
			githubCommitStatus: input.githubCommitStatus ?? false,
			webhookSecret: input.kind === 'git' ? crypto.randomBytes(24).toString('hex') : undefined,
			autoDeployWebhook: input.autoDeployWebhook ?? true,
			image: input.kind === 'image' ? input.image : undefined,
			command: input.command || [],
			inlineDockerfile: input.kind === 'dockerfile' ? input.inlineDockerfile : undefined,
			inlineCompose: input.kind === 'compose' ? input.inlineCompose : undefined,
			ports: input.ports || [],
			volumes: input.volumes || [],
			restartPolicy: input.restartPolicy || 'unless-stopped',
			containerName: `xernerx-${project.slug}-${slug}`,
			networkAlias: slug,
			envDirtySince: null,
			configDirtySince: null,
			createdAt: now,
			updatedAt: now,
		};

		list.unshift(service);
		this.writeServicesRaw(list);
		fs.mkdirSync(this.getServiceWorkspaceDir(project.id, service.id, service.kind), { recursive: true });
		if (service.kind === 'dockerfile' && service.inlineDockerfile) {
			fs.writeFileSync(path.join(this.getServiceInlineDir(project.id, service.id), 'Dockerfile'), service.inlineDockerfile, 'utf8');
		}
		if (service.kind === 'compose' && service.inlineCompose) {
			fs.writeFileSync(path.join(this.getServiceInlineDir(project.id, service.id), 'compose.yml'), service.inlineCompose, 'utf8');
		}

		if (input.initialEnv && input.initialEnv.length > 0) {
			this.envService.upsertMany(
				service.id,
				input.initialEnv.map((item) => ({
					key: item.key,
					value: item.value,
					secret: item.secret,
					scope: 'both',
				}))
			);
		}

		return this.toPublicService(service, project);
	}

	public updateService(serviceId: string, input: UpdateProjectServiceInput): ProjectService | null {
		const list = this.readServicesRaw();
		const idx = list.findIndex((s) => s.id === serviceId);
		if (idx < 0) return null;

		const current = list[idx]!;
		const now = new Date().toISOString();
		const runtimeConfigChanged =
			(input.kind !== undefined && input.kind !== current.kind) ||
			input.repoUrl !== undefined ||
			input.branch !== undefined ||
			input.rootDir !== undefined ||
			input.buildMode !== undefined ||
			input.runtimeEngine !== undefined ||
			input.runtimeVersion !== undefined ||
			input.packageManager !== undefined ||
			input.installCommand !== undefined ||
			input.buildCommand !== undefined ||
			input.startCommand !== undefined ||
			input.composeFile !== undefined ||
			input.dockerfilePath !== undefined ||
			input.image !== undefined ||
			input.command !== undefined ||
			input.inlineDockerfile !== undefined ||
			input.inlineCompose !== undefined ||
			input.ports !== undefined ||
			input.volumes !== undefined ||
			input.restartPolicy !== undefined ||
			input.gitToken !== undefined;

		const nextKind = input.kind ?? current.kind;
		const nextRepoUrl = input.repoUrl ?? current.repoUrl;
		const next: StoredService = {
			...current,
			name: input.name ?? current.name,
			kind: nextKind,
			repoUrl: nextRepoUrl,
			branch: input.branch ?? current.branch,
			rootDir: input.rootDir ?? current.rootDir,
			buildMode: input.buildMode ?? current.buildMode,
			runtimeEngine: input.runtimeEngine ?? current.runtimeEngine ?? 'auto',
			runtimeVersion: input.runtimeVersion === null ? undefined : input.runtimeVersion !== undefined ? input.runtimeVersion || undefined : current.runtimeVersion,
			packageManager: input.packageManager ?? current.packageManager ?? 'auto',
			installCommand: input.installCommand === null ? undefined : input.installCommand !== undefined ? input.installCommand || undefined : current.installCommand,
			buildCommand: input.buildCommand === null ? undefined : input.buildCommand !== undefined ? input.buildCommand || undefined : current.buildCommand,
			startCommand: input.startCommand === null ? undefined : input.startCommand !== undefined ? input.startCommand || undefined : current.startCommand,
			composeFile: input.composeFile === null ? undefined : (input.composeFile ?? current.composeFile),
			dockerfilePath: input.dockerfilePath === null ? undefined : (input.dockerfilePath ?? current.dockerfilePath),
			image: input.image ?? current.image,
			command: input.command ?? current.command,
			inlineDockerfile: input.inlineDockerfile ?? current.inlineDockerfile,
			inlineCompose: input.inlineCompose ?? current.inlineCompose,
			ports: input.ports ?? current.ports,
			volumes: input.volumes ?? current.volumes,
			restartPolicy: input.restartPolicy ?? current.restartPolicy,
			githubCommitStatus: input.githubCommitStatus ?? current.githubCommitStatus ?? false,
			webhookSecret: nextKind === 'git' ? (current.webhookSecret || crypto.randomBytes(24).toString('hex')) : current.webhookSecret,
			autoDeployWebhook: input.autoDeployWebhook ?? current.autoDeployWebhook,
			encryptedGitToken: input.gitToken === null ? undefined : input.gitToken ? this.vault.encrypt(input.gitToken) : current.encryptedGitToken,
			configDirtySince: runtimeConfigChanged ? now : (current.configDirtySince ?? null),
			updatedAt: now,
		};

		if (nextKind === 'git' && input.repoUrl && current.repoUrl && input.repoUrl !== current.repoUrl) {
			try {
				fs.rmSync(this.getServiceDir(next.projectId, next.id), { recursive: true, force: true });
			} catch {
				// ignore cleanup errors
			}
		}
		if (nextKind === 'folder') {
			fs.mkdirSync(this.getServiceFolderDir(next.projectId, next.id), { recursive: true });
		}

		if (next.kind === 'dockerfile' && input.inlineDockerfile !== undefined) {
			const inlineDir = this.getServiceInlineDir(next.projectId, next.id);
			fs.mkdirSync(inlineDir, { recursive: true });
			fs.writeFileSync(path.join(inlineDir, 'Dockerfile'), input.inlineDockerfile, 'utf8');
		}
		if (next.kind === 'compose' && input.inlineCompose !== undefined) {
			const inlineDir = this.getServiceInlineDir(next.projectId, next.id);
			fs.mkdirSync(inlineDir, { recursive: true });
			fs.writeFileSync(path.join(inlineDir, 'compose.yml'), input.inlineCompose, 'utf8');
		}

		list[idx] = next;
		this.writeServicesRaw(list);
		return this.toPublicService(next);
	}

	public markEnvDirty(serviceId: string): void {
		const list = this.readServicesRaw();
		const idx = list.findIndex((s) => s.id === serviceId);
		if (idx < 0) return;
		list[idx] = {
			...list[idx]!,
			envDirtySince: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		this.writeServicesRaw(list);
	}

	public async deleteService(serviceId: string, removeFiles = true): Promise<boolean> {
		const list = this.readServicesRaw();
		const target = list.find((s) => s.id === serviceId);
		if (!target) return false;

		// Stop & remove any managed Docker container(s) belonging to this service
		try {
			const containers = await this.docker.listContainers(true);
			for (const c of containers) {
				if (c.name === target.containerName || c.labels['xernerx.panel.service'] === target.id || c.labels['com.docker.compose.project'] === target.containerName) {
					await this.docker.removeContainer(c.id, true).catch(() => {});
				}
			}
		} catch {
			// Docker may be offline
		}

		this.writeServicesRaw(list.filter((s) => s.id !== serviceId));
		this.envService.deleteProject(serviceId);
		if (this.cloudflareHooks) {
			await this.cloudflareHooks.onServiceDeleted(serviceId).catch(() => {});
		}

		if (removeFiles) {
			try {
				fs.rmSync(this.getServiceMetaDir(target.projectId, target.id), { recursive: true, force: true });
			} catch {
				// ignore
			}
		}
		return true;
	}

	public async getServiceContainers(serviceId: string) {
		const service = this.readServicesRaw().find((s) => s.id === serviceId);
		if (!service) return [];
		const canaryPrefix = `${service.containerName}-next-`;
		try {
			const containers = await this.docker.listContainers(true);
			return containers.filter(
				(c) =>
					!c.name.startsWith(canaryPrefix) &&
					(c.name === service.containerName || c.labels['xernerx.panel.service'] === service.id || c.labels['com.docker.compose.project'] === service.containerName)
			);
		} catch {
			return [];
		}
	}

	public async runServiceAction(serviceId: string, action: 'start' | 'stop' | 'restart'): Promise<number> {
		const containers = await this.getServiceContainers(serviceId);
		for (const c of containers) {
			if (action === 'start') await this.docker.startContainer(c.id);
			else if (action === 'stop') await this.docker.stopContainer(c.id);
			else if (action === 'restart') await this.docker.restartContainer(c.id);
		}
		if (containers.length > 0) {
			this.updateServiceDeploymentState(serviceId, {
				lastDeploymentStatus: action === 'stop' ? 'stopped' : 'running',
			});
		}
		return containers.length;
	}

	// ---------------------------------------------------------------------------
	// Deployments & Streaming Logs
	// ---------------------------------------------------------------------------

	public listDeployments(filter?: { projectId?: string; serviceId?: string }): DeploymentRecord[] {
		const all = this.readDeploymentsRaw();
		return all.filter((d) => {
			if (filter?.serviceId && d.serviceId !== filter.serviceId) return false;
			if (filter?.projectId && d.projectId !== filter.projectId) return false;
			return true;
		});
	}

	public getDeployment(deploymentId: string): DeploymentRecord | null {
		return this.readDeploymentsRaw().find((d) => d.id === deploymentId) ?? null;
	}

	public readDeploymentLogs(deploymentId: string): DeployLogEvent[] {
		const logPath = this.getDeployLogPath(deploymentId);
		if (!fs.existsSync(logPath)) return [];
		const raw = fs.readFileSync(logPath, 'utf8');
		const out: DeployLogEvent[] = [];
		for (const line of raw.split('\n')) {
			if (!line.trim()) continue;
			try {
				out.push(JSON.parse(line) as DeployLogEvent);
			} catch {
				out.push({ deploymentId, stream: 'stdout', line, timestamp: new Date().toISOString() });
			}
		}
		return out;
	}

	public subscribeDeploymentLogs(deploymentId: string, onEvent: (ev: DeployLogEvent) => void, onDone?: (record: DeploymentRecord | null) => void): () => void {
		for (const existing of this.readDeploymentLogs(deploymentId)) {
			onEvent(existing);
		}
		const rec = this.getDeployment(deploymentId);
		if (rec && (rec.status === 'running' || rec.status === 'failed' || rec.status === 'rolled_back' || rec.status === 'stopped') && !this.activeDeployments.has(deploymentId)) {
			onDone?.(rec);
			return () => {};
		}

		const logListener = (ev: DeployLogEvent) => {
			if (ev.deploymentId === deploymentId) onEvent(ev);
		};
		const doneListener = (finished: DeploymentRecord) => {
			if (finished.id === deploymentId) onDone?.(finished);
		};
		this.logBus.on('log', logListener);
		this.logBus.on('done', doneListener);
		return () => {
			this.logBus.off('log', logListener);
			this.logBus.off('done', doneListener);
		};
	}

	public verifyWebhookSignature(serviceId: string, rawBody: string | Buffer, headers: Record<string, string | string[] | undefined>): boolean {
		const raw = this.readServicesRaw().find((s) => s.id === serviceId);
		if (!raw || raw.kind !== 'git' || !raw.autoDeployWebhook || !raw.webhookSecret) return false;

		const sig256 = headers['x-hub-signature-256'];
		if (typeof sig256 === 'string' && sig256.startsWith('sha256=')) {
			const expected = 'sha256=' + crypto.createHmac('sha256', raw.webhookSecret).update(rawBody).digest('hex');
			const a = Buffer.from(sig256);
			const b = Buffer.from(expected);
			return a.length === b.length && crypto.timingSafeEqual(a, b);
		}

		const gitlabToken = headers['x-gitlab-token'];
		if (typeof gitlabToken === 'string') {
			const a = Buffer.from(gitlabToken);
			const b = Buffer.from(raw.webhookSecret);
			return a.length === b.length && crypto.timingSafeEqual(a, b);
		}

		return false;
	}

	public triggerDeploy(serviceId: string, trigger: DeploymentTrigger = 'manual'): DeploymentRecord {
		const service = this.readServicesRaw().find((s) => s.id === serviceId);
		if (!service) {
			throw new Error(`Service "${serviceId}" not found`);
		}
		const project = this.readProjectsRaw().find((p) => p.id === service.projectId);
		if (!project) {
			throw new Error(`Parent project "${service.projectId}" not found`);
		}

		const record: DeploymentRecord = {
			id: crypto.randomUUID(),
			projectId: project.id,
			serviceId: service.id,
			status: 'queued',
			trigger,
			branch: service.kind === 'git' ? service.branch : undefined,
			image: service.kind === 'image' ? service.image : undefined,
			startedAt: new Date().toISOString(),
		};

		const list = this.readDeploymentsRaw();
		list.unshift(record);
		this.writeDeploymentsRaw(list);
		this.activeDeployments.add(record.id);

		void this.executeDeployment(project, service, record);
		return record;
	}

	private appendLog(deploymentId: string, stream: 'stdout' | 'stderr' | 'system', line: string): void {
		const ev: DeployLogEvent = {
			deploymentId,
			stream,
			line,
			timestamp: new Date().toISOString(),
		};
		const logPath = this.getDeployLogPath(deploymentId);
		fs.mkdirSync(path.dirname(logPath), { recursive: true });
		fs.appendFileSync(logPath, `${JSON.stringify(ev)}\n`, 'utf8');
		this.logBus.emit('log', ev);
	}

	private updateDeploymentRecord(next: DeploymentRecord): void {
		const list = this.readDeploymentsRaw();
		const idx = list.findIndex((d) => d.id === next.id);
		if (idx >= 0) {
			list[idx] = next;
		} else {
			list.unshift(next);
		}
		this.writeDeploymentsRaw(list);
	}

	private updateServiceDeploymentState(serviceId: string, patch: Partial<StoredService>): void {
		const list = this.readServicesRaw();
		const idx = list.findIndex((s) => s.id === serviceId);
		if (idx < 0) return;
		list[idx] = {
			...list[idx]!,
			...patch,
			updatedAt: new Date().toISOString(),
		};
		this.writeServicesRaw(list);
	}

	private runCommandStream(deploymentId: string, cmd: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv; redactTokens?: string[] }): Promise<void> {
		return new Promise((resolve, reject) => {
			const child = spawn(cmd, args, {
				cwd: options.cwd,
				env: options.env ?? process.env,
				stdio: ['ignore', 'pipe', 'pipe'],
				shell: false,
			});

			const sanitize = (text: string): string => {
				let out = text;
				for (const tok of options.redactTokens || []) {
					if (tok && tok.length > 3) out = out.split(tok).join('***');
				}
				return out;
			};

			const wire = (stream: NodeJS.ReadableStream | null, kind: 'stdout' | 'stderr') => {
				if (!stream) return;
				let buf = '';
				stream.on('data', (chunk: Buffer) => {
					buf += chunk.toString('utf8');
					const lines = buf.split(/\r?\n/);
					buf = lines.pop() ?? '';
					for (const line of lines) {
						if (line.length > 0) this.appendLog(deploymentId, kind, sanitize(line));
					}
				});
				stream.on('end', () => {
					if (buf.trim().length > 0) this.appendLog(deploymentId, kind, sanitize(buf));
				});
			};

			wire(child.stdout, 'stdout');
			wire(child.stderr, 'stderr');

			child.on('error', (err) => reject(err));
			child.on('close', (code) => {
				if (code === 0) resolve();
				else reject(new Error(`${cmd} ${args[0] || ''} exited with code ${code}`));
			});
		});
	}

	private resolveSafeWorkDir(baseDir: string, rootDir?: string): string {
		const trimmed = (rootDir || '.').trim().replace(/^\/+/, '') || '.';
		const workDir = path.resolve(baseDir, trimmed);
		if (!workDir.startsWith(baseDir)) {
			throw new Error('Invalid rootDir: escapes workspace directory');
		}
		return workDir;
	}

	private async postGitHubCommitStatus(
		service: StoredService,
		fullSha: string | undefined,
		state: 'pending' | 'success' | 'failure',
		description: string,
		deploymentId: string
	): Promise<void> {
		if (!service.githubCommitStatus || !fullSha || !service.repoUrl) return;
		const m = service.repoUrl.match(/github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?\/?$/i);
		if (!m) return;
		const serviceToken = service.encryptedGitToken ? this.vault.decrypt(service.encryptedGitToken) : undefined;
		const token = serviceToken || this.defaultGitCredentialsProvider?.().token;
		if (!token) return;
		try {
			const res = await fetch(`https://api.github.com/repos/${m[1]}/${m[2]}/statuses/${fullSha}`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: 'application/vnd.github+json',
					'Content-Type': 'application/json',
					'User-Agent': 'Xernerx-Panel',
				},
				body: JSON.stringify({
					state,
					context: `xernerx-panel/${service.slug}`,
					description: description.slice(0, 140),
				}),
			});
			if (!res.ok) {
				this.appendLog(deploymentId, 'system', `GitHub commit status (${state}) skipped: HTTP ${res.status}`);
			}
		} catch {
			// non-fatal
		}
	}

	private async syncGitRepository(
		project: StoredProject,
		service: StoredService,
		deploymentId: string
	): Promise<{ commitSha?: string; fullCommitSha?: string; commitMessage?: string; commitAuthor?: string }> {
		if (!service.repoUrl) throw new Error('Missing Git repository URL');
		const repoDir = this.getServiceDir(project.id, service.id);
		fs.mkdirSync(path.dirname(repoDir), { recursive: true });
		const cleanBranch = (service.branch || 'main').trim().replace(/^refs\/heads\//i, '') || 'main';

		const serviceToken = service.encryptedGitToken ? this.vault.decrypt(service.encryptedGitToken) : undefined;
		const fallbackCreds = !serviceToken ? this.defaultGitCredentialsProvider?.() : undefined;
		const gitToken = serviceToken || fallbackCreds?.token;
		const gitUsername = (!serviceToken && fallbackCreds?.username?.trim()) || 'x-access-token';
		const redactTokens: string[] = [];
		if (gitToken) redactTokens.push(gitToken);

		const authHeaderArgs: string[] = [];
		if (gitToken && /^https?:\/\//i.test(service.repoUrl)) {
			const b64 = Buffer.from(`${gitUsername}:${gitToken}`, 'utf8').toString('base64');
			redactTokens.push(b64);
			authHeaderArgs.push('-c', `http.extraHeader=AUTHORIZATION: Basic ${b64}`);
			this.appendLog(
				deploymentId,
				'system',
				serviceToken ? 'Authenticating with service-specific Git token.' : 'Authenticating with server default Git PAT.'
			);
		}

		const gitEnv: NodeJS.ProcessEnv = {
			...process.env,
			GIT_TERMINAL_PROMPT: '0',
		};

		const hasGitDir = fs.existsSync(path.join(repoDir, '.git'));
		if (!hasGitDir) {
			if (fs.existsSync(repoDir)) {
				fs.rmSync(repoDir, { recursive: true, force: true });
			}
			this.appendLog(deploymentId, 'system', `Cloning ${service.repoUrl} (branch: ${cleanBranch})...`);
			await this.runCommandStream(deploymentId, 'git', [...authHeaderArgs, 'clone', '--depth', '1', '--branch', cleanBranch, service.repoUrl, repoDir], {
				cwd: path.dirname(repoDir),
				env: gitEnv,
				redactTokens,
			});
		} else {
			this.appendLog(deploymentId, 'system', `Fetching latest changes from branch "${cleanBranch}"...`);
			await this.runCommandStream(deploymentId, 'git', [...authHeaderArgs, 'fetch', '--depth', '1', 'origin', cleanBranch], { cwd: repoDir, env: gitEnv, redactTokens });
			await this.runCommandStream(deploymentId, 'git', ['checkout', '-B', cleanBranch, 'FETCH_HEAD'], {
				cwd: repoDir,
				env: gitEnv,
				redactTokens,
			});
			await this.runCommandStream(deploymentId, 'git', ['reset', '--hard', 'FETCH_HEAD'], {
				cwd: repoDir,
				env: gitEnv,
				redactTokens,
			});
		}

		try {
			const { stdout } = await execFileAsync('git', ['log', '-1', '--pretty=format:%H%n%s%n%an'], { cwd: repoDir, timeout: 5000 });
			const [sha, msg, author] = stdout.split('\n');
			const fullSha = sha?.trim();
			return {
				commitSha: fullSha?.slice(0, 12),
				fullCommitSha: fullSha,
				commitMessage: msg?.trim(),
				commitAuthor: author?.trim(),
			};
		} catch {
			return {};
		}
	}

	public inspectServiceRuntime(serviceId: string): DetectedRuntimeInfo | null {
		const raw = this.readServicesRaw().find((s) => s.id === serviceId);
		if (!raw || (raw.kind !== 'git' && raw.kind !== 'folder')) return null;
		const baseDir = raw.kind === 'folder' ? this.getServiceFolderDir(raw.projectId, raw.id) : this.getServiceDir(raw.projectId, raw.id);
		try {
			const workDir = this.resolveSafeWorkDir(baseDir, raw.rootDir);
			return detectServiceRuntime(workDir, raw);
		} catch {
			return null;
		}
	}

	private detectBuildStrategy(service: StoredService, workDir: string, metaDir?: string): { mode: 'compose' | 'dockerfile'; filePath: string; autoSummary?: string } {
		const composeCandidates = service.composeFile ? [service.composeFile] : ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
		const dockerfileCandidates = service.dockerfilePath ? [service.dockerfilePath] : ['Dockerfile', 'dockerfile'];

		if (service.buildMode === 'compose') {
			const match = composeCandidates.find((f) => fs.existsSync(path.join(workDir, f)));
			if (!match) throw new Error(`Compose file not found in ${workDir} (checked: ${composeCandidates.join(', ')})`);
			return { mode: 'compose', filePath: path.join(workDir, match) };
		}

		if (service.buildMode === 'dockerfile') {
			const match = dockerfileCandidates.find((f) => fs.existsSync(path.join(workDir, f)));
			if (!match) throw new Error(`Dockerfile not found in ${workDir} (checked: ${dockerfileCandidates.join(', ')})`);
			return { mode: 'dockerfile', filePath: path.join(workDir, match) };
		}

		const composeMatch = composeCandidates.find((f) => fs.existsSync(path.join(workDir, f)));
		if (composeMatch) return { mode: 'compose', filePath: path.join(workDir, composeMatch) };

		const dockerMatch = dockerfileCandidates.find((f) => fs.existsSync(path.join(workDir, f)));
		if (dockerMatch) return { mode: 'dockerfile', filePath: path.join(workDir, dockerMatch) };

		if (metaDir) {
			const synthesized = synthesizeRuntimeDockerfile(workDir, metaDir, service);
			if (synthesized) {
				return { mode: 'dockerfile', filePath: synthesized.filePath, autoSummary: synthesized.summary };
			}
		}

		throw new Error('Auto-detect failed: no Dockerfile, compose.yml, or recognized entrypoint (package.json, main.js, main.py, index.html) found.');
	}

	private async verifyContainerStartup(
		containerId: string,
		options?: { windowMs?: number; pollMs?: number }
	): Promise<
		| { ok: true; exitedCleanly: boolean }
		| { ok: false; exitCode: number; oomKilled: boolean; logs: ContainerLogChunk[]; summary: string; stack?: string }
	> {
		const windowMs = options?.windowMs ?? (this.dryRunDocker ? 0 : 3200);
		const pollMs = options?.pollMs ?? 400;
		const deadline = Date.now() + windowMs;

		while (true) {
			const info = await this.docker.inspectContainer(containerId);
			const state =
				(info.State as
					| { Running?: boolean; Restarting?: boolean; ExitCode?: number; OOMKilled?: boolean; Status?: string; Error?: string }
					| undefined) || {};
			const exitCode = typeof state.ExitCode === 'number' ? state.ExitCode : 0;
			const oomKilled = Boolean(state.OOMKilled);
			const crashed = oomKilled || Boolean(state.Restarting) || (!state.Running && (exitCode !== 0 || state.Status === 'dead'));

			if (crashed) {
				const logs = await this.docker.getContainerLogs(containerId, { tail: 60 }).catch(() => []);
				const details = extractCrashDetails(logs, exitCode, oomKilled, state.Error);
				return { ok: false, exitCode, oomKilled, logs, ...details };
			}

			if (!state.Running && exitCode === 0) {
				return { ok: true, exitedCleanly: true };
			}

			if (Date.now() >= deadline) {
				return { ok: true, exitedCleanly: false };
			}

			const waitMs = Math.min(pollMs, Math.max(50, deadline - Date.now()));
			await new Promise((resolve) => setTimeout(resolve, waitMs));
		}
	}

	/**
	 * Optimistic deploy:
	 * 1. If a previous container is running, start the new candidate alongside it (with restartPolicy 'no')
	 *    and verify startup health BEFORE stopping the old process.
	 * 2. If the new process crashes on startup -> capture crash logs + stack, remove candidate, KEEP old process running,
	 *    and throw OptimisticRollbackError (marked `rolled_back` in Deployments).
	 * 3. If the new process stays healthy -> stop & remove old container(s) and cut over seamlessly.
	 * 4. If no previous container is running -> start with restartPolicy 'no', verify startup, then enable configured restart policy.
	 */
	private async deployContainerOptimistically(params: {
		project: StoredProject;
		service: StoredService;
		record: DeploymentRecord;
		image: string;
		command?: string[];
		runtimeEnv: Record<string, string>;
		commonLabels: Record<string, string>;
	}): Promise<string> {
		const { project, service, record, image, command, runtimeEnv, commonLabels } = params;
		const canaryPrefix = `${service.containerName}-next-`;
		const allContainers = await this.docker.listContainers(true);
		const serviceContainers = allContainers.filter(
			(c) => c.name === service.containerName || c.labels['xernerx.panel.service'] === service.id
		);

		// Clean up any stale temporary candidate containers from an interrupted deploy
		const previousContainers = [];
		for (const c of serviceContainers) {
			if (c.name.startsWith(canaryPrefix)) {
				await this.docker.removeContainer(c.id, true).catch(() => {});
			} else {
				previousContainers.push(c);
			}
		}

		const previousRunning = previousContainers.filter((c) => c.state === 'running');
		const hasRunningPrevious = previousRunning.length > 0;

		if (hasRunningPrevious) {
			const oldPrimary = previousRunning[0]!;
			const candidateName = `${canaryPrefix}${record.id.slice(0, 6)}`;
			const hasHostPorts = service.ports.length > 0;

			this.appendLog(
				record.id,
				'system',
				`Optimistic deploy: starting candidate ${candidateName} alongside running ${oldPrimary.name} (${oldPrimary.shortId})...`
			);

			let candidate: { id: string };
			try {
				candidate = await this.docker.createAndStartContainer({
					name: candidateName,
					image,
					command,
					env: runtimeEnv,
					ports: [],
					volumes: service.volumes,
					restartPolicy: 'no',
					networkName: project.networkName,
					labels: commonLabels,
				});
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				this.appendLog(record.id, 'stderr', `Candidate container failed to start: ${msg}`);
				this.appendLog(record.id, 'system', `Rolled back — previous container ${oldPrimary.name} (${oldPrimary.shortId}) kept running.`);
				throw new OptimisticRollbackError(msg, { keptPreviousProcess: true });
			}

			this.appendLog(record.id, 'system', `Verifying new process startup (${this.dryRunDocker ? 'instant check' : '3.2s health window'})...`);
			const check = await this.verifyContainerStartup(candidate.id);

			if (!check.ok) {
				this.appendLog(record.id, 'stderr', `CRITICAL: New process crashed during startup — ${check.summary}`);
				const snippet = check.logs.filter((l) => !l.event).slice(-40);
				for (const item of snippet) {
					this.appendLog(record.id, 'stderr', item.line);
				}
				await this.docker.removeContainer(candidate.id, true).catch(() => {});
				this.appendLog(
					record.id,
					'system',
					`Removed failed candidate ${candidateName}. Previous container ${oldPrimary.name} (${oldPrimary.shortId}) remains running.`
				);
				throw new OptimisticRollbackError(check.summary, {
					errorStack: check.stack,
					keptPreviousProcess: true,
				});
			}

			this.appendLog(record.id, 'system', `New process verified OK — stopping previous container(s) and cutting over...`);

			if (!hasHostPorts) {
				for (const prev of previousContainers) {
					this.appendLog(record.id, 'system', `Stopping previous container ${prev.name} (${prev.shortId})...`);
					await this.docker.removeContainer(prev.id, true).catch(() => {});
				}
				await this.docker.renameContainer(candidate.id, service.containerName);
				await this.docker.updateContainerRestartPolicy(candidate.id, service.restartPolicy);
				if (!check.exitedCleanly) {
					await this.docker.disconnectContainerFromNetwork(project.networkName, candidate.id).catch(() => {});
					await this.docker.connectContainerToNetwork(project.networkName, candidate.id, [service.networkAlias]).catch(() => {});
				}
				this.appendLog(
					record.id,
					'system',
					`Cutover complete: ${service.containerName} is live (${candidate.id.slice(0, 12)}) on network ${project.networkName}.`
				);
				return candidate.id;
			}

			// Host ports are mapped: swap candidate out and start production container with real host port bindings
			await this.docker.removeContainer(candidate.id, true).catch(() => {});
			for (const prev of previousContainers) {
				this.appendLog(record.id, 'system', `Stopping previous container ${prev.name} (${prev.shortId})...`);
				await this.docker.removeContainer(prev.id, true).catch(() => {});
			}
			const promoted = await this.docker.createAndStartContainer({
				name: service.containerName,
				image,
				command,
				env: runtimeEnv,
				ports: service.ports,
				volumes: service.volumes,
				restartPolicy: service.restartPolicy,
				networkName: project.networkName,
				networkAliases: [service.networkAlias],
				labels: commonLabels,
			});
			this.appendLog(
				record.id,
				'system',
				`Cutover complete: ${service.containerName} is live with mapped ports (${promoted.id.slice(0, 12)}) on network ${project.networkName}.`
			);
			return promoted.id;
		}

		// No previously running container — remove any old stopped/failed containers and verify the new process
		for (const prev of previousContainers) {
			this.appendLog(record.id, 'system', `Removing previous stopped container ${prev.name} (${prev.shortId})...`);
			await this.docker.removeContainer(prev.id, true).catch(() => {});
		}

		const created = await this.docker.createAndStartContainer({
			name: service.containerName,
			image,
			command,
			env: runtimeEnv,
			ports: service.ports,
			volumes: service.volumes,
			restartPolicy: 'no',
			networkName: project.networkName,
			networkAliases: [service.networkAlias],
			labels: commonLabels,
		});
		this.appendLog(
			record.id,
			'system',
			`Container ${service.containerName} started (${created.id.slice(0, 12)}) — verifying startup (${this.dryRunDocker ? 'instant' : '3.2s'})...`
		);

		const check = await this.verifyContainerStartup(created.id);
		if (!check.ok) {
			this.appendLog(record.id, 'stderr', `CRITICAL: Process crashed during startup — ${check.summary}`);
			const snippet = check.logs.filter((l) => !l.event).slice(-40);
			for (const item of snippet) {
				this.appendLog(record.id, 'stderr', item.line);
			}
			throw new OptimisticRollbackError(check.summary, {
				errorStack: check.stack,
				keptPreviousProcess: false,
			});
		}

		await this.docker.updateContainerRestartPolicy(created.id, service.restartPolicy).catch(() => {});
		this.appendLog(record.id, 'system', `Container ${service.containerName} verified running (${created.id.slice(0, 12)}) on network ${project.networkName}.`);
		return created.id;
	}

	private async executeDeployment(project: StoredProject, service: StoredService, record: DeploymentRecord): Promise<void> {
		const startedMs = Date.now();
		let fullCommitSha: string | undefined;
		try {
			// Step 1: Ensure the project's shared Docker bridge network exists
			await this.docker.ensureNetwork(project.networkName, {
				'xernerx.panel.project': project.id,
				'xernerx.panel.project.slug': project.slug,
			});
			this.appendLog(record.id, 'system', `Shared project network ready: "${project.networkName}" (internal hostname: "${service.networkAlias}")`);

			const runtimeEnv = this.envService.getPlainMap(service.id, 'runtime');
			const buildEnv = this.envService.getPlainMap(service.id, 'build');
			const commonLabels = {
				'xernerx.panel.managed': 'true',
				'xernerx.panel.project': project.id,
				'xernerx.panel.project.slug': project.slug,
				'xernerx.panel.service': service.id,
				'xernerx.panel.service.slug': service.slug,
				'xernerx.panel.deployment': record.id,
			};
			const deployedContainerIds: string[] = [];

			if (service.kind === 'image') {
				if (!service.image) throw new Error('Docker image reference is missing');
				record.detectedMode = 'image';
				record.status = 'building';
				this.updateDeploymentRecord(record);
				this.updateServiceDeploymentState(service.id, { lastDeploymentId: record.id, lastDeploymentStatus: 'building' });

				this.appendLog(record.id, 'system', `Injected ${Object.keys(runtimeEnv).length} runtime environment variable(s).`);

				if (this.dryRunDocker) {
					this.appendLog(record.id, 'system', `[dry-run] Pulling image ${service.image} via mock adapter...`);
					await this.docker.pullImage(service.image);
				} else {
					this.appendLog(record.id, 'system', `Pulling Docker image ${service.image}...`);
					await this.docker.pullImage(service.image);
				}

				record.status = 'deploying';
				this.updateDeploymentRecord(record);
				this.updateServiceDeploymentState(service.id, { lastDeploymentStatus: 'deploying' });

				const deployedId = await this.deployContainerOptimistically({
					project,
					service,
					record,
					image: service.image,
					command: service.command,
					runtimeEnv,
					commonLabels,
				});
				deployedContainerIds.push(deployedId);
			} else if (service.kind === 'dockerfile' || service.kind === 'compose') {
				const inlineDir = this.getServiceInlineDir(project.id, service.id);
				fs.mkdirSync(inlineDir, { recursive: true });
				const metaDir = this.getServiceMetaDir(project.id, service.id);
				const envFilePath = path.join(metaDir, '.panel.env');
				const envContent = `${this.envService.exportDotEnv(service.id, 'all')}\nXERNERX_PROJECT_NETWORK=${project.networkName}\n`;
				fs.writeFileSync(envFilePath, envContent, { encoding: 'utf8', mode: 0o600 });

				if (service.kind === 'dockerfile') {
					const dockerfilePath = path.join(inlineDir, 'Dockerfile');
					if (service.inlineDockerfile?.trim()) {
						fs.writeFileSync(dockerfilePath, service.inlineDockerfile, 'utf8');
					} else if (!fs.existsSync(dockerfilePath)) {
						throw new Error('Inline Dockerfile content is missing');
					}
					record.detectedMode = 'dockerfile';
					record.status = 'building';
					this.updateDeploymentRecord(record);
					this.updateServiceDeploymentState(service.id, { lastDeploymentId: record.id, lastDeploymentStatus: 'building' });
					this.appendLog(record.id, 'system', `Building inline Dockerfile in ${inlineDir}`);
					this.appendLog(record.id, 'system', `Injected ${Object.keys(runtimeEnv).length} runtime and ${Object.keys(buildEnv).length} build environment variable(s).`);

					const imageTag = `xernerx-panel/${project.slug}-${service.slug}:inline`;
					if (this.dryRunDocker) {
						this.appendLog(record.id, 'system', '[dry-run] Skipping real Docker build and deploying container via adapter.');
					} else {
						const buildArgs: string[] = ['build', '-f', dockerfilePath, '-t', imageTag];
						for (const [k, v] of Object.entries(buildEnv)) {
							buildArgs.push('--build-arg', `${k}=${v}`);
						}
						buildArgs.push(inlineDir);
						await this.runCommandStream(record.id, 'docker', buildArgs, {
							cwd: inlineDir,
							redactTokens: Object.values(buildEnv).filter((v) => v.length > 6),
						});
					}

					record.status = 'deploying';
					this.updateDeploymentRecord(record);
					this.updateServiceDeploymentState(service.id, { lastDeploymentStatus: 'deploying' });

					const deployedId = await this.deployContainerOptimistically({
						project,
						service,
						record,
						image: imageTag,
						command: service.command,
						runtimeEnv,
						commonLabels,
					});
					deployedContainerIds.push(deployedId);
				} else {
					const composePath = path.join(inlineDir, 'compose.yml');
					if (service.inlineCompose?.trim()) {
						fs.writeFileSync(composePath, service.inlineCompose, 'utf8');
					} else if (!fs.existsSync(composePath)) {
						throw new Error('Inline Compose YAML content is missing');
					}
					record.detectedMode = 'compose';
					record.status = 'building';
					this.updateDeploymentRecord(record);
					this.updateServiceDeploymentState(service.id, { lastDeploymentId: record.id, lastDeploymentStatus: 'building' });
					this.appendLog(record.id, 'system', `Deploying inline compose.yml in ${inlineDir}`);
					this.appendLog(record.id, 'system', `Injected ${Object.keys(runtimeEnv).length} runtime environment variable(s).`);

					if (this.dryRunDocker) {
						this.appendLog(record.id, 'system', '[dry-run] Skipping docker compose up and registering container via adapter.');
						const existingContainers = await this.docker.listContainers(true);
						for (const c of existingContainers) {
							if (c.name === service.containerName || c.labels['xernerx.panel.service'] === service.id) {
								await this.docker.removeContainer(c.id, true);
							}
						}
						const created = await this.docker.createAndStartContainer({
							name: service.containerName,
							image: `xernerx-panel/${project.slug}-${service.slug}:compose`,
							env: runtimeEnv,
							ports: service.ports,
							volumes: service.volumes,
							restartPolicy: service.restartPolicy,
							networkName: project.networkName,
							networkAliases: [service.networkAlias],
							labels: { ...commonLabels, 'com.docker.compose.project': service.containerName },
						});
						deployedContainerIds.push(created.id);
					} else {
						const composeProjectName = service.containerName;
						const composeArgs = ['compose', '-p', composeProjectName, '-f', composePath, '--env-file', envFilePath, 'up', '-d', '--build', '--remove-orphans'];
						this.appendLog(record.id, 'system', `Running docker ${composeArgs.join(' ')}`);
						record.status = 'deploying';
						this.updateDeploymentRecord(record);
						await this.runCommandStream(record.id, 'docker', composeArgs, { cwd: inlineDir });

						const composeContainers = (await this.docker.listContainers(true)).filter((c) => c.labels['com.docker.compose.project'] === composeProjectName);
						for (const c of composeContainers) {
							const composeSvcName = c.labels['com.docker.compose.service'];
							const aliases = [service.networkAlias, ...(composeSvcName ? [composeSvcName] : [])];
							await this.docker.connectContainerToNetwork(project.networkName, c.id, aliases);
							deployedContainerIds.push(c.id);
							this.appendLog(record.id, 'system', `Attached compose container ${c.name} to shared network ${project.networkName}.`);
						}
					}
				}
			} else if (service.kind === 'folder') {
				const folderDir = this.getServiceFolderDir(project.id, service.id);
				fs.mkdirSync(folderDir, { recursive: true });
				const workDir = this.resolveSafeWorkDir(folderDir, service.rootDir);

				const metaDir = this.getServiceMetaDir(project.id, service.id);
				let strategy: { mode: 'compose' | 'dockerfile'; filePath: string; autoSummary?: string };
				try {
					strategy = this.detectBuildStrategy(service, workDir, metaDir);
				} catch (err) {
					throw new Error(
						err instanceof Error
							? err.message
							: 'Workspace folder is empty — upload your app files (e.g. main.js, package.json, index.html, main.py, or Dockerfile) in the Files tab first.'
					);
				}

				record.detectedMode = strategy.mode;
				record.status = 'building';
				this.updateDeploymentRecord(record);
				this.updateServiceDeploymentState(service.id, { lastDeploymentId: record.id, lastDeploymentStatus: 'building' });

				const envFilePath = path.join(metaDir, '.panel.env');
				const envContent = `${this.envService.exportDotEnv(service.id, 'all')}\nXERNERX_PROJECT_NETWORK=${project.networkName}\n`;
				fs.writeFileSync(envFilePath, envContent, { encoding: 'utf8', mode: 0o600 });

				if (strategy.autoSummary) {
					this.appendLog(record.id, 'system', `No Dockerfile found — auto-detected ${strategy.autoSummary}.`);
				} else {
					this.appendLog(record.id, 'system', `Building from workspace folder (${strategy.mode}: ${path.basename(strategy.filePath)})`);
				}
				this.appendLog(record.id, 'system', `Injected ${Object.keys(runtimeEnv).length} runtime and ${Object.keys(buildEnv).length} build environment variable(s).`);

				if (this.dryRunDocker) {
					this.appendLog(record.id, 'system', '[dry-run] Skipping real Docker build/up and deploying container via adapter.');
					record.status = 'deploying';
					this.updateDeploymentRecord(record);
					const deployedId = await this.deployContainerOptimistically({
						project,
						service,
						record,
						image: `xernerx-panel/${project.slug}-${service.slug}:folder`,
						command: service.command,
						runtimeEnv,
						commonLabels,
					});
					deployedContainerIds.push(deployedId);
				} else if (strategy.mode === 'compose') {
					const composeProjectName = service.containerName;
					const composeArgs = ['compose', '-p', composeProjectName, '-f', strategy.filePath, '--env-file', envFilePath, 'up', '-d', '--build', '--remove-orphans'];
					this.appendLog(record.id, 'system', `Running docker ${composeArgs.join(' ')}`);
					record.status = 'deploying';
					this.updateDeploymentRecord(record);
					await this.runCommandStream(record.id, 'docker', composeArgs, { cwd: workDir });

					const composeContainers = (await this.docker.listContainers(true)).filter((c) => c.labels['com.docker.compose.project'] === composeProjectName);
					for (const c of composeContainers) {
						const composeSvcName = c.labels['com.docker.compose.service'];
						const aliases = [service.networkAlias, ...(composeSvcName ? [composeSvcName] : [])];
						await this.docker.connectContainerToNetwork(project.networkName, c.id, aliases);
						deployedContainerIds.push(c.id);
						this.appendLog(record.id, 'system', `Attached compose container ${c.name} to shared network ${project.networkName}.`);
					}
				} else {
					const imageTag = `xernerx-panel/${project.slug}-${service.slug}:folder`;
					const buildArgs: string[] = ['build', '-f', strategy.filePath, '-t', imageTag];
					for (const [k, v] of Object.entries(buildEnv)) {
						buildArgs.push('--build-arg', `${k}=${v}`);
					}
					buildArgs.push(workDir);

					this.appendLog(record.id, 'system', `Building image ${imageTag}...`);
					await this.runCommandStream(record.id, 'docker', buildArgs, {
						cwd: workDir,
						redactTokens: Object.values(buildEnv).filter((v) => v.length > 6),
					});

					record.status = 'deploying';
					this.updateDeploymentRecord(record);
					this.updateServiceDeploymentState(service.id, { lastDeploymentStatus: 'deploying' });

					const deployedId = await this.deployContainerOptimistically({
						project,
						service,
						record,
						image: imageTag,
						command: service.command,
						runtimeEnv,
						commonLabels,
					});
					deployedContainerIds.push(deployedId);
				}
			} else {
				// Git Repository service
				record.status = 'cloning';
				this.updateDeploymentRecord(record);
				this.updateServiceDeploymentState(service.id, { lastDeploymentId: record.id, lastDeploymentStatus: 'cloning' });

				const commit = await this.syncGitRepository(project, service, record.id);
				record.commitSha = commit.commitSha;
				fullCommitSha = commit.fullCommitSha;
				record.commitMessage = commit.commitMessage;
				record.commitAuthor = commit.commitAuthor;
				await this.postGitHubCommitStatus(service, fullCommitSha, 'pending', `Deploying ${service.name} on Xernerx Panel...`, record.id);

				const repoDir = this.getServiceDir(project.id, service.id);
				const workDir = this.resolveSafeWorkDir(repoDir, service.rootDir);

				const metaDir = this.getServiceMetaDir(project.id, service.id);
				const strategy = this.detectBuildStrategy(service, workDir, metaDir);
				record.detectedMode = strategy.mode;
				record.status = 'building';
				this.updateDeploymentRecord(record);
				this.updateServiceDeploymentState(service.id, {
					lastDeploymentStatus: 'building',
					lastCommitSha: commit.commitSha,
					lastCommitMessage: commit.commitMessage,
				});

				// Write isolated `.env` file for this service deployment
				const envFilePath = path.join(metaDir, '.panel.env');
				const envContent = `${this.envService.exportDotEnv(service.id, 'all')}\nXERNERX_PROJECT_NETWORK=${project.networkName}\n`;
				fs.writeFileSync(envFilePath, envContent, { encoding: 'utf8', mode: 0o600 });

				if (strategy.autoSummary) {
					this.appendLog(record.id, 'system', `No Dockerfile found — auto-detected ${strategy.autoSummary}.`);
				} else {
					this.appendLog(record.id, 'system', `Detected build mode: ${strategy.mode} (${path.basename(strategy.filePath)})`);
				}
				this.appendLog(record.id, 'system', `Injected ${Object.keys(runtimeEnv).length} runtime and ${Object.keys(buildEnv).length} build environment variable(s).`);

				if (this.dryRunDocker) {
					this.appendLog(record.id, 'system', '[dry-run] Skipping real Docker build/up and deploying container via adapter.');
					record.status = 'deploying';
					this.updateDeploymentRecord(record);
					const deployedId = await this.deployContainerOptimistically({
						project,
						service,
						record,
						image: `xernerx-panel/${project.slug}-${service.slug}:${commit.commitSha || 'latest'}`,
						runtimeEnv,
						commonLabels,
					});
					deployedContainerIds.push(deployedId);
				} else if (strategy.mode === 'compose') {
					const composeProjectName = service.containerName;
					const composeArgs = ['compose', '-p', composeProjectName, '-f', strategy.filePath, '--env-file', envFilePath, 'up', '-d', '--build', '--remove-orphans'];
					this.appendLog(record.id, 'system', `Running docker ${composeArgs.join(' ')}`);
					record.status = 'deploying';
					this.updateDeploymentRecord(record);
					await this.runCommandStream(record.id, 'docker', composeArgs, { cwd: workDir });

					// Attach every container in the compose stack to the shared project network
					const composeContainers = (await this.docker.listContainers(true)).filter((c) => c.labels['com.docker.compose.project'] === composeProjectName);
					for (const c of composeContainers) {
						const composeSvcName = c.labels['com.docker.compose.service'];
						const aliases = [service.networkAlias, ...(composeSvcName ? [composeSvcName] : [])];
						await this.docker.connectContainerToNetwork(project.networkName, c.id, aliases);
						deployedContainerIds.push(c.id);
						this.appendLog(record.id, 'system', `Attached compose container ${c.name} to shared network ${project.networkName}.`);
					}
				} else {
					const imageTag = `xernerx-panel/${project.slug}-${service.slug}:${commit.commitSha || 'latest'}`;
					const buildArgs: string[] = ['build', '-f', strategy.filePath, '-t', imageTag];
					for (const [k, v] of Object.entries(buildEnv)) {
						buildArgs.push('--build-arg', `${k}=${v}`);
					}
					buildArgs.push(workDir);

					this.appendLog(record.id, 'system', `Building image ${imageTag}...`);
					await this.runCommandStream(record.id, 'docker', buildArgs, {
						cwd: workDir,
						redactTokens: Object.values(buildEnv).filter((v) => v.length > 6),
					});

					record.status = 'deploying';
					this.updateDeploymentRecord(record);
					this.updateServiceDeploymentState(service.id, { lastDeploymentStatus: 'deploying' });

					const deployedId = await this.deployContainerOptimistically({
						project,
						service,
						record,
						image: imageTag,
						runtimeEnv,
						commonLabels,
					});
					deployedContainerIds.push(deployedId);
				}
			}

			if (this.cloudflareHooks && deployedContainerIds.length > 0) {
				await this.cloudflareHooks.onServiceDeployed(service.id, deployedContainerIds, (line) => this.appendLog(record.id, 'system', line));
			}

			record.status = 'running';
			record.finishedAt = new Date().toISOString();
			record.durationMs = Date.now() - startedMs;
			this.updateDeploymentRecord(record);
			this.updateServiceDeploymentState(service.id, {
				lastDeploymentId: record.id,
				lastDeploymentStatus: 'running',
				lastCommitSha: record.commitSha,
				lastCommitMessage: record.commitMessage,
				lastDeployedAt: record.finishedAt,
				envDirtySince: null,
				configDirtySince: null,
			});
			this.appendLog(record.id, 'system', `Deployment succeeded in ${(record.durationMs / 1000).toFixed(1)}s.`);
			await this.postGitHubCommitStatus(service, fullCommitSha, 'success', `Deployed in ${(record.durationMs / 1000).toFixed(1)}s`, record.id);
		} catch (err) {
			if (err instanceof OptimisticRollbackError && err.keptPreviousProcess) {
				record.status = 'rolled_back';
				record.rolledBack = true;
				record.error = err.message;
				record.errorStack = err.errorStack;
				record.finishedAt = new Date().toISOString();
				record.durationMs = Date.now() - startedMs;
				this.updateDeploymentRecord(record);
				this.updateServiceDeploymentState(service.id, {
					lastDeploymentId: record.id,
					lastDeploymentStatus: 'running',
				});
				this.appendLog(record.id, 'stderr', `Deployment rolled back (${(record.durationMs / 1000).toFixed(1)}s) — previous process kept running: ${record.error}`);
				await this.postGitHubCommitStatus(service, fullCommitSha, 'failure', `Rolled back: ${record.error}`, record.id);
			} else {
				record.status = 'failed';
				record.error = err instanceof Error ? err.message : String(err);
				record.errorStack = err instanceof OptimisticRollbackError ? err.errorStack : undefined;
				record.finishedAt = new Date().toISOString();
				record.durationMs = Date.now() - startedMs;
				this.updateDeploymentRecord(record);
				const stillRunning = (await this.getServiceContainers(service.id)).some((c) => c.state === 'running');
				this.updateServiceDeploymentState(service.id, {
					lastDeploymentId: record.id,
					lastDeploymentStatus: stillRunning ? 'running' : 'failed',
				});
				this.appendLog(record.id, 'stderr', `Deployment failed: ${record.error}`);
				await this.postGitHubCommitStatus(service, fullCommitSha, 'failure', `Deployment failed: ${record.error}`, record.id);
			}
		} finally {
			this.activeDeployments.delete(record.id);
			this.logBus.emit('done', record);
		}
	}
}
