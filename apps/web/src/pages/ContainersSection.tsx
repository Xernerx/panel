import React, { useEffect, useMemo, useState } from 'react';
import { Box, Play, RefreshCw, RotateCw, Search, Square, Terminal, Trash2, X } from 'lucide-react';
import type { ContainerSummary } from '@xernerx/panel-shared';
import { LiveLogViewer } from '../components/LiveLogViewer';
import { useDialog } from '../components/suite/DialogProvider';
import { apiFetch } from '../lib/api';

export function ContainersSection({ notify }: { notify: (type: 'ok' | 'err', text: string) => void }) {
	const dialog = useDialog();
	const [containers, setContainers] = useState<ContainerSummary[]>([]);
	const [loading, setLoading] = useState(true);
	const [query, setQuery] = useState('');
	const [logsContainer, setLogsContainer] = useState<ContainerSummary | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);

	const load = async () => {
		setLoading(true);
		try {
			const res = await apiFetch<{ containers: ContainerSummary[] }>('/api/v1/containers');
			setContainers(res.containers);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Docker daemon unreachable');
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load();
	}, []);

	const filtered = useMemo(() => {
		if (!query.trim()) return containers;
		const q = query.toLowerCase();
		return containers.filter((c) => c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q) || c.shortId.includes(q));
	}, [containers, query]);

	const runAction = async (c: ContainerSummary, action: 'start' | 'stop' | 'restart' | 'remove') => {
		if (action === 'remove') {
			const ok = await dialog.confirm({
				title: 'Remove Container',
				message: `Force remove container "${c.name}"?`,
				confirmLabel: 'Remove',
			});
			if (!ok) return;
		}
		setBusyId(c.id);
		try {
			if (action === 'remove') {
				await apiFetch(`/api/v1/containers/${c.id}?force=true`, { method: 'DELETE' });
			} else {
				await apiFetch(`/api/v1/containers/${c.id}/${action}`, { method: 'POST' });
			}
			notify('ok', `Container "${c.name}": ${action} succeeded`);
			await load();
		} catch (err) {
			notify('err', err instanceof Error ? err.message : `Failed to ${action} container`);
		} finally {
			setBusyId(null);
		}
	};

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div>
					<h2 className="text-lg font-bold">Docker Containers</h2>
					<p className="text-xs text-[var(--muted)]">{containers.length} total container(s) on this host</p>
				</div>
				<div className="flex items-center gap-2">
					<div className="relative">
						<Search className="h-3.5 w-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
						<input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Filter containers..."
							className="pl-8 pr-3 py-1.5 text-xs rounded-xl border border-white/10 bg-black/25 focus:outline-none focus:border-[#8b7cf6]"
						/>
					</div>
					<button type="button" onClick={() => void load()} className="p-2 rounded-xl border border-white/10 hover:bg-white/5">
						<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
					</button>
				</div>
			</div>

			{logsContainer && (
				<div className="space-y-2">
					<div className="flex items-center justify-between">
						<span className="text-xs font-semibold text-[#c4b5fd]">Live Logs — {logsContainer.name}</span>
						<button type="button" onClick={() => setLogsContainer(null)} className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-white">
							<X className="h-3.5 w-3.5" /> Close Logs
						</button>
					</div>
					<LiveLogViewer wsPath={`/ws/containers/${logsContainer.id}/logs?tail=200`} title={logsContainer.name} scope="PROCESS" subtitle={logsContainer.shortId} />
				</div>
			)}

			<div className="glass-card rounded-2xl overflow-hidden">
				{filtered.length === 0 ? (
					<div className="p-10 text-center text-xs text-[var(--muted)] space-y-2">
						<Box className="h-7 w-7 mx-auto opacity-40" />
						<div>{loading ? 'Loading containers...' : 'No containers found.'}</div>
					</div>
				) : (
					<div className="divide-y divide-white/5">
						{filtered.map((c) => {
							const running = c.state === 'running';
							const busy = busyId === c.id;
							return (
								<div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-white/[0.02]">
									<div className="min-w-0 flex-1 space-y-0.5">
										<div className="flex items-center gap-2">
											<span className={`h-2 w-2 rounded-full ${running ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
											<span className="font-semibold text-sm truncate">{c.name}</span>
											<span className="font-mono text-[11px] text-zinc-500">{c.shortId}</span>
											<span className="rounded-full bg-white/5 px-2 py-0.5 text-[10px] text-zinc-300">{c.state}</span>
										</div>
										<div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400 font-mono">
											<span className="truncate max-w-xs">{c.image}</span>
											<span className="text-zinc-500">{c.status}</span>
											{c.ports.length > 0 && (
												<span className="text-[#a78bfa]">
													{c.ports
														.filter((p) => p.publicPort)
														.map((p) => `${p.publicPort}→${p.privatePort}`)
														.join(', ')}
												</span>
											)}
										</div>
									</div>
									<div className="flex items-center gap-1.5">
										<button
											type="button"
											onClick={() => setLogsContainer(c)}
											className="inline-flex items-center gap-1 rounded-lg border border-[#8b7cf6]/35 bg-[#8b7cf6]/15 px-2.5 py-1.5 text-xs font-medium text-[#c4b5fd] hover:bg-[#8b7cf6]/25"
										>
											<Terminal className="h-3.5 w-3.5" /> Logs
										</button>
										{running ? (
											<button
												type="button"
												disabled={busy}
												onClick={() => void runAction(c, 'stop')}
												title="Stop"
												className="p-1.5 rounded-lg border border-white/10 text-amber-300 hover:bg-amber-500/15 disabled:opacity-40"
											>
												<Square className="h-3.5 w-3.5" />
											</button>
										) : (
											<button
												type="button"
												disabled={busy}
												onClick={() => void runAction(c, 'start')}
												title="Start"
												className="p-1.5 rounded-lg border border-white/10 text-emerald-300 hover:bg-emerald-500/15 disabled:opacity-40"
											>
												<Play className="h-3.5 w-3.5" />
											</button>
										)}
										<button
											type="button"
											disabled={busy}
											onClick={() => void runAction(c, 'restart')}
											title="Restart"
											className="p-1.5 rounded-lg border border-white/10 text-zinc-300 hover:bg-white/10 disabled:opacity-40"
										>
											<RotateCw className="h-3.5 w-3.5" />
										</button>
										<button
											type="button"
											disabled={busy}
											onClick={() => void runAction(c, 'remove')}
											title="Remove"
											className="p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-rose-400 disabled:opacity-40"
										>
											<Trash2 className="h-3.5 w-3.5" />
										</button>
									</div>
								</div>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
}
