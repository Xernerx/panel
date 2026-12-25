/** @format */

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Download, Eye, EyeOff, Lock, Plus, Rocket, Trash2, Upload } from 'lucide-react';
import { parseDotEnv, type EnvScope, type EnvVariableView } from '@xernerx/panel-shared';
import { apiFetch } from '../lib/api';
import { Button, Input, Modal } from './suite/primitives';

export function EnvEditor({
	serviceId,
	envDirtySince,
	onChanged,
	onRedeploy,
	notify,
}: {
	serviceId: string;
	envDirtySince?: string | null;
	onChanged: () => void;
	onRedeploy?: () => void;
	notify: (type: 'ok' | 'err', text: string) => void;
}) {
	const [vars, setVars] = useState<EnvVariableView[]>([]);
	const [revealedValues, setRevealedValues] = useState<Record<string, string>>({});
	const [loading, setLoading] = useState(true);

	const [newKey, setNewKey] = useState('');
	const [newValue, setNewValue] = useState('');
	const [newScope, setNewScope] = useState<EnvScope>('both');
	const [newSecret, setNewSecret] = useState(true);
	const [saving, setSaving] = useState(false);

	const [showImport, setShowImport] = useState(false);
	const [importText, setImportText] = useState('');
	const [copiedId, setCopiedId] = useState<string | null>(null);

	const load = async () => {
		setLoading(true);
		try {
			const res = await apiFetch<{ variables: EnvVariableView[] }>(`/api/v1/services/${serviceId}/env`);
			setVars(res.variables);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load env vars');
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		setRevealedValues({});
		void load();
	}, [serviceId]);

	const handleAddSingle = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!newKey.trim()) return;
		setSaving(true);
		try {
			const res = await apiFetch<{ variables: EnvVariableView[] }>(`/api/v1/services/${serviceId}/env`, {
				method: 'PUT',
				body: JSON.stringify({
					items: [{ key: newKey.trim(), value: newValue, secret: newSecret, scope: newScope }],
				}),
			});
			setVars(res.variables);
			setNewKey('');
			setNewValue('');
			onChanged();
			notify('ok', `Saved ${newKey.trim()}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to save variable');
		} finally {
			setSaving(false);
		}
	};

	const handlePasteIntoKey = async (e: React.ClipboardEvent<HTMLInputElement>) => {
		const pasted = e.clipboardData.getData('text');
		if (!pasted.includes('=')) return;
		const parsed = parseDotEnv(pasted);
		if (parsed.length === 0) return;

		e.preventDefault();
		if (parsed.length === 1) {
			setNewKey(parsed[0]!.key);
			setNewValue(parsed[0]!.value);
			return;
		}

		setSaving(true);
		try {
			const res = await apiFetch<{ imported: number; variables: EnvVariableView[] }>(`/api/v1/services/${serviceId}/env/import`, {
				method: 'POST',
				body: JSON.stringify({ content: pasted, defaultSecret: newSecret, defaultScope: newScope, overwrite: true }),
			});
			setVars(res.variables);
			onChanged();
			notify('ok', `Imported ${res.imported} variable(s) from clipboard`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Bulk paste failed');
		} finally {
			setSaving(false);
		}
	};

	const handleBulkImport = async () => {
		if (!importText.trim()) return;
		setSaving(true);
		try {
			const res = await apiFetch<{ imported: number; variables: EnvVariableView[] }>(`/api/v1/services/${serviceId}/env/import`, {
				method: 'POST',
				body: JSON.stringify({ content: importText, defaultSecret: newSecret, defaultScope: newScope, overwrite: true }),
			});
			setVars(res.variables);
			setImportText('');
			setShowImport(false);
			onChanged();
			notify('ok', `Imported ${res.imported} variable(s)`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Import failed');
		} finally {
			setSaving(false);
		}
	};

	const handleExport = async () => {
		try {
			const res = await apiFetch<{ filename: string; content: string }>(`/api/v1/services/${serviceId}/env/export`);
			const blob = new Blob([res.content], { type: 'text/plain;charset=utf-8' });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = res.filename;
			a.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Export failed');
		}
	};

	const handleToggleReveal = async (v: EnvVariableView) => {
		if (revealedValues[v.id] !== undefined) {
			setRevealedValues((prev) => {
				const next = { ...prev };
				delete next[v.id];
				return next;
			});
			return;
		}
		try {
			const res = await apiFetch<{ variable: EnvVariableView }>(`/api/v1/services/${serviceId}/env/${v.id}/reveal`, { method: 'POST' });
			setRevealedValues((prev) => ({ ...prev, [v.id]: res.variable.value }));
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to reveal secret');
		}
	};

	const handleCopy = async (v: EnvVariableView) => {
		let val = revealedValues[v.id] ?? v.value;
		if (v.masked && revealedValues[v.id] === undefined) {
			try {
				const res = await apiFetch<{ variable: EnvVariableView }>(`/api/v1/services/${serviceId}/env/${v.id}/reveal`, { method: 'POST' });
				val = res.variable.value;
			} catch {
				return;
			}
		}
		await navigator.clipboard.writeText(val);
		setCopiedId(v.id);
		setTimeout(() => setCopiedId(null), 1500);
	};

	const handleDelete = async (v: EnvVariableView) => {
		try {
			await apiFetch(`/api/v1/services/${serviceId}/env/${v.id}`, { method: 'DELETE' });
			setVars((prev) => prev.filter((item) => item.id !== v.id));
			onChanged();
			notify('ok', `Deleted ${v.key}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Delete failed');
		}
	};

	return (
		<div className="space-y-5">
			{envDirtySince && (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent-orange)]/35 bg-[var(--accent-orange)]/10 px-4 py-2.5 text-(--text)">
					<div className="flex items-center gap-2 text-xs">
						<AlertTriangle className="h-4 w-4 shrink-0 text-[var(--accent-orange)]" />
						<span>Environment variables changed — redeploy to apply.</span>
					</div>
					{onRedeploy && (
						<Button size="sm" onClick={onRedeploy}>
							<Rocket className="h-3.5 w-3.5" /> Redeploy
						</Button>
					)}
				</div>
			)}

			{/* Flat inline add row */}
			<form onSubmit={handleAddSingle} className="space-y-2.5 pb-5 border-b border-(--border)/12">
				<div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
					<div className="md:col-span-4">
						<Input value={newKey} onChange={(e) => setNewKey(e.target.value)} onPaste={handlePasteIntoKey} placeholder="KEY (or paste .env)" className="font-mono" />
					</div>
					<div className="md:col-span-5">
						<Input value={newValue} onChange={(e) => setNewValue(e.target.value)} placeholder="Value" type={newSecret ? 'password' : 'text'} className="font-mono" />
					</div>
					<div className="md:col-span-3 flex gap-2">
						<select
							value={newScope}
							onChange={(e) => setNewScope(e.target.value as EnvScope)}
							className="h-10 flex-1 rounded-2xl border border-(--border)/15 bg-(--background)/70 px-3 text-xs text-(--text) focus:border-(--accent) focus:outline-none"
						>
							<option value="both">Build + Runtime</option>
							<option value="runtime">Runtime</option>
							<option value="build">Build</option>
						</select>
						<Button type="submit" size="md" disabled={saving || !newKey.trim()} loading={saving}>
							<Plus className="h-4 w-4" />
						</Button>
					</div>
				</div>

				<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
					<label className="inline-flex items-center gap-2 text-(--text-muted) cursor-pointer select-none">
						<input type="checkbox" checked={newSecret} onChange={(e) => setNewSecret(e.target.checked)} className="accent-(--accent)" />
						<Lock className="h-3 w-3 text-(--accent)" /> Encrypted secret
					</label>
					<div className="flex items-center gap-1">
						<Button type="button" size="sm" variant="ghost" onClick={() => setShowImport(true)}>
							<Upload className="h-3.5 w-3.5" /> Import .env
						</Button>
						<Button type="button" size="sm" variant="ghost" onClick={handleExport}>
							<Download className="h-3.5 w-3.5" /> Export .env
						</Button>
					</div>
				</div>
			</form>

			{/* Flat hairline-divided variable rows */}
			{loading ? (
				<div className="py-8 text-center text-xs text-(--text-muted)">Loading variables...</div>
			) : vars.length === 0 ? (
				<div className="py-10 text-center text-xs text-(--text-muted)">No environment variables yet. Add one above or paste a .env block into KEY.</div>
			) : (
				<div className="divide-y divide-(--border)/10">
					{vars.map((v) => {
						const revealed = revealedValues[v.id];
						const displayVal = revealed !== undefined ? revealed : v.value;
						return (
							<div key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-3 px-2 -mx-2 rounded-xl hover:bg-(--foreground)/30">
								<div className="min-w-0 flex-1 space-y-0.5">
									<div className="flex items-center gap-2">
										<span className="font-mono text-xs font-bold text-(--text)">{v.key}</span>
										<span className="text-[10.5px] font-mono text-(--accent)">{v.scope}</span>
										{v.secret && <Lock className="h-3 w-3 text-(--text-muted)" />}
									</div>
									<div className="font-mono text-xs text-(--text-muted) truncate max-w-xl">{displayVal || '(empty)'}</div>
								</div>
								<div className="flex items-center gap-1">
									{v.secret && (
										<button
											type="button"
											onClick={() => void handleToggleReveal(v)}
											title={revealed !== undefined ? 'Hide' : 'Reveal'}
											className="cursor-pointer p-1.5 rounded-lg text-(--text-muted) hover:bg-(--foreground)/50 hover:text-(--text)"
										>
											{revealed !== undefined ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
										</button>
									)}
									<button
										type="button"
										onClick={() => void handleCopy(v)}
										title="Copy"
										className="cursor-pointer p-1.5 rounded-lg text-(--text-muted) hover:bg-(--foreground)/50 hover:text-(--text)"
									>
										{copiedId === v.id ? <Check className="h-3.5 w-3.5 text-[var(--accent-green)]" /> : <Copy className="h-3.5 w-3.5" />}
									</button>
									<button
										type="button"
										onClick={() => void handleDelete(v)}
										title="Delete"
										className="cursor-pointer p-1.5 rounded-lg text-(--text-muted) hover:bg-(--foreground)/50 hover:text-[var(--accent-red)]"
									>
										<Trash2 className="h-3.5 w-3.5" />
									</button>
								</div>
							</div>
						);
					})}
				</div>
			)}

			<Modal open={showImport} onClose={() => setShowImport(false)} title="Import .env" subtitle="Paste your .env file contents below.">
				<div className="space-y-4">
					<textarea
						value={importText}
						onChange={(e) => setImportText(e.target.value)}
						rows={8}
						placeholder={'API_KEY="sk-..."\nNODE_ENV=production'}
						className="w-full rounded-2xl border border-(--border)/15 bg-(--background)/65 p-3.5 text-xs font-mono text-(--text) focus:outline-none focus:border-(--accent)"
					/>
					<div className="flex justify-end gap-2">
						<Button type="button" size="sm" variant="ghost" onClick={() => setShowImport(false)}>
							Cancel
						</Button>
						<Button type="button" size="sm" disabled={saving || !importText.trim()} loading={saving} onClick={handleBulkImport}>
							Import Variables
						</Button>
					</div>
				</div>
			</Modal>
		</div>
	);
}
