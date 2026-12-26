/** @format */

import React, { useEffect, useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ProjectVolumeMount, VolumeSummary } from '@xernerx/panel-shared';
import { apiFetch } from '../lib/api';
import { Button } from './suite/primitives';

export function VolumeMountEditor({ value, onChange }: { value: ProjectVolumeMount[]; onChange: (next: ProjectVolumeMount[]) => void }) {
	const datalistId = useId();
	const [dockerVolumes, setDockerVolumes] = useState<string[]>([]);

	useEffect(() => {
		let active = true;
		void apiFetch<{ volumes: VolumeSummary[] }>('/api/v1/resources/volumes')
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
		<div className="space-y-2">
			<div className="flex items-center justify-between gap-2">
				<div>
					<div className="text-xs font-semibold text-(--text)">Volumes &amp; Bind Mounts</div>
					<div className="text-[11px] text-(--text-muted)">
						Use a named Docker volume (e.g. <code>asf-config</code>) or an absolute host path (e.g. <code>/srv/data</code>).
					</div>
				</div>
				<Button type="button" size="sm" variant="ghost" onClick={addRow}>
					<Plus className="h-3.5 w-3.5" /> Add Mount
				</Button>
			</div>

			<datalist id={datalistId}>
				{dockerVolumes.map((name) => (
					<option key={name} value={name} />
				))}
			</datalist>

			{value.length > 0 && (
				<div className="divide-y divide-(--border)/10 border-t border-b border-(--border)/10">
					{value.map((row, idx) => (
						<div key={idx} className="py-2 flex flex-wrap items-center gap-2">
							<input
								list={datalistId}
								value={row.source}
								onChange={(e) => updateRow(idx, { source: e.target.value })}
								placeholder="Volume name or /host/path"
								aria-label="Volume source"
								className="h-9 flex-1 min-w-[160px] rounded-xl border border-(--border)/15 bg-(--background)/65 px-3 font-mono text-xs text-(--text) outline-none transition focus:border-(--accent)/60"
							/>
							<span className="text-xs font-mono text-(--text-muted)">→</span>
							<input
								value={row.target}
								onChange={(e) => updateRow(idx, { target: e.target.value })}
								placeholder="/app/config"
								aria-label="Container path"
								className="h-9 flex-1 min-w-[140px] rounded-xl border border-(--border)/15 bg-(--background)/65 px-3 font-mono text-xs text-(--text) outline-none transition focus:border-(--accent)/60"
							/>
							<label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-(--border)/15 bg-(--background)/50 px-2.5 h-9 text-[11px] font-semibold text-(--text-muted)">
								<input
									type="checkbox"
									checked={Boolean(row.readOnly)}
									onChange={(e) => updateRow(idx, { readOnly: e.target.checked })}
									className="accent-(--accent)"
								/>
								RO
							</label>
							<button
								type="button"
								onClick={() => removeRow(idx)}
								title="Remove mount"
								className="cursor-pointer rounded-lg p-1.5 text-(--text-muted) transition hover:text-[var(--accent-red)]"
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
