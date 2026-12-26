/** @format */

import React from 'react';
import { ArrowRight, Plus, Trash2 } from 'lucide-react';
import type { ProjectPortMapping } from '@xernerx/panel-shared';
import { Button, Input, Selector } from '@xernerx/react-ui';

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
		<div className="rounded-2xl border border-(--border)/12 bg-(--background)/40 p-4 space-y-3">
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0">
					<div className="text-xs font-bold text-(--text)">Port Mappings</div>
					<div className="text-[11px] text-(--text-muted) mt-0.5 leading-relaxed">
						Optional host ports — Cloudflare Tunnel routes directly to container ports without exposing host ports.
					</div>
				</div>
				<Button type="button" size="sm" variant="secondary" onClick={addRow} className="shrink-0 whitespace-nowrap rounded-full">
					<Plus className="h-3.5 w-3.5" /> Add Port
				</Button>
			</div>

			{value.length > 0 && (
				<div className="space-y-2 border-t border-(--border)/10 pt-3">
					<div className="hidden sm:grid sm:grid-cols-[1fr_auto_1fr_92px_32px] gap-2 px-1 text-[10px] font-semibold uppercase tracking-wider text-(--text-muted)">
						<span>Host Port</span>
						<span aria-hidden="true" />
						<span>Container Port</span>
						<span>Protocol</span>
						<span aria-hidden="true" />
					</div>
					{value.map((row, idx) => {
						const invalidHost = !Number.isInteger(row.hostPort) || row.hostPort < 1 || row.hostPort > 65535;
						const invalidContainer = !Number.isInteger(row.containerPort) || row.containerPort < 1 || row.containerPort > 65535;
						const isDup = duplicateKeys.has(`${row.hostPort}/${row.protocol}`);
						return (
							<div key={idx} className="space-y-1">
								<div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr_92px_32px] items-center gap-2">
									<Input
										type="text"
										inputMode="numeric"
										value={row.hostPort ? String(row.hostPort) : ''}
										onChange={(e) => {
											const cleaned = e.target.value.replace(/[^\d]/g, '');
											updateRow(idx, { hostPort: cleaned ? Number.parseInt(cleaned, 10) : 0 });
										}}
										placeholder="8080"
										aria-label="Host port"
										aria-invalid={invalidHost || isDup}
										className={`h-9 font-mono text-xs ${invalidHost || isDup ? 'border-[var(--accent-red)]/60' : ''}`}
									/>
									<ArrowRight className="hidden sm:block h-3.5 w-3.5 text-(--text-muted)/60 shrink-0" aria-hidden="true" />
									<Input
										type="text"
										inputMode="numeric"
										value={row.containerPort ? String(row.containerPort) : ''}
										onChange={(e) => {
											const cleaned = e.target.value.replace(/[^\d]/g, '');
											updateRow(idx, { containerPort: cleaned ? Number.parseInt(cleaned, 10) : 0 });
										}}
										placeholder="8080"
										aria-label="Container port"
										aria-invalid={invalidContainer}
										className={`h-9 font-mono text-xs ${invalidContainer ? 'border-[var(--accent-red)]/60' : ''}`}
									/>
									<Selector
										size="sm"
										value={row.protocol}
										onChange={(next) => updateRow(idx, { protocol: next as 'tcp' | 'udp' })}
										options={[
											{ value: 'tcp', label: 'TCP' },
											{ value: 'udp', label: 'UDP' },
										]}
										toggleClassName="h-9 font-mono"
									/>
									<button
										type="button"
										onClick={() => removeRow(idx)}
										title="Remove port"
										aria-label="Remove port"
										className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-(--text-muted) transition hover:bg-[var(--accent-red)]/10 hover:text-[var(--accent-red)]"
									>
										<Trash2 className="h-3.5 w-3.5" />
									</button>
								</div>
								{isDup && (
									<div role="alert" className="px-1 text-[11px] text-[var(--accent-red)]">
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
