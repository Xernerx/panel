/** @format */

import React, { useEffect, useId, useState } from 'react';
import { ArrowRight, Lock, Plus, Trash2 } from 'lucide-react';
import type { ProjectVolumeMount, VolumeSummary } from '@xernerx/panel-shared';
import { Button, Card, Input } from '@xernerx/react-ui';
import { apiFetch } from '../lib/api';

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
		<Card
			variant="recessed"
			size="sm"
			title="Volumes & Bind Mounts"
			description={
				<>
					Use a named Docker volume (e.g. <code>asf-config</code>) or an absolute host path (e.g. <code>/srv/data</code>).
				</>
			}
			headerActions={
				<Button type="button" size="sm" variant="secondary" shape="pill" onClick={addRow} className="shrink-0 whitespace-nowrap">
					<Plus className="h-3.5 w-3.5" /> Add Mount
				</Button>
			}
		>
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
								size="sm"
								list={datalistId}
								value={row.source}
								onChange={(e) => updateRow(idx, { source: e.target.value })}
								placeholder="Volume name or /host/path"
								aria-label="Volume source"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								className="font-mono text-xs"
							/>
							<ArrowRight className="hidden sm:block h-3.5 w-3.5 text-(--text-muted)/60 shrink-0" aria-hidden="true" />
							<Input
								size="sm"
								value={row.target}
								onChange={(e) => updateRow(idx, { target: e.target.value })}
								placeholder="/app/config"
								aria-label="Container path"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								className="font-mono text-xs"
							/>
							<Button
								type="button"
								size="xs"
								variant={row.readOnly ? 'primary' : 'secondary'}
								shape="pill"
								aria-pressed={Boolean(row.readOnly)}
								onClick={() => updateRow(idx, { readOnly: !row.readOnly })}
								title={row.readOnly ? 'Read-only mount (click for read-write)' : 'Read-write mount (click for read-only)'}
								className="font-mono"
							>
								<Lock className="h-3 w-3" />
								{row.readOnly ? 'RO' : 'RW'}
							</Button>
							<Button type="button" size="icon-xs" variant="danger" ghost shape="pill" onClick={() => removeRow(idx)} title="Remove mount" aria-label="Remove mount">
								<Trash2 className="h-3.5 w-3.5" />
							</Button>
						</div>
					))}
				</div>
			)}
		</Card>
	);
}
