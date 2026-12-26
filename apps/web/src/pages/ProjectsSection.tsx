/** @format */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	AlertTriangle,
	ArrowLeft,
	Box,
	ChevronRight,
	Code2,
	Copy,
	Cpu,
	Database,
	ExternalLink,
	Eye,
	EyeOff,
	FileCode2,
	Folder,
	FolderKanban,
	FolderOpen,
	FolderPlus,
	GitBranch,
	GitCommitHorizontal,
	Globe,
	Info,
	KeyRound,
	LayoutTemplate,
	Link2,
	Loader2,
	Lock,
	Network,
	Pause,
	Pencil,
	Play,
	Plus,
	RefreshCw,
	Rocket,
	RotateCw,
	Save,
	Settings,
	Sparkles,
	Terminal,
	Trash2,
	Upload,
} from 'lucide-react';
import {
	projectNetworkName,
	slugifyProjectName,
	type ContainerSummary,
	type DeploymentRecord,
	type DetectedRuntimeInfo,
	type PackageManager,
	type PanelProject,
	type PanelUser,
	type ProjectPortMapping,
	type ProjectService,
	type ProjectVolumeMount,
	type RuntimeEngine,
	type ServicePreset,
} from '@xernerx/panel-shared';
import { EnvEditor } from '../components/EnvEditor';
import { FileBrowser } from '../components/FileBrowser';
import { LiveLogViewer } from '../components/LiveLogViewer';
import { PortMappingEditor } from '../components/PortMappingEditor';
import { ServiceDomainsTab } from '../components/ServiceDomainsTab';
import {
	parseGitHubSlug,
	ServiceSourceTab,
	toGitHubCloneUrl,
	type GitHubBranchSummary,
	type GitHubRepoSummary,
} from '../components/ServiceSourceTab';
import { VolumeMountEditor } from '../components/VolumeMountEditor';
import { useDialog } from '../components/suite/DialogProvider';
import { useOptionalToast } from '@xernerx/react-providers';
import { Badge, Button, Input, Modal, PreventLossConfirmation, Selector, Toggle } from '@xernerx/react-ui';
import { apiFetch } from '../lib/api';
import { postMessageToPulseParent } from '../lib/embed';

function StatusDot({ status, showLabel = false }: { status?: string; showLabel?: boolean }) {
	const isBusy = status === 'building' || status === 'cloning' || status === 'deploying' || status === 'queued' || status === 'restarting';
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

	const label =
		status === 'running'
			? 'Running'
			: status === 'failed'
				? 'Failed'
				: status === 'stopped'
					? 'Stopped'
					: status === 'restarting'
						? 'Restarting'
						: isBusy
							? status
							: 'Idle';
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
	if (s.kind === 'dockerfile') return 'dockerfile';
	if (s.kind === 'compose') return 'compose';
	if (s.kind === 'folder') return 'folder';
	if (s.preset && s.preset !== 'custom') return s.preset;
	return 'image';
}

const DEFAULT_INLINE_DOCKERFILE = `FROM node:22-alpine
WORKDIR /app
COPY . .
EXPOSE 3000
CMD ["node", "index.js"]
`;

const DEFAULT_INLINE_COMPOSE = `services:
  app:
    image: nginx:alpine
    restart: unless-stopped
`;

interface ServiceTemplateDef {
	preset: Exclude<ServicePreset, 'custom'>;
	label: string;
	shortLabel: string;
	subtitle: string;
	defaultName: string;
	image: string;
	imageOptions: Array<{ value: string; label: string; hint?: string }>;
	internalPort: number;
	defaultPort: string;
	defaultVolume: string;
	accentClass: string;
	buildDefaultEnv: (password: string) => Array<{ key: string; value: string; secret: boolean }>;
	buildConnectionUrl: (host: string, env: Array<{ key: string; value: string }>) => string;
}

function generateStrongPassword(length = 20): string {
	const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
	const bytes = new Uint8Array(length);
	if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
		crypto.getRandomValues(bytes);
	} else {
		for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
	}
	return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

const SERVICE_TEMPLATES: ServiceTemplateDef[] = [
	{
		preset: 'postgres',
		label: 'PostgreSQL',
		shortLabel: 'Postgres',
		subtitle: 'Relational SQL database',
		defaultName: 'postgres',
		image: 'postgres:17-alpine',
		imageOptions: [
			{ value: 'postgres:17-alpine', label: 'postgres:17-alpine', hint: 'latest LTS' },
			{ value: 'postgres:16-alpine', label: 'postgres:16-alpine' },
			{ value: 'postgres:15-alpine', label: 'postgres:15-alpine' },
			{ value: 'pgvector/pgvector:pg17', label: 'pgvector:pg17', hint: 'AI / vectors' },
		],
		internalPort: 5432,
		defaultPort: '',
		defaultVolume: 'pgdata:/var/lib/postgresql/data',
		accentClass: 'border-sky-500/25 bg-sky-500/10 text-sky-400',
		buildDefaultEnv: (pw) => [
			{ key: 'POSTGRES_DB', value: 'app', secret: false },
			{ key: 'POSTGRES_USER', value: 'postgres', secret: false },
			{ key: 'POSTGRES_PASSWORD', value: pw, secret: true },
		],
		buildConnectionUrl: (host, env) => {
			const user = env.find((e) => e.key === 'POSTGRES_USER')?.value || 'postgres';
			const pass = env.find((e) => e.key === 'POSTGRES_PASSWORD')?.value || '';
			const db = env.find((e) => e.key === 'POSTGRES_DB')?.value || 'app';
			return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:5432/${encodeURIComponent(db)}`;
		},
	},
	{
		preset: 'mysql',
		label: 'MySQL',
		shortLabel: 'MySQL',
		subtitle: 'Popular relational SQL database',
		defaultName: 'mysql',
		image: 'mysql:8.4',
		imageOptions: [
			{ value: 'mysql:8.4', label: 'mysql:8.4', hint: 'LTS' },
			{ value: 'mysql:8', label: 'mysql:8' },
			{ value: 'mysql:9', label: 'mysql:9', hint: 'innovation' },
		],
		internalPort: 3306,
		defaultPort: '',
		defaultVolume: 'mysqldata:/var/lib/mysql',
		accentClass: 'border-amber-500/25 bg-amber-500/10 text-amber-400',
		buildDefaultEnv: (pw) => [
			{ key: 'MYSQL_DATABASE', value: 'app', secret: false },
			{ key: 'MYSQL_USER', value: 'app', secret: false },
			{ key: 'MYSQL_PASSWORD', value: pw, secret: true },
			{ key: 'MYSQL_ROOT_PASSWORD', value: pw, secret: true },
		],
		buildConnectionUrl: (host, env) => {
			const user = env.find((e) => e.key === 'MYSQL_USER')?.value || 'root';
			const pass = env.find((e) => e.key === 'MYSQL_PASSWORD')?.value || env.find((e) => e.key === 'MYSQL_ROOT_PASSWORD')?.value || '';
			const db = env.find((e) => e.key === 'MYSQL_DATABASE')?.value || 'app';
			return `mysql://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:3306/${encodeURIComponent(db)}`;
		},
	},
	{
		preset: 'mariadb',
		label: 'MariaDB',
		shortLabel: 'MariaDB',
		subtitle: 'Open-source MySQL drop-in',
		defaultName: 'mariadb',
		image: 'mariadb:11',
		imageOptions: [
			{ value: 'mariadb:11', label: 'mariadb:11', hint: 'latest' },
			{ value: 'mariadb:10.11', label: 'mariadb:10.11', hint: 'LTS' },
		],
		internalPort: 3306,
		defaultPort: '',
		defaultVolume: 'mariadbdata:/var/lib/mysql',
		accentClass: 'border-teal-500/25 bg-teal-500/10 text-teal-400',
		buildDefaultEnv: (pw) => [
			{ key: 'MARIADB_DATABASE', value: 'app', secret: false },
			{ key: 'MARIADB_USER', value: 'app', secret: false },
			{ key: 'MARIADB_PASSWORD', value: pw, secret: true },
			{ key: 'MARIADB_ROOT_PASSWORD', value: pw, secret: true },
		],
		buildConnectionUrl: (host, env) => {
			const user = env.find((e) => e.key === 'MARIADB_USER')?.value || 'root';
			const pass = env.find((e) => e.key === 'MARIADB_PASSWORD')?.value || env.find((e) => e.key === 'MARIADB_ROOT_PASSWORD')?.value || '';
			const db = env.find((e) => e.key === 'MARIADB_DATABASE')?.value || 'app';
			return `mariadb://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:3306/${encodeURIComponent(db)}`;
		},
	},
	{
		preset: 'mongo',
		label: 'MongoDB',
		shortLabel: 'Mongo',
		subtitle: 'Document NoSQL database',
		defaultName: 'mongo',
		image: 'mongo:8',
		imageOptions: [
			{ value: 'mongo:8', label: 'mongo:8', hint: 'latest' },
			{ value: 'mongo:7', label: 'mongo:7' },
		],
		internalPort: 27017,
		defaultPort: '',
		defaultVolume: 'mongodata:/data/db',
		accentClass: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400',
		buildDefaultEnv: (pw) => [
			{ key: 'MONGO_INITDB_ROOT_USERNAME', value: 'admin', secret: false },
			{ key: 'MONGO_INITDB_ROOT_PASSWORD', value: pw, secret: true },
			{ key: 'MONGO_INITDB_DATABASE', value: 'app', secret: false },
		],
		buildConnectionUrl: (host, env) => {
			const user = env.find((e) => e.key === 'MONGO_INITDB_ROOT_USERNAME')?.value || 'admin';
			const pass = env.find((e) => e.key === 'MONGO_INITDB_ROOT_PASSWORD')?.value || '';
			const db = env.find((e) => e.key === 'MONGO_INITDB_DATABASE')?.value || 'app';
			return `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:27017/${encodeURIComponent(db)}?authSource=admin`;
		},
	},
	{
		preset: 'redis',
		label: 'Redis',
		shortLabel: 'Redis',
		subtitle: 'In-memory cache & queues',
		defaultName: 'redis',
		image: 'redis:7-alpine',
		imageOptions: [
			{ value: 'redis:7-alpine', label: 'redis:7-alpine', hint: 'recommended' },
			{ value: 'redis:8-alpine', label: 'redis:8-alpine', hint: 'latest' },
			{ value: 'valkey/valkey:8-alpine', label: 'valkey:8-alpine', hint: 'OSS fork' },
		],
		internalPort: 6379,
		defaultPort: '',
		defaultVolume: 'redisdata:/data',
		accentClass: 'border-rose-500/25 bg-rose-500/10 text-rose-400',
		buildDefaultEnv: (pw) => [{ key: 'REDIS_PASSWORD', value: pw, secret: true }],
		buildConnectionUrl: (host, env) => {
			const pass = env.find((e) => e.key === 'REDIS_PASSWORD')?.value || '';
			return pass ? `redis://:${encodeURIComponent(pass)}@${host}:6379` : `redis://${host}:6379`;
		},
	},
];

function getDatabaseTemplate(preset?: ServicePreset): ServiceTemplateDef | undefined {
	if (!preset || preset === 'custom') return undefined;
	return SERVICE_TEMPLATES.find((t) => t.preset === preset);
}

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

export interface SelectedServiceContext {
	serviceId: string;
	serviceName: string;
	projectName: string;
}

export function ProjectsSection({
	canOpenServerSettings,
	onOpenServerSettings,
	hasDefaultGitToken = false,
	notify,
	onSelectedChange,
	onSelectedServiceChange,
}: {
	canOpenServerSettings?: boolean;
	onOpenServerSettings?: () => void;
	hasDefaultGitToken?: boolean;
	notify: (type: 'ok' | 'err', text: string) => void;
	onSelectedChange?: (selected: boolean) => void;
	onSelectedServiceChange?: (selected: SelectedServiceContext | null) => void;
}) {
	const dialog = useDialog();
	const { remind } = useOptionalToast();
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
	const [serviceKindTab, setServiceKindTab] = useState<'choose' | 'database' | 'github' | 'folder' | 'image' | 'git' | 'inline'>('choose');
	const [showDbPasswords, setShowDbPasswords] = useState(false);
	const [inlineFormat, setInlineFormat] = useState<'dockerfile' | 'compose'>('dockerfile');
	const [svcName, setSvcName] = useState('');
	const [svcPreset, setSvcPreset] = useState<ServicePreset>('custom');
	const [svcRepoUrl, setSvcRepoUrl] = useState('');
	const [svcBranch, setSvcBranch] = useState('main');
	const [svcRootDir, setSvcRootDir] = useState('/');
	const [svcBuildMode, setSvcBuildMode] = useState<'auto' | 'compose' | 'dockerfile'>('auto');
	const [svcCommitStatus, setSvcCommitStatus] = useState(false);
	const [svcImage, setSvcImage] = useState('');
	const [svcCommand, setSvcCommand] = useState('');
	const [svcInlineDockerfile, setSvcInlineDockerfile] = useState(DEFAULT_INLINE_DOCKERFILE);
	const [svcInlineCompose, setSvcInlineCompose] = useState(DEFAULT_INLINE_COMPOSE);
	const [svcPorts, setSvcPorts] = useState<ProjectPortMapping[]>([]);
	const [svcVolumes, setSvcVolumes] = useState<ProjectVolumeMount[]>([]);
	const [svcRestartPolicy, setSvcRestartPolicy] = useState<'no' | 'always' | 'unless-stopped' | 'on-failure'>('unless-stopped');
	const [svcInitialEnv, setSvcInitialEnv] = useState<Array<{ key: string; value: string; secret: boolean }>>([]);
	const [svcDeployNow, setSvcDeployNow] = useState(true);
	const [modalGhRepos, setModalGhRepos] = useState<GitHubRepoSummary[]>([]);
	const [modalGhBranches, setModalGhBranches] = useState<GitHubBranchSummary[]>([]);
	const [modalLoadingRepos, setModalLoadingRepos] = useState(false);
	const [modalLoadingBranches, setModalLoadingBranches] = useState(false);
	const [modalManualRepo, setModalManualRepo] = useState(false);
	const [modalManualBranch, setModalManualBranch] = useState(false);

	// Service Detail state
	const [detailTab, setDetailTab] = useState<'overview' | 'source' | 'deployments' | 'env' | 'domains' | 'files' | 'settings'>('overview');
	const [overviewLogTab, setOverviewLogTab] = useState<'process' | 'deployment'>('process');
	const [logReconnectKey, setLogReconnectKey] = useState(0);
	const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
	const [serviceContainers, setServiceContainers] = useState<ContainerSummary[]>([]);
	const [detectedRuntime, setDetectedRuntime] = useState<DetectedRuntimeInfo | null>(null);
	const [activeDeployId, setActiveDeployId] = useState<string | null>(null);
	const watchingLiveDeployIdRef = useRef<string | null>(null);
	const latestSeenDeployIdRef = useRef<string | null>(null);

	// Editable Service Settings draft state
	const [editSvcName, setEditSvcName] = useState('');
	const [editSvcImage, setEditSvcImage] = useState('');
	const [editSvcCommand, setEditSvcCommand] = useState('');
	const [editSvcRepoUrl, setEditSvcRepoUrl] = useState('');
	const [editSvcBranch, setEditSvcBranch] = useState('main');
	const [editSvcRootDir, setEditSvcRootDir] = useState('.');
	const [editSvcBuildMode, setEditSvcBuildMode] = useState<'auto' | 'compose' | 'dockerfile'>('auto');
	const [editSvcRuntimeEngine, setEditSvcRuntimeEngine] = useState<RuntimeEngine>('auto');
	const [editSvcRuntimeVersion, setEditSvcRuntimeVersion] = useState('');
	const [editSvcPackageManager, setEditSvcPackageManager] = useState<PackageManager>('auto');
	const [editSvcInstallCommand, setEditSvcInstallCommand] = useState('');
	const [editSvcBuildCommand, setEditSvcBuildCommand] = useState('');
	const [editSvcStartCommand, setEditSvcStartCommand] = useState('');
	const [editSvcGitToken, setEditSvcGitToken] = useState('');
	const [editSvcInlineDockerfile, setEditSvcInlineDockerfile] = useState('');
	const [editSvcInlineCompose, setEditSvcInlineCompose] = useState('');
	const [editSvcPorts, setEditSvcPorts] = useState<ProjectPortMapping[]>([]);
	const [editSvcVolumes, setEditSvcVolumes] = useState<ProjectVolumeMount[]>([]);
	const [editSvcRestartPolicy, setEditSvcRestartPolicy] = useState<'no' | 'always' | 'unless-stopped' | 'on-failure'>('unless-stopped');
	const [savingSvcSettings, setSavingSvcSettings] = useState(false);
	const [serviceActionBusy, setServiceActionBusy] = useState<'start' | 'stop' | 'restart' | null>(null);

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

	const loadServiceDetail = async (serviceId: string, options?: { pickDefaultTab?: boolean; silent?: boolean }) => {
		try {
			const res = await apiFetch<{
				service: ProjectService;
				project: PanelProject | null;
				deployments: DeploymentRecord[];
				containers: ContainerSummary[];
				detectedRuntime?: DetectedRuntimeInfo | null;
			}>(`/api/v1/services/${serviceId}`);
			setServices((prev) => prev.map((s) => (s.id === serviceId ? res.service : s)));
			setDeployments(res.deployments);
			setServiceContainers(res.containers);
			setDetectedRuntime(res.detectedRuntime ?? null);

			const latest = res.deployments[0];
			const isDeploying =
				latest && (latest.status === 'queued' || latest.status === 'cloning' || latest.status === 'building' || latest.status === 'deploying');
			const prevLatestId = latestSeenDeployIdRef.current;
			if (latest) {
				latestSeenDeployIdRef.current = latest.id;
			}

			if (options?.pickDefaultTab) {
				setDetailTab('overview');
				if (isDeploying && latest) {
					watchingLiveDeployIdRef.current = latest.id;
					setActiveDeployId(latest.id);
					setOverviewLogTab('deployment');
				} else if (res.containers.length > 0) {
					watchingLiveDeployIdRef.current = null;
					if (latest) setActiveDeployId(latest.id);
					setOverviewLogTab('process');
				} else if (latest) {
					watchingLiveDeployIdRef.current = null;
					setActiveDeployId(latest.id);
					setOverviewLogTab('deployment');
				} else {
					watchingLiveDeployIdRef.current = null;
					setOverviewLogTab('process');
				}
			} else if (latest && prevLatestId && latest.id !== prevLatestId) {
				// Another tab, webhook, or user triggered a new deployment
				setActiveDeployId(latest.id);
				if (isDeploying) {
					watchingLiveDeployIdRef.current = latest.id;
					setOverviewLogTab('deployment');
				}
			} else if (!activeDeployId && latest) {
				setActiveDeployId(latest.id);
			}
			return res;
		} catch (err) {
			if (!options?.silent) {
				notify('err', err instanceof Error ? err.message : 'Failed to load service detail');
			}
			return null;
		}
	};

	useEffect(() => {
		void loadAll();
	}, []);

	useEffect(() => {
		onSelectedChange?.(Boolean(selectedServiceId || filesProjectId));
		if (selectedServiceId) {
			setActiveDeployId(null);
			latestSeenDeployIdRef.current = null;
			setDetailTab('overview');
			void loadServiceDetail(selectedServiceId, { pickDefaultTab: true });
		}
	}, [selectedServiceId, filesProjectId]);

	// Keep service status, containers, and deployments live across tabs/windows
	useEffect(() => {
		if (!selectedServiceId) return;
		const tick = () => {
			if (document.hidden) return;
			void loadServiceDetail(selectedServiceId, { silent: true });
		};
		const timer = window.setInterval(tick, 4000);
		const onFocus = () => void loadServiceDetail(selectedServiceId, { silent: true });
		window.addEventListener('focus', onFocus);
		document.addEventListener('visibilitychange', tick);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener('focus', onFocus);
			document.removeEventListener('visibilitychange', tick);
		};
	}, [selectedServiceId]);

	// Keep top-level projects/services list fresh when returning to the tab
	useEffect(() => {
		if (selectedServiceId || filesProjectId) return;
		const onFocus = () => void loadAll();
		const onVis = () => {
			if (!document.hidden) void loadAll();
		};
		window.addEventListener('focus', onFocus);
		document.addEventListener('visibilitychange', onVis);
		return () => {
			window.removeEventListener('focus', onFocus);
			document.removeEventListener('visibilitychange', onVis);
		};
	}, [selectedServiceId, filesProjectId]);

	const selectedService = services.find((s) => s.id === selectedServiceId) || null;
	const selectedServiceProject = selectedService ? projects.find((p) => p.id === selectedService.projectId) || null : null;
	const filesProject = filesProjectId ? projects.find((p) => p.id === filesProjectId) || null : null;

	useEffect(() => {
		if (!onSelectedServiceChange) return;
		if (selectedService && selectedServiceProject) {
			onSelectedServiceChange({
				serviceId: selectedService.id,
				serviceName: selectedService.name,
				projectName: selectedServiceProject.name,
			});
		} else {
			onSelectedServiceChange(null);
		}
	}, [selectedService?.id, selectedService?.name, selectedServiceProject?.name, onSelectedServiceChange]);

	const resetServiceSettingsDraft = useCallback(() => {
		if (!selectedService) return;
		setEditSvcName(selectedService.name);
		setEditSvcImage(selectedService.image || '');
		setEditSvcCommand((selectedService.command || []).join(' '));
		setEditSvcRepoUrl(selectedService.repoUrl || '');
		setEditSvcBranch(selectedService.branch || 'main');
		setEditSvcRootDir(selectedService.rootDir || '.');
		setEditSvcBuildMode(selectedService.buildMode || 'auto');
		setEditSvcRuntimeEngine(selectedService.runtimeEngine || 'auto');
		setEditSvcRuntimeVersion(selectedService.runtimeVersion || '');
		setEditSvcPackageManager(selectedService.packageManager || 'auto');
		setEditSvcInstallCommand(selectedService.installCommand || '');
		setEditSvcBuildCommand(selectedService.buildCommand || '');
		setEditSvcStartCommand(selectedService.startCommand || '');
		setEditSvcGitToken('');
		setEditSvcInlineDockerfile(selectedService.inlineDockerfile || '');
		setEditSvcInlineCompose(selectedService.inlineCompose || '');
		setEditSvcPorts(selectedService.ports || []);
		setEditSvcVolumes(selectedService.volumes || []);
		setEditSvcRestartPolicy(selectedService.restartPolicy || 'unless-stopped');
	}, [selectedService]);

	useEffect(() => {
		resetServiceSettingsDraft();
	}, [selectedService?.id, selectedService?.updatedAt]);

	const isServiceSettingsDirty = useMemo(() => {
		if (!selectedService || detailTab !== 'settings') return false;
		const normPorts = (arr: ProjectPortMapping[] = []) => JSON.stringify(arr.map((p) => ({ h: p.hostPort, c: p.containerPort, p: p.protocol })));
		const normVols = (arr: ProjectVolumeMount[] = []) => JSON.stringify(arr.map((v) => ({ s: v.source, t: v.target, r: Boolean(v.readOnly) })));
		if (editSvcName !== selectedService.name) return true;
		if (editSvcRestartPolicy !== (selectedService.restartPolicy || 'unless-stopped')) return true;
		if (selectedService.kind !== 'compose') {
			if (normPorts(editSvcPorts) !== normPorts(selectedService.ports)) return true;
			if (normVols(editSvcVolumes) !== normVols(selectedService.volumes)) return true;
		}
		return false;
	}, [selectedService, detailTab, editSvcName, editSvcRestartPolicy, editSvcPorts, editSvcVolumes]);

	// Load GitHub repos when Add Service modal opens on GitHub tab with Panel PAT configured
	const fetchModalGitHubRepos = useCallback(async () => {
		if (!hasDefaultGitToken) return;
		setModalLoadingRepos(true);
		try {
			const res = await apiFetch<{ configured: boolean; repos: GitHubRepoSummary[] }>('/api/v1/system/git/github/repos');
			setModalGhRepos(res.repos || []);
		} catch {
			// ignore
		} finally {
			setModalLoadingRepos(false);
		}
	}, [hasDefaultGitToken]);

	useEffect(() => {
		if (!createServiceProject || serviceKindTab !== 'github' || !hasDefaultGitToken) return;
		if (modalGhRepos.length > 0 || modalLoadingRepos) return;
		void fetchModalGitHubRepos();
	}, [createServiceProject, serviceKindTab, hasDefaultGitToken, modalGhRepos.length, modalLoadingRepos, fetchModalGitHubRepos]);

	// Load GitHub branches for the selected repo in Add Service modal
	useEffect(() => {
		if (!createServiceProject || serviceKindTab !== 'github') {
			setModalGhBranches([]);
			return;
		}
		const slug = parseGitHubSlug(svcRepoUrl);
		if (!slug) {
			setModalGhBranches([]);
			return;
		}
		let cancelled = false;
		setModalLoadingBranches(true);
		void apiFetch<{ branches: GitHubBranchSummary[] }>(`/api/v1/system/git/github/branches?repo=${encodeURIComponent(slug)}`)
			.then((res) => {
				if (!cancelled) setModalGhBranches(res.branches || []);
			})
			.catch(() => {
				if (!cancelled) setModalGhBranches([]);
			})
			.finally(() => {
				if (!cancelled) setModalLoadingBranches(false);
			});
		return () => {
			cancelled = true;
		};
	}, [createServiceProject, serviceKindTab, svcRepoUrl]);

	const saveServiceSettingsRef = useRef<() => void>(() => {});

	useEffect(() => {
		if (detailTab !== 'settings') return;
		if (isServiceSettingsDirty) {
			remind(true, () => saveServiceSettingsRef.current(), resetServiceSettingsDraft, savingSvcSettings);
		} else {
			remind(false);
		}
		return () => remind(false);
	}, [detailTab, isServiceSettingsDirty, savingSvcSettings, remind, resetServiceSettingsDraft]);

	const resetServiceForm = () => {
		setSvcName('');
		setSvcPreset('custom');
		setSvcRepoUrl('');
		setSvcBranch('main');
		setSvcRootDir('/');
		setSvcBuildMode('auto');
		setSvcCommitStatus(false);
		setSvcImage('');
		setSvcCommand('');
		setInlineFormat('dockerfile');
		setSvcInlineDockerfile(DEFAULT_INLINE_DOCKERFILE);
		setSvcInlineCompose(DEFAULT_INLINE_COMPOSE);
		setSvcPorts([]);
		setSvcVolumes([]);
		setSvcRestartPolicy('unless-stopped');
		setSvcInitialEnv([]);
		setSvcDeployNow(true);
		setShowDbPasswords(false);
		setModalManualRepo(false);
		setModalManualBranch(false);
	};

	const openAddService = (project: PanelProject, initialTab: 'choose' | 'database' | 'github' | 'folder' | 'image' | 'git' | 'inline' = 'choose') => {
		resetServiceForm();
		setServiceKindTab(initialTab);
		if (initialTab === 'folder') setSvcDeployNow(false);
		setCreateServiceProject(project);
	};

	const applyTemplate = (tpl: ServiceTemplateDef) => {
		const pw = generateStrongPassword(20);
		setServiceKindTab('database');
		setSvcPreset(tpl.preset);
		setSvcName(tpl.defaultName);
		setSvcImage(tpl.image);
		setSvcCommand('');
		setSvcPorts(parsePortsInput(tpl.defaultPort));
		setSvcVolumes(parseVolumesInput(createServiceProject ? `${createServiceProject.slug}-${tpl.defaultVolume}` : tpl.defaultVolume));
		setSvcInitialEnv(tpl.buildDefaultEnv(pw));
		setSvcDeployNow(true);
		setShowDbPasswords(false);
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
		const ok = await dialog.confirm({
			title: `Delete Project — ${project.name}`,
			message: `Delete "${project.name}", all its services, containers, and shared network "${project.networkName}"?`,
			confirmLabel: 'Delete Project',
		});
		if (!ok) return;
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
		const isGit = serviceKindTab === 'github' || serviceKindTab === 'git';
		const kind = isGit ? 'git' : serviceKindTab === 'inline' ? inlineFormat : serviceKindTab === 'folder' ? 'folder' : 'image';
		const validPorts = svcPorts.filter((p) => p.hostPort >= 1 && p.hostPort <= 65535 && p.containerPort >= 1 && p.containerPort <= 65535);
		const validVolumes = svcVolumes.filter((v) => v.source.trim() && v.target.trim());
		let parsedCommand = svcCommand.trim() ? svcCommand.trim().split(/\s+/) : [];
		if (serviceKindTab === 'database' && svcPreset === 'redis' && parsedCommand.length === 0) {
			const redisPass = svcInitialEnv.find((ev) => ev.key === 'REDIS_PASSWORD')?.value.trim();
			parsedCommand = redisPass ? ['redis-server', '--appendonly', 'yes', '--requirepass', redisPass] : ['redis-server', '--appendonly', 'yes'];
		}
		const cleanRootDir = svcRootDir.trim().replace(/^\/+/, '').replace(/\/+$/, '') || '.';
		setCreatingService(true);
		try {
			const res = await apiFetch<{ service: ProjectService; deployment?: DeploymentRecord }>(`/api/v1/projects/${createServiceProject.id}/services`, {
				method: 'POST',
				body: JSON.stringify({
					name: svcName.trim(),
					kind,
					preset: kind === 'image' ? svcPreset : undefined,
					repoUrl: kind === 'git' ? (serviceKindTab === 'github' || parseGitHubSlug(svcRepoUrl) ? toGitHubCloneUrl(svcRepoUrl) : svcRepoUrl.trim()) : undefined,
					branch: kind === 'git' ? svcBranch.trim() || 'main' : 'main',
					rootDir: kind === 'git' || kind === 'folder' ? cleanRootDir : '.',
					buildMode: kind === 'git' || kind === 'folder' ? svcBuildMode : 'auto',
					githubCommitStatus: serviceKindTab === 'github' ? svcCommitStatus : false,
					image: kind === 'image' ? svcImage.trim() : undefined,
					command: kind === 'image' || kind === 'dockerfile' || kind === 'folder' ? parsedCommand : [],
					inlineDockerfile: kind === 'dockerfile' ? svcInlineDockerfile : undefined,
					inlineCompose: kind === 'compose' ? svcInlineCompose : undefined,
					ports: validPorts,
					volumes: validVolumes,
					restartPolicy: svcRestartPolicy,
					initialEnv: svcInitialEnv,
					deployNow: kind === 'folder' ? false : svcDeployNow,
				}),
			});
			setCreateServiceProject(null);
			resetServiceForm();
			await loadAll();
			setSelectedServiceId(res.service.id);
			if (kind === 'folder') {
				setTimeout(() => setDetailTab('files'), 0);
			}
			if (res.deployment) {
				watchingLiveDeployIdRef.current = res.deployment.id;
				setActiveDeployId(res.deployment.id);
				setDetailTab('overview');
				setOverviewLogTab('deployment');
			}
			notify('ok', kind === 'folder' ? `Created empty workspace "${res.service.name}" — upload your files to deploy` : `Created service "${res.service.name}"`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to create service');
		} finally {
			setCreatingService(false);
		}
	};

	const handleSaveServiceSettings = async (redeployAfter: boolean) => {
		if (!selectedService) return;
		const validPorts = editSvcPorts.filter((p) => p.hostPort >= 1 && p.hostPort <= 65535 && p.containerPort >= 1 && p.containerPort <= 65535);
		const validVolumes = editSvcVolumes.filter((v) => v.source.trim() && v.target.trim());
		setSavingSvcSettings(true);
		try {
			const payload: Record<string, unknown> = {
				name: editSvcName.trim() || selectedService.name,
				ports: validPorts,
				volumes: validVolumes,
				restartPolicy: editSvcRestartPolicy,
			};

			const res = await apiFetch<{ service: ProjectService }>(`/api/v1/services/${selectedService.id}`, {
				method: 'PATCH',
				body: JSON.stringify(payload),
			});
			setServices((prev) => prev.map((s) => (s.id === selectedService.id ? res.service : s)));
			await loadServiceDetail(selectedService.id, { silent: true });
			if (redeployAfter) {
				await handleDeployService(selectedService.id);
			} else {
				notify('ok', 'Service settings saved — redeploy to apply changes');
			}
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to save service settings');
		} finally {
			setSavingSvcSettings(false);
		}
	};
	saveServiceSettingsRef.current = () => {
		void handleSaveServiceSettings(false);
	};

	const handleDeployService = async (serviceId: string) => {
		try {
			const res = await apiFetch<{ deployment: DeploymentRecord }>(`/api/v1/services/${serviceId}/deploy`, { method: 'POST' });
			watchingLiveDeployIdRef.current = res.deployment.id;
			setActiveDeployId(res.deployment.id);
			setDetailTab('overview');
			setOverviewLogTab('deployment');
			await loadServiceDetail(serviceId);
			notify('ok', 'Deployment started...');
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to deploy service');
		}
	};

	const handleServiceAction = async (serviceId: string, action: 'start' | 'stop' | 'restart') => {
		setServiceActionBusy(action);
		try {
			await apiFetch(`/api/v1/services/${serviceId}/action`, {
				method: 'POST',
				body: JSON.stringify({ action }),
			});
			await loadServiceDetail(serviceId);
			await loadAll();
			if (action === 'start' || action === 'restart') {
				setOverviewLogTab('process');
				setLogReconnectKey((k) => k + 1);
			}
			notify('ok', action === 'stop' ? 'Service paused' : `Service ${action}ed`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : `Failed to ${action} service`);
		} finally {
			setServiceActionBusy(null);
		}
	};

	const handleDeleteService = async (service: ProjectService) => {
		const ok = await dialog.confirm({
			title: `Delete Service — ${service.name}`,
			message: `Delete "${service.name}", stop/remove its container, env vars, and local files?`,
			confirmLabel: 'Delete Service',
		});
		if (!ok) return;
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
		const latestDeployment = deployments[0] || null;
		const isBusyStatus =
			selectedService.lastDeploymentStatus === 'building' ||
			selectedService.lastDeploymentStatus === 'cloning' ||
			selectedService.lastDeploymentStatus === 'deploying' ||
			selectedService.lastDeploymentStatus === 'queued';
		const effectiveStatus = isBusyStatus
			? selectedService.lastDeploymentStatus
			: primaryContainer
				? primaryContainer.state === 'running'
					? 'running'
					: primaryContainer.state === 'restarting'
						? 'restarting'
						: 'stopped'
				: selectedService.lastDeploymentStatus;
		const containerActive = primaryContainer?.state === 'running' || primaryContainer?.state === 'restarting';
		const hasQuickLinks = (selectedService.domains && selectedService.domains.some((d) => d.enabled)) || selectedService.ports.length > 0;

		return (
			<div className="space-y-5">
				<div className="rounded-3xl border border-(--border)/12 bg-(--foreground)/65 px-4 py-3 shadow-sm backdrop-blur-md space-y-2.5">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex flex-wrap items-center gap-2 min-w-0">
							<button
								type="button"
								onClick={() => setSelectedServiceId(null)}
								title="Back to projects"
								className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-(--border)/12 bg-(--foreground)/45 text-(--text) shadow-sm backdrop-blur-md transition-all hover:border-(--accent)/45 hover:bg-(--foreground)/75 active:scale-[0.98]"
							>
								<ArrowLeft className="h-3.5 w-3.5 shrink-0" />
							</button>

							<div className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full border border-(--border)/12 bg-(--foreground)/45 px-3.5 text-xs shadow-sm backdrop-blur-md">
								<button type="button" onClick={() => setSelectedServiceId(null)} className="cursor-pointer text-(--text-muted) hover:text-(--text) whitespace-nowrap">
									{selectedServiceProject.name}
								</button>
								<ChevronRight className="h-3 w-3 shrink-0 text-(--text-muted)/60" />
								<h2 className="font-bold text-(--text) truncate">{selectedService.name}</h2>
								<span className="h-3.5 w-px bg-(--border)/15 mx-1 shrink-0" />
								<StatusDot status={effectiveStatus} showLabel />
							</div>

							<Button size="sm" className="rounded-full shrink-0" onClick={() => void handleDeployService(selectedService.id)}>
								<Rocket className="h-3.5 w-3.5 shrink-0" /> Deploy
							</Button>
							{primaryContainer && (
								<>
									{containerActive ? (
										<Button
											size="sm"
											variant="secondary"
											className="rounded-full shrink-0"
											loading={serviceActionBusy === 'stop'}
											disabled={Boolean(serviceActionBusy)}
											onClick={() => void handleServiceAction(selectedService.id, 'stop')}
										>
											{serviceActionBusy !== 'stop' && <Pause className="h-3.5 w-3.5 shrink-0" />}
											{serviceActionBusy === 'stop' ? 'Pausing...' : 'Pause'}
										</Button>
									) : (
										<Button
											size="sm"
											variant="secondary"
											className="rounded-full shrink-0"
											loading={serviceActionBusy === 'start'}
											disabled={Boolean(serviceActionBusy)}
											onClick={() => void handleServiceAction(selectedService.id, 'start')}
										>
											{serviceActionBusy !== 'start' && <Play className="h-3.5 w-3.5 shrink-0" />}
											{serviceActionBusy === 'start' ? 'Starting...' : 'Start'}
										</Button>
									)}
									<Button
										size="sm"
										variant="secondary"
										className="rounded-full shrink-0"
										loading={serviceActionBusy === 'restart'}
										disabled={Boolean(serviceActionBusy)}
										onClick={() => void handleServiceAction(selectedService.id, 'restart')}
									>
										{serviceActionBusy !== 'restart' && <RotateCw className="h-3.5 w-3.5 shrink-0" />}
										{serviceActionBusy === 'restart' ? 'Restarting...' : 'Restart'}
									</Button>
								</>
							)}
						</div>

						<div className="flex flex-wrap items-center gap-2.5 text-[11px] text-(--text-muted) font-mono">
							<span className="inline-flex items-center gap-1 text-(--accent)">
								<Network className="h-3 w-3" /> {selectedService.networkAlias} · {selectedServiceProject.networkName}
							</span>
							{selectedService.kind === 'git' ? (
								<>
									<span className="inline-flex items-center gap-1">
										<GitBranch className="h-3 w-3" /> {selectedService.branch}
									</span>
									{selectedService.lastCommitSha && (
										<span className="inline-flex items-center gap-1">
											<GitCommitHorizontal className="h-3 w-3" /> {selectedService.lastCommitSha}
										</span>
									)}
								</>
							) : selectedService.kind === 'dockerfile' ? (
								<span className="inline-flex items-center gap-1">
									<FileCode2 className="h-3 w-3" /> Inline Dockerfile
								</span>
							) : selectedService.kind === 'compose' ? (
								<span className="inline-flex items-center gap-1">
									<FileCode2 className="h-3 w-3" /> Inline Compose
								</span>
							) : selectedService.kind === 'folder' ? (
								<span className="inline-flex items-center gap-1">
									<FolderOpen className="h-3 w-3" /> Workspace Folder
								</span>
							) : (
								<span className="truncate max-w-[220px]">{selectedService.image}</span>
							)}
						</div>
					</div>

					{(latestDeployment || hasQuickLinks) && (
						<div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-(--border)/10 pt-2 text-xs">
							{latestDeployment ? (
								<div className="flex flex-wrap items-center gap-2.5 min-w-0">
									<span className="text-[10px] font-semibold uppercase tracking-wider text-(--text-muted)">Latest Deployment</span>
									{latestDeployment.status === 'failed' && <StatusDot status={latestDeployment.status} showLabel />}
									<span className="font-mono text-[11px] text-(--text) truncate max-w-sm">
										{latestDeployment.commitSha ? `${latestDeployment.commitSha} — ` : ''}
										{latestDeployment.commitMessage ||
											latestDeployment.image ||
											(latestDeployment.branch ? `Branch ${latestDeployment.branch}` : `Deployment ${latestDeployment.id.slice(0, 8)}`)}
									</span>
									<span className="font-mono text-[11px] text-(--text-muted)">
										{latestDeployment.durationMs ? `${(latestDeployment.durationMs / 1000).toFixed(1)}s` : latestDeployment.trigger}
									</span>
									<span className="text-[11px] text-(--text-muted) hidden md:inline">{new Date(latestDeployment.startedAt).toLocaleString()}</span>
								</div>
							) : (
								<div />
							)}

							<div className="flex flex-wrap items-center gap-1.5">
								{primaryContainer && (
									<span className="font-mono text-[11px] text-(--text-muted) mr-1 hidden lg:inline">
										{primaryContainer.name} · {primaryContainer.status}
									</span>
								)}
								{(selectedService.domains || [])
									.filter((d) => d.enabled)
									.map((d) =>
										d.mode === 'dns' ? (
											<button
												key={d.id}
												type="button"
												onClick={() => {
													const addr = d.srv ? d.hostname : `${d.hostname}:${d.hostPort || d.containerPort}`;
													void navigator.clipboard.writeText(addr);
													notify('ok', `Copied ${addr}`);
												}}
												className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-(--border)/20 bg-(--background)/55 px-2.5 py-0.5 font-mono text-[11px] font-medium text-(--text) transition hover:border-(--accent)/45 hover:text-(--accent)"
												title="Direct DNS (click to copy)"
											>
												<Network className="h-3 w-3 text-(--accent)" /> {d.srv ? d.hostname : `${d.hostname}:${d.hostPort || d.containerPort}`}
												<Copy className="h-2.5 w-2.5 opacity-60" />
											</button>
										) : (
											<a
												key={d.id}
												href={`https://${d.hostname}${d.pathPrefix || ''}`}
												target="_blank"
												rel="noreferrer"
												className="inline-flex items-center gap-1 rounded-full border border-(--accent)/30 bg-(--accent)/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-(--accent) transition hover:bg-(--accent)/20"
											>
												<Globe className="h-3 w-3" /> {d.hostname}
												<ExternalLink className="h-2.5 w-2.5 opacity-70" />
											</a>
										)
									)}
								{selectedService.ports.map((p) => (
									<a
										key={`${p.hostPort}:${p.containerPort}/${p.protocol}`}
										href={`http://${window.location.hostname}:${p.hostPort}`}
										target="_blank"
										rel="noreferrer"
										className="inline-flex items-center gap-1 rounded-full border border-(--border)/15 bg-(--background)/55 px-2.5 py-0.5 font-mono text-[11px] text-(--text-muted) transition hover:border-(--accent)/40 hover:text-(--text)"
									>
										:{p.hostPort}→{p.containerPort}
										<ExternalLink className="h-2.5 w-2.5 opacity-60" />
									</a>
								))}
							</div>
						</div>
					)}
				</div>

				{/* Underline tabs */}
				<div className="flex flex-wrap gap-5 border-b border-(--border)/12">
					{(
						[
							{ id: 'overview', label: 'Overview', icon: Terminal },
							{ id: 'source', label: 'Source', icon: Code2 },
							{ id: 'deployments', label: 'Deployments', icon: Rocket },
							{ id: 'env', label: 'Environment', icon: KeyRound },
							{ id: 'domains', label: 'Domains', icon: Globe },
							{ id: 'files', label: 'Files', icon: FolderOpen },
							{ id: 'settings', label: selectedService.configDirtySince ? 'Settings •' : 'Settings', icon: Settings },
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

				{detailTab === 'overview' && (
					<div className="space-y-3">
						{(() => {
							const dbTpl = getDatabaseTemplate(selectedService.preset);
							if (!dbTpl) return null;
							const endpoint = `${selectedService.networkAlias}:${dbTpl.internalPort}`;
							return (
								<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-(--border)/12 bg-(--foreground)/55 px-4 py-2.5 text-xs backdrop-blur-md">
									<div className="flex flex-wrap items-center gap-3 min-w-0">
										<span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold ${dbTpl.accentClass}`}>
											<Database className="h-3 w-3" /> {dbTpl.label}
										</span>
										<span className="font-mono text-(--text-muted)">
											Internal: <strong className="text-(--text)">{endpoint}</strong>
										</span>
										<span className="hidden sm:inline font-mono text-(--text-muted)">
											Network: <span className="text-(--accent)">{selectedServiceProject.networkName}</span>
										</span>
									</div>
									<div className="flex items-center gap-2">
										<button
											type="button"
											onClick={() => {
												void navigator.clipboard.writeText(endpoint);
												notify('ok', `Copied ${endpoint}`);
											}}
											className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-(--border)/15 bg-(--background)/60 px-2.5 py-1 text-[11px] font-medium text-(--text) transition hover:border-(--accent)/45"
										>
											<Copy className="h-3 w-3" /> Copy Host
										</button>
										<button
											type="button"
											onClick={() => setDetailTab('env')}
											className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-(--border)/15 bg-(--background)/60 px-2.5 py-1 text-[11px] font-medium text-(--accent) transition hover:border-(--accent)/45"
										>
											<KeyRound className="h-3 w-3" /> Credentials
										</button>
									</div>
								</div>
							);
						})()}
						{/* Smart Process Logs | Deployment Logs switcher */}
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="inline-flex items-center rounded-full border border-(--border)/15 bg-(--foreground)/55 p-1 backdrop-blur-md">
								<button
									type="button"
									disabled={!primaryContainer}
									onClick={() => setOverviewLogTab('process')}
									title={primaryContainer ? `Stream stdout/stderr from ${primaryContainer.name}` : 'Deploy this service first to view process logs'}
									className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-xs font-semibold transition ${
										!primaryContainer
											? 'cursor-not-allowed opacity-45 text-(--text-muted)'
											: overviewLogTab === 'process'
												? 'cursor-pointer bg-(--accent) text-white shadow-sm'
												: 'cursor-pointer text-(--text-muted) hover:text-(--text)'
									}`}
								>
									<Terminal className="h-3.5 w-3.5" />
									Process Logs
								</button>
								<button
									type="button"
									disabled={!activeDeployId && deployments.length === 0}
									onClick={() => {
										watchingLiveDeployIdRef.current = null;
										if (!activeDeployId && deployments[0]) setActiveDeployId(deployments[0].id);
										setOverviewLogTab('deployment');
									}}
									className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-xs font-semibold transition ${
										!activeDeployId && deployments.length === 0
											? 'cursor-not-allowed opacity-45 text-(--text-muted)'
											: overviewLogTab === 'deployment'
												? 'cursor-pointer bg-(--accent) text-white shadow-sm'
												: 'cursor-pointer text-(--text-muted) hover:text-(--text)'
									}`}
								>
									<Rocket className="h-3.5 w-3.5" />
									Deployment Logs
								</button>
							</div>
							{overviewLogTab === 'deployment' && deployments.length > 1 && (
								<button
									type="button"
									onClick={() => setDetailTab('deployments')}
									className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-(--text-muted) transition hover:text-(--accent)"
								>
									All {deployments.length} deployments <ChevronRight className="h-3.5 w-3.5" />
								</button>
							)}
						</div>

						{overviewLogTab === 'process' && primaryContainer ? (
							<LiveLogViewer
								wsPath={`/ws/containers/${primaryContainer.id}/logs?tail=250`}
								title={selectedService.name}
								scope="PROCESS"
								subtitle={primaryContainer.shortId}
								containerState={primaryContainer.state}
								reconnectKey={logReconnectKey}
								emptyText={
									primaryContainer.state === 'running'
										? 'Listening for stdout / stderr from container...'
										: 'Container has not emitted any output yet.'
								}
								onStreamDone={() => void loadServiceDetail(selectedService.id, { silent: true })}
								onStreamError={() => void loadServiceDetail(selectedService.id, { silent: true })}
							/>
						) : activeDeployId || latestDeployment ? (
							<LiveLogViewer
								wsPath={`/ws/deployments/${activeDeployId || latestDeployment!.id}/logs`}
								title={selectedService.name}
								scope="DEPLOY"
								subtitle={`deploy/${(activeDeployId || latestDeployment!.id).slice(0, 8)}`}
								emptyText="Waiting for deployment output..."
								onStreamDone={async (payload) => {
									const currentId = activeDeployId || latestDeployment?.id || null;
									const wasWatchingLive = watchingLiveDeployIdRef.current !== null && watchingLiveDeployIdRef.current === currentId;
									if (wasWatchingLive) {
										watchingLiveDeployIdRef.current = null;
									}
									const refreshed = await loadServiceDetail(selectedService.id);
									if (wasWatchingLive && payload?.deployment?.status === 'running' && refreshed && refreshed.containers.length > 0) {
										setOverviewLogTab('process');
										setLogReconnectKey((k) => k + 1);
									}
								}}
							/>
						) : (
							<div className="rounded-2xl border border-(--border)/15 bg-(--foreground)/35 py-14 px-6 text-center space-y-3">
								<div className="text-sm font-semibold text-(--text)">No deployments yet</div>
								<p className="text-xs text-(--text-muted) max-w-md mx-auto">
									Deploy this service to stream live build &amp; process logs right here.
								</p>
								<div className="pt-1">
									<Button size="sm" onClick={() => void handleDeployService(selectedService.id)}>
										<Rocket className="h-3.5 w-3.5" /> Deploy Now
									</Button>
								</div>
							</div>
						)}
					</div>
				)}

				{detailTab === 'source' && (
					<ServiceSourceTab
						service={selectedService}
						detectedRuntime={detectedRuntime}
						hasDefaultGitToken={hasDefaultGitToken}
						canOpenServerSettings={canOpenServerSettings}
						onOpenServerSettings={onOpenServerSettings}
						onOpenFilesTab={() => setDetailTab('files')}
						onSaved={async (updated) => {
							setServices((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
							await loadServiceDetail(updated.id, { silent: true });
						}}
						onDeploy={(svcId) => handleDeployService(svcId)}
						notify={notify}
					/>
				)}

				{detailTab === 'deployments' && (
					<div className="rounded-3xl border border-(--border)/12 bg-(--foreground)/65 shadow-sm backdrop-blur-md overflow-hidden">
						<div tabIndex={0} role="region" aria-label="Deployment history" className="overflow-x-auto focus:outline-none">
							<table className="w-full border-collapse text-left text-xs">
								<thead className="sticky top-0 z-10 border-b border-(--border)/12 bg-(--foreground)/85 backdrop-blur-md">
									<tr className="text-[11px] font-semibold uppercase tracking-wider text-(--text-muted)">
										<th scope="col" className="py-3 pl-5 pr-3">
											Status
										</th>
										<th scope="col" className="px-3 py-3">
											Deployment
										</th>
										<th scope="col" className="px-3 py-3">
											Trigger
										</th>
										<th scope="col" className="px-3 py-3">
											Duration
										</th>
										<th scope="col" className="px-3 py-3">
											Started
										</th>
										<th scope="col" className="py-3 pl-3 pr-5 text-right">
											Logs
										</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-(--border)/10">
									{deployments.length === 0 ? (
										<tr>
											<td colSpan={6} className="py-12 text-center text-xs text-(--text-muted)">
												No deployments yet. Click <strong>Deploy</strong> above to start your first deployment.
											</td>
										</tr>
									) : (
										deployments.map((d, idx) => (
											<tr
												key={d.id}
												onClick={() => {
													watchingLiveDeployIdRef.current = null;
													setActiveDeployId(d.id);
													setOverviewLogTab('deployment');
													setDetailTab('overview');
												}}
												className="cursor-pointer transition hover:bg-(--foreground)/45"
											>
												<td className="py-3.5 pl-5 pr-3 whitespace-nowrap">
													<StatusDot status={d.status} showLabel />
												</td>
												<th scope="row" className="px-3 py-3.5 font-normal">
													<div className="flex items-center gap-2">
														<span className="font-mono font-semibold text-(--text)">
															{d.commitSha ? `${d.commitSha} — ` : ''}
															{d.commitMessage || d.image || (d.branch ? `Branch ${d.branch}` : `Deployment ${d.id.slice(0, 8)}`)}
														</span>
														{idx === 0 && (
															<span className="rounded-full bg-(--accent)/15 px-2 py-0.5 text-[10px] font-semibold text-(--accent)">Latest</span>
														)}
													</div>
												</th>
												<td className="px-3 py-3.5 font-mono text-(--text-muted) whitespace-nowrap">{d.trigger}</td>
												<td className="px-3 py-3.5 font-mono text-(--text-muted) whitespace-nowrap">
													{d.durationMs ? `${(d.durationMs / 1000).toFixed(1)}s` : '—'}
												</td>
												<td className="px-3 py-3.5 text-(--text-muted) whitespace-nowrap">{new Date(d.startedAt).toLocaleString()}</td>
												<td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
													<span className="inline-flex items-center gap-1 rounded-full border border-(--border)/15 bg-(--background)/55 px-3 py-1 text-[11px] font-semibold text-(--text) transition hover:border-(--accent)/45 hover:text-(--accent)">
														Inspect <ChevronRight className="h-3 w-3" />
													</span>
												</td>
											</tr>
										))
									)}
								</tbody>
							</table>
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

				{detailTab === 'domains' && (
					<ServiceDomainsTab
						service={selectedService}
						canOpenServerSettings={canOpenServerSettings}
						onOpenServerSettings={onOpenServerSettings}
						onChanged={() => void loadServiceDetail(selectedService.id)}
						notify={notify}
					/>
				)}

				{detailTab === 'files' && (
					<FileBrowser
						rootOptions={
							selectedService.kind === 'git' || selectedService.kind === 'dockerfile' || selectedService.kind === 'compose' || selectedService.kind === 'folder'
								? [
										{ id: `service:${selectedService.id}`, label: 'Workspace' },
										{ id: `container:${selectedService.id}`, label: 'Container' },
									]
								: [{ id: `container:${selectedService.id}`, label: 'Container' }]
						}
						notify={notify}
					/>
				)}

				{detailTab === 'settings' && (() => {
					const SETTINGS_CARD = 'rounded-3xl border border-(--border)/12 bg-(--foreground)/65 p-5 sm:p-6 shadow-sm backdrop-blur-md space-y-5';

					return (
						<div className="space-y-5">
							<PreventLossConfirmation active={isServiceSettingsDirty} />
							{selectedService.configDirtySince && (
								<div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-[var(--accent-orange)]/35 bg-[var(--accent-orange)]/10 px-5 py-3.5">
									<div className="flex items-center gap-2.5 text-xs text-[var(--accent-orange)]">
										<AlertTriangle className="h-4 w-4 shrink-0" />
										<span>Configuration changed since last deploy — redeploy to recreate the container with the updated settings.</span>
									</div>
									<Button size="sm" className="rounded-full" onClick={() => void handleDeployService(selectedService.id)}>
										<Rocket className="h-3.5 w-3.5" /> Redeploy Now
									</Button>
								</div>
							)}

							<form
								onSubmit={(e) => {
									e.preventDefault();
									void handleSaveServiceSettings(false);
								}}
								className="space-y-5"
							>
								{/* Card 1: General */}
								<div className={SETTINGS_CARD}>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<div>
											<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
												<Settings className="h-4 w-4 text-(--accent)" /> General
											</h3>
											<p className="text-xs text-(--text-muted) mt-0.5">Service identity and container restart policy.</p>
										</div>
										<div className="flex items-center gap-2">
											<Badge variant="muted">{serviceSubtitle(selectedService)}</Badge>
											<button
												type="button"
												onClick={() => setDetailTab('source')}
												className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-(--accent) hover:underline"
											>
												Source &amp; Build <ChevronRight className="h-3.5 w-3.5" />
											</button>
										</div>
									</div>

									<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
										<div className="space-y-1.5">
											<label className="text-xs font-semibold text-(--text-muted)">Service Name</label>
											<Input required value={editSvcName} onChange={(e) => setEditSvcName(e.target.value)} />
										</div>
										<div className="space-y-1.5">
											<label className="text-xs font-semibold text-(--text-muted)">Restart Policy</label>
											<Selector
												value={editSvcRestartPolicy}
												onChange={(v) => setEditSvcRestartPolicy(v as 'no' | 'always' | 'unless-stopped' | 'on-failure')}
												options={[
													{ value: 'unless-stopped', label: 'unless-stopped', hint: 'recommended' },
													{ value: 'always', label: 'always' },
													{ value: 'on-failure', label: 'on-failure' },
													{ value: 'no', label: 'no', hint: 'one-shot / manual' },
												]}
											/>
										</div>
									</div>
								</div>

								{/* Card 2: Networking & Storage */}
								<div className={SETTINGS_CARD}>
									<div>
										<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
											<Network className="h-4 w-4 text-(--accent)" /> Networking &amp; Storage
										</h3>
										<p className="text-xs text-(--text-muted) mt-0.5">
											Shared Docker network <code className="text-(--accent)">{selectedServiceProject.networkName}</code> — other services in{' '}
											<strong>{selectedServiceProject.name}</strong> reach this service at <code className="text-(--text)">{selectedService.networkAlias}</code>.
										</p>
									</div>

									<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-2xl border border-(--border)/10 bg-(--background)/45 px-4 py-3 text-xs font-mono">
										<div>
											<div className="text-[10px] uppercase tracking-wider text-(--text-muted)">Internal Hostname</div>
											<div className="mt-0.5 text-(--text) font-semibold">{selectedService.networkAlias}</div>
										</div>
										<div>
											<div className="text-[10px] uppercase tracking-wider text-(--text-muted)">Container Name</div>
											<div className="mt-0.5 text-(--text) font-semibold">{selectedService.containerName}</div>
										</div>
									</div>

									{selectedService.kind !== 'compose' && (
										<div className="space-y-5 pt-1">
											<PortMappingEditor value={editSvcPorts} onChange={setEditSvcPorts} />
											<VolumeMountEditor value={editSvcVolumes} onChange={setEditSvcVolumes} />
										</div>
									)}
								</div>

								{/* Save Actions */}
								<div className="flex flex-wrap items-center justify-end gap-2">
									<Button type="submit" size="sm" variant="secondary" className="rounded-full" loading={savingSvcSettings}>
										<Save className="h-3.5 w-3.5" /> Save Changes
									</Button>
									<Button
										type="button"
										size="sm"
										className="rounded-full"
										loading={savingSvcSettings}
										onClick={() => void handleSaveServiceSettings(true)}
									>
										<Rocket className="h-3.5 w-3.5" /> Save &amp; Redeploy
									</Button>
								</div>
							</form>

							{selectedService.kind === 'git' && (
								<div className={SETTINGS_CARD}>
									<div>
										<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
											<GitBranch className="h-4 w-4 text-(--accent)" /> Git Push Webhook
										</h3>
										<p className="text-xs text-(--text-muted) mt-0.5">Trigger automatic deployments whenever you push to this repository.</p>
									</div>
									<div className="space-y-3 text-xs">
										<div>
											<div className="text-(--text-muted) mb-1 font-semibold">Webhook URL</div>
											<div className="flex items-center gap-2">
												<code className="flex-1 rounded-2xl bg-(--background)/50 border border-(--border)/12 px-3.5 py-2 font-mono text-(--text) truncate">
													{webhookUrl}
												</code>
												<Button
													size="sm"
													variant="secondary"
													className="rounded-full"
													onClick={() => {
														void navigator.clipboard.writeText(webhookUrl);
														notify('ok', 'Copied webhook URL');
													}}
												>
													<Copy className="h-3.5 w-3.5" /> Copy
												</Button>
											</div>
										</div>
										<div>
											<div className="text-(--text-muted) mb-1 font-semibold">Webhook Secret (HMAC-SHA256)</div>
											<div className="flex items-center gap-2">
												<code className="flex-1 rounded-2xl bg-(--background)/50 border border-(--border)/12 px-3.5 py-2 font-mono text-(--text) truncate">
													{selectedService.webhookSecret}
												</code>
												<Button
													size="sm"
													variant="secondary"
													className="rounded-full"
													onClick={() => {
														void navigator.clipboard.writeText(selectedService.webhookSecret || '');
														notify('ok', 'Copied webhook secret');
													}}
												>
													<Copy className="h-3.5 w-3.5" /> Copy
												</Button>
											</div>
										</div>
									</div>
								</div>
							)}

							{/* Danger Zone */}
							<div className="rounded-3xl border border-[var(--accent-red)]/25 bg-(--foreground)/55 p-5 sm:p-6 shadow-sm backdrop-blur-md flex flex-wrap items-center justify-between gap-4">
								<div>
									<div className="text-sm font-bold text-(--text)">Delete Service</div>
									<p className="text-xs text-(--text-muted) mt-0.5">Stops and removes this service container, env vars, domains, and local files.</p>
								</div>
								<Button size="sm" variant="danger" className="rounded-full" onClick={() => void handleDeleteService(selectedService)}>
									<Trash2 className="h-3.5 w-3.5" /> Delete Service
								</Button>
							</div>
						</div>
					);
				})()}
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
											<button type="button" title="Add Service" onClick={() => openAddService(project, 'choose')} className={projectIconBtn}>
												<Plus className="h-4 w-4" strokeWidth={1.9} />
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
										onClick={() => openAddService(project, 'choose')}
										className="inline-flex cursor-pointer items-center gap-2 rounded-2xl border border-dashed border-(--border)/20 px-4 py-3 text-xs font-medium text-(--text-muted) transition hover:border-(--accent)/50 hover:text-(--text)"
									>
										<Plus className="h-3.5 w-3.5 text-(--accent)" /> Add service
									</button>
								) : (
									<div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
										{projectServices.map((svc) => {
											const primaryDomain = (svc.domains || []).find((d) => d.enabled);
											return (
												<button
													key={svc.id}
													type="button"
													onClick={() => setSelectedServiceId(svc.id)}
													className="group flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-(--border)/10 bg-(--foreground)/55 px-4 py-3.5 text-left transition hover:border-(--accent)/45 hover:bg-(--foreground)/80"
												>
													<div className="min-w-0">
														<div className="truncate text-sm font-bold text-(--text)">{svc.name}</div>
														<div className="mt-0.5 flex items-center gap-1.5 text-xs text-(--text-muted) truncate">
															<span>{serviceSubtitle(svc)}</span>
															{primaryDomain && <span className="truncate font-mono text-[11px] text-(--accent)">· {primaryDomain.hostname}</span>}
														</div>
													</div>
													<StatusDot status={svc.lastDeploymentStatus} />
												</button>
											);
										})}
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
				size="lg"
			>
				<form onSubmit={handleCreateProject} className="space-y-4">
					<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 space-y-4">
						<div className="space-y-1.5">
							<label htmlFor="new-proj-name" className="text-xs font-semibold text-(--text-muted)">
								Project Name <span className="text-(--accent)">*</span>
							</label>
							<Input
								id="new-proj-name"
								required
								autoFocus
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={projectName}
								onChange={(e) => setProjectName(e.target.value)}
								placeholder="e.g. metamorphosis"
							/>
						</div>
						<div className="space-y-1.5">
							<label htmlFor="new-proj-desc" className="text-xs font-semibold text-(--text-muted)">
								Description <span className="font-normal opacity-70">(optional)</span>
							</label>
							<Input
								id="new-proj-desc"
								value={projectDesc}
								onChange={(e) => setProjectDesc(e.target.value)}
								placeholder="Short description of what runs in this project"
							/>
						</div>
						{projectName.trim() && (
							<div className="flex items-center gap-2 rounded-xl border border-(--accent)/20 bg-(--accent)/5 px-3 py-2 text-xs font-mono text-(--text-muted)">
								<Network className="h-3.5 w-3.5 shrink-0 text-(--accent)" />
								<span>
									Shared network: <strong className="text-(--accent)">{projectNetworkName(slugifyProjectName(projectName))}</strong>
								</span>
							</div>
						)}
					</div>
					<div className="flex justify-end gap-2 pt-1">
						<Button type="button" size="sm" variant="ghost" className="rounded-full" onClick={() => setShowCreateProject(false)}>
							Cancel
						</Button>
						<Button type="submit" size="sm" className="rounded-full" loading={creatingProject}>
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
				size="xl"
			>
				{settingsProject && (
					<form onSubmit={handleSaveProjectSettings} className="space-y-4">
						<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
							<div className="space-y-1.5">
								<label htmlFor="edit-proj-name" className="text-xs font-semibold text-(--text-muted)">
									Project Name <span className="text-(--accent)">*</span>
								</label>
								<Input id="edit-proj-name" required value={editProjName} onChange={(e) => setEditProjName(e.target.value)} placeholder="Project name" />
							</div>
							<div className="space-y-1.5">
								<label htmlFor="edit-proj-desc" className="text-xs font-semibold text-(--text-muted)">
									Description
								</label>
								<Input id="edit-proj-desc" value={editProjDesc} onChange={(e) => setEditProjDesc(e.target.value)} placeholder="Optional description" />
							</div>
						</div>

						<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 space-y-3">
							<div>
								<div className="text-xs font-bold text-(--text)">Project Visibility</div>
								<p className="text-[11px] text-(--text-muted) mt-0.5">Choose who can see this project (Yes / No).</p>
							</div>
							<div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
								{panelUsers
									.filter((u) => u.role === 'owner' || u.role === 'admin')
									.map((adm) => (
										<div key={adm.id} className="flex items-center justify-between rounded-xl bg-(--foreground)/45 px-3 py-2 text-xs text-(--text-muted)">
											<span>
												<strong className="text-(--text)">{adm.displayName || adm.username}</strong> (@{adm.username})
											</span>
											<Badge variant="accent">{adm.role === 'owner' ? 'Owner · Always' : 'Admin · Always'}</Badge>
										</div>
									))}
								{pulseAdmins.map((uname) => (
									<div key={`padmin:${uname}`} className="flex items-center justify-between rounded-xl bg-(--foreground)/45 px-3 py-2 text-xs text-(--text-muted)">
										<span className="font-mono text-(--text)">@{uname} · Pulse</span>
										<Badge variant="success">Admin · Always</Badge>
									</div>
								))}
								{panelUsers
									.filter((u) => u.role !== 'owner' && u.role !== 'admin')
									.map((u) => {
										const allowed = editAllowedUsers.includes(u.id);
										return (
											<div key={u.id} className="rounded-xl bg-(--foreground)/35 px-3 py-2">
												<Toggle
													checked={allowed}
													onCheckedChange={(next) => setEditAllowedUsers((prev) => (next ? [...prev, u.id] : prev.filter((id) => id !== u.id)))}
													label={`${u.displayName || u.username} (@${u.username})`}
													description={allowed ? 'Yes — can see this project' : 'No — hidden'}
												/>
											</div>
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
											autoCorrect="off"
											autoCapitalize="none"
											spellCheck={false}
											placeholder="Allow Pulse username (e.g. teammate)"
											className="h-9 text-xs"
										/>
										<Button
											type="button"
											size="sm"
											variant="secondary"
											className="shrink-0 rounded-full"
											onClick={() => {
												const clean = newPulseUsername.trim().toLowerCase().replace(/^@/, '');
												if (clean && !editAllowedPulseUsers.includes(clean)) {
													setEditAllowedPulseUsers((prev) => [...prev, clean]);
												}
												setNewPulseUsername('');
											}}
										>
											<Plus className="h-3.5 w-3.5" /> Add
										</Button>
									</div>
									{editAllowedPulseUsers.length > 0 && (
										<div className="divide-y divide-(--border)/10 rounded-xl border border-(--border)/10 bg-(--foreground)/35 px-3">
											{editAllowedPulseUsers.map((uname) => (
												<div key={uname} className="flex items-center justify-between py-2 text-xs">
													<span className="font-mono text-(--text)">@{uname} · Pulse</span>
													<button
														type="button"
														onClick={() => setEditAllowedPulseUsers((prev) => prev.filter((x) => x !== uname))}
														className="cursor-pointer text-[11px] font-medium text-[var(--accent-red)] hover:underline"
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
							<Button type="button" size="sm" variant="danger" className="rounded-full" onClick={() => void handleDeleteProject(settingsProject)}>
								<Trash2 className="h-3.5 w-3.5" /> Delete Project
							</Button>
							<div className="flex gap-2">
								<Button type="button" size="sm" variant="ghost" className="rounded-full" onClick={() => setSettingsProject(null)}>
									Cancel
								</Button>
								<Button type="submit" size="sm" className="rounded-full" loading={savingProjSettings}>
									Save Changes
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
				title={
					createServiceProject
						? serviceKindTab === 'database'
							? `New ${getDatabaseTemplate(svcPreset)?.label || 'Database'} in ${createServiceProject.name}`
							: `New Service in ${createServiceProject.name}`
						: ''
				}
				subtitle={createServiceProject ? `Joins shared Docker network ${createServiceProject.networkName}` : undefined}
				size="3xl"
			>
				{createServiceProject && (
					<div className="space-y-4">
						{serviceKindTab === 'choose' ? (
							<div className="space-y-4">
								<div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
									{/* App tile */}
									<button
										type="button"
										onClick={() => {
											setSvcPreset('custom');
											setServiceKindTab('github');
										}}
										className="group flex cursor-pointer flex-col items-start justify-between gap-3 rounded-2xl border border-(--border)/12 bg-(--background)/45 p-4 text-left transition hover:border-(--accent)/50 hover:bg-(--foreground)/65"
									>
										<div className="flex h-10 w-10 items-center justify-center rounded-xl border border-(--accent)/25 bg-(--accent)/12 text-(--accent)">
											<Rocket className="h-5 w-5" />
										</div>
										<div>
											<div className="font-bold text-sm text-(--text)">App</div>
											<div className="text-[11px] text-(--text-muted) mt-0.5">GitHub, Upload, Image, Git</div>
										</div>
									</button>

									{/* Database tiles (MySQL, MariaDB, Postgres, Mongo, Redis) */}
									{SERVICE_TEMPLATES.map((tpl) => (
										<button
											key={tpl.preset}
											type="button"
											onClick={() => applyTemplate(tpl)}
											className="group flex cursor-pointer flex-col items-start justify-between gap-3 rounded-2xl border border-(--border)/12 bg-(--background)/45 p-4 text-left transition hover:border-(--accent)/50 hover:bg-(--foreground)/65"
										>
											<div className="flex w-full items-center justify-between gap-2">
												<div className={`flex h-10 w-10 items-center justify-center rounded-xl border ${tpl.accentClass}`}>
													<Database className="h-5 w-5" />
												</div>
												<span className="font-mono text-[10px] text-(--text-muted)">:{tpl.internalPort}</span>
											</div>
											<div>
												<div className="font-bold text-sm text-(--text)">{tpl.shortLabel}</div>
												<div className="text-[11px] text-(--text-muted) mt-0.5 line-clamp-1">{tpl.subtitle}</div>
											</div>
										</button>
									))}

									{/* Compose tile */}
									<button
										type="button"
										onClick={() => {
											setSvcPreset('custom');
											setInlineFormat('compose');
											setServiceKindTab('inline');
										}}
										className="group flex cursor-pointer flex-col items-start justify-between gap-3 rounded-2xl border border-(--border)/12 bg-(--background)/45 p-4 text-left transition hover:border-(--accent)/50 hover:bg-(--foreground)/65"
									>
										<div className="flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-500/25 bg-indigo-500/10 text-indigo-400">
											<FileCode2 className="h-5 w-5" />
										</div>
										<div>
											<div className="font-bold text-sm text-(--text)">Compose</div>
											<div className="text-[11px] text-(--text-muted) mt-0.5">Multi-container YAML</div>
										</div>
									</button>
								</div>
							</div>
						) : serviceKindTab === 'database' ? (
							(() => {
								const activeTpl = getDatabaseTemplate(svcPreset) ?? SERVICE_TEMPLATES[0]!;
								const dbHost = slugifyProjectName(svcName.trim() || activeTpl.defaultName);
								const connUrl = activeTpl.buildConnectionUrl(dbHost, svcInitialEnv);
								return (
									<form onSubmit={handleCreateService} className="space-y-4">
										<div className="flex items-center justify-between gap-2">
											<button
												type="button"
												onClick={() => setServiceKindTab('choose')}
												className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-(--text-muted) transition hover:text-(--text)"
											>
												<ArrowLeft className="h-3.5 w-3.5" /> All Service Types
											</button>
											<span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${activeTpl.accentClass}`}>
												<Database className="h-3 w-3" /> {activeTpl.label} · :{activeTpl.internalPort}
											</span>
										</div>

										<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 space-y-4">
											<div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
												<div className="space-y-1.5">
													<label htmlFor="new-db-name" className="text-xs font-semibold text-(--text-muted)">
														Service Name <span className="text-(--accent)">*</span>
													</label>
													<Input
														id="new-db-name"
														required
														autoFocus
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcName}
														onChange={(e) => setSvcName(e.target.value)}
														placeholder={activeTpl.defaultName}
														className="font-mono"
													/>
												</div>
												<div className="space-y-1.5">
													<label className="text-xs font-semibold text-(--text-muted)">Version / Image</label>
													<Selector
														value={svcImage}
														onChange={setSvcImage}
														options={activeTpl.imageOptions}
														toggleClassName="font-mono"
													/>
												</div>
												<div className="space-y-1.5">
													<label className="text-xs font-semibold text-(--text-muted)">Restart Policy</label>
													<Selector
														value={svcRestartPolicy}
														onChange={(v) => setSvcRestartPolicy(v as 'no' | 'always' | 'unless-stopped' | 'on-failure')}
														options={[
															{ value: 'unless-stopped', label: 'unless-stopped', hint: 'recommended' },
															{ value: 'always', label: 'always' },
															{ value: 'on-failure', label: 'on-failure' },
															{ value: 'no', label: 'no', hint: 'manual' },
														]}
													/>
												</div>
											</div>
										</div>

										{/* Credentials card */}
										{svcInitialEnv.length > 0 && (
											<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 space-y-3">
												<div className="flex flex-wrap items-center justify-between gap-2">
													<div>
														<div className="text-xs font-bold text-(--text)">Credentials &amp; Initial Config</div>
														<div className="text-[11px] text-(--text-muted)">Stored encrypted in this service&apos;s Environment tab.</div>
													</div>
													<div className="flex items-center gap-2">
														<button
															type="button"
															onClick={() => setShowDbPasswords((v) => !v)}
															className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-(--border)/15 bg-(--background)/60 px-2.5 py-1 text-[11px] font-medium text-(--text-muted) transition hover:text-(--text)"
														>
															{showDbPasswords ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
															{showDbPasswords ? 'Hide' : 'Show'}
														</button>
														<button
															type="button"
															onClick={() => {
																const pw = generateStrongPassword(20);
																setSvcInitialEnv((prev) => prev.map((it) => (it.secret ? { ...it, value: pw } : it)));
															}}
															className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-(--border)/15 bg-(--background)/60 px-2.5 py-1 text-[11px] font-medium text-(--accent) transition hover:border-(--accent)/45"
														>
															<RefreshCw className="h-3 w-3" /> Regenerate Password
														</button>
													</div>
												</div>

												<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
													{svcInitialEnv.map((env, idx) => (
														<div key={env.key} className="space-y-1">
															<label htmlFor={`db-env-${idx}`} className="text-[11px] font-mono font-semibold text-(--text-muted)">
																{env.key}
															</label>
															<Input
																id={`db-env-${idx}`}
																type={env.secret && !showDbPasswords ? 'password' : 'text'}
																autoComplete="off"
																autoCorrect="off"
																autoCapitalize="none"
																spellCheck={false}
																value={env.value}
																onChange={(e) => setSvcInitialEnv((prev) => prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it)))}
																className="h-9 font-mono text-xs"
															/>
														</div>
													))}
												</div>

												{/* Internal Connection String Preview */}
												<div className="flex items-center justify-between gap-2 rounded-xl border border-(--accent)/20 bg-(--accent)/8 px-3 py-2 text-xs font-mono">
													<div className="min-w-0 truncate text-(--text)">
														<span className="text-(--text-muted) mr-2">Internal URL:</span>
														<span>{showDbPasswords ? connUrl : connUrl.replace(/:([^:@]+)@/, ':••••••••@')}</span>
													</div>
													<button
														type="button"
														onClick={() => {
															void navigator.clipboard.writeText(connUrl);
															notify('ok', 'Copied internal connection URL');
														}}
														className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-(--accent)/30 bg-(--background)/70 px-2.5 py-1 text-[11px] font-sans font-semibold text-(--accent) transition hover:bg-(--background)"
													>
														<Copy className="h-3 w-3" /> Copy
													</button>
												</div>
											</div>
										)}

										<div className="space-y-3">
											<VolumeMountEditor value={svcVolumes} onChange={setSvcVolumes} />
											<PortMappingEditor value={svcPorts} onChange={setSvcPorts} />
										</div>

										<div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border)/12 pt-4">
											<div className="flex flex-wrap items-center gap-3">
												<div className="shrink-0">
													<Toggle checked={svcDeployNow} onCheckedChange={setSvcDeployNow} label="Start immediately" className="w-auto gap-2.5" />
												</div>
												<span className="inline-flex items-center gap-1.5 rounded-full border border-(--border)/15 bg-(--background)/55 px-2.5 py-1 text-[11px] font-mono text-(--text-muted)">
													<Network className="h-3 w-3 text-(--accent)" />
													<span>DNS:</span>
													<strong className="text-(--accent)">
														{dbHost}:{activeTpl.internalPort}
													</strong>
												</span>
											</div>
											<div className="flex items-center gap-2">
												<Button
													type="button"
													size="sm"
													variant="ghost"
													className="rounded-full"
													onClick={() => {
														setCreateServiceProject(null);
														resetServiceForm();
													}}
												>
													Cancel
												</Button>
												<Button type="submit" size="sm" className="rounded-full" loading={creatingService}>
													<Database className="h-3.5 w-3.5" /> Create {activeTpl.shortLabel}
												</Button>
											</div>
										</div>
									</form>
								);
							})()
						) : (
							<>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<button
										type="button"
										onClick={() => setServiceKindTab('choose')}
										className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-(--text-muted) transition hover:text-(--text)"
									>
										<ArrowLeft className="h-3.5 w-3.5" /> All Service Types
									</button>
								</div>

								{/* Segmented source selector (Easypanel-aligned) */}
								<div role="tablist" aria-label="Service source type" className="grid grid-cols-2 sm:grid-cols-5 gap-1 rounded-2xl border border-(--border)/12 bg-(--background)/55 p-1">
									{(
										[
											{ id: 'github', label: 'GitHub', icon: GitBranch },
											{ id: 'folder', label: 'Upload', icon: Upload },
											{ id: 'image', label: 'Docker Image', icon: Box },
											{ id: 'git', label: 'Git', icon: Link2 },
											{ id: 'inline', label: 'Dockerfile', icon: FileCode2 },
										] as const
									).map((t) => {
										const Icon = t.icon;
										const active = serviceKindTab === t.id;
										return (
											<button
												key={t.id}
												type="button"
												role="tab"
												aria-selected={active}
												onClick={() => {
													setServiceKindTab(t.id);
													if (t.id === 'folder') setSvcDeployNow(false);
												}}
												className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition whitespace-nowrap ${
													active
														? 'bg-(--accent) text-white shadow-sm'
														: 'text-(--text-muted) hover:bg-(--foreground)/50 hover:text-(--text)'
												}`}
											>
												<Icon className="h-3.5 w-3.5 shrink-0" />
												<span>{t.label}</span>
											</button>
										);
									})}
								</div>

								<form onSubmit={handleCreateService} className="space-y-4">
								{/* Identity & Source card */}
								<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 space-y-4">
									<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
										<div className="space-y-1.5">
											<label htmlFor="new-svc-name" className="text-xs font-semibold text-(--text-muted)">
												Service Name <span className="text-(--accent)">*</span>
											</label>
											<Input
												id="new-svc-name"
												required
												autoFocus
												autoCorrect="off"
												autoCapitalize="none"
												spellCheck={false}
												value={svcName}
												onChange={(e) => setSvcName(e.target.value)}
												placeholder={
													serviceKindTab === 'git'
														? 'e.g. api, bot, web'
														: serviceKindTab === 'inline'
															? 'e.g. custom-worker'
															: serviceKindTab === 'folder'
																? 'e.g. test-app'
																: 'e.g. postgres, redis, asf'
												}
											/>
										</div>

										<div className="space-y-1.5">
											<label className="text-xs font-semibold text-(--text-muted)">Restart Policy</label>
											<Selector
												value={svcRestartPolicy}
												onChange={(v) => setSvcRestartPolicy(v as 'no' | 'always' | 'unless-stopped' | 'on-failure')}
												options={[
													{ value: 'unless-stopped', label: 'unless-stopped', hint: 'recommended' },
													{ value: 'always', label: 'always' },
													{ value: 'on-failure', label: 'on-failure' },
													{ value: 'no', label: 'no', hint: 'manual' },
												]}
											/>
										</div>

										{serviceKindTab === 'github' ? (
											<>
												<div className="space-y-1.5 sm:col-span-2">
													<div className="flex items-center justify-between gap-2">
														<label htmlFor="new-svc-repo" className="text-xs font-semibold text-(--text-muted)">
															Repository <span className="text-(--accent)">*</span>
														</label>
														<div className="flex items-center gap-2.5">
															{hasDefaultGitToken ? (
																<>
																	<button
																		type="button"
																		onClick={() => void fetchModalGitHubRepos()}
																		disabled={modalLoadingRepos}
																		className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-(--text-muted) hover:text-(--accent)"
																	>
																		<RefreshCw className={`h-3 w-3 ${modalLoadingRepos ? 'animate-spin' : ''}`} /> Refresh
																	</button>
																	<button
																		type="button"
																		onClick={() => setModalManualRepo((v) => !v)}
																		className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-(--accent) hover:underline"
																	>
																		{modalManualRepo ? (
																			<>
																				<Sparkles className="h-3 w-3" /> Pick from GitHub
																			</>
																		) : (
																			<>
																				<Pencil className="h-3 w-3" /> Type manually
																			</>
																		)}
																	</button>
																</>
															) : (
																canOpenServerSettings &&
																onOpenServerSettings && (
																	<button
																		type="button"
																		onClick={() => {
																			setCreateServiceProject(null);
																			resetServiceForm();
																			onOpenServerSettings();
																		}}
																		className="cursor-pointer text-[11px] font-medium text-(--accent) hover:underline"
																	>
																		Configure Panel PAT →
																	</button>
																)
															)}
														</div>
													</div>
													{hasDefaultGitToken && !modalManualRepo && modalGhRepos.length > 0 ? (
														<Selector
															searchable
															required
															value={parseGitHubSlug(svcRepoUrl) || ''}
															onChange={(slug) => {
																const found = modalGhRepos.find((r) => r.fullName === slug);
																setSvcRepoUrl(found ? found.cloneUrl : toGitHubCloneUrl(slug));
																if (found?.defaultBranch) setSvcBranch(found.defaultBranch);
																if (!svcName.trim() && found?.name) setSvcName(found.name);
															}}
															options={modalGhRepos.map((r) => ({
																value: r.fullName,
																label: r.fullName,
																hint: r.defaultBranch,
																badge: r.private ? (
																	<span className="inline-flex items-center gap-1 rounded-full bg-(--background)/80 px-2 py-0.5 text-[10px] font-medium text-(--text-muted)">
																		<Lock className="h-2.5 w-2.5" /> Private
																	</span>
																) : undefined,
															}))}
															placeholder={modalLoadingRepos ? 'Loading GitHub repositories...' : 'Select a GitHub repository...'}
															toggleClassName="font-mono"
														/>
													) : (
														<div className="relative">
															<Input
																id="new-svc-repo"
																required
																autoCorrect="off"
																autoCapitalize="none"
																spellCheck={false}
																value={parseGitHubSlug(svcRepoUrl) || svcRepoUrl}
																onChange={(e) => setSvcRepoUrl(e.target.value)}
																placeholder="owner/repository (e.g. Xernerx/suite)"
																className="font-mono pr-9"
															/>
															{modalLoadingRepos && <Loader2 className="h-3.5 w-3.5 animate-spin text-(--text-muted) absolute right-3 top-1/2 -translate-y-1/2" />}
														</div>
													)}
												</div>

												{parseGitHubSlug(svcRepoUrl) && (
													<div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-(--accent)/25 bg-(--accent)/10 px-3.5 py-2 text-xs">
														<div className="flex items-center gap-2 font-mono text-(--text)">
															<Info className="h-3.5 w-3.5 shrink-0 text-(--accent)" />
															<span className="text-(--text-muted)">github.com /</span>
															<strong>{parseGitHubSlug(svcRepoUrl)}</strong>
														</div>
														{hasDefaultGitToken ? (
															<span className="text-[11px] font-medium text-[#22c55e]">Panel PAT active</span>
														) : (
															<span className="text-[11px] text-(--text-muted)">Public repo (or set Panel PAT for private)</span>
														)}
													</div>
												)}

												<div className="space-y-1.5">
													<div className="flex items-center justify-between gap-2">
														<label htmlFor="new-svc-branch" className="text-xs font-semibold text-(--text-muted)">
															Branch <span className="text-(--accent)">*</span>
														</label>
														{modalGhBranches.length > 0 && (
															<button
																type="button"
																onClick={() => setModalManualBranch((v) => !v)}
																className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-(--accent) hover:underline"
															>
																{modalManualBranch ? (
																	<>
																		<Sparkles className="h-3 w-3" /> Pick branch
																	</>
																) : (
																	<>
																		<Pencil className="h-3 w-3" /> Custom ref
																	</>
																)}
															</button>
														)}
													</div>
													{!modalManualBranch && modalGhBranches.length > 0 ? (
														<Selector
															searchable
															value={svcBranch.replace(/^refs\/heads\//i, '')}
															onChange={(b) => setSvcBranch(b)}
															options={modalGhBranches.map((b) => ({
																value: b.name,
																label: b.name,
																hint: b.protected ? 'protected' : undefined,
															}))}
															placeholder="Select branch"
															toggleClassName="font-mono"
														/>
													) : (
														<div className="relative">
															<Input
																id="new-svc-branch"
																required
																autoCorrect="off"
																autoCapitalize="none"
																spellCheck={false}
																value={svcBranch}
																onChange={(e) => setSvcBranch(e.target.value)}
																placeholder="main"
																className="font-mono pr-9"
															/>
															{modalLoadingBranches && <Loader2 className="h-3.5 w-3.5 animate-spin text-(--text-muted) absolute right-3 top-1/2 -translate-y-1/2" />}
														</div>
													)}
													<p className="text-[11px] text-(--text-muted)">This has to be a valid branch in your repo</p>
												</div>

												<div className="space-y-1.5">
													<label htmlFor="new-svc-rootdir" className="text-xs font-semibold text-(--text-muted)">
														Build Path <span className="text-(--accent)">*</span>
													</label>
													<Input
														id="new-svc-rootdir"
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcRootDir}
														onChange={(e) => setSvcRootDir(e.target.value)}
														placeholder="/"
														className="font-mono"
													/>
													<p className="text-[11px] text-(--text-muted)">This is useful if you have a monorepo</p>
												</div>

												<div className="space-y-1.5">
													<label className="text-xs font-semibold text-(--text-muted)">Build Mode</label>
													<Selector
														value={svcBuildMode}
														onChange={(v) => setSvcBuildMode(v as 'auto' | 'compose' | 'dockerfile')}
														options={[
															{ value: 'auto', label: 'Auto-detect', hint: 'Compose, Dockerfile, or Runtime' },
															{ value: 'dockerfile', label: 'Dockerfile', hint: 'Use project Dockerfile' },
															{ value: 'compose', label: 'Docker Compose', hint: 'Use compose.yml' },
														]}
													/>
												</div>

												<div className="flex items-center pt-4">
													<Toggle
														checked={svcCommitStatus}
														onCheckedChange={setSvcCommitStatus}
														label="Commit Status"
														description="Show deploy status on GitHub commits"
													/>
												</div>
											</>
										) : serviceKindTab === 'git' ? (
											<>
												<div className="space-y-1.5 sm:col-span-2">
													<div className="flex items-center justify-between gap-2">
														<label htmlFor="new-svc-git-url" className="text-xs font-semibold text-(--text-muted)">
															Repository URL <span className="text-(--accent)">*</span>
														</label>
														{hasDefaultGitToken ? (
															<span className="text-[11px] font-medium text-[#22c55e]">Panel PAT active</span>
														) : (
															canOpenServerSettings &&
															onOpenServerSettings && (
																<button
																	type="button"
																	onClick={() => {
																		setCreateServiceProject(null);
																		resetServiceForm();
																		onOpenServerSettings();
																	}}
																	className="cursor-pointer text-[11px] font-medium text-(--accent) hover:underline"
																>
																	Configure Panel PAT →
																</button>
															)
														)}
													</div>
													<Input
														id="new-svc-git-url"
														required
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcRepoUrl}
														onChange={(e) => setSvcRepoUrl(e.target.value)}
														placeholder="https://gitlab.com/org/repo.git"
														className="font-mono"
													/>
												</div>

												<div className="space-y-1.5">
													<label htmlFor="new-svc-git-branch" className="text-xs font-semibold text-(--text-muted)">
														Branch <span className="text-(--accent)">*</span>
													</label>
													<Input
														id="new-svc-git-branch"
														required
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcBranch}
														onChange={(e) => setSvcBranch(e.target.value)}
														placeholder="main"
														className="font-mono"
													/>
												</div>

												<div className="space-y-1.5">
													<label htmlFor="new-svc-git-path" className="text-xs font-semibold text-(--text-muted)">
														Build Path
													</label>
													<Input
														id="new-svc-git-path"
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcRootDir}
														onChange={(e) => setSvcRootDir(e.target.value)}
														placeholder="/"
														className="font-mono"
													/>
												</div>

												<div className="space-y-1.5 sm:col-span-2">
													<label className="text-xs font-semibold text-(--text-muted)">Build Mode</label>
													<Selector
														value={svcBuildMode}
														onChange={(v) => setSvcBuildMode(v as 'auto' | 'compose' | 'dockerfile')}
														options={[
															{ value: 'auto', label: 'Auto-detect', hint: 'Compose, Dockerfile, or Runtime' },
															{ value: 'dockerfile', label: 'Dockerfile', hint: 'Use project Dockerfile' },
															{ value: 'compose', label: 'Docker Compose', hint: 'Use compose.yml' },
														]}
													/>
												</div>
											</>
										) : serviceKindTab === 'inline' ? (
											<div className="sm:col-span-2 space-y-2.5">
												<div className="flex items-center justify-between gap-2">
													<label htmlFor="new-svc-inline-code" className="text-xs font-semibold text-(--text-muted)">
														{inlineFormat === 'dockerfile' ? 'Dockerfile Contents' : 'docker-compose.yml Contents'} <span className="text-(--accent)">*</span>
													</label>
													<div className="inline-flex items-center rounded-full border border-(--border)/15 bg-(--background)/65 p-0.5">
														<button
															type="button"
															onClick={() => setInlineFormat('dockerfile')}
															className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-semibold transition ${
																inlineFormat === 'dockerfile' ? 'bg-(--accent) text-white shadow-xs' : 'text-(--text-muted) hover:text-(--text)'
															}`}
														>
															Dockerfile
														</button>
														<button
															type="button"
															onClick={() => setInlineFormat('compose')}
															className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-semibold transition ${
																inlineFormat === 'compose' ? 'bg-(--accent) text-white shadow-xs' : 'text-(--text-muted) hover:text-(--text)'
															}`}
														>
															docker-compose.yml
														</button>
													</div>
												</div>
												{inlineFormat === 'dockerfile' ? (
													<textarea
														id="new-svc-inline-code"
														required
														value={svcInlineDockerfile}
														onChange={(e) => setSvcInlineDockerfile(e.target.value)}
														spellCheck={false}
														rows={8}
														className="w-full rounded-2xl border border-(--border)/15 bg-(--background)/70 p-3.5 font-mono text-xs leading-relaxed text-(--text) outline-none transition focus:border-(--accent)/60"
													/>
												) : (
													<textarea
														id="new-svc-inline-code"
														required
														value={svcInlineCompose}
														onChange={(e) => setSvcInlineCompose(e.target.value)}
														spellCheck={false}
														rows={8}
														className="w-full rounded-2xl border border-(--border)/15 bg-(--background)/70 p-3.5 font-mono text-xs leading-relaxed text-(--text) outline-none transition focus:border-(--accent)/60"
													/>
												)}
											</div>
										) : serviceKindTab === 'folder' ? (
											<>
												<div className="space-y-1.5">
													<label htmlFor="new-svc-folder-root" className="text-xs font-semibold text-(--text-muted)">
														Root Directory
													</label>
													<Input
														id="new-svc-folder-root"
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcRootDir}
														onChange={(e) => setSvcRootDir(e.target.value)}
														placeholder="."
														className="font-mono"
													/>
												</div>
												<div className="space-y-1.5">
													<label className="text-xs font-semibold text-(--text-muted)">Build Mode</label>
													<Selector
														value={svcBuildMode}
														onChange={(v) => setSvcBuildMode(v as 'auto' | 'compose' | 'dockerfile')}
														options={[
															{ value: 'auto', label: 'Auto-detect', hint: 'Compose, Dockerfile, or Runtime' },
															{ value: 'dockerfile', label: 'Dockerfile', hint: 'Use workspace Dockerfile' },
															{ value: 'compose', label: 'Docker Compose', hint: 'Use workspace compose.yml' },
														]}
													/>
												</div>
												<div className="sm:col-span-2 flex items-start gap-2.5 rounded-2xl border border-(--accent)/20 bg-(--accent)/5 px-4 py-3 text-xs text-(--text-muted) leading-relaxed">
													<FolderPlus className="h-4 w-4 shrink-0 text-(--accent) mt-0.5" />
													<span>
														Creates an empty <strong className="text-(--text)">Workspace</strong> folder so you can upload files or a <code>.zip</code> /{' '}
														<code>.tar.gz</code> archive in the <strong className="text-(--text)">Files</strong> tab. Node.js, Bun, Python, or a{' '}
														<code>Dockerfile</code> are detected automatically on deploy.
													</span>
												</div>
											</>
										) : (
											<>
												<div className="space-y-1.5">
													<label htmlFor="new-svc-image" className="text-xs font-semibold text-(--text-muted)">
														Docker Image <span className="text-(--accent)">*</span>
													</label>
													<Input
														id="new-svc-image"
														required
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcImage}
														onChange={(e) => setSvcImage(e.target.value)}
														placeholder="e.g. justarchi/archisteamfarm:latest"
														className="font-mono"
													/>
												</div>
												<div className="space-y-1.5">
													<label htmlFor="new-svc-cmd" className="text-xs font-semibold text-(--text-muted)">
														Command Override <span className="font-normal opacity-70">(optional)</span>
													</label>
													<Input
														id="new-svc-cmd"
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcCommand}
														onChange={(e) => setSvcCommand(e.target.value)}
														placeholder="e.g. --port 8080"
														className="font-mono"
													/>
												</div>
											</>
										)}
									</div>
								</div>

								{!(serviceKindTab === 'inline' && inlineFormat === 'compose') && (
									<div className="space-y-3">
										<PortMappingEditor value={svcPorts} onChange={setSvcPorts} />
										<VolumeMountEditor value={svcVolumes} onChange={setSvcVolumes} />
									</div>
								)}

								{svcInitialEnv.length > 0 && (
									<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 space-y-3">
										<div className="flex items-center justify-between">
											<div className="text-xs font-bold text-(--text)">Template Environment Variables</div>
											<Badge variant="muted">{svcInitialEnv.length} vars</Badge>
										</div>
										<div className="grid grid-cols-1 gap-2">
											{svcInitialEnv.map((env, idx) => (
												<div key={env.key} className="grid grid-cols-1 sm:grid-cols-[180px_1fr] items-center gap-2">
													<label htmlFor={`tpl-env-${idx}`} className="text-[11px] font-mono font-semibold text-(--text-muted) truncate">
														{env.key}
													</label>
													<Input
														id={`tpl-env-${idx}`}
														value={env.value}
														onChange={(e) => setSvcInitialEnv((prev) => prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it)))}
														className="h-9 font-mono text-xs"
													/>
												</div>
											))}
										</div>
									</div>
								)}

								{/* Footer bar */}
								<div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border)/12 pt-4">
									<div className="flex flex-wrap items-center gap-3">
										{serviceKindTab !== 'folder' && (
											<div className="shrink-0">
												<Toggle checked={svcDeployNow} onCheckedChange={setSvcDeployNow} label="Deploy immediately" className="w-auto gap-2.5" />
											</div>
										)}
										{svcName.trim() && (
											<span className="inline-flex items-center gap-1.5 rounded-full border border-(--border)/15 bg-(--background)/55 px-2.5 py-1 text-[11px] font-mono text-(--text-muted)">
												<Network className="h-3 w-3 text-(--accent)" />
												<span>DNS:</span>
												<strong className="text-(--accent)">{slugifyProjectName(svcName)}</strong>
											</span>
										)}
									</div>
									<div className="flex items-center gap-2">
										<Button
											type="button"
											size="sm"
											variant="ghost"
											className="rounded-full"
											onClick={() => {
												setCreateServiceProject(null);
												resetServiceForm();
											}}
										>
											Cancel
										</Button>
										<Button type="submit" size="sm" className="rounded-full" loading={creatingService}>
											<Rocket className="h-3.5 w-3.5" /> Create Service
										</Button>
									</div>
								</div>
							</form>
							</>
						)}
					</div>
				)}
			</Modal>
		</div>
	);
}
