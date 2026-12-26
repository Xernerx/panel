/** @format */

import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ProjectPortMapping } from '@xernerx/panel-shared';
import { Button } from './suite/primitives';

export function PortMappingEditor({ value, onChange }: { value: ProjectPortMapping[]; onChange: (next: ProjectPortMapping[]) => void }) {
	const duplicateKeys = new Set<string>();
	const seen = new Set<string>();
	for (const p of value) {
		const k = `${p.hostPort}/${p.protocol}`;
		if (seen.has(k)) duplicateKeys.add(k);
		seen.add(k);
	}

	const updateRow = (idx: number, patch: Partial<ProjectPortMapping>) => {
		onChange(value.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
	};

	const removeRow = (idx: number) => {
		onChange(value.filter((_, i) => i !== idx));
	};

	const addRow = () => {
		const nextPort = value.length === 0 ? 8080 : Math.min(65535, (value[value.length - 1]?.hostPort || 8080) + 1);
		onChange([...value, { hostPort: nextPort, containerPort: nextPort, protocol: 'tcp' }]);
	};

	return (
		<div className="space-y-2">
			<div className="flex items-center justify-between gap-2">
				<div>
					<div className="text-xs font-semibold text-(--text)">Port Mappings</div>
					<div className="text-[11px] text-(--text-muted)">Optional host ports — Cloudflare Tunnel routes directly to container ports without exposing host ports.</div>
				</div>
				<Button type="button" size="sm" variant="ghost" onClick={addRow}>
					<Plus className="h-3.5 w-3.5" /> Add Port
				</Button>
			</div>

			{value.length > 0 && (
				<div className="divide-y divide-(--border)/10 border-t border-b border-(--border)/10">
					{value.map((row, idx) => {
						const invalidHost = !Number.isInteger(row.hostPort) || row.hostPort < 1 || row.hostPort > 65535;
						const invalidContainer = !Number.isInteger(row.containerPort) || row.containerPort < 1 || row.containerPort > 65535;
						const isDup = duplicateKeys.has(`${row.hostPort}/${row.protocol}`);
						return (
							<div key={idx} className="py-2 flex flex-wrap items-center gap-2">
								<div className="flex-1 min-w-[110px]">
									<input
										type="number"
										min={1}
										max={65535}
										value={row.hostPort || ''}
										onChange={(e) => updateRow(idx, { hostPort: Number.parseInt(e.target.value, 10) || 0 })}
										placeholder="Host port"
										aria-label="Host port"
										className={`h-9 w-full rounded-xl border bg-(--background)/65 px-3 font-mono text-xs text-(--text) outline-none transition focus:border-(--accent)/60 ${
											invalidHost || isDup ? 'border-[var(--accent-red)]/60' : 'border-(--border)/15'
										}`}
									/>
								</div>
								<span className="text-xs font-mono text-(--text-muted)">→</span>
								<div className="flex-1 min-w-[110px]">
									<input
										type="number"
										min={1}
										max={65535}
										value={row.containerPort || ''}
										onChange={(e) => updateRow(idx, { containerPort: Number.parseInt(e.target.value, 10) || 0 })}
										placeholder="Container port"
										aria-label="Container port"
										className={`h-9 w-full rounded-xl border bg-(--background)/65 px-3 font-mono text-xs text-(--text) outline-none transition focus:border-(--accent)/60 ${
											invalidContainer ? 'border-[var(--accent-red)]/60' : 'border-(--border)/15'
										}`}
									/>
								</div>
								<select
									value={row.protocol}
									onChange={(e) => updateRow(idx, { protocol: e.target.value as 'tcp' | 'udp' })}
									aria-label="Protocol"
									className="h-9 rounded-xl border border-(--border)/15 bg-(--background)/80 px-2.5 font-mono text-xs text-(--text) outline-none focus:border-(--accent)/60"
								>
									<option value="tcp">TCP</option>
									<option value="udp">UDP</option>
								</select>
								<button
									type="button"
									onClick={() => removeRow(idx)}
									title="Remove port"
									className="cursor-pointer rounded-lg p-1.5 text-(--text-muted) transition hover:text-[var(--accent-red)]"
								>
									<Trash2 className="h-3.5 w-3.5" />
								</button>
								{isDup && (
									<div className="w-full text-[11px] text-[var(--accent-red)]">
										Duplicate host port {row.hostPort}/{row.protocol}
									</div>
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
