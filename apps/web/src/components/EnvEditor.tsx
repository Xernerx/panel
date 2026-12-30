/** @format */

import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Eye, EyeOff, KeyRound, Lock, Plus, Rocket, Trash2, Upload } from 'lucide-react';
import { parseDotEnv, type EnvScope, type EnvVariableView } from '@xernerx/panel-shared';
import { useRefresh, useUniversalRefresh } from '@xernerx/react-providers';
import { Badge, Button, Card, Input, Selector, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader, Toggle } from '@xernerx/react-ui';
import { Alert, EmptyState, ErrorState, LoadingState, Modal } from '@xernerx/react-components';
import { apiFetch } from '../lib/api';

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
	const { trackRefresh } = useRefresh();
	const [vars, setVars] = useState<EnvVariableView[]>([]);
	const [revealedValues, setRevealedValues] = useState<Record<string, string>>({});
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const hasLoadedOnceRef = useRef(false);

	const [newKey, setNewKey] = useState('');
	const [newValue, setNewValue] = useState('');
	const [newScope, setNewScope] = useState<EnvScope>('both');
	const [newSecret, setNewSecret] = useState(true);
	const [saving, setSaving] = useState(false);

	const [showImport, setShowImport] = useState(false);
	const [importText, setImportText] = useState('');
	const [copiedId, setCopiedId] = useState<string | null>(null);

	const load = async () => {
		if (hasLoadedOnceRef.current) {
			setRefreshing(true);
		} else {
			setLoading(true);
		}
		setLoadError(null);
		try {
			const res = await apiFetch<{ variables: EnvVariableView[] }>(`/api/v1/services/${serviceId}/env`);
			setVars(res.variables);
			hasLoadedOnceRef.current = true;
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to load env vars';
			setLoadError(msg);
			notify('err', msg);
		} finally {
			setLoading(false);
			setRefreshing(false);
		}
	};

	const loadRef = useRef(load);
	loadRef.current = load;

	useEffect(() => {
		hasLoadedOnceRef.current = false;
		setRevealedValues({});
		void load();
	}, [serviceId]);

	useUniversalRefresh(() => trackRefresh(() => loadRef.current(), 'panel:environment'));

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
				<Alert
					variant="warning"
					size="sm"
					description="Environment variables changed since last deploy — redeploy to inject the updated values."
					action={
						onRedeploy ? (
							<Button size="sm" shape="pill" onClick={onRedeploy}>
								<Rocket className="h-3.5 w-3.5" /> Redeploy
							</Button>
						) : undefined
					}
				/>
			)}

			{/* Add Environment Variable Card */}
			<Card
				title="Environment Variables"
				description="Encrypted at rest — paste a full .env block into KEY for instant bulk import."
				icon={<KeyRound className="h-4 w-4 text-(--accent)" />}
				headerActions={
					<div className="flex items-center gap-1.5">
						<Button type="button" size="sm" variant="secondary" shape="pill" onClick={() => setShowImport(true)}>
							<Upload className="h-3.5 w-3.5" /> Import .env
						</Button>
						<Button type="button" size="sm" variant="secondary" shape="pill" onClick={handleExport}>
							<Download className="h-3.5 w-3.5" /> Export .env
						</Button>
					</div>
				}
			>
				<form onSubmit={handleAddSingle} className="space-y-4">
					<div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
						<div className="md:col-span-4">
							<Input label="Key" value={newKey} onChange={(e) => setNewKey(e.target.value)} onPaste={handlePasteIntoKey} placeholder="KEY (or paste .env)" className="font-mono" />
						</div>
						<div className="md:col-span-4">
							<Input label="Value" value={newValue} onChange={(e) => setNewValue(e.target.value)} placeholder="Value" type={newSecret ? 'password' : 'text'} className="font-mono" />
						</div>
						<div className="md:col-span-2 space-y-1.5">
							<label className="text-xs font-semibold text-(--text-muted)">Scope</label>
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
						<div className="md:col-span-2">
							<Button type="submit" size="md" shape="pill" className="w-full" disabled={saving || !newKey.trim()} loading={saving}>
								<Plus className="h-4 w-4" /> Add
							</Button>
						</div>
					</div>

					<Toggle
						checked={newSecret}
						onCheckedChange={setNewSecret}
						label="Encrypted secret"
						description="Mask value in the UI and decrypt only when explicitly revealed or injected at deploy time."
					/>
				</form>
			</Card>

			{/* Variables Table (Loading -> Error -> Empty -> Table) */}
			<LoadingState
				loading={loading}
				refreshing={refreshing}
				error={
					loadError ? (
						<ErrorState
							layout="compact"
							title="Failed to load environment variables"
							description={loadError}
							blame="server"
							onRetry={() => void load()}
						/>
					) : null
				}
				isEmpty={vars.length === 0}
				empty={
					<EmptyState
						icon={<KeyRound className="h-6 w-6" />}
						title="No environment variables yet"
						description="Add one above or paste a .env block directly into the Key field."
					/>
				}
			>
				<Table size="sm" stickyHeader hoverable ariaLabel="Environment variables">
					<TableHead>
						<TableRow>
							<TableHeader>Key</TableHeader>
							<TableHeader>Value</TableHeader>
							<TableHeader>Scope</TableHeader>
							<TableHeader align="right">Actions</TableHeader>
						</TableRow>
					</TableHead>
					<TableBody>
						{(loading && vars.length === 0
							? ([
									{ id: '__p1', key: 'DATABASE_URL', value: '••••••••••••••••••••', scope: 'both', secret: true },
									{ id: '__p2', key: 'NODE_ENV', value: 'production', scope: 'runtime', secret: false },
									{ id: '__p3', key: 'PORT', value: '3000', scope: 'runtime', secret: false },
								] as EnvVariableView[])
							: vars
						).map((v) => {
							const revealed = revealedValues[v.id];
							const displayVal = revealed !== undefined ? revealed : v.value;
							return (
								<TableRow key={v.id}>
									<TableRowHeader className="whitespace-nowrap">
										<div className="inline-flex items-center gap-2">
											<span className="font-mono text-xs font-bold text-(--text)">{v.key}</span>
											{v.secret && <Lock className="h-3 w-3 text-(--accent)" />}
										</div>
									</TableRowHeader>
									<TableCell className="max-w-md">
										<span className="block truncate rounded-lg border border-(--border)/10 bg-(--background)/50 px-2.5 py-1 font-mono text-xs text-(--text-muted)">
											{displayVal || '(empty)'}
										</span>
									</TableCell>
									<TableCell className="whitespace-nowrap">
										<Badge variant={v.scope === 'both' ? 'accent' : 'muted'}>{SCOPE_LABELS[v.scope] || v.scope}</Badge>
									</TableCell>
									<TableCell align="right" className="whitespace-nowrap">
										<div className="inline-flex items-center justify-end gap-1">
											{v.secret && (
												<Button
													type="button"
													size="icon-xs"
													variant="secondary"
													ghost
													shape="pill"
													onClick={() => void handleToggleReveal(v)}
													title={revealed !== undefined ? 'Hide value' : 'Reveal secret'}
												>
													{revealed !== undefined ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
												</Button>
											)}
											<Button type="button" size="icon-xs" variant="secondary" ghost shape="pill" onClick={() => void handleCopy(v)} title="Copy value">
												{copiedId === v.id ? <Check className="h-3.5 w-3.5 text-[var(--accent-green)]" /> : <Copy className="h-3.5 w-3.5" />}
											</Button>
											<Button type="button" size="icon-xs" variant="danger" ghost shape="pill" onClick={() => void handleDelete(v)} title="Delete variable">
												<Trash2 className="h-3.5 w-3.5" />
											</Button>
										</div>
									</TableCell>
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</LoadingState>

			<Modal open={showImport} onClose={() => setShowImport(false)} title="Import .env" subtitle="Paste your .env file contents below.">
				<div className="space-y-4">
					<Input
						variant="textarea"
						value={importText}
						onChange={(e) => setImportText(e.target.value)}
						rows={8}
						placeholder={'API_KEY="sk-..."\nNODE_ENV=production'}
						className="font-mono text-xs"
					/>
					<div className="flex justify-end gap-2">
						<Button type="button" size="sm" ghost shape="pill" onClick={() => setShowImport(false)}>
							Cancel
						</Button>
						<Button type="button" size="sm" shape="pill" disabled={saving || !importText.trim()} loading={saving} onClick={handleBulkImport}>
							Import Variables
						</Button>
					</div>
				</div>
			</Modal>
		</div>
	);
}
