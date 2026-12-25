import React, { useEffect, useState } from 'react';
import { Download, HardDrive, Layers, Network, Plus, Trash2 } from 'lucide-react';
import type { ImageSummary, NetworkSummary, VolumeSummary } from '@xernerx/panel-shared';
import { apiFetch, formatBytes } from '../lib/api';

export function ResourcesSection({ notify }: { notify: (type: 'ok' | 'err', text: string) => void }) {
	const [tab, setTab] = useState<'images' | 'volumes' | 'networks'>('images');
	const [images, setImages] = useState<ImageSummary[]>([]);
	const [volumes, setVolumes] = useState<VolumeSummary[]>([]);
	const [networks, setNetworks] = useState<NetworkSummary[]>([]);
	const [pullRef, setPullRef] = useState('');
	const [newVolName, setNewVolName] = useState('');
	const [busy, setBusy] = useState(false);

	const loadAll = async () => {
		try {
			const [imgRes, volRes, netRes] = await Promise.all([
				apiFetch<{ images: ImageSummary[] }>('/api/v1/images'),
				apiFetch<{ volumes: VolumeSummary[] }>('/api/v1/volumes'),
				apiFetch<{ networks: NetworkSummary[] }>('/api/v1/networks'),
			]);
			setImages(imgRes.images);
			setVolumes(volRes.volumes);
			setNetworks(netRes.networks);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load Docker resources');
		}
	};

	useEffect(() => {
		void loadAll();
	}, []);

	const handlePull = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!pullRef.trim()) return;
		setBusy(true);
		try {
			await apiFetch('/api/v1/images/pull', { method: 'POST', body: JSON.stringify({ image: pullRef.trim() }) });
			notify('ok', `Pulled ${pullRef.trim()}`);
			setPullRef('');
			await loadAll();
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Pull failed');
		} finally {
			setBusy(false);
		}
	};

	const handleCreateVolume = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!newVolName.trim()) return;
		try {
			await apiFetch('/api/v1/volumes', { method: 'POST', body: JSON.stringify({ name: newVolName.trim() }) });
			notify('ok', `Created volume ${newVolName.trim()}`);
			setNewVolName('');
			await loadAll();
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Create volume failed');
		}
	};

	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex gap-1.5">
					{(
						[
							{ id: 'images', label: `Images (${images.length})`, icon: Layers },
							{ id: 'volumes', label: `Volumes (${volumes.length})`, icon: HardDrive },
							{ id: 'networks', label: `Networks (${networks.length})`, icon: Network },
						] as const
					).map((item) => {
						const Icon = item.icon;
						return (
							<button
								key={item.id}
								type="button"
								onClick={() => setTab(item.id)}
								className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium ${
									tab === item.id ? 'bg-[#8b7cf6]/20 text-[#c4b5fd] border border-[#8b7cf6]/40' : 'text-zinc-400 hover:bg-white/5'
								}`}
							>
								<Icon className="h-3.5 w-3.5" /> {item.label}
							</button>
						);
					})}
				</div>
			</div>

			{tab === 'images' && (
				<div className="space-y-3">
					<form onSubmit={handlePull} className="flex flex-wrap gap-2">
						<input
							value={pullRef}
							onChange={(e) => setPullRef(e.target.value)}
							placeholder="Pull image (e.g. nginx:alpine)"
							className="flex-1 min-w-[200px] rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#8b7cf6]"
						/>
						<button
							type="submit"
							disabled={busy || !pullRef.trim()}
							className="inline-flex items-center gap-1.5 rounded-xl bg-[#8b7cf6] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
						>
							<Download className="h-3.5 w-3.5" /> {busy ? 'Pulling...' : 'Pull Image'}
						</button>
						<button
							type="button"
							onClick={async () => {
								const res = await apiFetch<{ spaceReclaimedBytes: number; deletedCount: number }>('/api/v1/images/prune', { method: 'POST' });
								notify('ok', `Pruned ${res.deletedCount} image(s), reclaimed ${formatBytes(res.spaceReclaimedBytes)}`);
								await loadAll();
							}}
							className="rounded-xl border border-white/10 px-3 py-2 text-xs hover:bg-white/5"
						>
							Prune Unused
						</button>
					</form>
					<div className="glass-card rounded-2xl divide-y divide-white/5">
						{images.map((img) => (
							<div key={img.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
								<div>
									<div className="font-mono font-semibold">{img.repoTags.join(', ')}</div>
									<div className="text-zinc-500 font-mono">
										{img.shortId} • {formatBytes(img.sizeBytes)}
									</div>
								</div>
								<button
									type="button"
									onClick={async () => {
										try {
											await apiFetch(`/api/v1/images/${encodeURIComponent(img.id)}?force=true`, { method: 'DELETE' });
											await loadAll();
											notify('ok', 'Image removed');
										} catch (err) {
											notify('err', err instanceof Error ? err.message : 'Remove failed');
										}
									}}
									className="p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-rose-400"
								>
									<Trash2 className="h-3.5 w-3.5" />
								</button>
							</div>
						))}
					</div>
				</div>
			)}

			{tab === 'volumes' && (
				<div className="space-y-3">
					<form onSubmit={handleCreateVolume} className="flex gap-2">
						<input
							value={newVolName}
							onChange={(e) => setNewVolName(e.target.value)}
							placeholder="New volume name"
							className="flex-1 rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#8b7cf6]"
						/>
						<button type="submit" className="inline-flex items-center gap-1.5 rounded-xl bg-[#8b7cf6] px-4 py-2 text-xs font-semibold text-white">
							<Plus className="h-3.5 w-3.5" /> Create Volume
						</button>
					</form>
					<div className="glass-card rounded-2xl divide-y divide-white/5">
						{volumes.map((v) => (
							<div key={v.name} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
								<div className="min-w-0">
									<div className="font-mono font-semibold truncate">{v.name}</div>
									<div className="text-zinc-500 font-mono truncate">{v.mountpoint}</div>
								</div>
								<button
									type="button"
									onClick={async () => {
										try {
											await apiFetch(`/api/v1/volumes/${encodeURIComponent(v.name)}`, { method: 'DELETE' });
											await loadAll();
											notify('ok', `Volume ${v.name} removed`);
										} catch (err) {
											notify('err', err instanceof Error ? err.message : 'Remove failed');
										}
									}}
									className="p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-rose-400"
								>
									<Trash2 className="h-3.5 w-3.5" />
								</button>
							</div>
						))}
					</div>
				</div>
			)}

			{tab === 'networks' && (
				<div className="glass-card rounded-2xl divide-y divide-white/5">
					{networks.map((n) => (
						<div key={n.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
							<div>
								<div className="font-mono font-semibold">{n.name}</div>
								<div className="text-zinc-500">
									driver: {n.driver} • containers: {n.containersCount} {n.subnet ? `• ${n.subnet}` : ''}
								</div>
							</div>
							{!['bridge', 'host', 'none'].includes(n.name) && (
								<button
									type="button"
									onClick={async () => {
										try {
											await apiFetch(`/api/v1/networks/${n.id}`, { method: 'DELETE' });
											await loadAll();
											notify('ok', `Network ${n.name} removed`);
										} catch (err) {
											notify('err', err instanceof Error ? err.message : 'Remove failed');
										}
									}}
									className="p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-rose-400"
								>
									<Trash2 className="h-3.5 w-3.5" />
								</button>
							)}
						</div>
					))}
				</div>
			)}
		</div>
	);
}
