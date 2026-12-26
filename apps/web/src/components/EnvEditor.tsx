/** @format */

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Download, Eye, EyeOff, KeyRound, Lock, Plus, Rocket, Trash2, Upload } from 'lucide-react';
import { parseDotEnv, type EnvScope, type EnvVariableView } from '@xernerx/panel-shared';
import { apiFetch } from '../lib/api';
import { Badge, Button, Input, Modal, Selector, Toggle } from '@xernerx/react-ui';

const SCOPE_LABELS: Record<EnvScope, string> = {
	both: 'Build + Runtime',
	runtime: 'Runtime',
	build: 'Build',
};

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
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-[var(--accent-orange)]/35 bg-[var(--accent-orange)]/10 px-5 py-3.5 text-(--text)">
					<div className="flex items-center gap-2.5 text-xs text-[var(--accent-orange)]">
						<AlertTriangle className="h-4 w-4 shrink-0" />
						<span>Environment variables changed since last deploy — redeploy to inject the updated values.</span>
					</div>
					{onRedeploy && (
						<Button size="sm" className="rounded-full" onClick={onRedeploy}>
							<Rocket className="h-3.5 w-3.5" /> Redeploy
						</Button>
					)}
				</div>
			)}

			{/* Add Environment Variable Card */}
			<form onSubmit={handleAddSingle} className="rounded-3xl border border-(--border)/12 bg-(--foreground)/65 p-5 sm:p-6 shadow-sm backdrop-blur-md space-y-4">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div>
						<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
							<KeyRound className="h-4 w-4 text-(--accent)" /> Environment Variables
						</h3>
						<p className="text-xs text-(--text-muted) mt-0.5">Encrypted at rest — paste a full .env block into KEY for instant bulk import.</p>
					</div>
					<div className="flex items-center gap-1.5">
						<Button type="button" size="sm" variant="secondary" className="rounded-full" onClick={() => setShowImport(true)}>
							<Upload className="h-3.5 w-3.5" /> Import .env
						</Button>
						<Button type="button" size="sm" variant="secondary" className="rounded-full" onClick={handleExport}>
							<Download className="h-3.5 w-3.5" /> Export .env
						</Button>
					</div>
				</div>

				<div className="grid grid-cols-1 md:grid-cols-12 gap-3">
					<div className="md:col-span-4 space-y-1">
						<label className="text-[11px] font-semibold text-(--text-muted)">Key</label>
						<Input value={newKey} onChange={(e) => setNewKey(e.target.value)} onPaste={handlePasteIntoKey} placeholder="KEY (or paste .env)" className="font-mono" />
					</div>
					<div className="md:col-span-4 space-y-1">
						<label className="text-[11px] font-semibold text-(--text-muted)">Value</label>
						<Input value={newValue} onChange={(e) => setNewValue(e.target.value)} placeholder="Value" type={newSecret ? 'password' : 'text'} className="font-mono" />
					</div>
					<div className="md:col-span-2 space-y-1">
						<label className="text-[11px] font-semibold text-(--text-muted)">Scope</label>
						<Selector
							value={newScope}
							onChange={(v) => setNewScope(v as EnvScope)}
							options={[
								{ value: 'both', label: 'Build + Runtime' },
								{ value: 'runtime', label: 'Runtime' },
								{ value: 'build', label: 'Build' },
							]}
						/>
					</div>
					<div className="md:col-span-2 flex items-end">
						<Button type="submit" size="md" className="w-full rounded-full" disabled={saving || !newKey.trim()} loading={saving}>
							<Plus className="h-4 w-4" /> Add
						</Button>
					</div>
				</div>

				<div className="pt-1">
					<Toggle
						checked={newSecret}
						onCheckedChange={setNewSecret}
						label="Encrypted secret"
						description="Mask value in the UI and decrypt only when explicitly revealed or injected at deploy time."
					/>
				</div>
			</form>

			{/* Variables Table Card */}
			<div className="rounded-3xl border border-(--border)/12 bg-(--foreground)/65 shadow-sm backdrop-blur-md overflow-hidden">
				<div tabIndex={0} role="region" aria-label="Environment variables" className="overflow-x-auto focus:outline-none">
					<table className="w-full border-collapse text-left text-xs">
						<thead className="sticky top-0 z-10 border-b border-(--border)/12 bg-(--foreground)/85 backdrop-blur-md">
							<tr className="text-[11px] font-semibold uppercase tracking-wider text-(--text-muted)">
								<th scope="col" className="py-3 pl-5 pr-3">
									Key
								</th>
								<th scope="col" className="px-3 py-3">
									Value
								</th>
								<th scope="col" className="px-3 py-3">
									Scope
								</th>
								<th scope="col" className="py-3 pl-3 pr-5 text-right">
									Actions
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-(--border)/10">
							{loading ? (
								<tr>
									<td colSpan={4} className="py-10 text-center text-xs text-(--text-muted)">
										Loading variables...
									</td>
								</tr>
							) : vars.length === 0 ? (
								<tr>
									<td colSpan={4} className="py-12 text-center text-xs text-(--text-muted)">
										No environment variables yet. Add one above or paste a <code>.env</code> block into Key.
									</td>
								</tr>
							) : (
								vars.map((v) => {
									const revealed = revealedValues[v.id];
									const displayVal = revealed !== undefined ? revealed : v.value;
									return (
										<tr key={v.id} className="transition hover:bg-(--foreground)/45">
											<th scope="row" className="py-3.5 pl-5 pr-3 font-normal whitespace-nowrap">
												<div className="inline-flex items-center gap-2">
													<span className="font-mono text-xs font-bold text-(--text)">{v.key}</span>
													{v.secret && <Lock className="h-3 w-3 text-(--accent)" />}
												</div>
											</th>
											<td className="px-3 py-3.5 max-w-md">
												<span className="block truncate rounded-lg border border-(--border)/10 bg-(--background)/50 px-2.5 py-1 font-mono text-xs text-(--text-muted)">
													{displayVal || '(empty)'}
												</span>
											</td>
											<td className="px-3 py-3.5 whitespace-nowrap">
												<Badge variant={v.scope === 'both' ? 'accent' : 'muted'}>{SCOPE_LABELS[v.scope] || v.scope}</Badge>
											</td>
											<td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
												<div className="inline-flex items-center justify-end gap-1">
													{v.secret && (
														<button
															type="button"
															onClick={() => void handleToggleReveal(v)}
															title={revealed !== undefined ? 'Hide value' : 'Reveal secret'}
															className="cursor-pointer rounded-full p-1.5 text-(--text-muted) transition hover:bg-(--background)/60 hover:text-(--text)"
														>
															{revealed !== undefined ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
														</button>
													)}
													<button
														type="button"
														onClick={() => void handleCopy(v)}
														title="Copy value"
														className="cursor-pointer rounded-full p-1.5 text-(--text-muted) transition hover:bg-(--background)/60 hover:text-(--text)"
													>
														{copiedId === v.id ? <Check className="h-3.5 w-3.5 text-[var(--accent-green)]" /> : <Copy className="h-3.5 w-3.5" />}
													</button>
													<button
														type="button"
														onClick={() => void handleDelete(v)}
														title="Delete variable"
														className="cursor-pointer rounded-full p-1.5 text-(--text-muted) transition hover:bg-(--background)/60 hover:text-[var(--accent-red)]"
													>
														<Trash2 className="h-3.5 w-3.5" />
													</button>
												</div>
											</td>
										</tr>
									);
								})
							)}
						</tbody>
					</table>
				</div>
			</div>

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
						<Button type="button" size="sm" variant="ghost" className="rounded-full" onClick={() => setShowImport(false)}>
							Cancel
						</Button>
						<Button type="button" size="sm" className="rounded-full" disabled={saving || !importText.trim()} loading={saving} onClick={handleBulkImport}>
							Import Variables
						</Button>
					</div>
				</div>
			</Modal>
		</div>
	);
}
