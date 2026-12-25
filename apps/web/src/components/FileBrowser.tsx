import React, { useEffect, useState } from 'react';
import { ChevronRight, Download, FileCode2, FilePlus, Folder, FolderPlus, RefreshCw, Save, Trash2, Upload } from 'lucide-react';
import type { FileContentResponse, FileEntry, FileListResponse, FileRoot } from '@xernerx/panel-shared';
import { apiFetch, formatBytes } from '../lib/api';

export function FileBrowser({ fixedRootId, notify }: { fixedRootId?: string; notify: (type: 'ok' | 'err', text: string) => void }) {
	const [roots, setRoots] = useState<FileRoot[]>([]);
	const [selectedRoot, setSelectedRoot] = useState<string>(fixedRootId || '');
	const [currentPath, setCurrentPath] = useState('');
	const [entries, setEntries] = useState<FileEntry[]>([]);
	const [openFile, setOpenFile] = useState<FileContentResponse | null>(null);
	const [draftContent, setDraftContent] = useState('');
	const [dirty, setDirty] = useState(false);
	const [saving, setSaving] = useState(false);

	const loadRoots = async () => {
		try {
			const res = await apiFetch<{ roots: FileRoot[] }>('/api/v1/files/roots');
			setRoots(res.roots);
			if (!fixedRootId && !selectedRoot && res.roots[0]) {
				setSelectedRoot(res.roots[0].id);
			}
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to list file roots');
		}
	};

	const loadDir = async (rootId: string, dirPath: string) => {
		if (!rootId) return;
		try {
			const res = await apiFetch<FileListResponse>(`/api/v1/files/list?rootId=${encodeURIComponent(rootId)}&path=${encodeURIComponent(dirPath)}`);
			setCurrentPath(res.path);
			setEntries(res.entries);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to list directory');
		}
	};

	useEffect(() => {
		if (fixedRootId) {
			setSelectedRoot(fixedRootId);
		} else {
			void loadRoots();
		}
	}, [fixedRootId]);

	useEffect(() => {
		if (selectedRoot) {
			setOpenFile(null);
			setDirty(false);
			void loadDir(selectedRoot, '');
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

	const handleCreateFile = async () => {
		const name = window.prompt('New file name (e.g. docker-compose.override.yml):');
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
		const file = e.target.files?.[0];
		if (!file || !selectedRoot) return;
		const form = new FormData();
		form.append('file', file);
		try {
			await apiFetch(`/api/v1/files/upload?rootId=${encodeURIComponent(selectedRoot)}&dir=${encodeURIComponent(currentPath)}`, {
				method: 'POST',
				body: form,
			});
			await loadDir(selectedRoot, currentPath);
			notify('ok', `Uploaded ${file.name}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Upload failed');
		}
		e.target.value = '';
	};

	const breadcrumbs = currentPath ? currentPath.split('/') : [];

	return (
		<div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
			{/* Left: Directory Tree & Controls */}
			<div className="lg:col-span-5 glass-card rounded-2xl overflow-hidden flex flex-col">
				<div className="p-3 border-b border-white/10 flex flex-wrap items-center justify-between gap-2">
					{!fixedRootId ? (
						<select
							value={selectedRoot}
							onChange={(e) => setSelectedRoot(e.target.value)}
							className="rounded-xl border border-white/10 bg-[#14141c] px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#8b7cf6]"
						>
							{roots.length === 0 && <option value="">No projects or mounts yet</option>}
							{roots.map((r) => (
								<option key={r.id} value={r.id}>
									[{r.kind}] {r.label}
								</option>
							))}
						</select>
					) : (
						<span className="text-xs font-semibold text-zinc-200">Project Workspace</span>
					)}
					<div className="flex items-center gap-1">
						<button type="button" onClick={handleCreateFile} title="New File" className="p-1.5 rounded-lg border border-white/10 hover:bg-white/5">
							<FilePlus className="h-3.5 w-3.5" />
						</button>
						<button type="button" onClick={handleCreateDir} title="New Folder" className="p-1.5 rounded-lg border border-white/10 hover:bg-white/5">
							<FolderPlus className="h-3.5 w-3.5" />
						</button>
						<label title="Upload File" className="p-1.5 rounded-lg border border-white/10 hover:bg-white/5 cursor-pointer">
							<Upload className="h-3.5 w-3.5" />
							<input type="file" onChange={handleUpload} className="hidden" />
						</label>
						<button
							type="button"
							onClick={() => void loadDir(selectedRoot, currentPath)}
							title="Refresh"
							className="p-1.5 rounded-lg border border-white/10 hover:bg-white/5"
						>
							<RefreshCw className="h-3.5 w-3.5" />
						</button>
					</div>
				</div>

				{/* Breadcrumbs */}
				<div className="px-3 py-2 border-b border-white/5 bg-black/20 flex items-center gap-1 text-xs font-mono overflow-x-auto">
					<button type="button" onClick={() => void loadDir(selectedRoot, '')} className="text-[#a78bfa] hover:underline">
						/
					</button>
					{breadcrumbs.map((seg, i) => {
						const target = breadcrumbs.slice(0, i + 1).join('/');
						return (
							<React.Fragment key={target}>
								<ChevronRight className="h-3 w-3 text-zinc-600 shrink-0" />
								<button type="button" onClick={() => void loadDir(selectedRoot, target)} className="text-zinc-300 hover:text-white">
									{seg}
								</button>
							</React.Fragment>
						);
					})}
				</div>

				{/* Entries */}
				<div className="divide-y divide-white/5 max-h-[460px] overflow-auto">
					{currentPath && (
						<button
							type="button"
							onClick={() => void loadDir(selectedRoot, breadcrumbs.slice(0, -1).join('/'))}
							className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-zinc-400 hover:bg-white/[0.03] text-left"
						>
							<Folder className="h-4 w-4 text-zinc-500" /> ..
						</button>
					)}
					{entries.length === 0 ? (
						<div className="p-6 text-center text-xs text-[var(--muted)]">Empty directory</div>
					) : (
						entries.map((entry) => (
							<div
								key={entry.path}
								className={`flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-white/[0.04] ${
									openFile?.path === entry.path ? 'bg-[#8b7cf6]/15' : ''
								}`}
							>
								<button type="button" onClick={() => void handleOpenEntry(entry)} className="flex items-center gap-2.5 min-w-0 flex-1 text-left">
									{entry.kind === 'directory' ? <Folder className="h-4 w-4 text-[#a78bfa] shrink-0" /> : <FileCode2 className="h-4 w-4 text-zinc-400 shrink-0" />}
									<span className="truncate font-mono">{entry.name}</span>
								</button>
								<div className="flex items-center gap-2 shrink-0">
									{entry.kind === 'file' && <span className="text-[11px] text-zinc-500">{formatBytes(entry.sizeBytes)}</span>}
									<button type="button" onClick={() => void handleDelete(entry)} className="p-1 rounded text-zinc-500 hover:text-rose-400" title="Delete">
										<Trash2 className="h-3.5 w-3.5" />
									</button>
								</div>
							</div>
						))
					)}
				</div>
			</div>

			{/* Right: File Editor */}
			<div className="lg:col-span-7 glass-card rounded-2xl overflow-hidden flex flex-col min-h-[420px]">
				{!openFile ? (
					<div className="flex-1 flex flex-col items-center justify-center text-xs text-[var(--muted)] p-8 gap-2">
						<FileCode2 className="h-7 w-7 opacity-40" />
						<span>Select a file on the left to inspect or edit it.</span>
					</div>
				) : (
					<>
						<div className="px-4 py-2.5 border-b border-white/10 flex items-center justify-between gap-2">
							<div className="min-w-0">
								<div className="font-mono text-xs font-semibold truncate">
									{openFile.path} {dirty && <span className="text-amber-400">• unsaved</span>}
								</div>
								<div className="text-[11px] text-zinc-500">{formatBytes(openFile.sizeBytes)}</div>
							</div>
							<div className="flex items-center gap-2">
								<a
									href={`/api/v1/files/download?rootId=${encodeURIComponent(selectedRoot)}&path=${encodeURIComponent(openFile.path)}`}
									className="inline-flex items-center gap-1 rounded-xl border border-white/10 px-2.5 py-1.5 text-xs hover:bg-white/5"
								>
									<Download className="h-3.5 w-3.5" /> Download
								</a>
								{!openFile.isBinary && (
									<button
										type="button"
										disabled={saving || !dirty}
										onClick={() => void handleSave()}
										className="inline-flex items-center gap-1.5 rounded-xl bg-[#8b7cf6] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7c6bf0] disabled:opacity-40"
									>
										<Save className="h-3.5 w-3.5" /> {saving ? 'Saving...' : 'Save'}
									</button>
								)}
							</div>
						</div>
						{openFile.isBinary ? (
							<div className="flex-1 flex items-center justify-center text-xs text-[var(--muted)] p-8">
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
								className="flex-1 w-full bg-[#0b0b10] p-4 font-mono text-xs text-zinc-100 leading-relaxed focus:outline-none resize-none min-h-[380px]"
							/>
						)}
					</>
				)}
			</div>
		</div>
	);
}
