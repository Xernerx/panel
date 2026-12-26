/** @format */

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Cloud, Copy, ExternalLink, Globe, Loader2, Network, Plus, Settings, Trash2 } from 'lucide-react';
import type { CloudflareTunnelStatus, ProjectService, ServiceDomain, ServiceDomainMode } from '@xernerx/panel-shared';
import { apiFetch } from '../lib/api';
import { useDialog } from './suite/DialogProvider';
import { Badge, Button, Input } from '@xernerx/react-ui';

const SRV_PRESETS = [
	{ id: 'minecraft', label: 'Minecraft (_minecraft._tcp)', service: '_minecraft', proto: '_tcp' as const },
	{ id: 'teamspeak', label: 'TeamSpeak 3 (_ts3._udp)', service: '_ts3', proto: '_udp' as const },
	{ id: 'custom', label: 'Custom (_service._proto)', service: '_app', proto: '_tcp' as const },
];

export function ServiceDomainsTab({
	service,
	canOpenServerSettings,
	onOpenServerSettings,
	onChanged,
	notify,
}: {
	service: ProjectService;
	canOpenServerSettings?: boolean;
	onOpenServerSettings?: () => void;
	onChanged: () => void;
	notify: (type: 'ok' | 'err', text: string) => void;
}) {
	const dialog = useDialog();
	const [status, setStatus] = useState<CloudflareTunnelStatus | null>(null);
	const [domains, setDomains] = useState<ServiceDomain[]>(service.domains || []);
	const [loading, setLoading] = useState(true);
	const [submitting, setSubmitting] = useState(false);

	const [mode, setMode] = useState<ServiceDomainMode>('tunnel');
	const [subdomain, setSubdomain] = useState('');
	const [zoneId, setZoneId] = useState('');
	const [containerPort, setContainerPort] = useState(() => String(service.ports[0]?.containerPort || 80));
	const [hostPort, setHostPort] = useState(() => String(service.ports[0]?.hostPort || 25565));
	const [protocol, setProtocol] = useState<'http' | 'https' | 'tcp' | 'udp'>('http');
	const [pathPrefix, setPathPrefix] = useState('');
	const [noTlsVerify, setNoTlsVerify] = useState(false);

	// Optional SRV record settings for Direct DNS
	const [enableSrv, setEnableSrv] = useState(false);
	const [srvPreset, setSrvPreset] = useState('minecraft');
	const [srvService, setSrvService] = useState('_minecraft');
	const [srvProto, setSrvProto] = useState<'_tcp' | '_udp'>('_tcp');

	const load = async () => {
		try {
			const [stRes, domRes] = await Promise.all([
				apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/status'),
				apiFetch<{ domains: ServiceDomain[] }>(`/api/v1/services/${service.id}/domains`),
			]);
			setStatus(stRes.status);
			setDomains(domRes.domains || []);
			if (!zoneId) {
				const defaultZone = stRes.status.defaultZoneId || stRes.status.zones[0]?.id || '';
				if (defaultZone) setZoneId(defaultZone);
			}
			// If Tunnel isn't configured yet but Direct DNS is ready, default to Direct DNS
			if (!stRes.status.configured && stRes.status.hasApiToken && stRes.status.directDnsEnabled && stRes.status.effectivePublicIp) {
				setMode('dns');
				setProtocol('tcp');
			}
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load domains');
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load();
	}, [service.id]);

	const canUseTunnel = Boolean(status?.configured);
	const canUseDirectDns = Boolean(status?.hasApiToken && status?.directDnsEnabled && status?.effectivePublicIp);

	const selectedZone = status?.zones.find((z) => z.id === zoneId) || status?.zones[0];
	const cleanSub = subdomain
		.trim()
		.toLowerCase()
		.replace(/^\.+|\.+$/g, '');
	const previewHost = selectedZone ? (cleanSub ? `${cleanSub}.${selectedZone.name}` : selectedZone.name) : '';

	const parsedHostPort = Number.parseInt(hostPort, 10);
	const isHostPortMapped =
		Number.isInteger(parsedHostPort) && service.ports.some((p) => p.hostPort === parsedHostPort && (protocol === 'udp' ? p.protocol === 'udp' : p.protocol === 'tcp'));

	const handleModeChange = (nextMode: ServiceDomainMode) => {
		setMode(nextMode);
		if (nextMode === 'dns') {
			setProtocol((prev) => (prev === 'udp' ? 'udp' : 'tcp'));
		} else {
			setProtocol((prev) => (prev === 'https' || prev === 'tcp' ? prev : 'http'));
		}
	};

	const handleAddDomain = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!selectedZone || !previewHost) return;

		if (mode === 'tunnel') {
			const portNum = Number.parseInt(containerPort, 10);
			if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
				notify('err', 'Enter a valid container port (1–65535)');
				return;
			}
			setSubmitting(true);
			try {
				await apiFetch(`/api/v1/services/${service.id}/domains`, {
					method: 'POST',
					body: JSON.stringify({
						mode: 'tunnel',
						hostname: previewHost,
						zoneId: selectedZone.id,
						containerPort: portNum,
						protocol,
						pathPrefix: pathPrefix.trim() || undefined,
						noTlsVerify,
					}),
				});
				setSubdomain('');
				setPathPrefix('');
				await load();
				onChanged();
				notify('ok', `Routed https://${previewHost} → ${service.containerName}:${portNum}`);
			} catch (err) {
				notify('err', err instanceof Error ? err.message : 'Failed to add domain');
			} finally {
				setSubmitting(false);
			}
			return;
		}

		// Direct DNS (A-record + optional SRV)
		if (!Number.isInteger(parsedHostPort) || parsedHostPort < 1 || parsedHostPort > 65535) {
			notify('err', 'Enter a valid host port (1–65535)');
			return;
		}
		if (enableSrv && !/^_[a-z0-9-]+$/i.test(srvService.trim())) {
			notify('err', 'SRV service name must start with _ (e.g. _minecraft)');
			return;
		}
		setSubmitting(true);
		try {
			await apiFetch(`/api/v1/services/${service.id}/domains`, {
				method: 'POST',
				body: JSON.stringify({
					mode: 'dns',
					hostname: previewHost,
					zoneId: selectedZone.id,
					hostPort: parsedHostPort,
					protocol: protocol === 'udp' ? 'udp' : 'tcp',
					...(enableSrv
						? {
								srv: {
									service: srvService.trim().toLowerCase(),
									proto: srvProto,
									priority: 0,
									weight: 5,
								},
							}
						: {}),
				}),
			});
			setSubdomain('');
			await load();
			onChanged();
			notify('ok', `Created Direct DNS A-record ${previewHost} → ${status?.effectivePublicIp}:${parsedHostPort}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to create Direct DNS record');
		} finally {
			setSubmitting(false);
		}
	};

	const handleToggleDomain = async (domain: ServiceDomain) => {
		try {
			await apiFetch(`/api/v1/services/${service.id}/domains/${domain.id}`, {
				method: 'PATCH',
				body: JSON.stringify({ enabled: !domain.enabled }),
			});
			await load();
			onChanged();
			notify('ok', `${domain.hostname} ${!domain.enabled ? 'enabled' : 'disabled'}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to update domain');
		}
	};

	const handleDeleteDomain = async (domain: ServiceDomain) => {
		const recordLabel = domain.mode === 'dns' ? (domain.srv ? 'A + SRV records' : 'A-record') : 'DNS CNAME';
		const ok = await dialog.confirm({
			title: 'Remove Domain',
			message: `Remove "${domain.hostname}" and its Cloudflare ${recordLabel}?`,
			confirmLabel: 'Remove',
		});
		if (!ok) return;
		try {
			await apiFetch(`/api/v1/services/${service.id}/domains/${domain.id}`, {
				method: 'DELETE',
			});
			await load();
			onChanged();
			notify('ok', `Removed ${domain.hostname}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to delete domain');
		}
	};

	if (loading) {
		return (
			<div className="py-10 flex items-center justify-center gap-2 text-xs text-(--text-muted)">
				<Loader2 className="h-4 w-4 animate-spin text-(--accent)" /> Loading Cloudflare domains...
			</div>
		);
	}

	if (!canUseTunnel && !canUseDirectDns) {
		return (
			<div className="max-w-2xl py-6 space-y-3">
				<div className="flex items-center gap-2 text-sm font-bold text-(--text)">
					<Cloud className="h-4 w-4 text-(--accent)" /> Cloudflare not configured yet
				</div>
				<p className="text-xs text-(--text-muted)">
					Connect your Cloudflare API token once in <strong>Server Settings → Domains</strong> to route HTTPS domains via <code>xernerx-cloudflared</code> or publish
					Direct DNS (<code>A</code> / <code>SRV</code>) records for raw TCP/UDP services.
				</p>
				{canOpenServerSettings && onOpenServerSettings && (
					<Button size="sm" onClick={onOpenServerSettings}>
						<Settings className="h-3.5 w-3.5" /> Open Domain Settings
					</Button>
				)}
			</div>
		);
	}

	return (
		<div className="space-y-6">
			{/* Tunnel / Direct DNS Status Strip */}
			<div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-(--border)/12 text-xs">
				<div className="flex flex-wrap items-center gap-2 text-(--text-muted)">
					{canUseTunnel && (
						<>
							<Cloud className="h-3.5 w-3.5 text-(--accent)" />
							<span>
								Tunnel <strong className="text-(--text) font-mono">{status?.tunnelName || status?.tunnelId?.slice(0, 8)}</strong>
							</span>
						</>
					)}
					{canUseTunnel && canUseDirectDns && <span>·</span>}
					{canUseDirectDns && (
						<span className="inline-flex items-center gap-1 font-mono">
							<Network className="h-3.5 w-3.5 text-(--accent)" /> Direct IP <strong className="text-(--text)">{status?.effectivePublicIp}</strong>
						</span>
					)}
				</div>
				<div className="flex items-center gap-1.5">
					{canUseTunnel && <Badge variant={status?.containerStatus === 'running' ? 'green' : 'orange'}>cloudflared: {status?.containerStatus}</Badge>}
					{canUseDirectDns && <Badge variant="accent">Direct DNS ready</Badge>}
				</div>
			</div>

			{/* Add Domain Form */}
			<form onSubmit={handleAddDomain} className="space-y-3 pb-5 border-b border-(--border)/12">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="text-xs font-bold text-(--text)">Expose Service Domain</div>
					{canUseTunnel && canUseDirectDns && (
						<div className="inline-flex rounded-xl border border-(--border)/15 bg-(--background)/60 p-0.5 text-[11px] font-semibold">
							<button
								type="button"
								onClick={() => handleModeChange('tunnel')}
								className={`cursor-pointer rounded-lg px-2.5 py-1 transition ${
									mode === 'tunnel' ? 'bg-(--accent) text-(--accent-contrast)' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								Cloudflare Tunnel (HTTPS)
							</button>
							<button
								type="button"
								onClick={() => handleModeChange('dns')}
								className={`cursor-pointer rounded-lg px-2.5 py-1 transition ${
									mode === 'dns' ? 'bg-(--accent) text-(--accent-contrast)' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								Direct DNS (A-record)
							</button>
						</div>
					)}
				</div>

				<div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
					<div className="sm:col-span-5">
						<Input
							value={subdomain}
							onChange={(e) => setSubdomain(e.target.value)}
							placeholder={mode === 'dns' ? 'Subdomain (e.g. play, mc)' : 'Subdomain (blank for apex)'}
							className="font-mono h-9 text-xs"
						/>
					</div>
					<div className="sm:col-span-4">
						<select
							value={selectedZone?.id || ''}
							onChange={(e) => setZoneId(e.target.value)}
							className="h-9 w-full rounded-2xl border border-(--border)/15 bg-(--background)/80 px-3 font-mono text-xs text-(--text) outline-none focus:border-(--accent)"
						>
							{(status?.zones || []).map((z) => (
								<option key={z.id} value={z.id}>
									.{z.name}
								</option>
							))}
						</select>
					</div>
					<div className="sm:col-span-3">
						{mode === 'tunnel' ? (
							<Input
								type="number"
								min={1}
								max={65535}
								required
								value={containerPort}
								onChange={(e) => setContainerPort(e.target.value)}
								placeholder="Container port"
								className="font-mono h-9 text-xs"
							/>
						) : (
							<Input
								type="number"
								min={1}
								max={65535}
								required
								value={hostPort}
								onChange={(e) => setHostPort(e.target.value)}
								placeholder="Host port (25565)"
								className="font-mono h-9 text-xs"
							/>
						)}
					</div>
				</div>

				{mode === 'tunnel' ? (
					<div className="flex flex-wrap items-center gap-3 text-xs">
						<select
							value={protocol}
							onChange={(e) => setProtocol(e.target.value as 'http' | 'https' | 'tcp')}
							className="h-8 rounded-xl border border-(--border)/15 bg-(--background)/80 px-2.5 font-mono text-xs text-(--text) outline-none focus:border-(--accent)"
						>
							<option value="http">Origin: http://</option>
							<option value="https">Origin: https://</option>
							<option value="tcp">Origin: tcp://</option>
						</select>
						<input
							value={pathPrefix}
							onChange={(e) => setPathPrefix(e.target.value)}
							placeholder="Optional path prefix (e.g. /api)"
							className="h-8 w-56 rounded-xl border border-(--border)/15 bg-(--background)/65 px-3 font-mono text-xs text-(--text) outline-none focus:border-(--accent)"
						/>
						{protocol === 'https' && (
							<label className="inline-flex cursor-pointer items-center gap-1.5 text-(--text-muted)">
								<input type="checkbox" checked={noTlsVerify} onChange={(e) => setNoTlsVerify(e.target.checked)} className="accent-(--accent)" />
								No TLS Verify
							</label>
						)}
						{service.ports.length > 0 && (
							<div className="flex items-center gap-1 text-[11px] text-(--text-muted)">
								<span>Ports:</span>
								{service.ports.map((p) => (
									<button
										key={`${p.hostPort}:${p.containerPort}/${p.protocol}`}
										type="button"
										onClick={() => setContainerPort(String(p.containerPort))}
										className="cursor-pointer rounded-lg bg-(--foreground)/50 px-2 py-0.5 font-mono hover:text-(--accent)"
									>
										:{p.containerPort}
									</button>
								))}
							</div>
						)}
					</div>
				) : (
					<div className="space-y-2.5 text-xs">
						<div className="flex flex-wrap items-center gap-3">
							<select
								value={protocol === 'udp' ? 'udp' : 'tcp'}
								onChange={(e) => {
									const nextP = e.target.value as 'tcp' | 'udp';
									setProtocol(nextP);
									if (srvPreset === 'custom') setSrvProto(nextP === 'udp' ? '_udp' : '_tcp');
								}}
								className="h-8 rounded-xl border border-(--border)/15 bg-(--background)/80 px-2.5 font-mono text-xs text-(--text) outline-none focus:border-(--accent)"
							>
								<option value="tcp">Protocol: TCP</option>
								<option value="udp">Protocol: UDP</option>
							</select>

							<label className="inline-flex cursor-pointer items-center gap-1.5 text-(--text-muted)">
								<input type="checkbox" checked={enableSrv} onChange={(e) => setEnableSrv(e.target.checked)} className="accent-(--accent)" />
								Add SRV record (portless connect)
							</label>

							{service.ports.length > 0 && (
								<div className="flex items-center gap-1 text-[11px] text-(--text-muted)">
									<span>Host ports:</span>
									{service.ports.map((p) => (
										<button
											key={`${p.hostPort}:${p.containerPort}/${p.protocol}`}
											type="button"
											onClick={() => {
												setHostPort(String(p.hostPort));
												setProtocol(p.protocol);
											}}
											className="cursor-pointer rounded-lg bg-(--foreground)/50 px-2 py-0.5 font-mono hover:text-(--accent)"
										>
											:{p.hostPort}/{p.protocol}
										</button>
									))}
								</div>
							)}
						</div>

						{enableSrv && (
							<div className="flex flex-wrap items-center gap-2 rounded-2xl border border-(--border)/12 bg-(--background)/45 p-2.5">
								<select
									value={srvPreset}
									onChange={(e) => {
										const id = e.target.value;
										setSrvPreset(id);
										const found = SRV_PRESETS.find((p) => p.id === id);
										if (found && id !== 'custom') {
											setSrvService(found.service);
											setSrvProto(found.proto);
											setProtocol(found.proto === '_udp' ? 'udp' : 'tcp');
										}
									}}
									className="h-8 rounded-xl border border-(--border)/15 bg-(--background)/80 px-2.5 text-xs text-(--text) outline-none focus:border-(--accent)"
								>
									{SRV_PRESETS.map((p) => (
										<option key={p.id} value={p.id}>
											{p.label}
										</option>
									))}
								</select>
								<input
									value={srvService}
									onChange={(e) => {
										setSrvService(e.target.value);
										setSrvPreset('custom');
									}}
									placeholder="_minecraft"
									className="h-8 w-36 rounded-xl border border-(--border)/15 bg-(--background)/65 px-2.5 font-mono text-xs text-(--text) outline-none focus:border-(--accent)"
								/>
								<select
									value={srvProto}
									onChange={(e) => {
										setSrvProto(e.target.value as '_tcp' | '_udp');
										setSrvPreset('custom');
									}}
									className="h-8 rounded-xl border border-(--border)/15 bg-(--background)/80 px-2 font-mono text-xs text-(--text) outline-none focus:border-(--accent)"
								>
									<option value="_tcp">._tcp</option>
									<option value="_udp">._udp</option>
								</select>
							</div>
						)}

						{Number.isInteger(parsedHostPort) && parsedHostPort >= 1 && !isHostPortMapped && (
							<div className="flex items-center gap-2 rounded-xl border border-[var(--accent-orange)]/35 bg-[var(--accent-orange)]/10 px-3 py-2 text-[11px] text-[var(--accent-orange)]">
								<AlertTriangle className="h-3.5 w-3.5 shrink-0" />
								<span>
									Host port{' '}
									<code className="font-bold">
										{parsedHostPort}/{protocol === 'udp' ? 'udp' : 'tcp'}
									</code>{' '}
									is not mapped in this service&apos;s <strong>Settings → Port Mappings</strong> yet — map and redeploy it so traffic can reach the container.
								</span>
							</div>
						)}
					</div>
				)}

				<div className="flex flex-wrap items-center justify-between gap-2 pt-1">
					<div className="text-xs font-mono text-(--text-muted) truncate">
						{previewHost &&
							(mode === 'tunnel' ? (
								<>
									<span className="text-(--accent)">https://{previewHost}</span> → {protocol}://{service.containerName}:{containerPort || '?'}
								</>
							) : (
								<>
									<span className="text-(--accent)">A {previewHost}</span> → {status?.effectivePublicIp} (DNS-only)
									{enableSrv && ` · SRV ${srvService}.${srvProto}.${previewHost} → :${hostPort || '?'}`}
								</>
							))}
					</div>
					<Button type="submit" size="sm" loading={submitting} disabled={!previewHost}>
						<Plus className="h-3.5 w-3.5" /> {mode === 'dns' ? 'Create DNS Record' : 'Add Domain'}
					</Button>
				</div>
			</form>

			{/* Configured Domains List */}
			{domains.length === 0 ? (
				<div className="py-8 text-center text-xs text-(--text-muted)">No public domains routed to this service yet.</div>
			) : (
				<div className="divide-y divide-(--border)/10">
					{domains.map((d) => {
						const isDns = d.mode === 'dns';
						const connectAddress = isDns ? (d.srv ? d.hostname : `${d.hostname}:${d.hostPort || d.containerPort}`) : `https://${d.hostname}${d.pathPrefix || ''}`;
						return (
							<div key={d.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
								<div className="min-w-0 space-y-0.5">
									<div className="flex flex-wrap items-center gap-2">
										<span
											className={`h-2 w-2 rounded-full ${
												!d.enabled
													? 'bg-(--text-muted)/40'
													: d.status === 'active'
														? 'bg-[#22c55e]'
														: d.status === 'error'
															? 'bg-[var(--accent-red)]'
															: 'bg-[var(--accent-orange)]'
											}`}
										/>
										{isDns ? (
											<button
												type="button"
												onClick={() => {
													void navigator.clipboard.writeText(connectAddress);
													notify('ok', `Copied ${connectAddress}`);
												}}
												className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-xs font-semibold text-(--text) hover:text-(--accent) truncate"
												title="Copy address"
											>
												<Network className="h-3.5 w-3.5 text-(--accent) shrink-0" />
												{connectAddress}
												<Copy className="h-3 w-3 opacity-60 shrink-0" />
											</button>
										) : (
											<a
												href={connectAddress}
												target="_blank"
												rel="noreferrer"
												className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-(--text) hover:text-(--accent) truncate"
											>
												<Globe className="h-3.5 w-3.5 text-(--accent) shrink-0" />
												{connectAddress}
												<ExternalLink className="h-3 w-3 opacity-60 shrink-0" />
											</a>
										)}
										<Badge variant={isDns ? 'muted' : 'accent'}>{isDns ? 'Direct DNS' : 'Tunnel'}</Badge>
									</div>
									<div className="pl-4 text-[11px] font-mono text-(--text-muted)">
										{isDns ? (
											<>
												A → {d.targetIp || '—'}:{d.hostPort || d.containerPort} ({d.protocol.toUpperCase()}, DNS-only)
												{d.srv && ` · SRV ${d.srv.service}.${d.srv.proto}.${d.hostname}`}
											</>
										) : (
											<>
												→ {d.protocol}://{service.containerName}:{d.containerPort}
												{d.noTlsVerify ? ' · noTLSVerify' : ''}
											</>
										)}
										{d.lastError && <span className="ml-2 text-[var(--accent-red)]">{d.lastError}</span>}
									</div>
								</div>
								<div className="flex items-center gap-2">
									<Button size="sm" variant="ghost" onClick={() => void handleToggleDomain(d)}>
										{d.enabled ? 'Disable' : 'Enable'}
									</Button>
									<button
										type="button"
										onClick={() => void handleDeleteDomain(d)}
										title="Remove domain"
										className="cursor-pointer rounded-lg p-1.5 text-(--text-muted) transition hover:text-[var(--accent-red)]"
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
	);
}
