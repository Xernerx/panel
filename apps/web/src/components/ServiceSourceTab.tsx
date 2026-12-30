/** @format */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	Box,
	Code2,
	Cpu,
	ExternalLink,
	FileCode2,
	FolderOpen,
	GitBranch,
	Hammer,
	Info,
	Link2,
	Lock,
	Pencil,
	RefreshCw,
	Rocket,
	Save,
	Sparkles,
	Upload,
} from 'lucide-react';
import type { DetectedRuntimeInfo, PackageManager, ProjectService, RuntimeEngine, ServiceKind } from '@xernerx/panel-shared';
import { useDirtyTracker } from '@xernerx/react-providers';
import { Badge, Button, Card, Input, RadioGroup, Selector, Toggle } from '@xernerx/react-ui';
import { Alert, PreventLossConfirmation, Tabs } from '@xernerx/react-components';
import { apiFetch } from '../lib/api';

export interface GitHubRepoSummary {
	fullName: string;
	owner: string;
	name: string;
	private: boolean;
	defaultBranch: string;
	cloneUrl: string;
	htmlUrl: string;
	updatedAt: string;
}

export interface GitHubBranchSummary {
	name: string;
	protected: boolean;
}

export function parseGitHubSlug(repoUrl?: string): string | null {
	if (!repoUrl) return null;
	const trimmed = repoUrl.trim();
	const urlMatch = trimmed.match(/^https?:\/\/(?:www\.)?github\.com\/([^/\s]+\/[^/\s#?]+?)(?:\.git)?\/?$/i);
	if (urlMatch?.[1]) return urlMatch[1];
	const sshMatch = trimmed.match(/^git@github\.com:([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
	if (sshMatch?.[1]) return sshMatch[1];
	if (/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(trimmed)) return trimmed;
	return null;
}

export function toGitHubCloneUrl(slugOrUrl: string): string {
	const trimmed = slugOrUrl.trim();
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	const clean = trimmed.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
	return `https://github.com/${clean}.git`;
}

function normalizeDisplayPath(rootDir?: string): string {
	if (!rootDir || rootDir === '.') return '/';
	return rootDir.startsWith('/') ? rootDir : `/${rootDir}`;
}

function normalizeStoredRootDir(displayPath: string): string {
	const cleaned = displayPath.trim().replace(/^\/+/, '').replace(/\/+$/, '');
	return cleaned || '.';
}

type SourceModeTab = 'upload' | 'github' | 'image' | 'git' | 'dockerfile';

const DEFAULT_INLINE_DOCKERFILE = `FROM node:22-alpine\nWORKDIR /app\nCOPY . .\nCMD ["node", "index.js"]\n`;
const DEFAULT_INLINE_COMPOSE = `services:\n  app:\n    image: nginx:alpine\n    restart: unless-stopped\n`;

function deriveInitialSourceMode(service: ProjectService): SourceModeTab {
	if (service.kind === 'folder') return 'upload';
	if (service.kind === 'image') return 'image';
	if (service.kind === 'dockerfile' || service.kind === 'compose') return 'dockerfile';
	return parseGitHubSlug(service.repoUrl) ? 'github' : 'git';
}

export function ServiceSourceTab({
	service,
	detectedRuntime,
	hasDefaultGitToken,
	canOpenServerSettings,
	onOpenServerSettings,
	onOpenFilesTab,
	onSaved,
	onDeploy,
	notify,
}: {
	service: ProjectService;
	detectedRuntime: DetectedRuntimeInfo | null;
	hasDefaultGitToken: boolean;
	canOpenServerSettings?: boolean;
	onOpenServerSettings?: () => void;
	onOpenFilesTab: () => void;
	onSaved: (updated: ProjectService) => Promise<void> | void;
	onDeploy: (serviceId: string) => Promise<void> | void;
	notify: (type: 'ok' | 'err', text: string) => void;
}) {
	const [sourceMode, setSourceMode] = useState<SourceModeTab>(() => deriveInitialSourceMode(service));
	const [inlineFormat, setInlineFormat] = useState<'dockerfile' | 'compose'>(() => (service.kind === 'compose' ? 'compose' : 'dockerfile'));

	// GitHub & Git fields
	const [githubRepo, setGithubRepo] = useState<string>(() => parseGitHubSlug(service.repoUrl) || '');
	const [repoUrl, setRepoUrl] = useState<string>(() => service.repoUrl || '');
	const [branch, setBranch] = useState<string>(() => service.branch || 'main');
	const [buildPath, setBuildPath] = useState<string>(() => normalizeDisplayPath(service.rootDir));
	const [commitStatus, setCommitStatus] = useState<boolean>(() => Boolean(service.githubCommitStatus));

	// Image & Inline fields
	const [image, setImage] = useState<string>(() => service.image || '');
	const [command, setCommand] = useState<string>(() => (service.command || []).join(' '));
	const [inlineDockerfile, setInlineDockerfile] = useState<string>(() => service.inlineDockerfile || DEFAULT_INLINE_DOCKERFILE);
	const [inlineCompose, setInlineCompose] = useState<string>(() => service.inlineCompose || DEFAULT_INLINE_COMPOSE);

	// Build & Runtime fields
	const [buildMode, setBuildMode] = useState<'auto' | 'dockerfile' | 'compose'>(() => service.buildMode || 'auto');
	const [dockerfilePath, setDockerfilePath] = useState<string>(() => service.dockerfilePath || '');
	const [composeFile, setComposeFile] = useState<string>(() => service.composeFile || '');
	const [runtimeEngine, setRuntimeEngine] = useState<RuntimeEngine>(() => service.runtimeEngine || 'auto');
	const [runtimeVersion, setRuntimeVersion] = useState<string>(() => service.runtimeVersion || '');
	const [packageManager, setPackageManager] = useState<PackageManager>(() => service.packageManager || 'auto');
	const [installCommand, setInstallCommand] = useState<string>(() => service.installCommand || '');
	const [buildCommand, setBuildCommand] = useState<string>(() => service.buildCommand || '');
	const [startCommand, setStartCommand] = useState<string>(() => service.startCommand || '');

	// GitHub API autocomplete state
	const [ghRepos, setGhRepos] = useState<GitHubRepoSummary[]>([]);
	const [loadingRepos, setLoadingRepos] = useState(false);
	const [reposError, setReposError] = useState<string | null>(null);
	const [manualRepoInput, setManualRepoInput] = useState(false);

	const [ghBranches, setGhBranches] = useState<GitHubBranchSummary[]>([]);
	const [loadingBranches, setLoadingBranches] = useState(false);
	const [manualBranchInput, setManualBranchInput] = useState(false);

	const [saving, setSaving] = useState(false);
	const serviceRef = useRef(service);
	serviceRef.current = service;

	const resetDraft = useCallback(() => {
		const s = serviceRef.current;
		setSourceMode(deriveInitialSourceMode(s));
		setInlineFormat(s.kind === 'compose' ? 'compose' : 'dockerfile');
		setGithubRepo(parseGitHubSlug(s.repoUrl) || '');
		setRepoUrl(s.repoUrl || '');
		setBranch(s.branch || 'main');
		setBuildPath(normalizeDisplayPath(s.rootDir));
		setCommitStatus(Boolean(s.githubCommitStatus));
		setImage(s.image || '');
		setCommand((s.command || []).join(' '));
		setInlineDockerfile(s.inlineDockerfile || DEFAULT_INLINE_DOCKERFILE);
		setInlineCompose(s.inlineCompose || DEFAULT_INLINE_COMPOSE);
		setBuildMode(s.buildMode || 'auto');
		setDockerfilePath(s.dockerfilePath || '');
		setComposeFile(s.composeFile || '');
		setRuntimeEngine(s.runtimeEngine || 'auto');
		setRuntimeVersion(s.runtimeVersion || '');
		setPackageManager(s.packageManager || 'auto');
		setInstallCommand(s.installCommand || '');
		setBuildCommand(s.buildCommand || '');
		setStartCommand(s.startCommand || '');
	}, []);

	const lastSyncedKeyRef = useRef(`${service.id}:${service.updatedAt}`);
	useEffect(() => {
		const nextKey = `${service.id}:${service.updatedAt}`;
		if (nextKey !== lastSyncedKeyRef.current) {
			lastSyncedKeyRef.current = nextKey;
			resetDraft();
		}
	}, [service.id, service.updatedAt, resetDraft]);

	const fetchGitHubRepos = useCallback(async () => {
		if (!hasDefaultGitToken) {
			setGhRepos([]);
			return;
		}
		setLoadingRepos(true);
		setReposError(null);
		try {
			const res = await apiFetch<{ configured: boolean; repos: GitHubRepoSummary[]; error?: string }>('/api/v1/system/git/github/repos');
			setGhRepos(res.repos || []);
			if (res.error) setReposError(res.error);
		} catch (err) {
			setReposError(err instanceof Error ? err.message : 'Failed to load GitHub repositories');
		} finally {
			setLoadingRepos(false);
		}
	}, [hasDefaultGitToken]);

	useEffect(() => {
		if (sourceMode === 'github' && hasDefaultGitToken && ghRepos.length === 0 && !loadingRepos) {
			void fetchGitHubRepos();
		}
	}, [sourceMode, hasDefaultGitToken, ghRepos.length, loadingRepos, fetchGitHubRepos]);

	// Fetch branches whenever a valid GitHub slug is selected
	const validGitHubSlug = useMemo(() => parseGitHubSlug(githubRepo), [githubRepo]);

	useEffect(() => {
		if (sourceMode !== 'github' || !validGitHubSlug) {
			setGhBranches([]);
			return;
		}
		let cancelled = false;
		setLoadingBranches(true);
		void apiFetch<{ branches: GitHubBranchSummary[] }>(`/api/v1/system/git/github/branches?repo=${encodeURIComponent(validGitHubSlug)}`)
			.then((res) => {
				if (!cancelled) setGhBranches(res.branches || []);
			})
			.catch(() => {
				if (!cancelled) setGhBranches([]);
			})
			.finally(() => {
				if (!cancelled) setLoadingBranches(false);
			});
		return () => {
			cancelled = true;
		};
	}, [sourceMode, validGitHubSlug]);

	const targetKind: ServiceKind = useMemo(() => {
		if (sourceMode === 'upload') return 'folder';
		if (sourceMode === 'image') return 'image';
		if (sourceMode === 'dockerfile') return inlineFormat === 'compose' ? 'compose' : 'dockerfile';
		return 'git';
	}, [sourceMode, inlineFormat]);

	const isDirty = useMemo(() => {
		if (targetKind !== service.kind) return true;
		if (sourceMode === 'github') {
			const desiredUrl = githubRepo.trim() ? toGitHubCloneUrl(githubRepo) : '';
			if (desiredUrl !== (service.repoUrl || '')) return true;
			if (branch.trim() !== (service.branch || 'main')) return true;
			if (normalizeStoredRootDir(buildPath) !== (service.rootDir || '.')) return true;
			if (commitStatus !== Boolean(service.githubCommitStatus)) return true;
		} else if (sourceMode === 'git') {
			if (repoUrl.trim() !== (service.repoUrl || '')) return true;
			if (branch.trim() !== (service.branch || 'main')) return true;
			if (normalizeStoredRootDir(buildPath) !== (service.rootDir || '.')) return true;
		} else if (sourceMode === 'upload') {
			if (normalizeStoredRootDir(buildPath) !== (service.rootDir || '.')) return true;
		} else if (sourceMode === 'image') {
			if (image.trim() !== (service.image || '')) return true;
			if (command.trim() !== (service.command || []).join(' ')) return true;
		} else if (sourceMode === 'dockerfile') {
			if (inlineFormat === 'dockerfile') {
				if (inlineDockerfile !== (service.inlineDockerfile || DEFAULT_INLINE_DOCKERFILE)) return true;
				if (command.trim() !== (service.command || []).join(' ')) return true;
			} else {
				if (inlineCompose !== (service.inlineCompose || DEFAULT_INLINE_COMPOSE)) return true;
			}
		}

		if (sourceMode === 'upload' || sourceMode === 'github' || sourceMode === 'git') {
			if (buildMode !== (service.buildMode || 'auto')) return true;
			if (dockerfilePath.trim() !== (service.dockerfilePath || '')) return true;
			if (composeFile.trim() !== (service.composeFile || '')) return true;
			if (runtimeEngine !== (service.runtimeEngine || 'auto')) return true;
			if (runtimeVersion.trim() !== (service.runtimeVersion || '')) return true;
			if (packageManager !== (service.packageManager || 'auto')) return true;
			if (installCommand.trim() !== (service.installCommand || '')) return true;
			if (buildCommand.trim() !== (service.buildCommand || '')) return true;
			if (startCommand.trim() !== (service.startCommand || '')) return true;
		}
		return false;
	}, [
		targetKind,
		service,
		sourceMode,
		githubRepo,
		repoUrl,
		branch,
		buildPath,
		commitStatus,
		image,
		command,
		inlineFormat,
		inlineDockerfile,
		inlineCompose,
		buildMode,
		dockerfilePath,
		composeFile,
		runtimeEngine,
		runtimeVersion,
		packageManager,
		installCommand,
		buildCommand,
		startCommand,
	]);

	const handleSave = useCallback(
		async (redeployAfter: boolean) => {
			if (sourceMode === 'github' && !githubRepo.trim()) {
				notify('err', 'Please select or enter a GitHub repository (owner/repo)');
				return;
			}
			if (sourceMode === 'git' && !repoUrl.trim()) {
				notify('err', 'Please enter a Git repository URL');
				return;
			}
			if (sourceMode === 'image' && !image.trim()) {
				notify('err', 'Please enter a Docker image');
				return;
			}

			setSaving(true);
			try {
				const payload: Record<string, unknown> = {
					kind: targetKind,
				};

				if (sourceMode === 'github') {
					payload.repoUrl = toGitHubCloneUrl(githubRepo);
					payload.branch = branch.trim() || 'main';
					payload.rootDir = normalizeStoredRootDir(buildPath);
					payload.githubCommitStatus = commitStatus;
					if (service.hasGitToken) payload.gitToken = null;
				} else if (sourceMode === 'git') {
					payload.repoUrl = repoUrl.trim();
					payload.branch = branch.trim() || 'main';
					payload.rootDir = normalizeStoredRootDir(buildPath);
					payload.githubCommitStatus = false;
					if (service.hasGitToken) payload.gitToken = null;
				} else if (sourceMode === 'upload') {
					payload.rootDir = normalizeStoredRootDir(buildPath);
				} else if (sourceMode === 'image') {
					payload.image = image.trim();
					payload.command = command.trim() ? command.trim().split(/\s+/) : [];
				} else if (sourceMode === 'dockerfile') {
					if (inlineFormat === 'compose') {
						payload.inlineCompose = inlineCompose;
					} else {
						payload.inlineDockerfile = inlineDockerfile;
						payload.command = command.trim() ? command.trim().split(/\s+/) : [];
					}
				}

				if (sourceMode === 'upload' || sourceMode === 'github' || sourceMode === 'git') {
					payload.buildMode = buildMode;
					payload.dockerfilePath = dockerfilePath.trim() || null;
					payload.composeFile = composeFile.trim() || null;
					payload.runtimeEngine = runtimeEngine;
					payload.runtimeVersion = runtimeVersion.trim() || null;
					payload.packageManager = packageManager;
					payload.installCommand = installCommand.trim() || null;
					payload.buildCommand = buildCommand.trim() || null;
					payload.startCommand = startCommand.trim() || null;
				}

				const res = await apiFetch<{ service: ProjectService }>(`/api/v1/services/${service.id}`, {
					method: 'PATCH',
					body: JSON.stringify(payload),
				});
				await onSaved(res.service);
				if (redeployAfter) {
					await onDeploy(service.id);
				} else {
					notify('ok', 'Source & build settings saved');
				}
			} catch (err) {
				notify('err', err instanceof Error ? err.message : 'Failed to save source settings');
			} finally {
				setSaving(false);
			}
		},
		[
			sourceMode,
			githubRepo,
			repoUrl,
			image,
			targetKind,
			branch,
			buildPath,
			commitStatus,
			command,
			inlineFormat,
			inlineCompose,
			inlineDockerfile,
			buildMode,
			dockerfilePath,
			composeFile,
			runtimeEngine,
			runtimeVersion,
			packageManager,
			installCommand,
			buildCommand,
			startCommand,
			service.id,
			service.hasGitToken,
			onSaved,
			onDeploy,
			notify,
		]
	);

	const saveRef = useRef<() => Promise<void>>(async () => {});
	saveRef.current = () => handleSave(false);

	useDirtyTracker({
		id: `service-source-${service.id}`,
		isDirty,
		saving,
		label: `${service.name} source & build`,
		onSave: () => saveRef.current(),
		onReset: resetDraft,
	});

	const repoOptions = useMemo(() => {
		const opts = ghRepos.map((r) => ({
			value: r.fullName,
			label: r.fullName,
			hint: r.defaultBranch,
			badge: r.private ? (
				<Badge variant="muted" size="sm" icon={<Lock className="h-2.5 w-2.5" />}>
					Private
				</Badge>
			) : undefined,
		}));
		if (githubRepo && !opts.some((o) => o.value.toLowerCase() === githubRepo.toLowerCase())) {
			opts.unshift({ value: githubRepo, label: githubRepo, hint: 'current', badge: undefined });
		}
		return opts;
	}, [ghRepos, githubRepo]);

	const branchOptions = useMemo(() => {
		const cleanCurrent = branch.replace(/^refs\/heads\//i, '');
		const opts = ghBranches.map((b) => ({
			value: b.name,
			label: b.name,
			hint: b.protected ? 'protected' : undefined,
		}));
		if (cleanCurrent && !opts.some((o) => o.value === cleanCurrent)) {
			opts.unshift({ value: cleanCurrent, label: cleanCurrent, hint: 'custom' });
		}
		return opts;
	}, [ghBranches, branch]);

	const engineLabelMap: Record<string, string> = {
		node: 'Node.js',
		bun: 'Bun',
		deno: 'Deno',
		python: 'Python',
		static: 'Static (Nginx)',
		shell: 'Shell',
		unknown: 'Auto',
	};
	const detectedSummary =
		detectedRuntime && detectedRuntime.engine !== 'unknown'
			? `${engineLabelMap[detectedRuntime.engine] || detectedRuntime.engine}${detectedRuntime.engineVersion ? ` ${detectedRuntime.engineVersion}` : ''}${detectedRuntime.packageManager ? ` · ${detectedRuntime.packageManager}` : ''}`
			: null;

	const showBuildCard = sourceMode === 'upload' || sourceMode === 'github' || sourceMode === 'git';

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				void handleSave(false);
			}}
			className="space-y-5"
		>
			<PreventLossConfirmation active={isDirty} />

			{/* Card 1: Source */}
			<Card
				title="Source"
				icon={<Code2 className="h-4 w-4 text-(--accent)" />}
				headerActions={
					service.lastCommitSha && sourceMode !== 'image' && sourceMode !== 'upload' ? (
						<span className="font-mono text-[11px] text-(--text-muted)">
							Latest commit: <strong className="text-(--text)">{service.lastCommitSha}</strong>
						</span>
					) : undefined
				}
			>
				<div className="space-y-5">
					<Tabs
						variant="primary"
						size="sm"
						ariaLabel="Service source"
						activeTab={sourceMode}
						onChange={(id) => setSourceMode(id as SourceModeTab)}
						tabs={[
							{ id: 'upload', label: 'Upload', icon: <Upload className="h-3.5 w-3.5" /> },
							{ id: 'github', label: 'GitHub', icon: <GitBranch className="h-3.5 w-3.5" /> },
							{ id: 'image', label: 'Docker Image', icon: <Box className="h-3.5 w-3.5" /> },
							{ id: 'git', label: 'Git', icon: <Link2 className="h-3.5 w-3.5" /> },
							{ id: 'dockerfile', label: 'Dockerfile', icon: <FileCode2 className="h-3.5 w-3.5" /> },
						]}
					/>

					{/* GitHub Source */}
					{sourceMode === 'github' && (
						<div className="space-y-4">
							<div className="space-y-1.5">
								<div className="flex items-center justify-between gap-2">
									<label htmlFor="src-gh-repo" className="text-xs font-semibold text-(--text-muted)">
										Repository <span className="text-[var(--accent-red)]">*</span>
									</label>
									<div className="flex items-center gap-2">
										{hasDefaultGitToken ? (
											<>
												<button
													type="button"
													onClick={() => void fetchGitHubRepos()}
													disabled={loadingRepos}
													title="Refresh GitHub repositories"
													className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-(--text-muted) transition hover:text-(--accent)"
												>
													<RefreshCw className={`h-3 w-3 ${loadingRepos ? 'animate-spin' : ''}`} /> Refresh
												</button>
												<button
													type="button"
													onClick={() => setManualRepoInput((v) => !v)}
													className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-(--accent) hover:underline"
												>
													{manualRepoInput ? (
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
													onClick={onOpenServerSettings}
													className="cursor-pointer text-[11px] font-medium text-(--accent) hover:underline"
												>
													Add GitHub PAT in Server Settings →
												</button>
											)
										)}
									</div>
								</div>

								{hasDefaultGitToken && !manualRepoInput && repoOptions.length > 0 ? (
									<Selector
										searchable
										value={githubRepo}
										onChange={(val) => {
											setGithubRepo(val);
											const found = ghRepos.find((r) => r.fullName === val);
											if (found?.defaultBranch) setBranch(found.defaultBranch);
										}}
										options={repoOptions}
										placeholder={loadingRepos ? 'Loading GitHub repositories...' : 'Select a GitHub repository...'}
										toggleClassName="font-mono"
									/>
								) : (
									<Input
										id="src-gh-repo"
										required
										loading={loadingRepos}
										autoCorrect="off"
										autoCapitalize="none"
										spellCheck={false}
										value={githubRepo}
										onChange={(e) => setGithubRepo(e.target.value)}
										placeholder="owner/repository (e.g. Xernerx/suite)"
										className="font-mono"
										error={reposError || undefined}
									/>
								)}
							</div>

							{validGitHubSlug && (
								<Alert
									variant="primary"
									size="sm"
									icon={<Info className="h-4 w-4" />}
									action={
										<div className="flex items-center gap-2.5">
											{hasDefaultGitToken && (
												<Badge variant="green" size="sm">
													Server PAT active
												</Badge>
											)}
											<Button
												type="button"
												size="xs"
												variant="link"
												href={`https://github.com/${validGitHubSlug}`}
												target="_blank"
												rel="noreferrer"
												linkIcon={false}
											>
												Open <ExternalLink className="h-3 w-3" />
											</Button>
										</div>
									}
								>
									<span className="font-mono text-xs">
										<span className="text-(--text-muted)">github.com / </span>
										<strong className="text-(--text)">{validGitHubSlug}</strong>
									</span>
								</Alert>
							)}

							{/* Branch + Build Path */}
							<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
								<div className="space-y-1.5">
									<div className="flex items-center justify-between gap-2">
										<label htmlFor="src-gh-branch" className="text-xs font-semibold text-(--text-muted)">
											Branch <span className="text-[var(--accent-red)]">*</span>
										</label>
										{branchOptions.length > 0 && (
											<button
												type="button"
												onClick={() => setManualBranchInput((v) => !v)}
												className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-(--accent) hover:underline"
											>
												{manualBranchInput ? (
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
									{!manualBranchInput && branchOptions.length > 0 ? (
										<Selector
											searchable
											value={branch.replace(/^refs\/heads\//i, '')}
											onChange={(val) => setBranch(val)}
											options={branchOptions}
											placeholder={loadingBranches ? 'Loading branches...' : 'Select branch'}
											toggleClassName="font-mono"
										/>
									) : (
										<Input
											id="src-gh-branch"
											required
											loading={loadingBranches}
											autoCorrect="off"
											autoCapitalize="none"
											spellCheck={false}
											value={branch}
											onChange={(e) => setBranch(e.target.value)}
											placeholder="main"
											className="font-mono"
										/>
									)}
									<p className="text-[11px] text-(--text-muted)">This has to be a valid branch in your repo</p>
								</div>

								<div className="space-y-1.5">
									<Input
										id="src-gh-path"
										label="Build Path"
										autoCorrect="off"
										autoCapitalize="none"
										spellCheck={false}
										value={buildPath}
										onChange={(e) => setBuildPath(e.target.value)}
										placeholder="/"
										className="font-mono"
									/>
									<p className="text-[11px] text-(--text-muted)">This is useful if you have a monorepo</p>
								</div>
							</div>

							<Toggle
								checked={commitStatus}
								onCheckedChange={setCommitStatus}
								label="Commit Status"
								description="Show the deploy status next to the commit on GitHub"
							/>
						</div>
					)}

					{/* Upload / Workspace Folder Source */}
					{sourceMode === 'upload' && (
						<div className="space-y-4">
							<div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
								<div className="space-y-1.5">
									<Input
										id="src-upload-path"
										label="Build Path"
										autoCorrect="off"
										autoCapitalize="none"
										spellCheck={false}
										value={buildPath}
										onChange={(e) => setBuildPath(e.target.value)}
										placeholder="/"
										className="font-mono"
									/>
									<p className="text-[11px] text-(--text-muted)">Subdirectory inside the service workspace</p>
								</div>
								<div className="flex sm:justify-end">
									<Button type="button" size="sm" variant="secondary" shape="pill" onClick={onOpenFilesTab}>
										<FolderOpen className="h-3.5 w-3.5" /> Manage &amp; Upload Files →
									</Button>
								</div>
							</div>
							<Alert variant="primary" size="sm" icon={<Info className="h-4 w-4" />}>
								Upload your project files or a <code>.zip</code> / <code>.tar.gz</code> archive in the <strong className="text-(--text)">Files</strong> tab.
								Runtime detection supports Node.js, Bun, Python, Static HTML, Dockerfiles, and Compose files.
							</Alert>
						</div>
					)}

					{/* Docker Image Source */}
					{sourceMode === 'image' && (
						<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
							<Input
								id="src-img-ref"
								label="Docker Image"
								required
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={image}
								onChange={(e) => setImage(e.target.value)}
								placeholder="e.g. ghcr.io/org/app:latest"
								className="font-mono"
							/>
							<Input
								id="src-img-cmd"
								label="Command Override (optional)"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={command}
								onChange={(e) => setCommand(e.target.value)}
								placeholder="e.g. --port 8080"
								className="font-mono"
							/>
						</div>
					)}

					{/* Generic Git Source */}
					{sourceMode === 'git' && (
						<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
							<div className="sm:col-span-2">
								<Input
									id="src-git-url"
									label="Git Repository URL"
									required
									autoCorrect="off"
									autoCapitalize="none"
									spellCheck={false}
									value={repoUrl}
									onChange={(e) => setRepoUrl(e.target.value)}
									placeholder="https://gitlab.com/org/repo.git"
									className="font-mono"
								/>
							</div>
							<Input
								id="src-git-branch"
								label="Branch"
								required
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={branch}
								onChange={(e) => setBranch(e.target.value)}
								placeholder="main"
								className="font-mono"
							/>
							<Input
								id="src-git-path"
								label="Build Path"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={buildPath}
								onChange={(e) => setBuildPath(e.target.value)}
								placeholder="/"
								className="font-mono"
							/>
							<div className="sm:col-span-2">
								<Alert
									variant="info"
									size="sm"
									action={
										hasDefaultGitToken ? (
											<Badge variant="green" size="sm">
												Panel PAT active
											</Badge>
										) : canOpenServerSettings && onOpenServerSettings ? (
											<Button type="button" size="xs" variant="link" onClick={onOpenServerSettings}>
												Configure Panel PAT
											</Button>
										) : undefined
									}
								>
									Private repositories authenticate automatically using the <strong className="text-(--text)">Panel Git PAT</strong>.
								</Alert>
							</div>
						</div>
					)}

					{/* Inline Dockerfile / Compose Source */}
					{sourceMode === 'dockerfile' && (
						<div className="space-y-3">
							<div className="flex items-center justify-between gap-2">
								<label htmlFor="src-inline-editor" className="text-xs font-semibold text-(--text-muted)">
									{inlineFormat === 'dockerfile' ? 'Inline Dockerfile' : 'Inline docker-compose.yml'}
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
							{inlineFormat === 'dockerfile' ? (
								<>
									<Input
										id="src-inline-editor"
										variant="textarea"
										value={inlineDockerfile}
										onChange={(e) => setInlineDockerfile(e.target.value)}
										spellCheck={false}
										rows={10}
										className="font-mono text-xs leading-relaxed"
									/>
									<Input
										id="src-inline-cmd"
										label="Command Override (optional)"
										value={command}
										onChange={(e) => setCommand(e.target.value)}
										className="font-mono"
										placeholder="Optional CMD override"
									/>
								</>
							) : (
								<Input
									id="src-inline-editor"
									variant="textarea"
									value={inlineCompose}
									onChange={(e) => setInlineCompose(e.target.value)}
									spellCheck={false}
									rows={12}
									className="font-mono text-xs leading-relaxed"
								/>
							)}
						</div>
					)}

					<div className="flex flex-wrap items-center gap-2 pt-1">
						<Button type="submit" size="sm" shape="pill" loading={saving} disabled={!isDirty}>
							<Save className="h-3.5 w-3.5" /> Save
						</Button>
						<Button type="button" size="sm" variant="secondary" shape="pill" loading={saving} onClick={() => void handleSave(true)}>
							<Rocket className="h-3.5 w-3.5" /> Save &amp; Deploy
						</Button>
					</div>
				</div>
			</Card>

			{/* Card 2: Build (RadioGroup card strategy + smart runtime scripts) */}
			{showBuildCard && (
				<Card
					title="Build"
					description="Choose how this service is built into a container."
					icon={<Hammer className="h-4 w-4 text-(--accent)" />}
					headerActions={
						detectedRuntime?.hasDockerfile || detectedRuntime?.hasCompose ? (
							<Badge variant="muted">{detectedRuntime.hasCompose ? 'compose.yml detected' : 'Dockerfile detected'}</Badge>
						) : detectedSummary ? (
							<Badge variant="accent">Detected: {detectedSummary}</Badge>
						) : undefined
					}
				>
					<div className="space-y-5">
						<RadioGroup
							name="service-build-mode"
							variant="card"
							size="sm"
							ariaLabel="Build strategy"
							value={buildMode}
							onChange={(val) => setBuildMode(val as 'auto' | 'dockerfile' | 'compose')}
							options={[
								{
									value: 'auto',
									label: 'Auto-detect (Runtime / Dockerfile / Compose)',
									description: 'Automatically detects Compose, Dockerfile, or Node.js / Bun / Deno / Python / Static runtime from your repo.',
								},
								{
									value: 'dockerfile',
									label: 'Dockerfile',
									description: 'Uses the "docker build" command with a Dockerfile inside the build path.',
								},
								{
									value: 'compose',
									label: 'Docker Compose',
									description: 'Builds and starts services defined in a compose.yml / docker-compose.yml file.',
								},
							]}
						/>

						{buildMode === 'dockerfile' && (
							<div className="border-t border-(--border)/10 pt-4">
								<Input
									id="src-dockerfile-path"
									label="Dockerfile Path"
									autoCorrect="off"
									autoCapitalize="none"
									spellCheck={false}
									value={dockerfilePath}
									onChange={(e) => setDockerfilePath(e.target.value)}
									placeholder="Dockerfile"
									className="font-mono"
								/>
							</div>
						)}

						{buildMode === 'compose' && (
							<div className="border-t border-(--border)/10 pt-4">
								<Input
									id="src-compose-path"
									label="Compose File Path"
									autoCorrect="off"
									autoCapitalize="none"
									spellCheck={false}
									value={composeFile}
									onChange={(e) => setComposeFile(e.target.value)}
									placeholder="compose.yml"
									className="font-mono"
								/>
							</div>
						)}

						{buildMode === 'auto' && (
							<div className="space-y-4 border-t border-(--border)/10 pt-4">
								<div className="flex items-center gap-2 text-xs font-bold text-(--text)">
									<Cpu className="h-3.5 w-3.5 text-(--accent)" /> Runtime &amp; Scripts
									<span className="font-normal text-(--text-muted)">— leave blank to auto-detect from package.json / lockfiles / Python config</span>
								</div>

								<div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
									<div className="space-y-1.5">
										<label className="text-xs font-semibold text-(--text-muted)">Engine</label>
										<Selector
											value={runtimeEngine}
											onChange={(v) => setRuntimeEngine(v as RuntimeEngine)}
											options={[
												{
													value: 'auto',
													label: 'Auto-detect',
													hint: detectedRuntime && detectedRuntime.engine !== 'unknown' ? engineLabelMap[detectedRuntime.engine] : undefined,
												},
												{ value: 'node', label: 'Node.js', hint: 'JS / TS' },
												{ value: 'bun', label: 'Bun', hint: 'JS / TS' },
												{ value: 'deno', label: 'Deno', hint: 'TS / JS' },
												{ value: 'python', label: 'Python', hint: 'pip / uv / poetry' },
												{ value: 'static', label: 'Static', hint: 'Nginx HTML' },
												{ value: 'shell', label: 'Shell', hint: 'Alpine sh' },
											]}
										/>
									</div>
									<Input
										id="src-engine-ver"
										label="Engine Version"
										value={runtimeVersion}
										onChange={(e) => setRuntimeVersion(e.target.value)}
										placeholder={detectedRuntime?.engineVersion ? `Auto (${detectedRuntime.engineVersion})` : 'e.g. 22, 3.12'}
										className="font-mono"
									/>
									<div className="space-y-1.5">
										<label className="text-xs font-semibold text-(--text-muted)">Package Manager</label>
										<Selector
											value={packageManager}
											onChange={(v) => setPackageManager(v as PackageManager)}
											options={[
												{ value: 'auto', label: 'Auto-detect', hint: detectedRuntime?.packageManager },
												{ value: 'pnpm', label: 'pnpm', hint: 'JS / TS' },
												{ value: 'npm', label: 'npm', hint: 'JS / TS' },
												{ value: 'yarn', label: 'Yarn', hint: 'JS / TS' },
												{ value: 'bun', label: 'Bun', hint: 'JS / TS' },
												{ value: 'uv', label: 'uv', hint: 'Python' },
												{ value: 'poetry', label: 'Poetry', hint: 'Python' },
												{ value: 'pip', label: 'pip', hint: 'Python' },
											]}
										/>
									</div>
								</div>

								<div className="grid grid-cols-1 gap-3.5">
									<div className="space-y-1.5">
										<div className="flex items-center justify-between gap-2">
											<label htmlFor="src-install-cmd" className="text-xs font-semibold text-(--text-muted)">
												Install Script
											</label>
											{detectedRuntime?.installCommand && !installCommand && (
												<span className="text-[11px] font-mono text-(--text-muted) truncate">Auto: {detectedRuntime.installCommand}</span>
											)}
										</div>
										<Input
											id="src-install-cmd"
											value={installCommand}
											onChange={(e) => setInstallCommand(e.target.value)}
											placeholder={detectedRuntime?.installCommand ? `Auto (${detectedRuntime.installCommand})` : 'Auto (none)'}
											className="font-mono"
										/>
									</div>
									<div className="space-y-1.5">
										<div className="flex items-center justify-between gap-2">
											<label htmlFor="src-build-cmd" className="text-xs font-semibold text-(--text-muted)">
												Build Script
											</label>
											{detectedRuntime?.buildCommand && !buildCommand && (
												<span className="text-[11px] font-mono text-(--text-muted) truncate">Auto: {detectedRuntime.buildCommand}</span>
											)}
										</div>
										<Input
											id="src-build-cmd"
											value={buildCommand}
											onChange={(e) => setBuildCommand(e.target.value)}
											placeholder={detectedRuntime?.buildCommand ? `Auto (${detectedRuntime.buildCommand})` : 'Auto (none — runs scripts.build if present)'}
											className="font-mono"
										/>
									</div>
									<div className="space-y-1.5">
										<div className="flex items-center justify-between gap-2">
											<label htmlFor="src-start-cmd" className="text-xs font-semibold text-(--text-muted)">
												Start Script
											</label>
											{detectedRuntime?.startCommand && !startCommand && (
												<span className="text-[11px] font-mono text-(--text-muted) truncate">Auto: {detectedRuntime.startCommand}</span>
											)}
										</div>
										<Input
											id="src-start-cmd"
											value={startCommand}
											onChange={(e) => setStartCommand(e.target.value)}
											placeholder={
												detectedRuntime?.startCommand ? `Auto (${detectedRuntime.startCommand})` : 'Auto (from package.json start/main or Python entrypoint)'
											}
											className="font-mono"
										/>
									</div>
								</div>
							</div>
						)}
					</div>
				</Card>
			)}
		</form>
	);
}
