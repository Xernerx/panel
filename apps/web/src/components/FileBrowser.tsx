/** @format */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	ChevronDown,
	ChevronRight,
	Download,
	FileArchive,
	FileCode2,
	FileJson,
	FilePlus,
	FileText,
	Folder,
	FolderDown,
	FolderOpen,
	FolderPlus,
	Loader2,
	RefreshCw,
	Terminal,
	Trash2,
	Upload,
} from 'lucide-react';
import type { FileContentResponse, FileEntry, FileListResponse, FileRoot } from '@xernerx/panel-shared';
import { useOptionalToast } from '@xernerx/react-providers';
import { CodeBlock, type CodeTab } from '@xernerx/react-components/code';
import { Button, PreventLossConfirmation, Selector } from '@xernerx/react-ui';
import { apiFetch, formatBytes, getStoredToken } from '../lib/api';
import { useDialog } from './suite/DialogProvider';

const ARCHIVE_RE = /\.(zip|tar|tar\.gz|tgz)$/i;

interface OpenFileTab {
	path: string;
	name: string;
	isBinary: boolean;
	sizeBytes: number;
	savedContent: string;
	draftContent: string;
}

function detectCodeLanguage(filename: string): { id: string; label: string } {
	const lower = filename.toLowerCase();
	if (lower === 'dockerfile' || lower.endsWith('.dockerfile')) return { id: 'bash', label: 'Dockerfile' };
	if (lower.endsWith('.sh') || lower.endsWith('.bash')) return { id: 'bash', label: 'Shell' };
	if (lower.startsWith('.env')) return { id: 'bash', label: 'Dotenv' };
	const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
	switch (ext) {
		case 'js':
		case 'mjs':
		case 'cjs':
		case 'jsx':
			return { id: 'javascript', label: 'JavaScript' };
		case 'ts':
		case 'mts':
		case 'cts':
		case 'tsx':
			return { id: 'typescript', label: 'TypeScript' };
		case 'json':
		case 'jsonc':
			return { id: 'json', label: 'JSON' };
		case 'py':
			return { id: 'python', label: 'Python' };
		case 'html':
		case 'htm':
			return { id: 'html', label: 'HTML' };
		case 'xml':
		case 'svg':
			return { id: 'html', label: ext.toUpperCase() };
		case 'md':
		case 'mdx':
			return { id: 'markdown', label: 'Markdown' };
		case 'yml':
		case 'yaml':
			return { id: 'bash', label: 'YAML' };
		default:
			return { id: 'text', label: 'Plain Text' };
	}
}

function getFileIconMeta(filename: string): { Icon: React.ElementType; colorClass: string } {
	const lower = filename.toLowerCase();
	if (lower === 'dockerfile' || lower.endsWith('.dockerfile') || lower.endsWith('.sh') || lower.startsWith('.env')) {
		return { Icon: Terminal, colorClass: 'text-[#22d3ee]' };
	}
	const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
	switch (ext) {
		case 'js':
		case 'mjs':
		case 'cjs':
		case 'jsx':
			return { Icon: FileCode2, colorClass: 'text-amber-400' };
		case 'ts':
		case 'mts':
		case 'cts':
		case 'tsx':
			return { Icon: FileCode2, colorClass: 'text-sky-400' };
		case 'json':
		case 'jsonc':
			return { Icon: FileJson, colorClass: 'text-yellow-400' };
		case 'py':
			return { Icon: FileCode2, colorClass: 'text-emerald-400' };
		case 'md':
		case 'mdx':
		case 'txt':
			return { Icon: FileText, colorClass: 'text-(--text-muted)' };
		case 'zip':
		case 'gz':
		case 'tar':
		case 'tgz':
			return { Icon: FileArchive, colorClass: 'text-purple-400' };
		default:
			return { Icon: FileCode2, colorClass: 'text-(--text-muted)' };
	}
}

export function FileBrowser({
	fixedRootId,
	rootOptions,
	projectId,
	notify,
}: {
	fixedRootId?: string;
	rootOptions?: Array<{ id: string; label: string }>;
	projectId?: string;
	notify: (type: 'ok' | 'err', text: string) => void;
}) {
	const dialog = useDialog();
	const { remind } = useOptionalToast();

	const [roots, setRoots] = useState<FileRoot[]>([]);
	const [selectedRoot, setSelectedRoot] = useState<string>(fixedRootId || rootOptions?.[0]?.id || '');
	const [shortcuts, setShortcuts] = useState<Array<{ label: string; path: string }>>([]);

	// Nested VS Code Explorer tree state
	const [dirCache, setDirCache] = useState<Record<string, FileEntry[]>>({});
	const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
	const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
	const [activeDirPath, setActiveDirPath] = useState('');
	const [rootError, setRootError] = useState<string | null>(null);

	// Multi-tab VS Code Editor state
	const [openTabs, setOpenTabs] = useState<OpenFileTab[]>([]);
	const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
	const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });

	const [saving, setSaving] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [uploadingArchive, setUploadingArchive] = useState(false);
	const [dragActive, setDragActive] = useState(false);

	const loadRoots = async () => {
		try {
			const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
			const res = await apiFetch<{ roots: FileRoot[] }>(`/api/v1/files/roots${qs}`);
			setRoots(res.roots);
			if (!fixedRootId && !rootOptions?.length && res.roots[0]) {
				setSelectedRoot((prev) => (prev && res.roots.some((r) => r.id === prev) ? prev : res.roots[0]!.id));
			}
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to list file roots');
		}
	};

	const fetchDir = useCallback(async (rootId: string, dirPath: string) => {
		if (!rootId) return;
		setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));
		if (dirPath === '') setRootError(null);
		try {
			const res = await apiFetch<FileListResponse>(`/api/v1/files/list?rootId=${encodeURIComponent(rootId)}&path=${encodeURIComponent(dirPath)}`);
			setDirCache((prev) => ({ ...prev, [dirPath]: res.entries }));
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to list directory';
			if (dirPath === '') {
				setRootError(msg);
				setDirCache({});
			} else {
				notify('err', msg);
			}
		} finally {
			setLoadingDirs((prev) => ({ ...prev, [dirPath]: false }));
		}
	}, [notify]);

	const refreshExpandedTree = useCallback(async () => {
		if (!selectedRoot) return;
		const targets = new Set<string>(['', activeDirPath]);
		for (const [dir, isOpen] of Object.entries(expandedDirs)) {
			if (isOpen) targets.add(dir);
		}
		await Promise.all(Array.from(targets).map((d) => fetchDir(selectedRoot, d)));
	}, [selectedRoot, activeDirPath, expandedDirs, fetchDir]);

	useEffect(() => {
		if (fixedRootId) {
			setSelectedRoot(fixedRootId);
		} else if (rootOptions?.length) {
			setSelectedRoot((prev) => (prev && rootOptions.some((o) => o.id === prev) ? prev : rootOptions[0]!.id));
		} else {
			void loadRoots();
		}
	}, [fixedRootId, projectId, rootOptions?.map((o) => o.id).join(',')]);

	useEffect(() => {
		if (!selectedRoot) return;
		setOpenTabs([]);
		setActiveTabPath(null);
		setDirCache({});
		setExpandedDirs({});
		setActiveDirPath('');
		setShortcuts([]);
		void fetchDir(selectedRoot, '');
		if (selectedRoot.startsWith('container:')) {
			void apiFetch<{ shortcuts: Array<{ label: string; path: string }> }>(`/api/v1/files/shortcuts?rootId=${encodeURIComponent(selectedRoot)}`)
				.then((r) => setShortcuts(r.shortcuts || []))
				.catch(() => {});
		}
	}, [selectedRoot, fetchDir]);

	const openFileInTab = useCallback(
		async (filePath: string) => {
			if (!selectedRoot) return;
			const existing = openTabs.find((t) => t.path === filePath);
			if (existing) {
				setActiveTabPath(filePath);
				setCursorPos({ line: 1, col: 1 });
				return;
			}
			try {
				const file = await apiFetch<FileContentResponse>(`/api/v1/files/read?rootId=${encodeURIComponent(selectedRoot)}&path=${encodeURIComponent(filePath)}`);
				const tab: OpenFileTab = {
					path: file.path,
					name: file.name,
					isBinary: file.isBinary,
					sizeBytes: file.sizeBytes,
					savedContent: file.content ?? '',
					draftContent: file.content ?? '',
				};
				setOpenTabs((prev) => (prev.some((t) => t.path === tab.path) ? prev : [...prev, tab]));
				setActiveTabPath(tab.path);
				setCursorPos({ line: 1, col: 1 });
			} catch (err) {
				notify('err', err instanceof Error ? err.message : 'Failed to read file');
			}
		},
		[selectedRoot, openTabs, notify]
	);

	const handleToggleFolder = async (folderPath: string) => {
		setActiveDirPath(folderPath);
		const willOpen = !expandedDirs[folderPath];
		setExpandedDirs((prev) => ({ ...prev, [folderPath]: willOpen }));
		if (willOpen && !dirCache[folderPath]) {
			await fetchDir(selectedRoot, folderPath);
		}
	};

	const handleJumpShortcut = async (shortcutPath: string) => {
		setActiveDirPath(shortcutPath);
		if (!shortcutPath) {
			await fetchDir(selectedRoot, '');
			return;
		}
		const segs = shortcutPath.split('/').filter(Boolean);
		const nextExpanded: Record<string, boolean> = { ...expandedDirs };
		let acc = '';
		for (const seg of segs) {
			acc = acc ? `${acc}/${seg}` : seg;
			nextExpanded[acc] = true;
			await fetchDir(selectedRoot, acc);
		}
		setExpandedDirs(nextExpanded);
	};

	const saveTabPaths = useCallback(
		async (pathsToSave: string[]) => {
			const targets = openTabs.filter((t) => pathsToSave.includes(t.path) && !t.isBinary && t.draftContent !== t.savedContent);
			if (targets.length === 0 || !selectedRoot) return;
			setSaving(true);
			try {
				for (const tab of targets) {
					await apiFetch('/api/v1/files/write', {
						method: 'PUT',
						body: JSON.stringify({ rootId: selectedRoot, path: tab.path, content: tab.draftContent }),
					});
				}
				const savedMap = new Map(targets.map((t) => [t.path, t.draftContent]));
				setOpenTabs((prev) =>
					prev.map((t) => {
						const nextSaved = savedMap.get(t.path);
						if (nextSaved === undefined) return t;
						return {
							...t,
							savedContent: nextSaved,
							sizeBytes: new Blob([nextSaved]).size,
						};
					})
				);
				notify('ok', targets.length === 1 ? `Saved ${targets[0]!.name}` : `Saved ${targets.length} files`);
				void refreshExpandedTree();
			} catch (err) {
				notify('err', err instanceof Error ? err.message : 'Save failed');
			} finally {
				setSaving(false);
			}
		},
		[openTabs, selectedRoot, notify, refreshExpandedTree]
	);

	const dirtyTabs = useMemo(() => openTabs.filter((t) => !t.isBinary && t.draftContent !== t.savedContent), [openTabs]);
	const hasDirtyTabs = dirtyTabs.length > 0;

	const saveAllDirtyRef = useRef<() => void>(() => {});
	saveAllDirtyRef.current = () => {
		void saveTabPaths(dirtyTabs.map((t) => t.path));
	};

	const resetAllDirty = useCallback(() => {
		setOpenTabs((prev) => prev.map((t) => (t.draftContent !== t.savedContent ? { ...t, draftContent: t.savedContent } : t)));
	}, []);

	// Wire open unsaved files into global Xernerx Suite dirtyState bar
	useEffect(() => {
		if (hasDirtyTabs) {
			remind(true, () => saveAllDirtyRef.current(), resetAllDirty, saving);
		} else {
			remind(false);
		}
		return () => remind(false);
	}, [hasDirtyTabs, saving, remind, resetAllDirty]);

	const handleCloseTab = async (tabPath: string) => {
		const target = openTabs.find((t) => t.path === tabPath);
		if (target && !target.isBinary && target.draftContent !== target.savedContent) {
			const discard = await dialog.confirm({
				title: `Discard unsaved changes to ${target.name}?`,
				message: 'Your changes will be lost if you close this tab without saving.',
				confirmLabel: 'Discard & Close',
			});
			if (!discard) return;
		}
		setOpenTabs((prev) => {
			const idx = prev.findIndex((t) => t.path === tabPath);
			const next = prev.filter((t) => t.path !== tabPath);
			if (activeTabPath === tabPath) {
				const fallback = next[Math.min(idx, next.length - 1)] || null;
				setActiveTabPath(fallback ? fallback.path : null);
			}
			return next;
		});
	};

	const activeTab = useMemo(() => openTabs.find((t) => t.path === activeTabPath) || openTabs[0] || null, [openTabs, activeTabPath]);

	const handleDownload = async (tab: OpenFileTab) => {
		try {
			const token = getStoredToken();
			const res = await fetch(`/api/v1/files/download?rootId=${encodeURIComponent(selectedRoot)}&path=${encodeURIComponent(tab.path)}`, {
				credentials: 'include',
				headers: token ? { Authorization: `Bearer ${token}` } : undefined,
			});
			if (!res.ok) throw new Error(`Download failed (${res.status})`);
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = tab.name;
			a.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Download failed');
		}
	};

	const handleCreateFile = async (targetDir = activeDirPath) => {
		const name = await dialog.prompt({
			title: targetDir ? `New File in /${targetDir}` : 'New File',
			placeholder: 'e.g. package.json or main.js',
			confirmLabel: 'Create File',
		});
		if (!name?.trim()) return;
		const rel = targetDir ? `${targetDir}/${name.trim()}` : name.trim();
		try {
			await apiFetch('/api/v1/files/write', {
				method: 'PUT',
				body: JSON.stringify({ rootId: selectedRoot, path: rel, content: '' }),
			});
			if (targetDir) setExpandedDirs((prev) => ({ ...prev, [targetDir]: true }));
			await fetchDir(selectedRoot, targetDir);
			await openFileInTab(rel);
			notify('ok', `Created ${name.trim()}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Create file failed');
		}
	};

	const handleCreateDir = async (targetDir = activeDirPath) => {
		const name = await dialog.prompt({
			title: targetDir ? `New Folder in /${targetDir}` : 'New Folder',
			placeholder: 'e.g. src',
			confirmLabel: 'Create Folder',
		});
		if (!name?.trim()) return;
		const rel = targetDir ? `${targetDir}/${name.trim()}` : name.trim();
		try {
			await apiFetch('/api/v1/files/mkdir', {
				method: 'POST',
				body: JSON.stringify({ rootId: selectedRoot, path: rel }),
			});
			if (targetDir) setExpandedDirs((prev) => ({ ...prev, [targetDir]: true }));
			await fetchDir(selectedRoot, targetDir);
			setActiveDirPath(rel);
			notify('ok', `Created folder ${name.trim()}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Create folder failed');
		}
	};

	const handleDelete = async (entry: FileEntry, parentDir: string) => {
		const ok = await dialog.confirm({
			title: `Delete ${entry.kind === 'directory' ? 'Folder' : 'File'}`,
			message: `Are you sure you want to permanently delete "${entry.name}"?`,
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await apiFetch(`/api/v1/files?rootId=${encodeURIComponent(selectedRoot)}&path=${encodeURIComponent(entry.path)}`, {
				method: 'DELETE',
			});
			setOpenTabs((prev) => {
				const next = prev.filter((t) => t.path !== entry.path && !t.path.startsWith(`${entry.path}/`));
				if (activeTabPath && (activeTabPath === entry.path || activeTabPath.startsWith(`${entry.path}/`))) {
					setActiveTabPath(next[0]?.path ?? null);
				}
				return next;
			});
			if (activeDirPath === entry.path || activeDirPath.startsWith(`${entry.path}/`)) {
				setActiveDirPath(parentDir);
			}
			await fetchDir(selectedRoot, parentDir);
			notify('ok', `Deleted ${entry.name}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Delete failed');
		}
	};

	const uploadFilesList = async (files: File[], targetDir = activeDirPath) => {
		if (files.length === 0 || !selectedRoot) return;
		setUploading(true);
		let uploaded = 0;
		try {
			for (const file of files) {
				const form = new FormData();
				form.append('file', file);
				await apiFetch(`/api/v1/files/upload?rootId=${encodeURIComponent(selectedRoot)}&dir=${encodeURIComponent(targetDir)}`, {
					method: 'POST',
					body: form,
				});
				uploaded += 1;
			}
			if (targetDir) setExpandedDirs((prev) => ({ ...prev, [targetDir]: true }));
			await fetchDir(selectedRoot, targetDir);
			notify('ok', uploaded === 1 ? `Uploaded ${files[0]!.name}` : `Uploaded ${uploaded} files`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Upload failed');
		} finally {
			setUploading(false);
		}
	};

	const uploadArchiveFile = async (file: File, targetDir = activeDirPath) => {
		if (!selectedRoot) return;
		setUploadingArchive(true);
		const form = new FormData();
		form.append('file', file);
		try {
			const res = await apiFetch<{ ok: boolean; extractedFiles: number; extractedDirs: number }>(
				`/api/v1/files/upload-archive?rootId=${encodeURIComponent(selectedRoot)}&dir=${encodeURIComponent(targetDir)}`,
				{
					method: 'POST',
					body: form,
				}
			);
			if (targetDir) setExpandedDirs((prev) => ({ ...prev, [targetDir]: true }));
			await fetchDir(selectedRoot, targetDir);
			notify('ok', `Extracted ${res.extractedFiles} file${res.extractedFiles === 1 ? '' : 's'} from ${file.name}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Archive extraction failed');
		} finally {
			setUploadingArchive(false);
		}
	};

	const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(e.target.files || []);
		e.target.value = '';
		await uploadFilesList(files);
	};

	const handleUploadArchive = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		e.target.value = '';
		if (file) await uploadArchiveFile(file);
	};

	const handleDrop = async (e: React.DragEvent) => {
		e.preventDefault();
		setDragActive(false);
		const dropped = Array.from(e.dataTransfer.files || []);
		if (dropped.length === 0) return;
		if (dropped.length === 1 && ARCHIVE_RE.test(dropped[0]!.name)) {
			const extract = await dialog.confirm({
				title: 'Extract Archive?',
				message: `Extract "${dropped[0]!.name}" into /${activeDirPath || ''}?`,
				confirmLabel: 'Extract Here',
			});
			if (extract) {
				await uploadArchiveFile(dropped[0]!);
			}
			return;
		}
		await uploadFilesList(dropped);
	};

	const handleDownloadArchive = async (targetPath: string, labelName?: string) => {
		if (!selectedRoot) return;
		try {
			const token = getStoredToken();
			const res = await fetch(`/api/v1/files/download-archive?rootId=${encodeURIComponent(selectedRoot)}&path=${encodeURIComponent(targetPath)}`, {
				credentials: 'include',
				headers: token ? { Authorization: `Bearer ${token}` } : undefined,
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(body.error || `Archive download failed (${res.status})`);
			}
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `${(labelName || targetPath.split('/').pop() || 'folder').replace(/[^a-zA-Z0-9._-]/g, '_')}.tar.gz`;
			a.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Archive download failed');
		}
	};

	const renderTree = (dirPath: string, depth = 0): React.ReactNode => {
		const list = dirCache[dirPath] || [];
		const isLoadingThis = Boolean(loadingDirs[dirPath]);

		if (isLoadingThis && list.length === 0) {
			return (
				<div className="flex items-center gap-2 py-1.5 text-[11px] text-(--text-muted)" style={{ paddingLeft: `${12 + depth * 14}px` }}>
					<Loader2 className="h-3 w-3 animate-spin text-(--accent)" /> Loading...
				</div>
			);
		}

		if (list.length === 0 && depth > 0) {
			return (
				<div className="py-1 text-[11px] italic text-(--text-muted)/60" style={{ paddingLeft: `${16 + depth * 14}px` }}>
					empty
				</div>
			);
		}

		return list.map((entry) => {
			if (entry.kind === 'directory') {
				const isOpen = Boolean(expandedDirs[entry.path]);
				const isSelectedDir = activeDirPath === entry.path;
				return (
					<div key={entry.path}>
						<div
							className={`group flex items-center justify-between gap-1 rounded-lg pr-1.5 py-1 text-xs transition ${
								isSelectedDir ? 'bg-(--accent)/10 text-(--text)' : 'text-(--text) hover:bg-(--foreground)/55'
							}`}
							style={{ paddingLeft: `${8 + depth * 14}px` }}
						>
							<button
								type="button"
								onClick={() => void handleToggleFolder(entry.path)}
								className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
							>
								{isOpen ? (
									<ChevronDown className="h-3.5 w-3.5 shrink-0 text-(--text-muted)" />
								) : (
									<ChevronRight className="h-3.5 w-3.5 shrink-0 text-(--text-muted)" />
								)}
								{isOpen ? (
									<FolderOpen className="h-3.5 w-3.5 shrink-0 text-(--accent)" />
								) : (
									<Folder className="h-3.5 w-3.5 shrink-0 text-(--accent)" />
								)}
								<span className="truncate font-mono font-medium">{entry.name}</span>
							</button>
							<div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition shrink-0">
								<button
									type="button"
									onClick={() => void handleCreateFile(entry.path)}
									className="cursor-pointer rounded p-1 text-(--text-muted) hover:bg-(--background)/60 hover:text-(--accent)"
									title={`New file in ${entry.name}`}
								>
									<FilePlus className="h-3 w-3" />
								</button>
								<button
									type="button"
									onClick={() => void handleDownloadArchive(entry.path, entry.name)}
									className="cursor-pointer rounded p-1 text-(--text-muted) hover:bg-(--background)/60 hover:text-(--accent)"
									title="Export folder (.tar.gz)"
								>
									<FolderDown className="h-3 w-3" />
								</button>
								<button
									type="button"
									onClick={() => void handleDelete(entry, dirPath)}
									className="cursor-pointer rounded p-1 text-(--text-muted) hover:bg-(--background)/60 hover:text-[var(--accent-red)]"
									title="Delete folder"
								>
									<Trash2 className="h-3 w-3" />
								</button>
							</div>
						</div>
						{isOpen && (
							<div className="relative">
								<div
									aria-hidden="true"
									className="pointer-events-none absolute top-0 bottom-0 border-l border-(--border)/12"
									style={{ left: `${14 + depth * 14}px` }}
								/>
								{renderTree(entry.path, depth + 1)}
							</div>
						)}
					</div>
				);
			}

			const openRef = openTabs.find((t) => t.path === entry.path);
			const isActiveFile = activeTab?.path === entry.path;
			const isDirtyFile = Boolean(openRef && !openRef.isBinary && openRef.draftContent !== openRef.savedContent);
			const { Icon, colorClass } = getFileIconMeta(entry.name);

			return (
				<div
					key={entry.path}
					className={`group flex items-center justify-between gap-1 rounded-lg pr-1.5 py-1 text-xs transition ${
						isActiveFile ? 'bg-(--accent)/15 text-(--text)' : 'text-(--text) hover:bg-(--foreground)/55'
					}`}
					style={{ paddingLeft: `${22 + depth * 14}px` }}
				>
					<button
						type="button"
						onClick={() => {
							setActiveDirPath(dirPath);
							void openFileInTab(entry.path);
						}}
						className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
					>
						<Icon className={`h-3.5 w-3.5 shrink-0 ${colorClass}`} />
						<span className={`truncate font-mono ${isActiveFile ? 'font-bold' : 'font-normal'}`}>{entry.name}</span>
						{isDirtyFile && <span title="Unsaved changes" className="h-1.5 w-1.5 rounded-full bg-(--accent) shrink-0" />}
					</button>
					<div className="flex items-center gap-1 shrink-0">
						<span className="text-[10.5px] font-mono text-(--text-muted)/70 group-hover:hidden">{formatBytes(entry.sizeBytes)}</span>
						<button
							type="button"
							onClick={() => void handleDelete(entry, dirPath)}
							className="cursor-pointer hidden group-hover:inline-flex rounded p-1 text-(--text-muted) hover:bg-(--background)/60 hover:text-[var(--accent-red)]"
							title="Delete file"
						>
							<Trash2 className="h-3 w-3" />
						</button>
					</div>
				</div>
			);
		});
	};

	const explorerIconBtn =
		'inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-(--text-muted) transition hover:bg-(--foreground)/70 hover:text-(--text)';

	const codeTabs: CodeTab[] = useMemo(
		() =>
			openTabs.map((tab) => {
				const lang = detectCodeLanguage(tab.name);
				const { Icon } = getFileIconMeta(tab.name);
				return {
					id: tab.path,
					label: tab.name,
					language: lang.id,
					code: tab.draftContent,
					icon: Icon,
					dirty: !tab.isBinary && tab.draftContent !== tab.savedContent,
					closable: true,
					readOnly: tab.isBinary,
				};
			}),
		[openTabs]
	);

	const rootEntries = dirCache[''] || [];
	const activeLang = activeTab ? detectCodeLanguage(activeTab.name) : null;
	const activePathSegments = activeTab ? activeTab.path.split('/').filter(Boolean) : [];

	return (
		<>
			<PreventLossConfirmation active={hasDirtyTabs} />

			<div className="rounded-3xl border border-(--border)/12 bg-(--foreground)/65 shadow-sm backdrop-blur-md overflow-hidden flex flex-col">
				{/* VS Code Workbench Split Pane */}
				<div className="grid grid-cols-1 lg:grid-cols-12 min-h-[560px]">
					{/* Left: VS Code Explorer Sidebar */}
					<div
						onDragOver={(e) => {
							e.preventDefault();
							setDragActive(true);
						}}
						onDragLeave={() => setDragActive(false)}
						onDrop={(e) => void handleDrop(e)}
						className={`relative lg:col-span-3 xl:col-span-3 border-b lg:border-b-0 lg:border-r border-(--border)/12 bg-(--background)/35 flex flex-col transition ${
							dragActive ? 'ring-2 ring-inset ring-(--accent) bg-(--accent)/10' : ''
						}`}
					>
						{dragActive && (
							<div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-(--background)/85 backdrop-blur-xs">
								<Upload className="h-6 w-6 text-(--accent)" />
								<span className="text-xs font-bold text-(--text)">Drop files or .zip into /{activeDirPath}</span>
							</div>
						)}

						{/* Root switcher (Workspace | Container) */}
						<div className="flex items-center justify-between gap-2 border-b border-(--border)/10 px-3 py-2.5 bg-(--foreground)/35">
							{rootOptions && rootOptions.length > 1 ? (
								<div className="inline-flex items-center rounded-full border border-(--border)/15 bg-(--background)/55 p-0.5">
									{rootOptions.map((opt) => (
										<button
											key={opt.id}
											type="button"
											onClick={() => setSelectedRoot(opt.id)}
											className={`cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
												selectedRoot === opt.id ? 'bg-(--accent) text-white shadow-sm' : 'text-(--text-muted) hover:text-(--text)'
											}`}
										>
											{opt.label}
										</button>
									))}
								</div>
							) : !fixedRootId && !rootOptions?.length ? (
								<div className="w-full">
									<Selector
										size="sm"
										value={selectedRoot}
										onChange={setSelectedRoot}
										placeholder="Select root..."
										options={roots.map((r) => ({ value: r.id, label: r.label }))}
									/>
								</div>
							) : (
								<span className="text-[11px] font-bold uppercase tracking-wider text-(--text-muted)">
									{selectedRoot.startsWith('container:') ? 'Container' : 'Workspace'}
								</span>
							)}

							<button
								type="button"
								onClick={() => void refreshExpandedTree()}
								title="Refresh explorer"
								className={explorerIconBtn}
							>
								<RefreshCw className={`h-3.5 w-3.5 ${loadingDirs[''] ? 'animate-spin text-(--accent)' : ''}`} />
							</button>
						</div>

						{/* Explorer Section Header + Action Icons */}
						<div className="flex items-center justify-between gap-1 border-b border-(--border)/10 px-3 py-1.5 bg-(--background)/20">
							<button
								type="button"
								onClick={() => setActiveDirPath('')}
								title="Select root folder /"
								className={`cursor-pointer text-[10.5px] font-bold uppercase tracking-wider truncate transition ${
									activeDirPath === '' ? 'text-(--accent)' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								Explorer {activeDirPath ? `· /${activeDirPath}` : ''}
							</button>
							<div className="flex items-center gap-0.5 shrink-0">
								<button type="button" onClick={() => void handleCreateFile()} title="New File" className={explorerIconBtn}>
									<FilePlus className="h-3.5 w-3.5" />
								</button>
								<button type="button" onClick={() => void handleCreateDir()} title="New Folder" className={explorerIconBtn}>
									<FolderPlus className="h-3.5 w-3.5" />
								</button>
								<label title="Upload Files" className={explorerIconBtn}>
									{uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-(--accent)" /> : <Upload className="h-3.5 w-3.5" />}
									<input type="file" multiple disabled={uploading} onChange={handleUpload} className="hidden" />
								</label>
								<label title="Upload & Extract Archive (.zip / .tar.gz)" className={explorerIconBtn}>
									{uploadingArchive ? <Loader2 className="h-3.5 w-3.5 animate-spin text-(--accent)" /> : <FileArchive className="h-3.5 w-3.5" />}
									<input
										type="file"
										accept=".zip,.tar,.tar.gz,.tgz,application/zip,application/gzip,application/x-tar"
										disabled={uploadingArchive}
										onChange={handleUploadArchive}
										className="hidden"
									/>
								</label>
								<button
									type="button"
									onClick={() => void handleDownloadArchive(activeDirPath, activeDirPath ? activeDirPath.split('/').pop() : 'workspace')}
									title="Export Folder (.tar.gz)"
									className={explorerIconBtn}
								>
									<FolderDown className="h-3.5 w-3.5" />
								</button>
							</div>
						</div>

						{/* Container shortcuts if any */}
						{shortcuts.length > 1 && (
							<div className="flex flex-wrap items-center gap-1 border-b border-(--border)/10 px-2.5 py-1.5">
								{shortcuts.map((sc) => (
									<button
										key={sc.path || '/'}
										type="button"
										onClick={() => void handleJumpShortcut(sc.path)}
										className={`cursor-pointer rounded-full px-2 py-0.5 text-[10.5px] font-mono transition ${
											activeDirPath === sc.path
												? 'bg-(--accent)/20 text-(--accent) font-semibold'
												: 'border border-(--border)/12 bg-(--background)/55 text-(--text-muted) hover:text-(--text)'
										}`}
									>
										{sc.label}
									</button>
								))}
							</div>
						)}

						{/* Tree List */}
						<div className="flex-1 overflow-auto p-1.5 space-y-0.5 max-h-[500px]">
							{rootError ? (
								<div className="m-2 rounded-2xl border border-[var(--accent-orange)]/30 bg-[var(--accent-orange)]/10 px-3 py-4 text-center text-xs text-[var(--accent-orange)]">
									{rootError}
								</div>
							) : loadingDirs[''] && rootEntries.length === 0 ? (
								<div className="py-12 flex items-center justify-center gap-2 text-xs text-(--text-muted)">
									<Loader2 className="h-4 w-4 animate-spin text-(--accent)" /> Loading workspace...
								</div>
							) : rootEntries.length === 0 ? (
								<div className="py-12 px-4 text-center space-y-2">
									<FolderOpen className="h-7 w-7 mx-auto text-(--text-muted)/45" />
									<div className="text-xs font-semibold text-(--text)">Empty workspace</div>
									<p className="text-[11px] text-(--text-muted)">Create a file or drag &amp; drop files / .zip here.</p>
								</div>
							) : (
								renderTree('', 0)
							)}
						</div>
					</div>

					{/* Right: Full Edge-to-Edge VS Code CodeBlock Editor */}
					<div className="lg:col-span-9 xl:col-span-9 flex flex-col min-h-[520px] bg-(--background)/20">
						{!activeTab ? (
							<div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-4">
								<div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-(--border)/12 bg-(--foreground)/55 text-(--accent) shadow-sm">
									<FileCode2 className="h-5 w-5" />
								</div>
								<div className="space-y-1">
									<div className="text-sm font-bold text-(--text)">Select a file to open</div>
									<p className="text-xs text-(--text-muted) max-w-sm">
										Click any file in the Explorer to open it as a tab with live syntax highlighting, or create / upload new files.
									</p>
								</div>
								<div className="flex flex-wrap items-center justify-center gap-2 pt-1">
									<Button size="sm" variant="secondary" className="rounded-full" onClick={() => void handleCreateFile()}>
										<FilePlus className="h-3.5 w-3.5" /> New File
									</Button>
									<label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-(--border)/12 bg-(--foreground)/45 px-3 text-xs font-semibold text-(--text) shadow-sm backdrop-blur-md transition hover:border-(--accent)/45 hover:bg-(--foreground)/75">
										<Upload className="h-3.5 w-3.5 text-(--accent)" /> Upload Files
										<input type="file" multiple disabled={uploading} onChange={handleUpload} className="hidden" />
									</label>
								</div>
							</div>
						) : activeTab.isBinary ? (
							<div className="flex-1 flex flex-col">
								<CodeBlock
									fill
									tabs={codeTabs}
									activeId={activeTab.path}
									onTabChange={(tab) => tab.id && setActiveTabPath(tab.id)}
									onTabClose={(tab) => tab.id && void handleCloseTab(tab.id)}
									headerActions={
										<button
											type="button"
											onClick={() => void handleDownload(activeTab)}
											className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-(--text-muted) transition-colors hover:bg-(--foreground)/60 hover:text-(--text)"
										>
											<Download size={13} /> Download
										</button>
									}
									subHeader={
										<div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
											<FileArchive className="h-8 w-8 text-(--text-muted)/50" />
											<div className="text-xs text-(--text-muted)">
												Binary or large file ({formatBytes(activeTab.sizeBytes)}) — download it to inspect locally.
											</div>
											<Button size="sm" variant="secondary" className="rounded-full" onClick={() => void handleDownload(activeTab)}>
												<Download className="h-3.5 w-3.5" /> Download {activeTab.name}
											</Button>
										</div>
									}
								/>
							</div>
						) : (
							<CodeBlock
								fill
								edit
								lineNumbers
								tabs={codeTabs}
								activeId={activeTab.path}
								onTabChange={(tab) => {
									if (tab.id) {
										setActiveTabPath(tab.id);
										setCursorPos({ line: 1, col: 1 });
									}
								}}
								onTabClose={(tab) => {
									if (tab.id) void handleCloseTab(tab.id);
								}}
								onChange={(nextCode, tab) => {
									if (!tab.id) return;
									setOpenTabs((prev) => prev.map((t) => (t.path === tab.id ? { ...t, draftContent: nextCode } : t)));
								}}
								onSave={(tab) => {
									if (tab.id) void saveTabPaths([tab.id]);
								}}
								onCursorChange={setCursorPos}
								headerActions={
									<button
										type="button"
										onClick={() => void handleDownload(activeTab)}
										title="Download file"
										className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-(--text-muted) transition-colors hover:bg-(--foreground)/60 hover:text-(--text)"
									>
										<Download size={13} />
										<span className="hidden sm:inline">Download</span>
									</button>
								}
								subHeader={
									<div className="flex items-center justify-between gap-2 border-b border-(--border)/10 bg-(--background)/40 px-4 py-1.5 font-mono text-[11px] text-(--text-muted) shrink-0">
										<div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
											<span className="text-(--accent)">/</span>
											{activePathSegments.map((seg, i) => (
												<React.Fragment key={`${seg}-${i}`}>
													{i > 0 && <ChevronRight className="h-3 w-3 shrink-0 opacity-50" />}
													<span className={i === activePathSegments.length - 1 ? 'text-(--text) font-semibold' : ''}>{seg}</span>
												</React.Fragment>
											))}
										</div>
										<span className="shrink-0 opacity-75">{formatBytes(activeTab.sizeBytes)}</span>
									</div>
								}
							/>
						)}
					</div>
				</div>

				{/* VS Code Bottom Status Bar */}
				<div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border)/12 bg-(--foreground)/55 px-4 py-1.5 font-mono text-[11px] text-(--text-muted)">
					<div className="flex items-center gap-3 min-w-0">
						<span className="font-semibold text-(--accent)">{selectedRoot.startsWith('container:') ? 'Container' : 'Workspace'}</span>
						<span className="truncate">/{activeTab ? activeTab.path : activeDirPath}</span>
						{hasDirtyTabs && (
							<span className="text-(--accent) font-semibold">
								● {dirtyTabs.length} unsaved {dirtyTabs.length === 1 ? 'file' : 'files'}
							</span>
						)}
					</div>
					<div className="flex items-center gap-3 shrink-0">
						{activeTab && !activeTab.isBinary && (
							<>
								<span>
									Ln {cursorPos.line}, Col {cursorPos.col}
								</span>
								<span>UTF-8</span>
								<span>{activeLang?.label}</span>
							</>
						)}
						<span className="hidden sm:inline opacity-70">Drag &amp; drop to upload</span>
					</div>
				</div>
			</div>
		</>
	);
}
