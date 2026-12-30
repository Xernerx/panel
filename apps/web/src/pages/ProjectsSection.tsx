/** @format */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	ArrowLeft,
	Box,
	ChevronRight,
	Code2,
	Copy,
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
	Globe,
	Info,
	KeyRound,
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
	type PanelProject,
	type PanelUser,
	type ProjectPortMapping,
	type ProjectService,
	type ProjectVolumeMount,
	type ServicePreset,
} from '@xernerx/panel-shared';
import { useDirtyTracker, useRefresh, useSafeToast, useUniversalRefresh } from '@xernerx/react-providers';
import {
	Badge,
	Button,
	Card,
	Heading,
	Input,
	Selector,
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
	TableRowHeader,
	Toggle,
} from '@xernerx/react-ui';
import { Alert, EmptyState, ErrorState, LoadingState, Modal, PreventLossConfirmation, Tabs } from '@xernerx/react-components';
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
import { apiFetch } from '../lib/api';
import { postMessageToPulseParent } from '../lib/embed';
import { formatPanelRoute, usePanelRoute, type ServiceDetailTab } from '../lib/router';

function StatusDot({ status, showLabel = false }: { status?: string; showLabel?: boolean }) {
	const isBusy = status === 'building' || status === 'cloning' || status === 'deploying' || status === 'queued' || status === 'restarting';
	const isRolledBack = status === 'rolled_back';
	const isSucceeded = status === 'succeeded';
	const dotColor =
		status === 'running'
			? 'bg-[#22c55e] shadow-[0_0_8px_rgba(34,197,94,0.6)]'
			: isSucceeded
				? 'bg-[#22c55e]/55'
				: status === 'failed'
					? 'bg-[var(--accent-red)]'
					: isRolledBack
						? 'bg-[var(--accent-orange)]'
						: isBusy
							? 'bg-[var(--accent-orange)] animate-pulse'
							: 'bg-(--text-muted)/40';

	if (!showLabel) {
		return <span title={status === 'rolled_back' ? 'rolled back' : status || 'idle'} className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotColor}`} />;
	}

	const label =
		status === 'running'
			? 'Running'
			: isSucceeded
				? 'Succeeded'
				: status === 'failed'
					? 'Failed'
					: isRolledBack
						? 'Rolled Back'
						: status === 'stopped'
							? 'Stopped'
							: status === 'restarting'
								? 'Restarting'
								: isBusy
									? status
									: 'Idle';
	const textColor =
		status === 'running'
			? 'text-[#22c55e]'
			: isSucceeded
				? 'text-(--text-muted)'
				: status === 'failed'
					? 'text-[var(--accent-red)]'
					: isRolledBack || isBusy
						? 'text-[var(--accent-orange)]'
						: 'text-(--text-muted)';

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
	enabled = true,
	canOpenServerSettings,
	onOpenServerSettings,
	hasDefaultGitToken = false,
	notify,
	onSelectedChange,
	onSelectedServiceChange,
}: {
	enabled?: boolean;
	canOpenServerSettings?: boolean;
	onOpenServerSettings?: () => void;
	hasDefaultGitToken?: boolean;
	notify: (type: 'ok' | 'err', text: string) => void;
	onSelectedChange?: (selected: boolean) => void;
	onSelectedServiceChange?: (selected: SelectedServiceContext | null) => void;
}) {
	const dialog = useDialog();
	const { toast } = useSafeToast();
	const { trackRefresh } = useRefresh();
	const [route, navigate] = usePanelRoute();
	const [projects, setProjects] = useState<PanelProject[]>([]);
	const [services, setServices] = useState<ProjectService[]>([]);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const hasLoadedOnceRef = useRef(false);

	// Route-derived selection (each service & project files view has its own URL)
	const selectedServiceProject = useMemo(() => {
		if (route.kind !== 'service') return null;
		const slugLower = route.projectSlug.toLowerCase();
		return projects.find((p) => p.slug.toLowerCase() === slugLower || p.id === route.projectSlug) || null;
	}, [route, projects]);

	const selectedService = useMemo(() => {
		if (route.kind !== 'service' || !selectedServiceProject) return null;
		const slugLower = route.serviceSlug.toLowerCase();
		return (
			services.find((s) => s.projectId === selectedServiceProject.id && (s.slug.toLowerCase() === slugLower || s.id === route.serviceSlug)) || null
		);
	}, [route, selectedServiceProject, services]);

	const filesProject = useMemo(() => {
		if (route.kind !== 'project-files') return null;
		const slugLower = route.projectSlug.toLowerCase();
		return projects.find((p) => p.slug.toLowerCase() === slugLower || p.id === route.projectSlug) || null;
	}, [route, projects]);

	const selectedServiceId = selectedService?.id ?? null;
	const filesProjectId = filesProject?.id ?? null;
	const detailTab: ServiceDetailTab = route.kind === 'service' ? route.tab : 'overview';

	const setDetailTab = useCallback(
		(nextTab: ServiceDetailTab) => {
			if (route.kind === 'service') {
				navigate({ ...route, tab: nextTab });
			} else if (selectedService && selectedServiceProject) {
				navigate({ kind: 'service', projectSlug: selectedServiceProject.slug, serviceSlug: selectedService.slug, tab: nextTab });
			}
		},
		[route, navigate, selectedService, selectedServiceProject]
	);

	const openService = useCallback(
		(project: PanelProject, service: ProjectService, tab: ServiceDetailTab = 'overview', replace = false) => {
			navigate({ kind: 'service', projectSlug: project.slug, serviceSlug: service.slug, tab }, { replace });
		},
		[navigate]
	);

	const openProjectFiles = useCallback(
		(project: PanelProject) => {
			navigate({ kind: 'project-files', projectSlug: project.slug });
		},
		[navigate]
	);

	const goToProjects = useCallback(
		(replace = false) => {
			navigate({ kind: 'projects' }, { replace });
		},
		[navigate]
	);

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
	const [overviewLogTab, setOverviewLogTab] = useState<'process' | 'deployment'>('process');
	const [logReconnectKey, setLogReconnectKey] = useState(0);
	const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
	const [serviceContainers, setServiceContainers] = useState<ContainerSummary[]>([]);
	const [detectedRuntime, setDetectedRuntime] = useState<DetectedRuntimeInfo | null>(null);
	const [loadingDetail, setLoadingDetail] = useState(false);
	const [detailError, setDetailError] = useState<string | null>(null);
	const [activeDeployId, setActiveDeployId] = useState<string | null>(null);
	const watchingLiveDeployIdRef = useRef<string | null>(null);
	const latestSeenDeployIdRef = useRef<string | null>(null);

	// Editable Service Settings draft state
	const [editSvcName, setEditSvcName] = useState('');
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
		if (hasLoadedOnceRef.current) {
			setRefreshing(true);
		} else {
			setLoading(true);
		}
		setLoadError(null);
		try {
			const res = await apiFetch<{ projects: PanelProject[]; services?: ProjectService[]; sharedPulseUsernames?: string[] }>('/api/v1/projects');
			setProjects(res.projects);
			setServices(res.services ?? []);
			hasLoadedOnceRef.current = true;
			notifyParentShares(res.sharedPulseUsernames);
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to load projects';
			setLoadError(msg);
			notify('err', msg);
		} finally {
			setLoading(false);
			setRefreshing(false);
		}
	};

	const loadServiceDetail = async (serviceId: string, options?: { pickDefaultTab?: boolean; silent?: boolean }) => {
		if (!options?.silent) {
			setLoadingDetail(true);
			setDetailError(null);
		}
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
			setDetailError(null);

			const latest = res.deployments[0];
			const isDeploying =
				latest && (latest.status === 'queued' || latest.status === 'cloning' || latest.status === 'building' || latest.status === 'deploying');
			const prevLatestId = latestSeenDeployIdRef.current;
			if (latest) {
				latestSeenDeployIdRef.current = latest.id;
			}

			if (options?.pickDefaultTab) {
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
				const msg = err instanceof Error ? err.message : 'Failed to load service detail';
				setDetailError(msg);
				notify('err', msg);
			}
			return null;
		} finally {
			if (!options?.silent) {
				setLoadingDetail(false);
			}
		}
	};

	useEffect(() => {
		if (!enabled) return;
		void loadAll();
	}, [enabled]);

	const refreshCurrentViewRef = useRef<() => Promise<void>>(async () => {});
	refreshCurrentViewRef.current = async () => {
		await loadAll();
		if (selectedServiceId) {
			await trackRefresh(() => loadServiceDetail(selectedServiceId, { silent: true }), 'panel:service-detail');
		}
	};
	useUniversalRefresh(() => refreshCurrentViewRef.current(), enabled);

	useEffect(() => {
		onSelectedChange?.(Boolean(selectedServiceId || filesProjectId));
		if (selectedServiceId) {
			setActiveDeployId(null);
			latestSeenDeployIdRef.current = null;
			void loadServiceDetail(selectedServiceId, { pickDefaultTab: true });
		}
	}, [selectedServiceId, filesProjectId]);

	useEffect(() => {
		if (selectedService && selectedServiceProject) {
			document.title = `${selectedService.name} · ${selectedServiceProject.name} — Xernerx Panel`;
		} else if (filesProject) {
			document.title = `${filesProject.name} Files — Xernerx Panel`;
		}
	}, [selectedService?.name, selectedServiceProject?.name, filesProject?.name]);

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

	const saveServiceSettingsRef = useRef<() => Promise<void>>(async () => {});

	useDirtyTracker({
		id: `service-settings-${selectedService?.id ?? 'none'}`,
		isDirty: detailTab === 'settings' && isServiceSettingsDirty,
		saving: savingSvcSettings,
		label: selectedService ? `${selectedService.name} settings` : 'Service settings',
		onSave: () => saveServiceSettingsRef.current(),
		onReset: resetServiceSettingsDraft,
	});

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
			if (filesProjectId === project.id) goToProjects(true);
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
			const targetProject = createServiceProject;
			setCreateServiceProject(null);
			resetServiceForm();
			await loadAll();
			if (res.deployment) {
				watchingLiveDeployIdRef.current = res.deployment.id;
				setActiveDeployId(res.deployment.id);
				setOverviewLogTab('deployment');
			}
			openService(targetProject, res.service, kind === 'folder' ? 'files' : 'overview');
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
			if (selectedServiceProject && res.service.slug !== selectedService.slug) {
				openService(selectedServiceProject, res.service, detailTab, true);
			}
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
	saveServiceSettingsRef.current = () => handleSaveServiceSettings(false);

	const handleDeployService = async (serviceId: string) => {
		try {
			const res = await apiFetch<{ deployment: DeploymentRecord }>(`/api/v1/services/${serviceId}/deploy`, { method: 'POST' });
			watchingLiveDeployIdRef.current = res.deployment.id;
			setActiveDeployId(res.deployment.id);
			setDetailTab('overview');
			setOverviewLogTab('deployment');
			await loadServiceDetail(serviceId);
			toast({
				type: 'info',
				title: 'Deployment started',
				description: 'Building and verifying new process before switching over.',
			});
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
			goToProjects(true);
			await loadAll();
			notify('ok', `Deleted service "${service.name}"`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Delete failed');
		}
	};

	// -------------------------------------------------------------------------
	// SUB-VIEW: Project Files (opened via folder icon next to project name)
	// -------------------------------------------------------------------------
	if (route.kind === 'project-files') {
		if (loading && !filesProject) {
			return (
				<LoadingState loading className="space-y-4">
					<div className="flex items-center gap-3 border-b border-(--border)/12 pb-3">
						<Button size="icon-sm" variant="secondary" shape="pill" ghost>
							<ArrowLeft className="h-4 w-4" />
						</Button>
						<div className="flex items-center gap-2 text-sm">
							<span className="text-(--text-muted)">{route.projectSlug}</span>
							<ChevronRight className="h-3.5 w-3.5 text-(--text-muted)/60" />
							<span className="font-bold text-(--text)">Files</span>
						</div>
					</div>
					<Card className="min-h-[380px]">
						<div className="space-y-3 py-2 text-xs text-(--text-muted)">
							<div>Loading project workspace…</div>
						</div>
					</Card>
				</LoadingState>
			);
		}
		if (!filesProject) {
			return (
				<ErrorState
					title={loadError ? 'Failed to load project' : 'Project not found'}
					description={loadError || `No project matches "${route.projectSlug}".`}
					blame={loadError ? 'server' : 'client'}
					onRetry={loadError ? () => void loadAll() : undefined}
					action={
						<Button size="sm" shape="pill" onClick={() => goToProjects()}>
							<ArrowLeft className="h-3.5 w-3.5" /> Back to Projects
						</Button>
					}
				/>
			);
		}
		return (
			<div className="space-y-4">
				<div className="flex items-center gap-3 border-b border-(--border)/12 pb-3">
					<Button size="icon-sm" variant="secondary" shape="pill" ghost onClick={() => goToProjects()} title="Back to projects">
						<ArrowLeft className="h-4 w-4" />
					</Button>
					<div className="flex items-center gap-2 text-sm">
						<button type="button" onClick={() => goToProjects()} className="cursor-pointer text-(--text-muted) hover:text-(--text)">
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
	// SUB-VIEW: Service Detail (dedicated URL `/<project>/<service>[/<tab>]`)
	// -------------------------------------------------------------------------
	if (route.kind === 'service' && (!selectedService || !selectedServiceProject)) {
		if (loading) {
			return (
				<LoadingState loading className="flex min-h-0 flex-1 flex-col gap-5">
					<Card size="sm" className="shrink-0 space-y-2.5">
						<div className="flex flex-wrap items-center gap-2">
							<Button size="icon-sm" variant="secondary" shape="pill">
								<ArrowLeft className="h-3.5 w-3.5" />
							</Button>
							<div className="inline-flex h-8 items-center gap-1.5 rounded-full border border-(--border)/12 bg-(--foreground)/45 px-3.5 text-xs">
								<span className="text-(--text-muted)">{route.projectSlug}</span>
								<ChevronRight className="h-3 w-3 text-(--text-muted)/60" />
								<span className="font-bold text-(--text)">{route.serviceSlug}</span>
								<span className="h-3.5 w-px bg-(--border)/15 mx-1" />
								<StatusDot status="running" showLabel />
							</div>
							<Button size="sm" shape="pill">
								<Rocket className="h-3.5 w-3.5" /> Deploy
							</Button>
							<Button size="sm" variant="secondary" shape="pill">
								<Pause className="h-3.5 w-3.5" /> Pause
							</Button>
							<Button size="sm" variant="secondary" shape="pill">
								<RotateCw className="h-3.5 w-3.5" /> Restart
							</Button>
						</div>
						<div className="flex items-center justify-between border-t border-(--border)/10 pt-2 text-xs text-(--text-muted)">
							<span className="font-mono text-[11px]">Latest Deployment · Loading deployment status…</span>
							<span className="font-mono text-[11px]">container · Up</span>
						</div>
					</Card>
					<div className="shrink-0">
						<Tabs
							variant="underline"
							size="sm"
							activeTab={detailTab}
							onChange={() => {}}
							tabs={[
								{ id: 'overview', label: 'Overview', icon: <Terminal className="h-3.5 w-3.5" /> },
								{ id: 'source', label: 'Source', icon: <Code2 className="h-3.5 w-3.5" /> },
								{ id: 'deployments', label: 'Deployments', icon: <Rocket className="h-3.5 w-3.5" /> },
								{ id: 'env', label: 'Environment', icon: <KeyRound className="h-3.5 w-3.5" /> },
								{ id: 'domains', label: 'Domains', icon: <Globe className="h-3.5 w-3.5" /> },
								{ id: 'files', label: 'Files', icon: <FolderOpen className="h-3.5 w-3.5" /> },
								{ id: 'settings', label: 'Settings', icon: <Settings className="h-3.5 w-3.5" /> },
							]}
						/>
					</div>
					<Card className="min-h-[320px] flex-1">
						<div className="space-y-2 font-mono text-xs text-(--text-muted)">
							<div>Connecting to service stream…</div>
						</div>
					</Card>
				</LoadingState>
			);
		}
		return (
			<ErrorState
				title={loadError ? 'Failed to load service' : 'Service not found'}
				description={loadError || `No service matches "/${route.projectSlug}/${route.serviceSlug}".`}
				blame={loadError ? 'server' : 'client'}
				onRetry={loadError ? () => void loadAll() : undefined}
				action={
					<Button size="sm" shape="pill" onClick={() => goToProjects()}>
						<ArrowLeft className="h-3.5 w-3.5" /> Back to Projects
					</Button>
				}
			/>
		);
	}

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
		const currentInstanceDeploymentId = containerActive
			? primaryContainer?.labels?.['xernerx.panel.deployment'] || deployments.find((d) => d.status === 'running')?.id || null
			: null;
		const hasQuickLinks = (selectedService.domains && selectedService.domains.some((d) => d.enabled)) || selectedService.ports.length > 0;

		return (
			<div className={detailTab === 'overview' ? 'flex min-h-0 flex-1 flex-col gap-5' : 'space-y-5 pb-6'}>
				<Card size="sm" className="shrink-0 space-y-2.5">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex flex-wrap items-center gap-2 min-w-0">
							<Button
								size="icon-sm"
								variant="secondary"
								shape="pill"
								onClick={() => goToProjects()}
								title="Back to projects"
							>
								<ArrowLeft className="h-3.5 w-3.5 shrink-0" />
							</Button>

							<div className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full border border-(--border)/12 bg-(--foreground)/45 px-3.5 text-xs shadow-sm backdrop-blur-md">
								<button type="button" onClick={() => goToProjects()} className="cursor-pointer text-(--text-muted) hover:text-(--text) whitespace-nowrap">
									{selectedServiceProject.name}
								</button>
								<ChevronRight className="h-3 w-3 shrink-0 text-(--text-muted)/60" />
								<Heading as="h2" size="xs" display={false} truncate className="text-xs!">
									{selectedService.name}
								</Heading>
								<span className="h-3.5 w-px bg-(--border)/15 mx-1 shrink-0" />
								<StatusDot status={effectiveStatus} showLabel />
							</div>

							<Button size="sm" shape="pill" className="shrink-0" onClick={() => void handleDeployService(selectedService.id)}>
								<Rocket className="h-3.5 w-3.5 shrink-0" /> Deploy
							</Button>
							{primaryContainer && (
								<>
									{containerActive ? (
										<Button
											size="sm"
											variant="secondary"
											shape="pill"
											className="shrink-0"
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
											shape="pill"
											className="shrink-0"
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
										shape="pill"
										className="shrink-0"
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

						{hasQuickLinks && (
							<div className="flex flex-wrap items-center gap-1.5">
								{(selectedService.domains || [])
									.filter((d) => d.enabled)
									.map((d) =>
										d.mode === 'dns' ? (
											<Button
												key={d.id}
												size="xs"
												variant="copy"
												shape="pill"
												copyValue={d.srv ? d.hostname : `${d.hostname}:${d.hostPort || d.containerPort}`}
												toastTitle={`Copied ${d.srv ? d.hostname : `${d.hostname}:${d.hostPort || d.containerPort}`}`}
												className="font-mono"
												title="Direct DNS (click to copy)"
											>
												<Network className="h-3 w-3 text-(--accent)" /> {d.srv ? d.hostname : `${d.hostname}:${d.hostPort || d.containerPort}`}
											</Button>
										) : (
											<a
												key={d.id}
												href={`https://${d.hostname}${d.pathPrefix || ''}`}
												target="_blank"
												rel="noreferrer"
												className="inline-flex h-8 items-center gap-1.5 rounded-full border border-(--accent)/30 bg-(--accent)/10 px-3 font-mono text-[11px] font-medium text-(--accent) transition hover:bg-(--accent)/20"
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
										className="inline-flex h-8 items-center gap-1 rounded-full border border-(--border)/15 bg-(--background)/55 px-3 font-mono text-[11px] text-(--text-muted) transition hover:border-(--accent)/40 hover:text-(--text)"
									>
										:{p.hostPort}→{p.containerPort}
										<ExternalLink className="h-2.5 w-2.5 opacity-60" />
									</a>
								))}
							</div>
						)}
					</div>

					{(latestDeployment || primaryContainer) && (
						<div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-(--border)/10 pt-2 text-xs">
							{latestDeployment ? (
								<div className="flex flex-wrap items-center gap-2.5 min-w-0">
									<span className="text-[10px] font-semibold uppercase tracking-wider text-(--text-muted)">Latest Deployment</span>
									{(latestDeployment.status === 'failed' || latestDeployment.status === 'rolled_back') && (
										<StatusDot status={latestDeployment.status} showLabel />
									)}
									<span className="font-mono text-[11px] text-(--text) truncate max-w-sm">
										{latestDeployment.commitSha ? `${latestDeployment.commitSha} — ` : ''}
										{latestDeployment.commitMessage ||
											latestDeployment.image ||
											(latestDeployment.branch ? `Branch ${latestDeployment.branch}` : `Deployment ${latestDeployment.id.slice(0, 8)}`)}
									</span>
									{(latestDeployment.status === 'rolled_back' || latestDeployment.status === 'failed') && latestDeployment.error && (
										<span
											title={latestDeployment.error}
											className={`font-mono text-[11px] truncate max-w-md ${
												latestDeployment.status === 'rolled_back' ? 'text-[var(--accent-orange)]' : 'text-[var(--accent-red)]'
											}`}
										>
											· {latestDeployment.error}
										</span>
									)}
									<span className="font-mono text-[11px] text-(--text-muted)">
										{latestDeployment.durationMs ? `${(latestDeployment.durationMs / 1000).toFixed(1)}s` : latestDeployment.trigger}
									</span>
									<span className="text-[11px] text-(--text-muted) hidden md:inline">{new Date(latestDeployment.startedAt).toLocaleString()}</span>
								</div>
							) : (
								<div />
							)}

							{primaryContainer && (
								<span className="font-mono text-[11px] text-(--text-muted)">
									{primaryContainer.name} · {primaryContainer.status}
								</span>
							)}
						</div>
					)}
				</Card>

				{/* Underline tabs */}
				<div className="shrink-0">
					<Tabs
						variant="underline"
						size="sm"
						activeTab={detailTab}
						onChange={(id) => setDetailTab(id as typeof detailTab)}
						tabs={[
							{ id: 'overview', label: 'Overview', icon: <Terminal className="h-3.5 w-3.5" /> },
							{ id: 'source', label: 'Source', icon: <Code2 className="h-3.5 w-3.5" /> },
							{ id: 'deployments', label: 'Deployments', icon: <Rocket className="h-3.5 w-3.5" /> },
							{ id: 'env', label: 'Environment', icon: <KeyRound className="h-3.5 w-3.5" /> },
							{ id: 'domains', label: 'Domains', icon: <Globe className="h-3.5 w-3.5" /> },
							{ id: 'files', label: 'Files', icon: <FolderOpen className="h-3.5 w-3.5" /> },
							{ id: 'settings', label: selectedService.configDirtySince ? 'Settings •' : 'Settings', icon: <Settings className="h-3.5 w-3.5" /> },
						]}
					/>
				</div>

				{detailTab === 'overview' && (
					<div className="flex min-h-0 flex-1 flex-col gap-3">
						{(() => {
							const dbTpl = getDatabaseTemplate(selectedService.preset);
							if (!dbTpl) return null;
							const endpoint = `${selectedService.networkAlias}:${dbTpl.internalPort}`;
							return (
								<Card size="sm" className="shrink-0">
									<div className="flex flex-wrap items-center justify-between gap-3 text-xs">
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
											<Button size="xs" variant="copy" shape="pill" copyValue={endpoint} toastTitle={`Copied ${endpoint}`}>
												Copy Host
											</Button>
											<Button size="xs" variant="secondary" shape="pill" onClick={() => setDetailTab('env')}>
												<KeyRound className="h-3 w-3" /> Credentials
											</Button>
										</div>
									</div>
								</Card>
							);
						})()}
						{(() => {
							const logModeSwitcher = (
								<div className="inline-flex items-center rounded-full border border-white/10 bg-white/[0.05] p-0.5 font-sans">
									<button
										type="button"
										disabled={!primaryContainer}
										onClick={() => setOverviewLogTab('process')}
										title={primaryContainer ? `Stream stdout/stderr from ${primaryContainer.name}` : 'Deploy this service first to view process logs'}
										className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
											!primaryContainer
												? 'cursor-not-allowed opacity-40 text-zinc-500'
												: overviewLogTab === 'process'
													? 'cursor-pointer bg-(--accent) text-white shadow-sm'
													: 'cursor-pointer text-zinc-400 hover:text-zinc-100'
										}`}
									>
										<Terminal className="h-3 w-3" />
										Process
									</button>
									<button
										type="button"
										disabled={!activeDeployId && deployments.length === 0}
										onClick={() => {
											watchingLiveDeployIdRef.current = null;
											if (!activeDeployId && deployments[0]) setActiveDeployId(deployments[0].id);
											setOverviewLogTab('deployment');
										}}
										className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
											!activeDeployId && deployments.length === 0
												? 'cursor-not-allowed opacity-40 text-zinc-500'
												: overviewLogTab === 'deployment'
													? 'cursor-pointer bg-(--accent) text-white shadow-sm'
													: 'cursor-pointer text-zinc-400 hover:text-zinc-100'
										}`}
									>
										<Rocket className="h-3 w-3" />
										Deploy
									</button>
								</div>
							);

							if (overviewLogTab === 'process' && primaryContainer) {
								return (
									<LiveLogViewer
										wsPath={`/ws/containers/${primaryContainer.id}/logs?tail=250`}
										title={selectedService.name}
										scope="PROCESS"
										subtitle={primaryContainer.shortId}
										containerState={primaryContainer.state}
										reconnectKey={logReconnectKey}
										headerSlot={logModeSwitcher}
										emptyText={
											primaryContainer.state === 'running'
												? 'Listening for stdout / stderr from container...'
												: 'Container has not emitted any output yet.'
										}
										onStreamDone={() => void loadServiceDetail(selectedService.id, { silent: true })}
										onStreamError={() => void loadServiceDetail(selectedService.id, { silent: true })}
									/>
								);
							}

							if (activeDeployId || latestDeployment) {
								return (
									<LiveLogViewer
										wsPath={`/ws/deployments/${activeDeployId || latestDeployment!.id}/logs`}
										title={selectedService.name}
										scope="DEPLOY"
										subtitle={`deploy/${(activeDeployId || latestDeployment!.id).slice(0, 8)}`}
										headerSlot={logModeSwitcher}
										emptyText="Waiting for deployment output..."
										onStreamDone={async (payload) => {
											const currentId = activeDeployId || latestDeployment?.id || null;
											const wasWatchingLive = watchingLiveDeployIdRef.current !== null && watchingLiveDeployIdRef.current === currentId;
											if (wasWatchingLive) {
												watchingLiveDeployIdRef.current = null;
											}
											const refreshed = await loadServiceDetail(selectedService.id);
											if (wasWatchingLive && payload?.deployment) {
												const dep = payload.deployment;
												if (dep.status === 'running') {
													toast({
														type: 'success',
														title: `${selectedService.name} deployed`,
														description: 'New process verified healthy — previous process replaced.',
													});
													if (refreshed && refreshed.containers.length > 0) {
														setOverviewLogTab('process');
														setLogReconnectKey((k) => k + 1);
													}
												} else if (dep.status === 'rolled_back') {
													toast({
														type: 'warning',
														title: `${selectedService.name}: Deploy rolled back`,
														description: dep.error
															? `${dep.error} — previous process kept running.`
															: 'New process failed startup check — previous process kept running.',
														stack: dep.errorStack || undefined,
														duration: 10000,
														action: {
															label: 'Deployments',
															onClick: () => setDetailTab('deployments'),
														},
													});
												} else if (dep.status === 'failed') {
													toast({
														type: 'error',
														title: `${selectedService.name}: Deployment failed`,
														description: dep.error || payload.error || 'Deployment failed with an error.',
														stack: dep.errorStack || undefined,
														duration: 10000,
													});
												}
											}
										}}
									/>
								);
							}

							return (
								<EmptyState
									title="No deployments yet"
									description="Deploy this service to stream live build & process logs right here."
									action={
										<Button size="sm" shape="pill" onClick={() => void handleDeployService(selectedService.id)}>
											<Rocket className="h-3.5 w-3.5" /> Deploy Now
										</Button>
									}
								/>
							);
						})()}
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
					<LoadingState
						loading={loadingDetail && deployments.length === 0}
						error={
							detailError ? (
								<ErrorState
									layout="compact"
									title="Failed to load deployments"
									description={detailError}
									blame="server"
									onRetry={() => void loadServiceDetail(selectedService.id)}
								/>
							) : null
						}
						isEmpty={deployments.length === 0}
						empty={
							<EmptyState
								icon={<Rocket className="h-6 w-6" />}
								title="No deployments yet"
								description="Click Deploy above to build and start your first deployment."
								action={
									<Button size="sm" shape="pill" onClick={() => void handleDeployService(selectedService.id)}>
										<Rocket className="h-3.5 w-3.5" /> Deploy Now
									</Button>
								}
							/>
						}
					>
						<Table size="sm" stickyHeader hoverable ariaLabel="Deployment history">
							<TableHead>
								<TableRow>
									<TableHeader>Status</TableHeader>
									<TableHeader>Deployment</TableHeader>
									<TableHeader>Trigger</TableHeader>
									<TableHeader>Duration</TableHeader>
									<TableHeader>Started</TableHeader>
									<TableHeader align="right">Logs</TableHeader>
								</TableRow>
							</TableHead>
							<TableBody>
								{(loadingDetail && deployments.length === 0
									? ([
											{ id: '__d1', status: 'running', trigger: 'manual', durationMs: 2400, startedAt: new Date().toISOString() },
											{ id: '__d2', status: 'running', trigger: 'manual', durationMs: 1800, startedAt: new Date().toISOString() },
											{ id: '__d3', status: 'running', trigger: 'manual', durationMs: 2100, startedAt: new Date().toISOString() },
										] as DeploymentRecord[])
									: deployments
								).map((d, idx) => (
									<TableRow
										key={d.id}
										interactive
										onClick={() => {
											watchingLiveDeployIdRef.current = null;
											setActiveDeployId(d.id);
											setOverviewLogTab('deployment');
											setDetailTab('overview');
										}}
									>
										<TableCell className="whitespace-nowrap">
											<StatusDot status={d.status === 'running' && d.id !== currentInstanceDeploymentId ? 'succeeded' : d.status} showLabel />
										</TableCell>
										<TableRowHeader>
											<div className="space-y-0.5 min-w-0">
												<div className="flex items-center gap-2">
													<span className="font-mono font-semibold text-(--text)">
														{d.commitSha ? `${d.commitSha} — ` : ''}
														{d.commitMessage || d.image || (d.branch ? `Branch ${d.branch}` : `Deployment ${d.id.slice(0, 8)}`)}
													</span>
													{d.id === currentInstanceDeploymentId && (
														<Badge variant="green" size="sm" dot>
															Current
														</Badge>
													)}
													{idx === 0 && d.id !== currentInstanceDeploymentId && (
														<Badge variant="accent" size="sm">
															Latest
														</Badge>
													)}
												</div>
												{d.error && (
													<div
														title={d.error}
														className={`truncate max-w-xl font-mono text-[11px] font-normal ${
															d.status === 'rolled_back' ? 'text-[var(--accent-orange)]' : 'text-[var(--accent-red)]'
														}`}
													>
														{d.error}
													</div>
												)}
											</div>
										</TableRowHeader>
										<TableCell className="font-mono text-(--text-muted) whitespace-nowrap">{d.trigger}</TableCell>
										<TableCell numeric className="text-(--text-muted) whitespace-nowrap">
											{d.durationMs ? `${(d.durationMs / 1000).toFixed(1)}s` : '—'}
										</TableCell>
										<TableCell className="text-(--text-muted) whitespace-nowrap">{new Date(d.startedAt).toLocaleString()}</TableCell>
										<TableCell align="right" className="whitespace-nowrap">
											<Badge variant="secondary" size="sm">
												Inspect <ChevronRight className="h-3 w-3 inline" />
											</Badge>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</LoadingState>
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

				{detailTab === 'settings' && (
					<div className="space-y-5">
						<PreventLossConfirmation active={isServiceSettingsDirty} />
						{selectedService.configDirtySince && (
							<Alert
								variant="warning"
								size="sm"
								description="Configuration changed since last deploy — redeploy to recreate the container with the updated settings."
								action={
									<Button size="sm" shape="pill" onClick={() => void handleDeployService(selectedService.id)}>
										<Rocket className="h-3.5 w-3.5" /> Redeploy Now
									</Button>
								}
							/>
						)}

						<form
							onSubmit={(e) => {
								e.preventDefault();
								void handleSaveServiceSettings(false);
							}}
							className="space-y-5"
						>
							{/* Card 1: General */}
							<Card
								title="General"
								description="Service identity and container restart policy."
								icon={<Settings className="h-4 w-4 text-(--accent)" />}
								headerActions={
									<div className="flex items-center gap-2">
										<Badge variant="muted">{serviceSubtitle(selectedService)}</Badge>
										<Button type="button" size="xs" variant="link" onClick={() => setDetailTab('source')}>
											Source &amp; Build
										</Button>
									</div>
								}
							>
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
									<Input label="Service Name" required value={editSvcName} onChange={(e) => setEditSvcName(e.target.value)} />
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
							</Card>

							{/* Card 2: Networking & Storage */}
							<Card
								title="Networking & Storage"
								description={
									<>
										Shared Docker network <code className="text-(--accent)">{selectedServiceProject.networkName}</code> — other services in{' '}
										<strong>{selectedServiceProject.name}</strong> reach this service at <code className="text-(--text)">{selectedService.networkAlias}</code>.
									</>
								}
								icon={<Network className="h-4 w-4 text-(--accent)" />}
							>
								<div className="space-y-5">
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
							</Card>

							{/* Save Actions */}
							<div className="flex flex-wrap items-center justify-end gap-2">
								<Button type="submit" size="sm" variant="secondary" shape="pill" loading={savingSvcSettings}>
									<Save className="h-3.5 w-3.5" /> Save Changes
								</Button>
								<Button type="button" size="sm" shape="pill" loading={savingSvcSettings} onClick={() => void handleSaveServiceSettings(true)}>
									<Rocket className="h-3.5 w-3.5" /> Save &amp; Redeploy
								</Button>
							</div>
						</form>

						{selectedService.kind === 'git' && (
							<Card
								title="Git Push Webhook"
								description="Trigger automatic deployments whenever you push to this repository."
								icon={<GitBranch className="h-4 w-4 text-(--accent)" />}
							>
								<div className="space-y-3 text-xs">
									<div>
										<div className="text-(--text-muted) mb-1 font-semibold">Webhook URL</div>
										<div className="flex items-center gap-2">
											<code className="flex-1 rounded-2xl bg-(--background)/50 border border-(--border)/12 px-3.5 py-2 font-mono text-(--text) truncate">
												{webhookUrl}
											</code>
											<Button size="sm" variant="copy" shape="pill" copyValue={webhookUrl} toastTitle="Copied webhook URL">
												Copy
											</Button>
										</div>
									</div>
									<div>
										<div className="text-(--text-muted) mb-1 font-semibold">Webhook Secret (HMAC-SHA256)</div>
										<div className="flex items-center gap-2">
											<code className="flex-1 rounded-2xl bg-(--background)/50 border border-(--border)/12 px-3.5 py-2 font-mono text-(--text) truncate">
												{selectedService.webhookSecret}
											</code>
											<Button size="sm" variant="copy" shape="pill" copyValue={selectedService.webhookSecret || ''} toastTitle="Copied webhook secret">
												Copy
											</Button>
										</div>
									</div>
								</div>
							</Card>
						)}

						{/* Danger Zone */}
						<Card variant="danger">
							<div className="flex flex-wrap items-center justify-between gap-4">
								<div>
									<div className="text-sm font-bold text-(--text)">Delete Service</div>
									<p className="text-xs text-(--text-muted) mt-0.5">Stops and removes this service container, env vars, domains, and local files.</p>
								</div>
								<Button size="sm" variant="danger" shape="pill" onClick={() => void handleDeleteService(selectedService)}>
									<Trash2 className="h-3.5 w-3.5" /> Delete Service
								</Button>
							</div>
						</Card>
					</div>
				)}
			</div>
		);
	}

	// -------------------------------------------------------------------------
	// MAIN EASYPANEL-INSPIRED VIEW: Projects -> Inline Services Grid
	// -------------------------------------------------------------------------
	return (
		<div className="space-y-6">
			{/* Top actions: New Project + Server Settings gear */}
			<div className="flex items-center justify-end gap-1.5">
				<Button size="sm" onClick={() => setShowCreateProject(true)}>
					<Plus className="h-3.5 w-3.5" /> New Project
				</Button>
				{canOpenServerSettings && onOpenServerSettings && (
					<Button size="icon-sm" variant="secondary" ghost title="Server Settings" onClick={onOpenServerSettings}>
						<Settings className="h-4 w-4" />
					</Button>
				)}
			</div>

			<LoadingState
				loading={loading}
				refreshing={refreshing}
				refreshLabel="Syncing projects"
				error={
					loadError ? (
						<ErrorState
							title="Failed to load projects"
							description={loadError}
							blame="server"
							onRetry={() => void loadAll()}
						/>
					) : null
				}
				isEmpty={projects.length === 0}
				empty={
					<EmptyState
						icon={<FolderKanban className="h-7 w-7" />}
						title="No projects yet"
						description="Create a project to organize your apps & databases on a shared Docker network."
						action={
							<Button size="sm" onClick={() => setShowCreateProject(true)}>
								<Plus className="h-3.5 w-3.5" /> New Project
							</Button>
						}
					/>
				}
			>
				<div className="space-y-8">
					{(loading && projects.length === 0
						? ([
								{ id: '__proj1', name: 'Workspace', slug: 'workspace', networkName: 'xernerx-proj-workspace' },
								{ id: '__proj2', name: 'Services', slug: 'services', networkName: 'xernerx-proj-services' },
							] as PanelProject[])
						: projects
					).map((project) => {
						const projectServices =
							loading && projects.length === 0
								? ([
										{ id: `${project.id}-s1`, projectId: project.id, name: 'web-app', slug: 'web-app', kind: 'git', lastDeploymentStatus: 'running' },
										{ id: `${project.id}-s2`, projectId: project.id, name: 'worker', slug: 'worker', kind: 'folder', lastDeploymentStatus: 'running' },
									] as ProjectService[])
								: services.filter((s) => s.projectId === project.id);
						return (
							<section key={project.id} className="space-y-3.5">
								{/* Easypanel-style Project Header */}
								<div className="flex items-center justify-between gap-3 border-b border-(--border)/12 pb-2.5">
									<div className="flex items-center gap-2 min-w-0">
										<Heading as="h2" size="sm" truncate>
											{project.name}
										</Heading>
										<div className="flex items-center gap-0.5">
											<Button size="icon-xs" variant="secondary" ghost title="Project Files" onClick={() => openProjectFiles(project)}>
												<Folder className="h-4 w-4" strokeWidth={1.75} />
											</Button>
											<Button
												size="icon-xs"
												variant="secondary"
												ghost
												title="Project Settings & Visibility"
												onClick={() => void openProjectSettings(project)}
											>
												<Settings className="h-4 w-4" strokeWidth={1.75} />
											</Button>
											<Button size="icon-xs" variant="secondary" ghost title="Add Service" onClick={() => openAddService(project, 'choose')}>
												<Plus className="h-4 w-4" strokeWidth={1.9} />
											</Button>
										</div>
									</div>
									<span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-(--text-muted)/75">
										<Network className="h-3 w-3 text-(--accent)/75" /> {project.networkName}
									</span>
								</div>

								{/* Compact Easypanel-style Service Tiles */}
								{projectServices.length === 0 ? (
									<Button size="sm" variant="outline" borderVariant="dashed" onClick={() => openAddService(project, 'choose')}>
										<Plus className="h-3.5 w-3.5 text-(--accent)" /> Add service
									</Button>
								) : (
									<div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
										{projectServices.map((svc) => {
											const primaryDomain = (svc.domains || []).find((d) => d.enabled);
											const serviceHref = formatPanelRoute({ kind: 'service', projectSlug: project.slug, serviceSlug: svc.slug, tab: 'overview' });
											return (
												<a
													key={svc.id}
													href={serviceHref}
													onClick={(e) => {
														if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
															e.preventDefault();
															openService(project, svc);
														}
													}}
													className="block w-full cursor-pointer text-left no-underline"
												>
													<Card interactive size="sm" className="h-full">
														<div className="flex items-center justify-between gap-3">
															<div className="min-w-0">
																<div className="truncate text-sm font-bold text-(--text)">{svc.name}</div>
																<div className="mt-0.5 flex items-center gap-1.5 text-xs text-(--text-muted) truncate">
																	<span>{serviceSubtitle(svc)}</span>
																	{primaryDomain && <span className="truncate font-mono text-[11px] text-(--accent)">· {primaryDomain.hostname}</span>}
																</div>
															</div>
															<StatusDot status={svc.lastDeploymentStatus} />
														</div>
													</Card>
												</a>
											);
										})}
									</div>
								)}
							</section>
						);
					})}
				</div>
			</LoadingState>

			{/* Create Project Modal */}
			<Modal
				open={showCreateProject}
				onClose={() => setShowCreateProject(false)}
				title="New Project"
				subtitle="Creates a shared Docker bridge network so all services in this project can talk over internal DNS."
				size="lg"
			>
				<form onSubmit={handleCreateProject} className="space-y-4">
					<Card variant="recessed" size="sm" className="space-y-4">
						<Input
							id="new-proj-name"
							label="Project Name"
							required
							autoFocus
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							value={projectName}
							onChange={(e) => setProjectName(e.target.value)}
							placeholder="e.g. metamorphosis"
						/>
						<Input
							id="new-proj-desc"
							label="Description (optional)"
							value={projectDesc}
							onChange={(e) => setProjectDesc(e.target.value)}
							placeholder="Short description of what runs in this project"
						/>
						{projectName.trim() && (
							<Alert variant="primary" size="sm" icon={<Network className="h-3.5 w-3.5" />}>
								<span className="font-mono text-xs">
									Shared network: <strong className="text-(--accent)">{projectNetworkName(slugifyProjectName(projectName))}</strong>
								</span>
							</Alert>
						)}
					</Card>
					<div className="flex justify-end gap-2 pt-1">
						<Button type="button" size="sm" ghost shape="pill" onClick={() => setShowCreateProject(false)}>
							Cancel
						</Button>
						<Button type="submit" size="sm" shape="pill" loading={creatingProject}>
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
						<Card variant="recessed" size="sm">
							<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
								<Input id="edit-proj-name" label="Project Name" required value={editProjName} onChange={(e) => setEditProjName(e.target.value)} placeholder="Project name" />
								<Input id="edit-proj-desc" label="Description" value={editProjDesc} onChange={(e) => setEditProjDesc(e.target.value)} placeholder="Optional description" />
							</div>
						</Card>

						<Card variant="recessed" size="sm" title="Project Visibility" description="Choose who can see this project (Yes / No).">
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
											size="sm"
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
											className="flex-1"
										/>
										<Button
											type="button"
											size="sm"
											variant="secondary"
											shape="pill"
											className="shrink-0"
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
													<Button
														type="button"
														size="xs"
														variant="danger"
														ghost
														onClick={() => setEditAllowedPulseUsers((prev) => prev.filter((x) => x !== uname))}
													>
														Remove
													</Button>
												</div>
											))}
										</div>
									)}
								</div>
							</div>
						</Card>

						<div className="flex items-center justify-between border-t border-(--border)/12 pt-4">
							<Button type="button" size="sm" variant="danger" shape="pill" onClick={() => void handleDeleteProject(settingsProject)}>
								<Trash2 className="h-3.5 w-3.5" /> Delete Project
							</Button>
							<div className="flex gap-2">
								<Button type="button" size="sm" ghost shape="pill" onClick={() => setSettingsProject(null)}>
									Cancel
								</Button>
								<Button type="submit" size="sm" shape="pill" loading={savingProjSettings}>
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
							<div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
								{/* App tile */}
								<button
									type="button"
									onClick={() => {
										setSvcPreset('custom');
										setServiceKindTab('github');
									}}
									className="block w-full cursor-pointer text-left"
								>
									<Card interactive size="sm" className="h-full flex flex-col justify-between gap-3">
										<div className="flex h-10 w-10 items-center justify-center rounded-xl border border-(--accent)/25 bg-(--accent)/12 text-(--accent)">
											<Rocket className="h-5 w-5" />
										</div>
										<div>
											<div className="font-bold text-sm text-(--text)">App</div>
											<div className="text-[11px] text-(--text-muted) mt-0.5">GitHub, Upload, Image, Git</div>
										</div>
									</Card>
								</button>

								{/* Database tiles */}
								{SERVICE_TEMPLATES.map((tpl) => (
									<button key={tpl.preset} type="button" onClick={() => applyTemplate(tpl)} className="block w-full cursor-pointer text-left">
										<Card interactive size="sm" className="h-full flex flex-col justify-between gap-3">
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
										</Card>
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
									className="block w-full cursor-pointer text-left"
								>
									<Card interactive size="sm" className="h-full flex flex-col justify-between gap-3">
										<div className="flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-500/25 bg-indigo-500/10 text-indigo-400">
											<FileCode2 className="h-5 w-5" />
										</div>
										<div>
											<div className="font-bold text-sm text-(--text)">Compose</div>
											<div className="text-[11px] text-(--text-muted) mt-0.5">Multi-container YAML</div>
										</div>
									</Card>
								</button>
							</div>
						) : serviceKindTab === 'database' ? (
							(() => {
								const activeTpl = getDatabaseTemplate(svcPreset) ?? SERVICE_TEMPLATES[0]!;
								const dbHost = slugifyProjectName(svcName.trim() || activeTpl.defaultName);
								const connUrl = activeTpl.buildConnectionUrl(dbHost, svcInitialEnv);
								return (
									<form onSubmit={handleCreateService} className="space-y-4">
										<div className="flex items-center justify-between gap-2">
											<Button type="button" size="xs" variant="secondary" ghost onClick={() => setServiceKindTab('choose')}>
												<ArrowLeft className="h-3.5 w-3.5" /> All Service Types
											</Button>
											<span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${activeTpl.accentClass}`}>
												<Database className="h-3 w-3" /> {activeTpl.label} · :{activeTpl.internalPort}
											</span>
										</div>

										<Card variant="recessed" size="sm">
											<div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
												<Input
													id="new-db-name"
													label="Service Name"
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
												<div className="space-y-1.5">
													<label className="text-xs font-semibold text-(--text-muted)">Version / Image</label>
													<Selector value={svcImage} onChange={setSvcImage} options={activeTpl.imageOptions} toggleClassName="font-mono" />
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
										</Card>

										{/* Credentials card */}
										{svcInitialEnv.length > 0 && (
											<Card
												variant="recessed"
												size="sm"
												title="Credentials & Initial Config"
												description="Stored encrypted in this service's Environment tab."
												headerActions={
													<div className="flex items-center gap-1.5">
														<Button type="button" size="xs" variant="secondary" shape="pill" onClick={() => setShowDbPasswords((v) => !v)}>
															{showDbPasswords ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
															{showDbPasswords ? 'Hide' : 'Show'}
														</Button>
														<Button
															type="button"
															size="xs"
															variant="secondary"
															shape="pill"
															onClick={() => {
																const pw = generateStrongPassword(20);
																setSvcInitialEnv((prev) => prev.map((it) => (it.secret ? { ...it, value: pw } : it)));
															}}
														>
															<RefreshCw className="h-3 w-3" /> Regenerate Password
														</Button>
													</div>
												}
											>
												<div className="space-y-3">
													<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
														{svcInitialEnv.map((env, idx) => (
															<Input
																key={env.key}
																id={`db-env-${idx}`}
																label={<span className="font-mono text-[11px]">{env.key}</span>}
																size="sm"
																type={env.secret && !showDbPasswords ? 'password' : 'text'}
																autoComplete="off"
																autoCorrect="off"
																autoCapitalize="none"
																spellCheck={false}
																value={env.value}
																onChange={(e) => setSvcInitialEnv((prev) => prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it)))}
																className="font-mono text-xs"
															/>
														))}
													</div>

													<Alert
														variant="primary"
														size="sm"
														action={
															<Button type="button" size="xs" variant="copy" shape="pill" copyValue={connUrl} toastTitle="Copied internal connection URL">
																Copy
															</Button>
														}
													>
														<span className="font-mono text-xs break-all">
															<span className="text-(--text-muted) mr-2">Internal URL:</span>
															{showDbPasswords ? connUrl : connUrl.replace(/:([^:@]+)@/, ':••••••••@')}
														</span>
													</Alert>
												</div>
											</Card>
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
												<Badge variant="muted" size="sm" icon={<Network className="h-3 w-3 text-(--accent)" />}>
													<span className="font-mono">
														DNS: {dbHost}:{activeTpl.internalPort}
													</span>
												</Badge>
											</div>
											<div className="flex items-center gap-2">
												<Button
													type="button"
													size="sm"
													ghost
													shape="pill"
													onClick={() => {
														setCreateServiceProject(null);
														resetServiceForm();
													}}
												>
													Cancel
												</Button>
												<Button type="submit" size="sm" shape="pill" loading={creatingService}>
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
									<Button type="button" size="xs" variant="secondary" ghost onClick={() => setServiceKindTab('choose')}>
										<ArrowLeft className="h-3.5 w-3.5" /> All Service Types
									</Button>
								</div>

								{/* Segmented source selector (Easypanel-aligned) */}
								<Tabs
									variant="primary"
									size="sm"
									fullWidth
									ariaLabel="Service source type"
									activeTab={serviceKindTab}
									onChange={(id) => {
										setServiceKindTab(id as typeof serviceKindTab);
										if (id === 'folder') setSvcDeployNow(false);
									}}
									tabs={[
										{ id: 'github', label: 'GitHub', icon: <GitBranch className="h-3.5 w-3.5" /> },
										{ id: 'folder', label: 'Upload', icon: <Upload className="h-3.5 w-3.5" /> },
										{ id: 'image', label: 'Docker Image', icon: <Box className="h-3.5 w-3.5" /> },
										{ id: 'git', label: 'Git', icon: <Link2 className="h-3.5 w-3.5" /> },
										{ id: 'inline', label: 'Dockerfile', icon: <FileCode2 className="h-3.5 w-3.5" /> },
									]}
								/>

								<form onSubmit={handleCreateService} className="space-y-4">
									{/* Identity & Source card */}
									<Card variant="recessed" size="sm" className="space-y-4">
										<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
											<Input
												id="new-svc-name"
												label="Service Name"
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
																		<Badge variant="muted" size="sm" icon={<Lock className="h-2.5 w-2.5" />}>
																			Private
																		</Badge>
																	) : undefined,
																}))}
																placeholder={modalLoadingRepos ? 'Loading GitHub repositories...' : 'Select a GitHub repository...'}
																toggleClassName="font-mono"
															/>
														) : (
															<Input
																id="new-svc-repo"
																required
																loading={modalLoadingRepos}
																autoCorrect="off"
																autoCapitalize="none"
																spellCheck={false}
																value={parseGitHubSlug(svcRepoUrl) || svcRepoUrl}
																onChange={(e) => setSvcRepoUrl(e.target.value)}
																placeholder="owner/repository (e.g. Xernerx/suite)"
																className="font-mono"
															/>
														)}
													</div>

													{parseGitHubSlug(svcRepoUrl) && (
														<div className="sm:col-span-2">
															<Alert
																variant="primary"
																size="sm"
																icon={<Info className="h-3.5 w-3.5" />}
																action={
																	hasDefaultGitToken ? (
																		<Badge variant="green" size="sm">
																			Panel PAT active
																		</Badge>
																	) : (
																		<span className="text-[11px] text-(--text-muted)">Public repo (or set Panel PAT for private)</span>
																	)
																}
															>
																<span className="font-mono text-xs">
																	<span className="text-(--text-muted)">github.com / </span>
																	<strong>{parseGitHubSlug(svcRepoUrl)}</strong>
																</span>
															</Alert>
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
															<Input
																id="new-svc-branch"
																required
																loading={modalLoadingBranches}
																autoCorrect="off"
																autoCapitalize="none"
																spellCheck={false}
																value={svcBranch}
																onChange={(e) => setSvcBranch(e.target.value)}
																placeholder="main"
																className="font-mono"
															/>
														)}
														<p className="text-[11px] text-(--text-muted)">This has to be a valid branch in your repo</p>
													</div>

													<div className="space-y-1.5">
														<Input
															id="new-svc-rootdir"
															label="Build Path"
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

													<Input
														id="new-svc-git-branch"
														label="Branch"
														required
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcBranch}
														onChange={(e) => setSvcBranch(e.target.value)}
														placeholder="main"
														className="font-mono"
													/>

													<Input
														id="new-svc-git-path"
														label="Build Path"
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcRootDir}
														onChange={(e) => setSvcRootDir(e.target.value)}
														placeholder="/"
														className="font-mono"
													/>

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
														<Tabs
															variant="primary"
															size="sm"
															shape="pill"
															activeTab={inlineFormat}
															onChange={(id) => setInlineFormat(id as 'dockerfile' | 'compose')}
															tabs={[
																{ id: 'dockerfile', label: 'Dockerfile' },
																{ id: 'compose', label: 'docker-compose.yml' },
															]}
														/>
													</div>
													<Input
														id="new-svc-inline-code"
														variant="textarea"
														required
														rows={8}
														spellCheck={false}
														value={inlineFormat === 'dockerfile' ? svcInlineDockerfile : svcInlineCompose}
														onChange={(e) =>
															inlineFormat === 'dockerfile' ? setSvcInlineDockerfile(e.target.value) : setSvcInlineCompose(e.target.value)
														}
														className="font-mono text-xs leading-relaxed"
													/>
												</div>
											) : serviceKindTab === 'folder' ? (
												<>
													<Input
														id="new-svc-folder-root"
														label="Root Directory"
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcRootDir}
														onChange={(e) => setSvcRootDir(e.target.value)}
														placeholder="."
														className="font-mono"
													/>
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
													<div className="sm:col-span-2">
														<Alert variant="primary" size="sm" icon={<FolderPlus className="h-4 w-4" />}>
															Creates an empty <strong className="text-(--text)">Workspace</strong> folder so you can upload files or a <code>.zip</code> /{' '}
															<code>.tar.gz</code> archive in the <strong className="text-(--text)">Files</strong> tab. Node.js, Bun, Python, or a{' '}
															<code>Dockerfile</code> are detected automatically on deploy.
														</Alert>
													</div>
												</>
											) : (
												<>
													<Input
														id="new-svc-image"
														label="Docker Image"
														required
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcImage}
														onChange={(e) => setSvcImage(e.target.value)}
														placeholder="e.g. justarchi/archisteamfarm:latest"
														className="font-mono"
													/>
													<Input
														id="new-svc-cmd"
														label="Command Override (optional)"
														autoCorrect="off"
														autoCapitalize="none"
														spellCheck={false}
														value={svcCommand}
														onChange={(e) => setSvcCommand(e.target.value)}
														placeholder="e.g. --port 8080"
														className="font-mono"
													/>
												</>
											)}
										</div>
									</Card>

									{!(serviceKindTab === 'inline' && inlineFormat === 'compose') && (
										<div className="space-y-3">
											<PortMappingEditor value={svcPorts} onChange={setSvcPorts} />
											<VolumeMountEditor value={svcVolumes} onChange={setSvcVolumes} />
										</div>
									)}

									{svcInitialEnv.length > 0 && (
										<Card variant="recessed" size="sm" title="Template Environment Variables" headerActions={<Badge variant="muted">{svcInitialEnv.length} vars</Badge>}>
											<div className="grid grid-cols-1 gap-2">
												{svcInitialEnv.map((env, idx) => (
													<div key={env.key} className="grid grid-cols-1 sm:grid-cols-[180px_1fr] items-center gap-2">
														<label htmlFor={`tpl-env-${idx}`} className="text-[11px] font-mono font-semibold text-(--text-muted) truncate">
															{env.key}
														</label>
														<Input
															id={`tpl-env-${idx}`}
															size="sm"
															value={env.value}
															onChange={(e) => setSvcInitialEnv((prev) => prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it)))}
															className="font-mono text-xs"
														/>
													</div>
												))}
											</div>
										</Card>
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
												<Badge variant="muted" size="sm" icon={<Network className="h-3 w-3 text-(--accent)" />}>
													<span className="font-mono">DNS: {slugifyProjectName(svcName)}</span>
												</Badge>
											)}
										</div>
										<div className="flex items-center gap-2">
											<Button
												type="button"
												size="sm"
												ghost
												shape="pill"
												onClick={() => {
													setCreateServiceProject(null);
													resetServiceForm();
												}}
											>
												Cancel
											</Button>
											<Button type="submit" size="sm" shape="pill" loading={creatingService}>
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
