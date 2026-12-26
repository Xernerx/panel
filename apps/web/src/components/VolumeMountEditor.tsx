/** @format */

import React, { useEffect, useId, useState } from 'react';
import { ArrowRight, Lock, Plus, Trash2 } from 'lucide-react';
import type { ProjectVolumeMount, VolumeSummary } from '@xernerx/panel-shared';
import { apiFetch } from '../lib/api';
import { Button, Input } from '@xernerx/react-ui';

export function VolumeMountEditor({ value, onChange }: { value: ProjectVolumeMount[]; onChange: (next: ProjectVolumeMount[]) => void }) {
	const datalistId = useId();
	const [dockerVolumes, setDockerVolumes] = useState<string[]>([]);

	useEffect(() => {
		let active = true;
		void apiFetch<{ volumes: VolumeSummary[] }>('/api/v1/volumes')
			.then((res) => {
				if (active) setDockerVolumes((res.volumes || []).map((v) => v.name).sort());
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, []);

	const updateRow = (idx: number, patch: Partial<ProjectVolumeMount>) => {
		onChange(value.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
	};

	const removeRow = (idx: number) => {
		onChange(value.filter((_, i) => i !== idx));
	};

	const addRow = () => {
		onChange([...value, { source: '', target: '/data', readOnly: false }]);
	};

	return (
		<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 space-y-3">
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0">
					<div className="text-xs font-bold text-(--text)">Volumes &amp; Bind Mounts</div>
					<div className="text-[11px] text-(--text-muted) mt-0.5 leading-relaxed">
						Use a named Docker volume (e.g. <code>asf-config</code>) or an absolute host path (e.g. <code>/srv/data</code>).
					</div>
				</div>
				<Button type="button" size="sm" variant="secondary" onClick={addRow} className="shrink-0 whitespace-nowrap rounded-full">
					<Plus className="h-3.5 w-3.5" /> Add Mount
				</Button>
			</div>

			<datalist id={datalistId}>
				{dockerVolumes.map((name) => (
					<option key={name} value={name} />
				))}
			</datalist>

			{value.length > 0 && (
				<div className="space-y-2 border-t border-(--border)/10 pt-3">
					<div className="hidden sm:grid sm:grid-cols-[1fr_auto_1fr_auto_32px] gap-2 px-1 text-[10px] font-semibold uppercase tracking-wider text-(--text-muted)">
						<span>Volume / Host Path</span>
						<span aria-hidden="true" />
						<span>Container Path</span>
						<span>Mode</span>
						<span aria-hidden="true" />
					</div>
					{value.map((row, idx) => (
						<div key={idx} className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr_auto_32px] items-center gap-2">
							<Input
								list={datalistId}
								value={row.source}
								onChange={(e) => updateRow(idx, { source: e.target.value })}
								placeholder="Volume name or /host/path"
								aria-label="Volume source"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								className="h-9 font-mono text-xs"
							/>
							<ArrowRight className="hidden sm:block h-3.5 w-3.5 text-(--text-muted)/60 shrink-0" aria-hidden="true" />
							<Input
								value={row.target}
								onChange={(e) => updateRow(idx, { target: e.target.value })}
								placeholder="/app/config"
								aria-label="Container path"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								className="h-9 font-mono text-xs"
							/>
							<button
								type="button"
								aria-pressed={Boolean(row.readOnly)}
								onClick={() => updateRow(idx, { readOnly: !row.readOnly })}
								title={row.readOnly ? 'Read-only mount (click for read-write)' : 'Read-write mount (click for read-only)'}
								className={`inline-flex h-9 cursor-pointer items-center justify-center gap-1 rounded-full border px-3 font-mono text-[11px] font-semibold transition ${
									row.readOnly
										? 'border-(--accent)/45 bg-(--accent)/15 text-(--accent)'
										: 'border-(--border)/15 bg-(--background)/60 text-(--text-muted) hover:text-(--text)'
								}`}
							>
								<Lock className="h-3 w-3" />
								{row.readOnly ? 'RO' : 'RW'}
							</button>
							<button
								type="button"
								onClick={() => removeRow(idx)}
								title="Remove mount"
								aria-label="Remove mount"
								className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-(--text-muted) transition hover:bg-[var(--accent-red)]/10 hover:text-[var(--accent-red)]"
							>
								<Trash2 className="h-3.5 w-3.5" />
							</button>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
