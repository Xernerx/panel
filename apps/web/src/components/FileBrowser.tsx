/** @format */

import React, { useEffect, useState } from 'react';
import { ChevronRight, Download, FileArchive, FileCode2, FilePlus, Folder, FolderDown, FolderPlus, Loader2, RefreshCw, Save, Trash2, Upload } from 'lucide-react';
import type { FileContentResponse, FileEntry, FileListResponse, FileRoot } from '@xernerx/panel-shared';
import { apiFetch, formatBytes, getStoredToken } from '../lib/api';
import { Button } from './suite/primitives';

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
	const [roots, setRoots] = useState<FileRoot[]>([]);
	const [selectedRoot, setSelectedRoot] = useState<string>(fixedRootId || rootOptions?.[0]?.id || '');
	const [shortcuts, setShortcuts] = useState<Array<{ label: string; path: string }>>([]);
	const [currentPath, setCurrentPath] = useState('');
	const [entries, setEntries] = useState<FileEntry[]>([]);
	const [loadingDir, setLoadingDir] = useState(false);
	const [dirError, setDirError] = useState<string | null>(null);
	const [openFile, setOpenFile] = useState<FileContentResponse | null>(null);
	const [draftContent, setDraftContent] = useState('');
	const [dirty, setDirty] = useState(false);
	const [saving, setSaving] = useState(false);
	const [uploadingArchive, setUploadingArchive] = useState(false);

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

	const loadDir = async (rootId: string, dirPath: string) => {
		if (!rootId) return;
		setLoadingDir(true);
		setDirError(null);
		try {
			const res = await apiFetch<FileListResponse>(`/api/v1/files/list?rootId=${encodeURIComponent(rootId)}&path=${encodeURIComponent(dirPath)}`);
			setCurrentPath(res.path);
			setEntries(res.entries);
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to list directory';
			setDirError(msg);
			setEntries([]);
		} finally {
			setLoadingDir(false);
		}
	};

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
		setOpenFile(null);
		setDirty(false);
		setShortcuts([]);
		void loadDir(selectedRoot, '');
		if (selectedRoot.startsWith('container:')) {
			void apiFetch<{ shortcuts: Array<{ label: string; path: string }> }>(`/api/v1/files/shortcuts?rootId=${encodeURIComponent(selectedRoot)}`)
				.then((r) => setShortcuts(r.shortcuts || []))
				.catch(() => {});
		}
	}, [selectedRoot]);

	const handleOpenEntry = async (entry: FileEntry) => {
		if (entry.kind === 'directory') {
			void loadDir(selectedRoot, entry.path);
			return;
		}
		try {
			const file = await apiFetch<FileContentResponse>(`/api/v1/files/read?rootId=${encodeURIComponent(selectedRoot)}&path=${encodeURIComponent(entry.path)}`);
			setOpenFile(file);
			setDraftContent(file.content ?? '');
			setDirty(false);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to read file');
		}
	};

	const handleSave = async () => {
		if (!openFile || openFile.isBinary) return;
		setSaving(true);
		try {
			await apiFetch('/api/v1/files/write', {
				method: 'PUT',
				body: JSON.stringify({ rootId: selectedRoot, path: openFile.path, content: draftContent }),
			});
			setDirty(false);
			notify('ok', `Saved ${openFile.name}`);
			void loadDir(selectedRoot, currentPath);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Save failed');
		} finally {
			setSaving(false);
		}
	};

	const handleDownload = async () => {
		if (!openFile) return;
		try {
			const token = getStoredToken();
			const res = await fetch(`/api/v1/files/download?rootId=${encodeURIComponent(selectedRoot)}&path=${encodeURIComponent(openFile.path)}`, {
				credentials: 'include',
				headers: token ? { Authorization: `Bearer ${token}` } : undefined,
			});
			if (!res.ok) throw new Error(`Download failed (${res.status})`);
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = openFile.name;
			a.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Download failed');
		}
	};

	const handleCreateFile = async () => {
		const name = window.prompt('New file name (e.g. config.json):');
		if (!name?.trim()) return;
		const rel = currentPath ? `${currentPath}/${name.trim()}` : name.trim();
		try {
			await apiFetch('/api/v1/files/write', {
				method: 'PUT',
				body: JSON.stringify({ rootId: selectedRoot, path: rel, content: '' }),
			});
			await loadDir(selectedRoot, currentPath);
			notify('ok', `Created ${name.trim()}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Create file failed');
		}
	};

	const handleCreateDir = async () => {
		const name = window.prompt('New folder name:');
		if (!name?.trim()) return;
		const rel = currentPath ? `${currentPath}/${name.trim()}` : name.trim();
		try {
			await apiFetch('/api/v1/files/mkdir', {
				method: 'POST',
				body: JSON.stringify({ rootId: selectedRoot, path: rel }),
			});
			await loadDir(selectedRoot, currentPath);
			notify('ok', `Created folder ${name.trim()}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Create folder failed');
		}
	};

	const handleDelete = async (entry: FileEntry) => {
		if (!window.confirm(`Delete "${entry.name}"?`)) return;
		try {
			await apiFetch(`/api/v1/files?rootId=${encodeURIComponent(selectedRoot)}&path=${encodeURIComponent(entry.path)}`, {
				method: 'DELETE',
			});
			if (openFile?.path === entry.path) setOpenFile(null);
			await loadDir(selectedRoot, currentPath);
			notify('ok', `Deleted ${entry.name}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Delete failed');
		}
	};

	const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(e.target.files || []);
		if (files.length === 0 || !selectedRoot) return;
		let uploaded = 0;
		try {
			for (const file of files) {
				const form = new FormData();
				form.append('file', file);
				await apiFetch(`/api/v1/files/upload?rootId=${encodeURIComponent(selectedRoot)}&dir=${encodeURIComponent(currentPath)}`, {
					method: 'POST',
					body: form,
				});
				uploaded += 1;
			}
			await loadDir(selectedRoot, currentPath);
			notify('ok', uploaded === 1 ? `Uploaded ${files[0]!.name}` : `Uploaded ${uploaded} files`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Upload failed');
		}
		e.target.value = '';
	};

	const handleUploadArchive = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (!file || !selectedRoot) return;
		setUploadingArchive(true);
		const form = new FormData();
		form.append('file', file);
		try {
			const res = await apiFetch<{ ok: boolean; extractedFiles: number; extractedDirs: number }>(
				`/api/v1/files/upload-archive?rootId=${encodeURIComponent(selectedRoot)}&dir=${encodeURIComponent(currentPath)}`,
				{
					method: 'POST',
					body: form,
				}
			);
			await loadDir(selectedRoot, currentPath);
			notify('ok', `Extracted ${res.extractedFiles} file${res.extractedFiles === 1 ? '' : 's'} from ${file.name}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Archive extraction failed');
		} finally {
			setUploadingArchive(false);
		}
		e.target.value = '';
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

	const breadcrumbs = currentPath ? currentPath.split('/') : [];
	const iconBtn = 'cursor-pointer p-1.5 rounded-lg text-(--text-muted) transition hover:bg-(--foreground)/50 hover:text-(--text)';

	return (
		<div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
			{/* Left: Flat Directory Tree */}
			<div className="lg:col-span-5 lg:border-r lg:border-(--border)/10 lg:pr-4 flex flex-col">
				<div className="pb-2.5 border-b border-(--border)/10 flex flex-wrap items-center justify-between gap-2">
					{rootOptions && rootOptions.length > 1 ? (
						<div className="flex items-center gap-1">
							{rootOptions.map((opt) => (
								<button
									key={opt.id}
									type="button"
									onClick={() => setSelectedRoot(opt.id)}
									className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
										selectedRoot === opt.id ? 'bg-(--accent)/20 text-(--accent)' : 'text-(--text-muted) hover:text-(--text)'
									}`}
								>
									{opt.label}
								</button>
							))}
						</div>
					) : !fixedRootId && !rootOptions?.length ? (
						<select
							value={selectedRoot}
							onChange={(e) => setSelectedRoot(e.target.value)}
							className="rounded-xl border border-(--border)/15 bg-(--background)/80 px-2.5 py-1.5 text-xs text-(--text) focus:outline-none focus:border-(--accent)"
						>
							{roots.length === 0 && <option value="">No services or files yet</option>}
							{roots.map((r) => (
								<option key={r.id} value={r.id}>
									{r.label}
								</option>
							))}
						</select>
					) : (
						<span className="text-xs font-semibold text-(--text-muted)">{selectedRoot.startsWith('container:') ? 'Container Filesystem' : 'Workspace'}</span>
					)}

					<div className="flex items-center gap-0.5">
						<button type="button" onClick={handleCreateFile} title="New File" className={iconBtn}>
							<FilePlus className="h-3.5 w-3.5" />
						</button>
						<button type="button" onClick={handleCreateDir} title="New Folder" className={iconBtn}>
							<FolderPlus className="h-3.5 w-3.5" />
						</button>
						<label title="Upload File(s)" className={iconBtn}>
							<Upload className="h-3.5 w-3.5" />
							<input type="file" multiple onChange={handleUpload} className="hidden" />
						</label>
						<label title="Upload & Extract Archive (.zip / .tar.gz)" className={iconBtn}>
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
							onClick={() => void handleDownloadArchive(currentPath, currentPath ? currentPath.split('/').pop() : 'workspace')}
							title="Download Current Folder (.tar.gz)"
							className={iconBtn}
						>
							<FolderDown className="h-3.5 w-3.5" />
						</button>
						<button type="button" onClick={() => void loadDir(selectedRoot, currentPath)} title="Refresh" className={iconBtn}>
							<RefreshCw className={`h-3.5 w-3.5 ${loadingDir ? 'animate-spin text-(--accent)' : ''}`} />
						</button>
					</div>
				</div>

				{/* Quick-jump paths for containers (WorkingDir & Volumes) */}
				{shortcuts.length > 1 && (
					<div className="py-2 border-b border-(--border)/8 flex flex-wrap items-center gap-1.5">
						{shortcuts.map((sc) => (
							<button
								key={sc.path || '/'}
								type="button"
								onClick={() => void loadDir(selectedRoot, sc.path)}
								className={`cursor-pointer rounded-lg px-2 py-0.5 text-[11px] font-mono transition ${
									currentPath === sc.path ? 'bg-(--accent)/20 text-(--accent)' : 'bg-(--foreground)/45 text-(--text-muted) hover:text-(--text)'
								}`}
							>
								{sc.label}
							</button>
						))}
					</div>
				)}

				{/* Breadcrumbs */}
				<div className="py-2 border-b border-(--border)/8 flex items-center gap-1 text-xs font-mono overflow-x-auto">
					<button type="button" onClick={() => void loadDir(selectedRoot, '')} className="cursor-pointer text-(--accent) hover:underline">
						/
					</button>
					{breadcrumbs.map((seg, i) => {
						const target = breadcrumbs.slice(0, i + 1).join('/');
						return (
							<React.Fragment key={target}>
								<ChevronRight className="h-3 w-3 text-(--text-muted)/60 shrink-0" />
								<button type="button" onClick={() => void loadDir(selectedRoot, target)} className="cursor-pointer text-(--text-muted) hover:text-(--text)">
									{seg}
								</button>
							</React.Fragment>
						);
					})}
				</div>

				{/* Entries */}
				<div className="divide-y divide-(--border)/8 max-h-[480px] overflow-auto">
					{currentPath && (
						<button
							type="button"
							onClick={() => void loadDir(selectedRoot, breadcrumbs.slice(0, -1).join('/'))}
							className="w-full cursor-pointer flex items-center gap-2.5 px-2 py-2 text-xs text-(--text-muted) hover:bg-(--foreground)/35 rounded-lg text-left"
						>
							<Folder className="h-3.5 w-3.5 text-(--text-muted)" /> ..
						</button>
					)}
					{loadingDir && entries.length === 0 ? (
						<div className="py-10 flex items-center justify-center gap-2 text-xs text-(--text-muted)">
							<Loader2 className="h-3.5 w-3.5 animate-spin text-(--accent)" /> Loading...
						</div>
					) : dirError ? (
						<div className="py-8 px-2 text-center text-xs text-[var(--accent-orange)]">{dirError}</div>
					) : entries.length === 0 ? (
						<div className="py-8 text-center text-xs text-(--text-muted)">Empty directory</div>
					) : (
						entries.map((entry) => (
							<div
								key={entry.path}
								className={`group flex items-center justify-between gap-2 px-2 py-2 text-xs rounded-lg hover:bg-(--foreground)/35 ${
									openFile?.path === entry.path ? 'bg-(--accent)/15' : ''
								}`}
							>
								<button type="button" onClick={() => void handleOpenEntry(entry)} className="flex cursor-pointer items-center gap-2.5 min-w-0 flex-1 text-left">
									{entry.kind === 'directory' ? (
										<Folder className="h-3.5 w-3.5 text-(--accent) shrink-0" />
									) : (
										<FileCode2 className="h-3.5 w-3.5 text-(--text-muted) shrink-0" />
									)}
									<span className="truncate font-mono text-(--text)">{entry.name}</span>
								</button>
								<div className="flex items-center gap-1.5 shrink-0">
									{entry.kind === 'file' && <span className="text-[11px] font-mono text-(--text-muted)">{formatBytes(entry.sizeBytes)}</span>}
									{entry.kind === 'directory' && (
										<button
											type="button"
											onClick={() => void handleDownloadArchive(entry.path, entry.name)}
											className="cursor-pointer opacity-0 group-hover:opacity-100 p-1 rounded text-(--text-muted) hover:text-(--accent) transition"
											title="Download Folder (.tar.gz)"
										>
											<FolderDown className="h-3.5 w-3.5" />
										</button>
									)}
									<button
										type="button"
										onClick={() => void handleDelete(entry)}
										className="cursor-pointer opacity-0 group-hover:opacity-100 p-1 rounded text-(--text-muted) hover:text-[var(--accent-red)] transition"
										title="Delete"
									>
										<Trash2 className="h-3.5 w-3.5" />
									</button>
								</div>
							</div>
						))
					)}
				</div>
			</div>

			{/* Right: File Editor */}
			<div className="lg:col-span-7 flex flex-col min-h-[420px]">
				{!openFile ? (
					<div className="flex-1 flex flex-col items-center justify-center text-xs text-(--text-muted) p-8 gap-2">
						<FileCode2 className="h-6 w-6 opacity-40" />
						<span>Select a file on the left to inspect or edit it.</span>
					</div>
				) : (
					<>
						<div className="pb-2.5 border-b border-(--border)/10 flex items-center justify-between gap-2">
							<div className="min-w-0">
								<div className="font-mono text-xs font-semibold text-(--text) truncate">
									/{openFile.path} {dirty && <span className="text-[var(--accent-orange)]">• unsaved</span>}
								</div>
								<div className="text-[11px] text-(--text-muted)">{formatBytes(openFile.sizeBytes)}</div>
							</div>
							<div className="flex items-center gap-1.5">
								<Button size="sm" variant="ghost" onClick={() => void handleDownload()}>
									<Download className="h-3.5 w-3.5" /> Download
								</Button>
								{!openFile.isBinary && (
									<Button size="sm" disabled={saving || !dirty} loading={saving} onClick={() => void handleSave()}>
										<Save className="h-3.5 w-3.5" /> Save
									</Button>
								)}
							</div>
						</div>
						{openFile.isBinary ? (
							<div className="flex-1 flex items-center justify-center text-xs text-(--text-muted) p-8">
								Binary or large file ({formatBytes(openFile.sizeBytes)}) — use Download to inspect locally.
							</div>
						) : (
							<textarea
								value={draftContent}
								onChange={(e) => {
									setDraftContent(e.target.value);
									setDirty(true);
								}}
								onKeyDown={(e) => {
									if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
										e.preventDefault();
										void handleSave();
									}
								}}
								spellCheck={false}
								className="mt-3 flex-1 w-full rounded-2xl border border-(--border)/12 bg-(--background)/65 p-4 font-mono text-xs text-(--text) leading-relaxed focus:outline-none focus:border-(--accent)/50 resize-none min-h-[400px]"
							/>
						)}
					</>
				)}
			</div>
		</div>
	);
}
