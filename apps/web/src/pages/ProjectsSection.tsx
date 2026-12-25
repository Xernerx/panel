/** @format */

import React, { useEffect, useState } from 'react';
import {
	ArrowLeft,
	Box,
	ChevronRight,
	Copy,
	Database,
	Folder,
	FolderKanban,
	FolderOpen,
	GitBranch,
	GitCommitHorizontal,
	KeyRound,
	LayoutTemplate,
	Loader2,
	Network,
	Play,
	Plus,
	Rocket,
	RotateCw,
	Settings,
	Square,
	Terminal,
	Trash2,
} from 'lucide-react';
import {
	projectNetworkName,
	slugifyProjectName,
	type ContainerSummary,
	type DeploymentRecord,
	type PanelProject,
	type PanelUser,
	type ProjectService,
	type ServicePreset,
} from '@xernerx/panel-shared';
import { EnvEditor } from '../components/EnvEditor';
import { FileBrowser } from '../components/FileBrowser';
import { LiveLogViewer } from '../components/LiveLogViewer';
import { Button, Input, Modal, Toggle } from '../components/suite/primitives';
import { apiFetch } from '../lib/api';
import { postMessageToPulseParent } from '../lib/embed';

function StatusDot({ status, showLabel = false }: { status?: string; showLabel?: boolean }) {
	const isBusy = status === 'building' || status === 'cloning' || status === 'deploying' || status === 'queued';
	const dotColor =
		status === 'running'
			? 'bg-[#22c55e] shadow-[0_0_8px_rgba(34,197,94,0.6)]'
			: status === 'failed'
				? 'bg-[var(--accent-red)]'
				: isBusy
					? 'bg-[var(--accent-orange)] animate-pulse'
					: 'bg-(--text-muted)/40';

	if (!showLabel) {
		return <span title={status || 'idle'} className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotColor}`} />;
	}

	const label = status === 'running' ? 'Running' : status === 'failed' ? 'Failed' : status === 'stopped' ? 'Stopped' : isBusy ? status : 'Idle';
	const textColor = status === 'running' ? 'text-[#22c55e]' : status === 'failed' ? 'text-[var(--accent-red)]' : isBusy ? 'text-[var(--accent-orange)]' : 'text-(--text-muted)';

	return (
		<span className={`inline-flex items-center gap-1.5 text-xs font-medium ${textColor}`}>
			{isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <span className={`h-2 w-2 rounded-full ${dotColor}`} />}
			{label}
		</span>
	);
}

function serviceSubtitle(s: ProjectService): string {
	if (s.kind === 'git') return 'app';
	if (s.preset && s.preset !== 'custom') return s.preset;
	return 'image';
}

interface ServiceTemplateDef {
	preset: ServicePreset;
	label: string;
	subtitle: string;
	defaultName: string;
	image: string;
	defaultPort: string;
	defaultVolume: string;
	defaultEnv: Array<{ key: string; value: string; secret: boolean }>;
}

const SERVICE_TEMPLATES: ServiceTemplateDef[] = [
	{
		preset: 'postgres',
		label: 'PostgreSQL 16',
		subtitle: 'Relational SQL database',
		defaultName: 'postgres',
		image: 'postgres:16-alpine',
		defaultPort: '',
		defaultVolume: 'pgdata:/var/lib/postgresql/data',
		defaultEnv: [
			{ key: 'POSTGRES_USER', value: 'postgres', secret: false },
			{ key: 'POSTGRES_PASSWORD', value: 'changeme-strong-pass', secret: true },
			{ key: 'POSTGRES_DB', value: 'app', secret: false },
		],
	},
	{
		preset: 'redis',
		label: 'Redis 7',
		subtitle: 'In-memory cache & queues',
		defaultName: 'redis',
		image: 'redis:7-alpine',
		defaultPort: '',
		defaultVolume: 'redisdata:/data',
		defaultEnv: [],
	},
	{
		preset: 'mysql',
		label: 'MySQL 8',
		subtitle: 'Popular SQL database',
		defaultName: 'mysql',
		image: 'mysql:8',
		defaultPort: '',
		defaultVolume: 'mysqldata:/var/lib/mysql',
		defaultEnv: [
			{ key: 'MYSQL_ROOT_PASSWORD', value: 'changeme-strong-pass', secret: true },
			{ key: 'MYSQL_DATABASE', value: 'app', secret: false },
		],
	},
	{
		preset: 'mongo',
		label: 'MongoDB 7',
		subtitle: 'Document NoSQL database',
		defaultName: 'mongo',
		image: 'mongo:7',
		defaultPort: '',
		defaultVolume: 'mongodata:/data/db',
		defaultEnv: [
			{ key: 'MONGO_INITDB_ROOT_USERNAME', value: 'admin', secret: false },
			{ key: 'MONGO_INITDB_ROOT_PASSWORD', value: 'changeme-strong-pass', secret: true },
		],
	},
];

function parsePortsInput(raw: string) {
	return raw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
		.map((pair) => {
			const [h, c] = pair.split(':').map(Number);
			return h && c ? { hostPort: h, containerPort: c, protocol: 'tcp' as const } : null;
		})
		.filter((v): v is { hostPort: number; containerPort: number; protocol: 'tcp' } => Boolean(v));
}

function parseVolumesInput(raw: string) {
	return raw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
		.map((entry) => {
			const parts = entry.split(':');
			if (parts.length < 2 || !parts[0] || !parts[1]) return null;
			return { source: parts[0].trim(), target: parts[1].trim(), readOnly: parts[2] === 'ro' };
		})
		.filter((v): v is { source: string; target: string; readOnly: boolean } => Boolean(v));
}

export function ProjectsSection({
	canOpenServerSettings,
	onOpenServerSettings,
	notify,
	onSelectedChange,
}: {
	canOpenServerSettings?: boolean;
	onOpenServerSettings?: () => void;
	notify: (type: 'ok' | 'err', text: string) => void;
	onSelectedChange?: (selected: boolean) => void;
}) {
	const [projects, setProjects] = useState<PanelProject[]>([]);
	const [services, setServices] = useState<ProjectService[]>([]);
	const [loading, setLoading] = useState(true);

	// Sub-views (only when drilling into a Service or Project Files)
	const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
	const [filesProjectId, setFilesProjectId] = useState<string | null>(null);

	// Create Project modal
	const [showCreateProject, setShowCreateProject] = useState(false);
	const [creatingProject, setCreatingProject] = useState(false);
	const [projectName, setProjectName] = useState('');
	const [projectDesc, setProjectDesc] = useState('');

	// Project Settings & Per-Project Visibility modal
	const [settingsProject, setSettingsProject] = useState<PanelProject | null>(null);
	const [editProjName, setEditProjName] = useState('');
	const [editProjDesc, setEditProjDesc] = useState('');
	const [editAllowedUsers, setEditAllowedUsers] = useState<string[]>([]);
	const [editAllowedPulseUsers, setEditAllowedPulseUsers] = useState<string[]>([]);
	const [newPulseUsername, setNewPulseUsername] = useState('');
	const [panelUsers, setPanelUsers] = useState<PanelUser[]>([]);
	const [pulseAdmins, setPulseAdmins] = useState<string[]>([]);
	const [savingProjSettings, setSavingProjSettings] = useState(false);

	// Create Service modal (scoped to a specific project)
	const [createServiceProject, setCreateServiceProject] = useState<PanelProject | null>(null);
	const [creatingService, setCreatingService] = useState(false);
	const [serviceKindTab, setServiceKindTab] = useState<'git' | 'image' | 'template'>('git');
	const [svcName, setSvcName] = useState('');
	const [svcPreset, setSvcPreset] = useState<ServicePreset>('custom');
	const [svcRepoUrl, setSvcRepoUrl] = useState('');
	const [svcBranch, setSvcBranch] = useState('main');
	const [svcRootDir, setSvcRootDir] = useState('.');
	const [svcBuildMode, setSvcBuildMode] = useState<'auto' | 'compose' | 'dockerfile'>('auto');
	const [svcGitToken, setSvcGitToken] = useState('');
	const [svcImage, setSvcImage] = useState('');
	const [svcPorts, setSvcPorts] = useState('');
	const [svcVolumes, setSvcVolumes] = useState('');
	const [svcInitialEnv, setSvcInitialEnv] = useState<Array<{ key: string; value: string; secret: boolean }>>([]);
	const [svcDeployNow, setSvcDeployNow] = useState(true);

	// Service Detail state
	const [detailTab, setDetailTab] = useState<'deployments' | 'env' | 'files' | 'settings'>('deployments');
	const [logSource, setLogSource] = useState<'deploy' | 'container'>('deploy');
	const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
	const [serviceContainers, setServiceContainers] = useState<ContainerSummary[]>([]);
	const [activeDeployId, setActiveDeployId] = useState<string | null>(null);

	const notifyParentShares = (sharedPulseUsernames?: string[]) => {
		if (!sharedPulseUsernames) return;
		postMessageToPulseParent({ type: 'xernerx-panel:shares', sharedWithUsernames: sharedPulseUsernames });
	};

	const loadAll = async () => {
		try {
			const res = await apiFetch<{ projects: PanelProject[]; services?: ProjectService[]; sharedPulseUsernames?: string[] }>('/api/v1/projects');
			setProjects(res.projects);
			setServices(res.services ?? []);
			notifyParentShares(res.sharedPulseUsernames);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load projects');
		} finally {
			setLoading(false);
		}
	};

	const loadServiceDetail = async (serviceId: string) => {
		try {
			const res = await apiFetch<{
				service: ProjectService;
				project: PanelProject | null;
				deployments: DeploymentRecord[];
				containers: ContainerSummary[];
			}>(`/api/v1/services/${serviceId}`);
			setServices((prev) => prev.map((s) => (s.id === serviceId ? res.service : s)));
			setDeployments(res.deployments);
			setServiceContainers(res.containers);
			if (!activeDeployId && res.deployments[0]) {
				setActiveDeployId(res.deployments[0].id);
			}
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load service detail');
		}
	};

	useEffect(() => {
		void loadAll();
	}, []);

	useEffect(() => {
		onSelectedChange?.(Boolean(selectedServiceId || filesProjectId));
		if (selectedServiceId) {
			setActiveDeployId(null);
			setDetailTab('deployments');
			setLogSource('deploy');
			void loadServiceDetail(selectedServiceId);
		}
	}, [selectedServiceId, filesProjectId]);

	const selectedService = services.find((s) => s.id === selectedServiceId) || null;
	const selectedServiceProject = selectedService ? projects.find((p) => p.id === selectedService.projectId) || null : null;
	const filesProject = filesProjectId ? projects.find((p) => p.id === filesProjectId) || null : null;

	const resetServiceForm = () => {
		setSvcName('');
		setSvcPreset('custom');
		setSvcRepoUrl('');
		setSvcBranch('main');
		setSvcRootDir('.');
		setSvcBuildMode('auto');
		setSvcGitToken('');
		setSvcImage('');
		setSvcPorts('');
		setSvcVolumes('');
		setSvcInitialEnv([]);
		setSvcDeployNow(true);
	};

	const openAddService = (project: PanelProject, initialTab: 'git' | 'image' | 'template' = 'git') => {
		resetServiceForm();
		setServiceKindTab(initialTab);
		setCreateServiceProject(project);
	};

	const applyTemplate = (tpl: ServiceTemplateDef) => {
		setServiceKindTab('image');
		setSvcPreset(tpl.preset);
		setSvcName(tpl.defaultName);
		setSvcImage(tpl.image);
		setSvcPorts(tpl.defaultPort);
		setSvcVolumes(createServiceProject ? `${createServiceProject.slug}-${tpl.defaultVolume}` : tpl.defaultVolume);
		setSvcInitialEnv(tpl.defaultEnv);
		setSvcDeployNow(true);
	};

	const handleCreateProject = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!projectName.trim()) return;
		setCreatingProject(true);
		try {
			const res = await apiFetch<{ project: PanelProject }>('/api/v1/projects', {
				method: 'POST',
				body: JSON.stringify({
					name: projectName.trim(),
					description: projectDesc.trim() || undefined,
				}),
			});
			setProjectName('');
			setProjectDesc('');
			setShowCreateProject(false);
			await loadAll();
			notify('ok', `Created project "${res.project.name}" (${res.project.networkName})`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to create project');
		} finally {
			setCreatingProject(false);
		}
	};

	const openProjectSettings = async (project: PanelProject) => {
		setSettingsProject(project);
		setEditProjName(project.name);
		setEditProjDesc(project.description || '');
		setEditAllowedUsers(project.allowedUserIds || []);
		setEditAllowedPulseUsers(project.allowedPulseUsernames || []);
		setNewPulseUsername('');
		try {
			const res = await apiFetch<{ users: PanelUser[]; pulseAdmins?: string[] }>('/api/v1/users');
			setPanelUsers(res.users);
			setPulseAdmins(res.pulseAdmins ?? []);
		} catch {
			setPanelUsers([]);
			setPulseAdmins([]);
		}
	};

	const handleSaveProjectSettings = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!settingsProject || !editProjName.trim()) return;
		setSavingProjSettings(true);
		try {
			const res = await apiFetch<{ project: PanelProject; sharedPulseUsernames?: string[] }>(`/api/v1/projects/${settingsProject.id}`, {
				method: 'PATCH',
				body: JSON.stringify({
					name: editProjName.trim(),
					description: editProjDesc.trim() || null,
					allowedUserIds: editAllowedUsers,
					allowedPulseUsernames: editAllowedPulseUsers,
				}),
			});
			setProjects((prev) => prev.map((p) => (p.id === settingsProject.id ? res.project : p)));
			notifyParentShares(res.sharedPulseUsernames);
			setSettingsProject(null);
			notify('ok', `Saved settings for "${res.project.name}"`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to save project settings');
		} finally {
			setSavingProjSettings(false);
		}
	};

	const handleDeleteProject = async (project: PanelProject) => {
		if (!window.confirm(`Delete project "${project.name}", all its services, containers, and shared network "${project.networkName}"?`)) return;
		try {
			const res = await apiFetch<{ ok: boolean; sharedPulseUsernames?: string[] }>(`/api/v1/projects/${project.id}`, { method: 'DELETE' });
			notifyParentShares(res.sharedPulseUsernames);
			setSettingsProject(null);
			if (filesProjectId === project.id) setFilesProjectId(null);
			await loadAll();
			notify('ok', `Deleted project "${project.name}"`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Delete failed');
		}
	};

	const handleCreateService = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!createServiceProject) return;
		const kind = serviceKindTab === 'git' ? 'git' : 'image';
		setCreatingService(true);
		try {
			const res = await apiFetch<{ service: ProjectService; deployment?: DeploymentRecord }>(`/api/v1/projects/${createServiceProject.id}/services`, {
				method: 'POST',
				body: JSON.stringify({
					name: svcName.trim(),
					kind,
					preset: kind === 'image' ? svcPreset : undefined,
					repoUrl: kind === 'git' ? svcRepoUrl.trim() : undefined,
					branch: kind === 'git' ? svcBranch.trim() || 'main' : 'main',
					rootDir: kind === 'git' ? svcRootDir.trim() || '.' : '.',
					buildMode: kind === 'git' ? svcBuildMode : 'auto',
					gitToken: kind === 'git' && svcGitToken.trim() ? svcGitToken.trim() : undefined,
					image: kind === 'image' ? svcImage.trim() : undefined,
					ports: parsePortsInput(svcPorts),
					volumes: parseVolumesInput(svcVolumes),
					initialEnv: svcInitialEnv,
					deployNow: svcDeployNow,
				}),
			});
			setCreateServiceProject(null);
			resetServiceForm();
			await loadAll();
			setSelectedServiceId(res.service.id);
			if (res.deployment) setActiveDeployId(res.deployment.id);
			notify('ok', `Created service "${res.service.name}"`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to create service');
		} finally {
			setCreatingService(false);
		}
	};

	const handleDeployService = async (serviceId: string) => {
		try {
			const res = await apiFetch<{ deployment: DeploymentRecord }>(`/api/v1/services/${serviceId}/deploy`, { method: 'POST' });
			setActiveDeployId(res.deployment.id);
			setDetailTab('deployments');
			setLogSource('deploy');
			await loadServiceDetail(serviceId);
			notify('ok', 'Deployment started...');
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to deploy service');
		}
	};

	const handleServiceAction = async (serviceId: string, action: 'start' | 'stop' | 'restart') => {
		try {
			await apiFetch(`/api/v1/services/${serviceId}/action`, {
				method: 'POST',
				body: JSON.stringify({ action }),
			});
			await loadServiceDetail(serviceId);
			await loadAll();
			notify('ok', `Service ${action}ed`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : `Failed to ${action} service`);
		}
	};

	const handleDeleteService = async (service: ProjectService) => {
		if (!window.confirm(`Delete service "${service.name}" and stop/remove its container?`)) return;
		try {
			await apiFetch(`/api/v1/services/${service.id}`, { method: 'DELETE' });
			setSelectedServiceId(null);
			await loadAll();
			notify('ok', `Deleted service "${service.name}"`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Delete failed');
		}
	};

	// -------------------------------------------------------------------------
	// SUB-VIEW: Project Files (opened via folder icon next to project name)
	// -------------------------------------------------------------------------
	if (filesProject) {
		return (
			<div className="space-y-4">
				<div className="flex items-center gap-3 border-b border-(--border)/12 pb-3">
					<button
						type="button"
						onClick={() => setFilesProjectId(null)}
						className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-(--text-muted) transition hover:bg-(--foreground)/50 hover:text-(--text)"
					>
						<ArrowLeft className="h-4 w-4" />
					</button>
					<div className="flex items-center gap-2 text-sm">
						<button type="button" onClick={() => setFilesProjectId(null)} className="cursor-pointer text-(--text-muted) hover:text-(--text)">
							{filesProject.name}
						</button>
						<ChevronRight className="h-3.5 w-3.5 text-(--text-muted)/60" />
						<span className="font-bold text-(--text)">Files</span>
					</div>
				</div>
				<FileBrowser projectId={filesProject.id} notify={notify} />
			</div>
		);
	}

	// -------------------------------------------------------------------------
	// SUB-VIEW: Service Detail (opened by clicking any service tile)
	// -------------------------------------------------------------------------
	if (selectedService && selectedServiceProject) {
		const webhookUrl = `${window.location.origin}/api/v1/webhooks/git/${selectedService.id}`;
		const primaryContainer = serviceContainers[0];
		return (
			<div className="space-y-5">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex items-center gap-3 min-w-0">
						<button
							type="button"
							onClick={() => setSelectedServiceId(null)}
							className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-(--text-muted) transition hover:bg-(--foreground)/50 hover:text-(--text)"
						>
							<ArrowLeft className="h-4 w-4" />
						</button>
						<div className="min-w-0">
							<div className="flex flex-wrap items-center gap-2">
								<button type="button" onClick={() => setSelectedServiceId(null)} className="cursor-pointer text-xs text-(--text-muted) hover:text-(--text)">
									{selectedServiceProject.name}
								</button>
								<ChevronRight className="h-3 w-3 text-(--text-muted)/60" />
								<h2 className="text-base font-bold text-(--text)">{selectedService.name}</h2>
								<span className="ml-1">
									<StatusDot status={selectedService.lastDeploymentStatus} showLabel />
								</span>
							</div>
							<div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-(--text-muted) font-mono">
								<span className="inline-flex items-center gap-1 text-(--accent)">
									<Network className="h-3 w-3" /> {selectedService.networkAlias} · {selectedServiceProject.networkName}
								</span>
								{selectedService.kind === 'git' ? (
									<>
										<span className="truncate max-w-xs">{selectedService.repoUrl}</span>
										<span className="inline-flex items-center gap-1">
											<GitBranch className="h-3 w-3" /> {selectedService.branch}
										</span>
										{selectedService.lastCommitSha && (
											<span className="inline-flex items-center gap-1">
												<GitCommitHorizontal className="h-3 w-3" /> {selectedService.lastCommitSha}
											</span>
										)}
									</>
								) : (
									<span>{selectedService.image}</span>
								)}
							</div>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{primaryContainer && (
							<>
								{primaryContainer.state === 'running' ? (
									<Button size="sm" variant="ghost" onClick={() => void handleServiceAction(selectedService.id, 'stop')}>
										<Square className="h-3 w-3" /> Stop
									</Button>
								) : (
									<Button size="sm" variant="ghost" onClick={() => void handleServiceAction(selectedService.id, 'start')}>
										<Play className="h-3 w-3" /> Start
									</Button>
								)}
								<Button size="sm" variant="ghost" onClick={() => void handleServiceAction(selectedService.id, 'restart')}>
									<RotateCw className="h-3 w-3" /> Restart
								</Button>
							</>
						)}
						<Button size="sm" onClick={() => void handleDeployService(selectedService.id)}>
							<Rocket className="h-3.5 w-3.5" /> Deploy
						</Button>
					</div>
				</div>

				{/* Underline tabs */}
				<div className="flex flex-wrap gap-5 border-b border-(--border)/12">
					{(
						[
							{ id: 'deployments', label: 'Deployments & Logs', icon: Terminal },
							{ id: 'env', label: `Environment (${selectedService.envCount})`, icon: KeyRound },
							{ id: 'files', label: 'Files', icon: FolderOpen },
							{ id: 'settings', label: 'Settings', icon: Settings },
						] as const
					).map((tab) => {
						const Icon = tab.icon;
						const active = detailTab === tab.id;
						return (
							<button
								key={tab.id}
								type="button"
								onClick={() => setDetailTab(tab.id)}
								className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
									active ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								<Icon className={`h-3.5 w-3.5 ${active ? 'text-(--accent)' : ''}`} /> {tab.label}
								{active && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
							</button>
						);
					})}
				</div>

				{detailTab === 'deployments' && (
					<div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
						<div className="lg:col-span-4 lg:border-r lg:border-(--border)/10 lg:pr-4">
							<div className="pb-2.5 flex items-center justify-between border-b border-(--border)/10">
								<span className="text-xs font-semibold text-(--text-muted)">Deployments</span>
								{primaryContainer && (
									<div className="flex gap-1">
										<button
											type="button"
											onClick={() => setLogSource('deploy')}
											className={`cursor-pointer rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
												logSource === 'deploy' ? 'bg-(--accent)/20 text-(--accent)' : 'text-(--text-muted) hover:text-(--text)'
											}`}
										>
											Build
										</button>
										<button
											type="button"
											onClick={() => setLogSource('container')}
											className={`cursor-pointer rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
												logSource === 'container' ? 'bg-(--accent)/20 text-(--accent)' : 'text-(--text-muted) hover:text-(--text)'
											}`}
										>
											Container
										</button>
									</div>
								)}
							</div>
							<div className="divide-y divide-(--border)/8 max-h-[420px] overflow-auto">
								{deployments.length === 0 ? (
									<div className="py-8 text-center text-xs text-(--text-muted)">No deployments yet.</div>
								) : (
									deployments.map((d) => (
										<button
											key={d.id}
											type="button"
											onClick={() => {
												setActiveDeployId(d.id);
												setLogSource('deploy');
											}}
											className={`w-full cursor-pointer text-left px-2.5 py-2.5 rounded-xl transition hover:bg-(--foreground)/35 space-y-1 ${
												logSource === 'deploy' && activeDeployId === d.id ? 'bg-(--accent)/12' : ''
											}`}
										>
											<div className="flex items-center justify-between gap-2">
												<StatusDot status={d.status} showLabel />
												<span className="text-[11px] font-mono text-(--text-muted)">
													{d.durationMs ? `${(d.durationMs / 1000).toFixed(1)}s` : d.trigger}
												</span>
											</div>
											<div className="text-xs font-mono text-(--text) truncate">
												{d.commitSha ? `${d.commitSha} — ` : ''}
												{d.commitMessage || d.image || (d.branch ? `Branch ${d.branch}` : 'Deployment')}
											</div>
											<div className="text-[11px] text-(--text-muted)">{new Date(d.startedAt).toLocaleString()}</div>
										</button>
									))
								)}
							</div>
						</div>
						<div className="lg:col-span-8">
							{logSource === 'container' && primaryContainer ? (
								<LiveLogViewer wsPath={`/ws/containers/${primaryContainer.id}/logs`} title={`Container ${primaryContainer.name}`} />
							) : activeDeployId ? (
								<LiveLogViewer
									wsPath={`/ws/deployments/${activeDeployId}/logs`}
									title={`Deployment ${activeDeployId.slice(0, 8)}`}
									onStreamDone={() => void loadServiceDetail(selectedService.id)}
								/>
							) : (
								<div className="py-16 text-center text-xs text-(--text-muted)">Click Deploy to stream live build &amp; runtime logs.</div>
							)}
						</div>
					</div>
				)}

				{detailTab === 'env' && (
					<EnvEditor
						serviceId={selectedService.id}
						envDirtySince={selectedService.envDirtySince}
						onChanged={() => void loadServiceDetail(selectedService.id)}
						onRedeploy={() => void handleDeployService(selectedService.id)}
						notify={notify}
					/>
				)}

				{detailTab === 'files' && (
					<FileBrowser
						rootOptions={
							selectedService.kind === 'git'
								? [
										{ id: `service:${selectedService.id}`, label: 'Workspace' },
										{ id: `container:${selectedService.id}`, label: 'Container' },
									]
								: [{ id: `container:${selectedService.id}`, label: 'Container' }]
						}
						notify={notify}
					/>
				)}

				{detailTab === 'settings' && (
					<div className="max-w-2xl divide-y divide-(--border)/12">
						<div className="pb-5 space-y-3">
							<h3 className="text-sm font-bold text-(--text)">Shared Project Networking</h3>
							<p className="text-xs text-(--text-muted)">
								Services inside <strong>{selectedServiceProject.name}</strong> share Docker network{' '}
								<code className="text-(--accent)">{selectedServiceProject.networkName}</code> and reach this service at{' '}
								<code className="text-(--text)">{selectedService.networkAlias}</code>.
							</p>
							<div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1 text-xs font-mono">
								<div>
									<div className="text-[10.5px] uppercase tracking-wider text-(--text-muted)">Internal Hostname</div>
									<div className="mt-0.5 text-(--text) font-semibold">{selectedService.networkAlias}</div>
								</div>
								<div>
									<div className="text-[10.5px] uppercase tracking-wider text-(--text-muted)">Container Name</div>
									<div className="mt-0.5 text-(--text) font-semibold">{selectedService.containerName}</div>
								</div>
							</div>
						</div>

						{selectedService.kind === 'git' && (
							<div className="py-5 space-y-3">
								<h3 className="text-sm font-bold text-(--text)">Git Push Webhook</h3>
								<div className="space-y-2.5 text-xs">
									<div>
										<div className="text-(--text-muted) mb-1">Webhook URL</div>
										<div className="flex items-center gap-2">
											<code className="flex-1 rounded-xl bg-(--background)/50 border border-(--border)/12 px-3 py-2 font-mono text-(--text) truncate">
												{webhookUrl}
											</code>
											<Button
												size="sm"
												variant="ghost"
												onClick={() => {
													void navigator.clipboard.writeText(webhookUrl);
													notify('ok', 'Copied webhook URL');
												}}
											>
												<Copy className="h-3.5 w-3.5" />
											</Button>
										</div>
									</div>
									<div>
										<div className="text-(--text-muted) mb-1">Webhook Secret (HMAC-SHA256)</div>
										<div className="flex items-center gap-2">
											<code className="flex-1 rounded-xl bg-(--background)/50 border border-(--border)/12 px-3 py-2 font-mono text-(--text) truncate">
												{selectedService.webhookSecret}
											</code>
											<Button
												size="sm"
												variant="ghost"
												onClick={() => {
													void navigator.clipboard.writeText(selectedService.webhookSecret || '');
													notify('ok', 'Copied webhook secret');
												}}
											>
												<Copy className="h-3.5 w-3.5" />
											</Button>
										</div>
									</div>
								</div>
							</div>
						)}

						<div className="pt-5 flex items-center justify-between gap-4">
							<div>
								<div className="text-sm font-bold text-(--text)">Delete Service</div>
								<p className="text-xs text-(--text-muted)">Stops and removes this service container, env vars, and local files.</p>
							</div>
							<Button size="sm" variant="danger" onClick={() => void handleDeleteService(selectedService)}>
								<Trash2 className="h-3.5 w-3.5" /> Delete
							</Button>
						</div>
					</div>
				)}
			</div>
		);
	}

	// -------------------------------------------------------------------------
	// MAIN EASYPANEL-INSPIRED VIEW: Projects -> Inline Services Grid
	// -------------------------------------------------------------------------
	const projectIconBtn = 'flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-(--text-muted) transition hover:bg-(--foreground)/55 hover:text-(--text)';

	return (
		<div className="space-y-6">
			{/* Top actions: New Project + Server Settings gear */}
			<div className="flex items-center justify-end gap-1.5">
				<Button size="sm" onClick={() => setShowCreateProject(true)}>
					<Plus className="h-3.5 w-3.5" /> New Project
				</Button>
				{canOpenServerSettings && onOpenServerSettings && (
					<Button size="sm" variant="ghost" title="Server Settings" onClick={onOpenServerSettings}>
						<Settings className="h-4 w-4" />
					</Button>
				)}
			</div>

			{loading ? (
				<div className="space-y-6">
					{[0, 1].map((i) => (
						<div key={i} className="space-y-3 animate-pulse">
							<div className="h-5 w-36 rounded-full bg-(--border)/15" />
							<div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
								<div className="h-16 rounded-2xl bg-(--foreground)/45" />
								<div className="h-16 rounded-2xl bg-(--foreground)/45" />
							</div>
						</div>
					))}
				</div>
			) : projects.length === 0 ? (
				<div className="py-16 text-center space-y-3">
					<FolderKanban className="mx-auto h-7 w-7 text-(--accent)/70" />
					<div className="space-y-1">
						<div className="text-sm font-bold text-(--text)">No projects yet</div>
						<p className="mx-auto max-w-sm text-xs text-(--text-muted)">Create a project to organize your apps &amp; databases on a shared Docker network.</p>
					</div>
					<div className="pt-1">
						<Button size="sm" onClick={() => setShowCreateProject(true)}>
							<Plus className="h-3.5 w-3.5" /> New Project
						</Button>
					</div>
				</div>
			) : (
				<div className="space-y-8">
					{projects.map((project) => {
						const projectServices = services.filter((s) => s.projectId === project.id);
						return (
							<section key={project.id} className="space-y-3.5">
								{/* Easypanel-style Project Header: name [📁] [⚙] [+] [◫] */}
								<div className="flex items-center justify-between gap-3 border-b border-(--border)/12 pb-2.5">
									<div className="flex items-center gap-2 min-w-0">
										<h2 className="text-base font-bold tracking-tight text-(--text) truncate">{project.name}</h2>
										<div className="flex items-center gap-0.5">
											<button type="button" title="Project Files" onClick={() => setFilesProjectId(project.id)} className={projectIconBtn}>
												<Folder className="h-4 w-4" strokeWidth={1.75} />
											</button>
											<button
												type="button"
												title="Project Settings & Visibility"
												onClick={() => void openProjectSettings(project)}
												className={projectIconBtn}
											>
												<Settings className="h-4 w-4" strokeWidth={1.75} />
											</button>
											<button type="button" title="Add Service" onClick={() => openAddService(project, 'git')} className={projectIconBtn}>
												<Plus className="h-4 w-4" strokeWidth={1.9} />
											</button>
											<button type="button" title="Service Templates" onClick={() => openAddService(project, 'template')} className={projectIconBtn}>
												<LayoutTemplate className="h-4 w-4" strokeWidth={1.75} />
											</button>
										</div>
									</div>
									<span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-(--text-muted)/75">
										<Network className="h-3 w-3 text-(--accent)/75" /> {project.networkName}
									</span>
								</div>

								{/* Compact Easypanel-style Service Tiles */}
								{projectServices.length === 0 ? (
									<button
										type="button"
										onClick={() => openAddService(project, 'git')}
										className="inline-flex cursor-pointer items-center gap-2 rounded-2xl border border-dashed border-(--border)/20 px-4 py-3 text-xs font-medium text-(--text-muted) transition hover:border-(--accent)/50 hover:text-(--text)"
									>
										<Plus className="h-3.5 w-3.5 text-(--accent)" /> Add service
									</button>
								) : (
									<div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
										{projectServices.map((svc) => (
											<button
												key={svc.id}
												type="button"
												onClick={() => setSelectedServiceId(svc.id)}
												className="group flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-(--border)/10 bg-(--foreground)/55 px-4 py-3.5 text-left transition hover:border-(--accent)/45 hover:bg-(--foreground)/80"
											>
												<div className="min-w-0">
													<div className="truncate text-sm font-bold text-(--text)">{svc.name}</div>
													<div className="mt-0.5 text-xs text-(--text-muted)">{serviceSubtitle(svc)}</div>
												</div>
												<StatusDot status={svc.lastDeploymentStatus} />
											</button>
										))}
									</div>
								)}
							</section>
						);
					})}
				</div>
			)}

			{/* Create Project Modal */}
			<Modal
				open={showCreateProject}
				onClose={() => setShowCreateProject(false)}
				title="New Project"
				subtitle="Creates a shared Docker bridge network so all services in this project can talk over internal DNS."
			>
				<form onSubmit={handleCreateProject} className="space-y-4">
					<div className="space-y-3">
						<Input required autoFocus value={projectName} onChange={(e) => setProjectName(e.target.value)} placeholder="Project name (e.g. metamorphosis)" />
						<Input value={projectDesc} onChange={(e) => setProjectDesc(e.target.value)} placeholder="Optional description" />
					</div>
					{projectName.trim() && (
						<div className="flex items-center gap-1.5 text-xs font-mono text-(--text-muted)">
							<Network className="h-3.5 w-3.5 text-(--accent)" />
							Shared network: <strong className="text-(--accent)">{projectNetworkName(slugifyProjectName(projectName))}</strong>
						</div>
					)}
					<div className="flex justify-end gap-2 pt-2">
						<Button type="button" size="sm" variant="ghost" onClick={() => setShowCreateProject(false)}>
							Cancel
						</Button>
						<Button type="submit" size="sm" loading={creatingProject}>
							Create Project
						</Button>
					</div>
				</form>
			</Modal>

			{/* Project Settings & Visibility Modal */}
			<Modal
				open={Boolean(settingsProject)}
				onClose={() => setSettingsProject(null)}
				title={settingsProject ? `Project Settings — ${settingsProject.name}` : ''}
				subtitle={settingsProject ? `Shared Docker network: ${settingsProject.networkName}` : undefined}
				maxWidth="max-w-lg"
			>
				{settingsProject && (
					<form onSubmit={handleSaveProjectSettings} className="space-y-5">
						<div className="space-y-2.5">
							<Input required value={editProjName} onChange={(e) => setEditProjName(e.target.value)} placeholder="Project name" />
							<Input value={editProjDesc} onChange={(e) => setEditProjDesc(e.target.value)} placeholder="Optional description" />
						</div>

						<div className="space-y-2.5 border-t border-(--border)/12 pt-4">
							<div>
								<div className="text-xs font-bold text-(--text)">Project Visibility</div>
								<p className="text-[11px] text-(--text-muted)">Choose who can see this project (Yes / No).</p>
							</div>
							<div className="space-y-1.5 max-h-52 overflow-y-auto">
								{panelUsers
									.filter((u) => u.role === 'owner' || u.role === 'admin')
									.map((adm) => (
										<div key={adm.id} className="flex items-center justify-between px-3 py-2 text-xs text-(--text-muted)">
											<span>
												<strong className="text-(--text)">{adm.displayName || adm.username}</strong> (@{adm.username})
											</span>
											<span className="font-mono text-[11px] text-(--accent)">{adm.role === 'owner' ? 'Owner · Always' : 'Admin · Always'}</span>
										</div>
									))}
								{pulseAdmins.map((uname) => (
									<div key={`padmin:${uname}`} className="flex items-center justify-between px-3 py-2 text-xs text-(--text-muted)">
										<span className="font-mono text-(--text)">@{uname} · Pulse</span>
										<span className="font-mono text-[11px] text-[#22c55e]">Admin · Always</span>
									</div>
								))}
								{panelUsers
									.filter((u) => u.role !== 'owner' && u.role !== 'admin')
									.map((u) => {
										const allowed = editAllowedUsers.includes(u.id);
										return (
											<Toggle
												key={u.id}
												checked={allowed}
												onChange={(next) => setEditAllowedUsers((prev) => (next ? [...prev, u.id] : prev.filter((id) => id !== u.id)))}
												label={`${u.displayName || u.username} (@${u.username})`}
												description={allowed ? 'Yes — can see this project' : 'No — hidden'}
											/>
										);
									})}

								<div className="pt-2 space-y-2">
									<div className="flex gap-2">
										<Input
											value={newPulseUsername}
											onChange={(e) => setNewPulseUsername(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === 'Enter') {
													e.preventDefault();
													const clean = newPulseUsername.trim().toLowerCase().replace(/^@/, '');
													if (clean && !editAllowedPulseUsers.includes(clean)) {
														setEditAllowedPulseUsers((prev) => [...prev, clean]);
													}
													setNewPulseUsername('');
												}
											}}
											placeholder="Allow Pulse username (e.g. teammate)"
											className="h-9 text-xs"
										/>
										<Button
											type="button"
											size="sm"
											variant="secondary"
											onClick={() => {
												const clean = newPulseUsername.trim().toLowerCase().replace(/^@/, '');
												if (clean && !editAllowedPulseUsers.includes(clean)) {
													setEditAllowedPulseUsers((prev) => [...prev, clean]);
												}
												setNewPulseUsername('');
											}}
										>
											<Plus className="h-3.5 w-3.5" />
										</Button>
									</div>
									{editAllowedPulseUsers.length > 0 && (
										<div className="divide-y divide-(--border)/10">
											{editAllowedPulseUsers.map((uname) => (
												<div key={uname} className="flex items-center justify-between py-1.5 px-2 text-xs">
													<span className="font-mono text-(--text)">@{uname} · Pulse</span>
													<button
														type="button"
														onClick={() => setEditAllowedPulseUsers((prev) => prev.filter((x) => x !== uname))}
														className="cursor-pointer text-[11px] text-[var(--accent-red)] hover:underline"
													>
														Remove
													</button>
												</div>
											))}
										</div>
									)}
								</div>
							</div>
						</div>

						<div className="flex items-center justify-between border-t border-(--border)/12 pt-4">
							<Button type="button" size="sm" variant="danger" onClick={() => void handleDeleteProject(settingsProject)}>
								<Trash2 className="h-3.5 w-3.5" /> Delete Project
							</Button>
							<div className="flex gap-2">
								<Button type="button" size="sm" variant="ghost" onClick={() => setSettingsProject(null)}>
									Cancel
								</Button>
								<Button type="submit" size="sm" loading={savingProjSettings}>
									Save
								</Button>
							</div>
						</div>
					</form>
				)}
			</Modal>

			{/* Add Service Modal */}
			<Modal
				open={Boolean(createServiceProject)}
				onClose={() => {
					setCreateServiceProject(null);
					resetServiceForm();
				}}
				title={createServiceProject ? `New Service in ${createServiceProject.name}` : ''}
				subtitle={createServiceProject ? `Joins shared Docker network ${createServiceProject.networkName}` : undefined}
				maxWidth="max-w-2xl"
			>
				{createServiceProject && (
					<div className="space-y-4">
						<div className="flex gap-4 border-b border-(--border)/12">
							{(
								[
									{ id: 'git', label: 'Git Repository', icon: GitBranch },
									{ id: 'image', label: 'Docker Image', icon: Box },
									{ id: 'template', label: 'Templates', icon: Database },
								] as const
							).map((t) => {
								const Icon = t.icon;
								const active = serviceKindTab === t.id;
								return (
									<button
										key={t.id}
										type="button"
										onClick={() => setServiceKindTab(t.id)}
										className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
											active ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
										}`}
									>
										<Icon className={`h-3.5 w-3.5 ${active ? 'text-(--accent)' : ''}`} /> {t.label}
										{active && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
									</button>
								);
							})}
						</div>

						{serviceKindTab === 'template' ? (
							<div className="divide-y divide-(--border)/10">
								{SERVICE_TEMPLATES.map((tpl) => (
									<button
										key={tpl.preset}
										type="button"
										onClick={() => applyTemplate(tpl)}
										className="flex w-full cursor-pointer items-center justify-between py-3 px-2 rounded-xl text-left transition hover:bg-(--background)/50"
									>
										<div className="flex items-center gap-3">
											<Database className="h-4 w-4 text-(--accent)" />
											<div>
												<div className="font-bold text-sm text-(--text)">{tpl.label}</div>
												<div className="text-xs text-(--text-muted)">{tpl.subtitle}</div>
											</div>
										</div>
										<div className="flex items-center gap-2 text-xs font-mono text-(--accent)">
											<span>{tpl.image}</span>
											<ChevronRight className="h-4 w-4 text-(--text-muted)" />
										</div>
									</button>
								))}
							</div>
						) : (
							<form onSubmit={handleCreateService} className="space-y-4">
								<div className="grid grid-cols-1 md:grid-cols-2 gap-3">
									<Input
										required
										autoFocus
										value={svcName}
										onChange={(e) => setSvcName(e.target.value)}
										placeholder={serviceKindTab === 'git' ? 'Service name (e.g. bot, stats)' : 'Service name (e.g. postgres, redis)'}
									/>

									{serviceKindTab === 'git' ? (
										<>
											<Input
												required
												value={svcRepoUrl}
												onChange={(e) => setSvcRepoUrl(e.target.value)}
												placeholder="https://github.com/org/repo.git"
												className="font-mono"
											/>
											<Input value={svcBranch} onChange={(e) => setSvcBranch(e.target.value)} placeholder="Branch (main)" className="font-mono" />
											<Input value={svcRootDir} onChange={(e) => setSvcRootDir(e.target.value)} placeholder="Root directory (.)" className="font-mono" />
											<select
												value={svcBuildMode}
												onChange={(e) => setSvcBuildMode(e.target.value as 'auto' | 'compose' | 'dockerfile')}
												className="h-10 w-full rounded-2xl border border-(--border)/15 bg-(--background)/80 px-4 text-sm text-(--text) focus:border-(--accent) focus:outline-none"
											>
												<option value="auto">Auto-detect (Compose or Dockerfile)</option>
												<option value="compose">Docker Compose</option>
												<option value="dockerfile">Single Dockerfile</option>
											</select>
											<Input
												value={svcPorts}
												onChange={(e) => setSvcPorts(e.target.value)}
												placeholder="Ports (optional, e.g. 8080:3000)"
												className="font-mono"
											/>
											<Input
												value={svcGitToken}
												onChange={(e) => setSvcGitToken(e.target.value)}
												type="password"
												placeholder="Optional Git Token (for private repos)"
												className="md:col-span-2 font-mono"
											/>
										</>
									) : (
										<>
											<Input
												required
												value={svcImage}
												onChange={(e) => setSvcImage(e.target.value)}
												placeholder="Docker image (e.g. postgres:16-alpine)"
												className="font-mono"
											/>
											<Input
												value={svcPorts}
												onChange={(e) => setSvcPorts(e.target.value)}
												placeholder="Ports (optional, e.g. 5432:5432)"
												className="font-mono"
											/>
											<Input
												value={svcVolumes}
												onChange={(e) => setSvcVolumes(e.target.value)}
												placeholder="Volumes (optional, e.g. pgdata:/var/lib/postgresql/data)"
												className="font-mono"
											/>
										</>
									)}
								</div>

								{svcInitialEnv.length > 0 && (
									<div className="space-y-2 border-t border-(--border)/12 pt-3">
										<div className="text-xs font-semibold text-(--text-muted)">Template Environment Variables</div>
										<div className="grid grid-cols-1 gap-2">
											{svcInitialEnv.map((env, idx) => (
												<div key={env.key} className="flex items-center gap-2">
													<span className="text-[11px] font-mono text-(--text-muted) min-w-[160px] truncate">{env.key}</span>
													<input
														value={env.value}
														onChange={(e) => setSvcInitialEnv((prev) => prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it)))}
														className="flex-1 rounded-xl border border-(--border)/15 bg-(--background)/70 px-3 py-1.5 text-xs font-mono text-(--text) focus:border-(--accent) focus:outline-none"
													/>
												</div>
											))}
										</div>
									</div>
								)}

								<div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-(--border)/12">
									<div className="flex flex-wrap items-center gap-4">
										<label className="inline-flex cursor-pointer items-center gap-2 text-xs text-(--text-muted)">
											<input type="checkbox" checked={svcDeployNow} onChange={(e) => setSvcDeployNow(e.target.checked)} className="accent-(--accent)" />
											Deploy immediately
										</label>
										{svcName.trim() && (
											<span className="text-[11px] font-mono text-(--text-muted)">
												DNS: <strong className="text-(--accent)">{slugifyProjectName(svcName)}</strong>
											</span>
										)}
									</div>
									<div className="flex gap-2">
										<Button
											type="button"
											size="sm"
											variant="ghost"
											onClick={() => {
												setCreateServiceProject(null);
												resetServiceForm();
											}}
										>
											Cancel
										</Button>
										<Button type="submit" size="sm" loading={creatingService}>
											Create Service
										</Button>
									</div>
								</div>
							</form>
						)}
					</div>
				)}
			</Modal>
		</div>
	);
}
