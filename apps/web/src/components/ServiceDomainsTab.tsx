/** @format */

import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, Cloud, Copy, ExternalLink, Globe, Loader2, Network, Plus, Settings, Trash2 } from 'lucide-react';
import type { CloudflareTunnelStatus, ProjectService, ServiceDomain, ServiceDomainMode } from '@xernerx/panel-shared';
import { apiFetch } from '../lib/api';
import { useDialog } from './suite/DialogProvider';
import { Badge, Button, Input, Selector, Toggle } from '@xernerx/react-ui';

const SRV_PRESETS = [
	{ id: 'minecraft', label: 'Minecraft (_minecraft._tcp)', service: '_minecraft', proto: '_tcp' as const },
	{ id: 'teamspeak', label: 'TeamSpeak 3 (_ts3._udp)', service: '_ts3', proto: '_udp' as const },
	{ id: 'custom', label: 'Custom (_service._proto)', service: '_app', proto: '_tcp' as const },
];

const GLASS_CARD = 'rounded-3xl border border-(--border)/12 bg-(--foreground)/65 p-5 sm:p-6 shadow-sm backdrop-blur-md';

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
			<div className={`${GLASS_CARD} py-12 flex items-center justify-center gap-2 text-xs text-(--text-muted)`}>
				<Loader2 className="h-4 w-4 animate-spin text-(--accent)" /> Loading Cloudflare domains...
			</div>
		);
	}

	if (!canUseTunnel && !canUseDirectDns) {
		return (
			<div className={`${GLASS_CARD} space-y-3`}>
				<div className="flex items-center gap-2 text-sm font-bold text-(--text)">
					<Cloud className="h-4 w-4 text-(--accent)" /> Cloudflare not configured yet
				</div>
				<p className="text-xs text-(--text-muted) max-w-2xl leading-relaxed">
					Connect your Cloudflare API token once in <strong>Server Settings → Domains</strong> to route HTTPS domains via <code>xernerx-cloudflared</code> or publish
					Direct DNS (<code>A</code> / <code>SRV</code>) records for raw TCP/UDP services.
				</p>
				{canOpenServerSettings && onOpenServerSettings && (
					<div className="pt-1">
						<Button size="sm" className="rounded-full" onClick={onOpenServerSettings}>
							<Settings className="h-3.5 w-3.5" /> Open Domain Settings
						</Button>
					</div>
				)}
			</div>
		);
	}

	return (
		<div className="space-y-5">
			{/* Card 1: Expose Service Domain */}
			<form onSubmit={handleAddDomain} className={`${GLASS_CARD} space-y-5`}>
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div>
						<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
							<Globe className="h-4 w-4 text-(--accent)" /> Expose Service Domain
						</h3>
						<div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-(--text-muted)">
							{canUseTunnel && (
								<span className="inline-flex items-center gap-1.5">
									<Cloud className="h-3.5 w-3.5 text-(--accent)" />
									Tunnel <strong className="font-mono text-(--text)">{status?.tunnelName || status?.tunnelId?.slice(0, 8)}</strong>
								</span>
							)}
							{canUseTunnel && canUseDirectDns && <span aria-hidden="true">·</span>}
							{canUseDirectDns && (
								<span className="inline-flex items-center gap-1 font-mono">
									<Network className="h-3.5 w-3.5 text-(--accent)" /> Direct IP <strong className="text-(--text)">{status?.effectivePublicIp}</strong>
								</span>
							)}
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{canUseTunnel && <Badge variant={status?.containerStatus === 'running' ? 'green' : 'orange'}>cloudflared: {status?.containerStatus}</Badge>}
						{canUseDirectDns && <Badge variant="accent">Direct DNS ready</Badge>}
					</div>
				</div>

				{canUseTunnel && canUseDirectDns && (
					<div className="inline-flex flex-wrap items-center gap-1 rounded-2xl border border-(--border)/12 bg-(--background)/55 p-1">
						<button
							type="button"
							onClick={() => handleModeChange('tunnel')}
							className={`cursor-pointer rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
								mode === 'tunnel' ? 'bg-(--accent) text-white shadow-sm' : 'text-(--text-muted) hover:bg-(--foreground)/50 hover:text-(--text)'
							}`}
						>
							Cloudflare Tunnel (HTTPS)
						</button>
						<button
							type="button"
							onClick={() => handleModeChange('dns')}
							className={`cursor-pointer rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
								mode === 'dns' ? 'bg-(--accent) text-white shadow-sm' : 'text-(--text-muted) hover:bg-(--foreground)/50 hover:text-(--text)'
							}`}
						>
							Direct DNS (A-record)
						</button>
					</div>
				)}

				<div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
					<div className="sm:col-span-5 space-y-1.5">
						<label htmlFor="dom-subdomain" className="text-xs font-semibold text-(--text-muted)">
							Subdomain <span className="font-normal opacity-70">(blank for apex)</span>
						</label>
						<Input
							id="dom-subdomain"
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							value={subdomain}
							onChange={(e) => setSubdomain(e.target.value)}
							placeholder={mode === 'dns' ? 'e.g. play, mc' : 'e.g. app, api'}
							className="font-mono"
						/>
					</div>

					<div className="sm:col-span-4 space-y-1.5">
						<label className="text-xs font-semibold text-(--text-muted)">Zone</label>
						<Selector
							value={selectedZone?.id || ''}
							onChange={(val) => setZoneId(val)}
							options={(status?.zones || []).map((z) => ({
								value: z.id,
								label: `.${z.name}`,
							}))}
							toggleClassName="font-mono"
						/>
					</div>

					<div className="sm:col-span-3 space-y-1.5">
						<label htmlFor="dom-port" className="text-xs font-semibold text-(--text-muted)">
							{mode === 'tunnel' ? 'Container Port' : 'Host Port'} <span className="text-(--accent)">*</span>
						</label>
						{mode === 'tunnel' ? (
							<Input
								id="dom-port"
								type="text"
								inputMode="numeric"
								required
								value={containerPort}
								onChange={(e) => setContainerPort(e.target.value.replace(/[^\d]/g, ''))}
								placeholder="80"
								className="font-mono"
							/>
						) : (
							<Input
								id="dom-port"
								type="text"
								inputMode="numeric"
								required
								value={hostPort}
								onChange={(e) => setHostPort(e.target.value.replace(/[^\d]/g, ''))}
								placeholder="25565"
								className="font-mono"
							/>
						)}
					</div>
				</div>

				{mode === 'tunnel' ? (
					<div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
						<div className="sm:col-span-3 space-y-1.5">
							<label className="text-xs font-semibold text-(--text-muted)">Origin Protocol</label>
							<Selector
								value={protocol === 'udp' ? 'http' : protocol}
								onChange={(val) => setProtocol(val as 'http' | 'https' | 'tcp')}
								options={[
									{ value: 'http', label: 'http://' },
									{ value: 'https', label: 'https://' },
									{ value: 'tcp', label: 'tcp://' },
								]}
								toggleClassName="font-mono"
							/>
						</div>
						<div className="sm:col-span-5 space-y-1.5">
							<label htmlFor="dom-path-prefix" className="text-xs font-semibold text-(--text-muted)">
								Path Prefix <span className="font-normal opacity-70">(optional)</span>
							</label>
							<Input
								id="dom-path-prefix"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={pathPrefix}
								onChange={(e) => setPathPrefix(e.target.value)}
								placeholder="e.g. /api"
								className="font-mono"
							/>
						</div>
						<div className="sm:col-span-4 flex flex-wrap items-center gap-3 pb-1">
							{protocol === 'https' && (
								<Toggle checked={noTlsVerify} onCheckedChange={setNoTlsVerify} label="No TLS Verify" className="w-auto gap-2.5" />
							)}
							{service.ports.length > 0 && (
								<div className="flex flex-wrap items-center gap-1.5 text-[11px] text-(--text-muted)">
									<span>Detected ports:</span>
									{service.ports.map((p) => (
										<button
											key={`${p.hostPort}:${p.containerPort}/${p.protocol}`}
											type="button"
											onClick={() => setContainerPort(String(p.containerPort))}
											className="cursor-pointer rounded-full border border-(--border)/15 bg-(--background)/60 px-2.5 py-0.5 font-mono text-(--text) transition hover:border-(--accent)/45 hover:text-(--accent)"
										>
											:{p.containerPort}
										</button>
									))}
								</div>
							)}
						</div>
					</div>
				) : (
					<div className="space-y-4">
						<div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
							<div className="sm:col-span-3 space-y-1.5">
								<label className="text-xs font-semibold text-(--text-muted)">Protocol</label>
								<Selector
									value={protocol === 'udp' ? 'udp' : 'tcp'}
									onChange={(val) => {
										const nextP = val as 'tcp' | 'udp';
										setProtocol(nextP);
										if (srvPreset === 'custom') setSrvProto(nextP === 'udp' ? '_udp' : '_tcp');
									}}
									options={[
										{ value: 'tcp', label: 'TCP' },
										{ value: 'udp', label: 'UDP' },
									]}
									toggleClassName="font-mono"
								/>
							</div>

							<div className="sm:col-span-5 pt-4">
								<Toggle
									checked={enableSrv}
									onCheckedChange={setEnableSrv}
									label="Add SRV record"
									description="Allow portless connect (e.g. Minecraft, TeamSpeak)"
								/>
							</div>

							{service.ports.length > 0 && (
								<div className="sm:col-span-4 flex flex-wrap items-center gap-1.5 pt-4 text-[11px] text-(--text-muted)">
									<span>Host ports:</span>
									{service.ports.map((p) => (
										<button
											key={`${p.hostPort}:${p.containerPort}/${p.protocol}`}
											type="button"
											onClick={() => {
												setHostPort(String(p.hostPort));
												setProtocol(p.protocol);
											}}
											className="cursor-pointer rounded-full border border-(--border)/15 bg-(--background)/60 px-2.5 py-0.5 font-mono text-(--text) transition hover:border-(--accent)/45 hover:text-(--accent)"
										>
											:{p.hostPort}/{p.protocol}
										</button>
									))}
								</div>
							)}
						</div>

						{enableSrv && (
							<div className="grid grid-cols-1 sm:grid-cols-12 gap-3 rounded-2xl border border-(--border)/12 bg-(--background)/40 p-3.5">
								<div className="sm:col-span-5 space-y-1">
									<label className="text-[11px] font-semibold text-(--text-muted)">SRV Preset</label>
									<Selector
										size="sm"
										value={srvPreset}
										onChange={(id) => {
											setSrvPreset(id);
											const found = SRV_PRESETS.find((p) => p.id === id);
											if (found && id !== 'custom') {
												setSrvService(found.service);
												setSrvProto(found.proto);
												setProtocol(found.proto === '_udp' ? 'udp' : 'tcp');
											}
										}}
										options={SRV_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
									/>
								</div>
								<div className="sm:col-span-4 space-y-1">
									<label htmlFor="dom-srv-svc" className="text-[11px] font-semibold text-(--text-muted)">
										Service
									</label>
									<Input
										id="dom-srv-svc"
										value={srvService}
										onChange={(e) => {
											setSrvService(e.target.value);
											setSrvPreset('custom');
										}}
										placeholder="_minecraft"
										className="h-8 font-mono text-xs"
									/>
								</div>
								<div className="sm:col-span-3 space-y-1">
									<label className="text-[11px] font-semibold text-(--text-muted)">Proto</label>
									<Selector
										size="sm"
										value={srvProto}
										onChange={(val) => {
											setSrvProto(val as '_tcp' | '_udp');
											setSrvPreset('custom');
										}}
										options={[
											{ value: '_tcp', label: '._tcp' },
											{ value: '_udp', label: '._udp' },
										]}
										toggleClassName="font-mono"
									/>
								</div>
							</div>
						)}

						{Number.isInteger(parsedHostPort) && parsedHostPort >= 1 && !isHostPortMapped && (
							<div className="flex items-center gap-2.5 rounded-2xl border border-[var(--accent-orange)]/35 bg-[var(--accent-orange)]/10 px-4 py-2.5 text-xs text-[var(--accent-orange)]">
								<AlertTriangle className="h-4 w-4 shrink-0" />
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

				{/* Preview + Submit Bar */}
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-(--accent)/20 bg-(--accent)/8 px-4 py-2.5">
					<div className="flex items-center gap-2 text-xs font-mono text-(--text-muted) min-w-0 truncate">
						{previewHost &&
							(mode === 'tunnel' ? (
								<>
									<strong className="text-(--accent)">https://{previewHost}</strong>
									<ArrowRight className="h-3.5 w-3.5 shrink-0 opacity-60" />
									<span className="truncate">
										{protocol}://{service.containerName}:{containerPort || '?'}
									</span>
								</>
							) : (
								<>
									<strong className="text-(--accent)">A {previewHost}</strong>
									<ArrowRight className="h-3.5 w-3.5 shrink-0 opacity-60" />
									<span className="truncate">
										{status?.effectivePublicIp} (DNS-only)
										{enableSrv && ` · SRV ${srvService}.${srvProto}.${previewHost} → :${hostPort || '?'}`}
									</span>
								</>
							))}
					</div>
					<Button type="submit" size="sm" className="shrink-0 rounded-full" loading={submitting} disabled={!previewHost}>
						<Plus className="h-3.5 w-3.5" /> {mode === 'dns' ? 'Create DNS Record' : 'Add Domain'}
					</Button>
				</div>
			</form>

			{/* Card 2: Routed Domains Table */}
			<div className="rounded-3xl border border-(--border)/12 bg-(--foreground)/65 shadow-sm backdrop-blur-md overflow-hidden">
				<div tabIndex={0} role="region" aria-label="Service domains" className="overflow-x-auto focus:outline-none">
					<table className="w-full border-collapse text-left text-xs">
						<thead className="sticky top-0 z-10 border-b border-(--border)/12 bg-(--foreground)/85 backdrop-blur-md">
							<tr className="text-[11px] font-semibold uppercase tracking-wider text-(--text-muted)">
								<th scope="col" className="py-3 pl-5 pr-3">
									Domain
								</th>
								<th scope="col" className="px-3 py-3">
									Mode
								</th>
								<th scope="col" className="px-3 py-3">
									Target
								</th>
								<th scope="col" className="px-3 py-3">
									Status
								</th>
								<th scope="col" className="py-3 pl-3 pr-5 text-right">
									Actions
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-(--border)/10">
							{domains.length === 0 ? (
								<tr>
									<td colSpan={5} className="py-10 text-center text-xs text-(--text-muted)">
										No public domains routed to this service yet.
									</td>
								</tr>
							) : (
								domains.map((d) => {
									const isDns = d.mode === 'dns';
									const connectAddress = isDns ? (d.srv ? d.hostname : `${d.hostname}:${d.hostPort || d.containerPort}`) : `https://${d.hostname}${d.pathPrefix || ''}`;
									const statusDot = !d.enabled
										? 'bg-(--text-muted)/40'
										: d.status === 'active'
											? 'bg-[#22c55e] shadow-[0_0_6px_rgba(34,197,94,0.5)]'
											: d.status === 'error'
												? 'bg-[var(--accent-red)]'
												: 'bg-[var(--accent-orange)]';
									const statusLabel = !d.enabled ? 'Disabled' : d.status === 'active' ? 'Active' : d.status === 'error' ? 'Error' : 'Pending';
									return (
										<tr key={d.id} className="transition hover:bg-(--foreground)/45">
											<td className="py-3.5 pl-5 pr-3 whitespace-nowrap">
												{isDns ? (
													<button
														type="button"
														onClick={() => {
															void navigator.clipboard.writeText(connectAddress);
															notify('ok', `Copied ${connectAddress}`);
														}}
														className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-xs font-semibold text-(--text) transition hover:text-(--accent)"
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
														className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-(--text) transition hover:text-(--accent)"
													>
														<Globe className="h-3.5 w-3.5 text-(--accent) shrink-0" />
														{connectAddress}
														<ExternalLink className="h-3 w-3 opacity-60 shrink-0" />
													</a>
												)}
											</td>
											<td className="px-3 py-3.5 whitespace-nowrap">
												<Badge variant={isDns ? 'muted' : 'accent'}>{isDns ? 'Direct DNS' : 'Tunnel'}</Badge>
											</td>
											<td className="px-3 py-3.5 font-mono text-[11px] text-(--text-muted)">
												<div>
													{isDns ? (
														<>
															A → {d.targetIp || '—'}:{d.hostPort || d.containerPort} ({d.protocol.toUpperCase()})
															{d.srv && ` · SRV ${d.srv.service}.${d.srv.proto}`}
														</>
													) : (
														<>
															{d.protocol}://{service.containerName}:{d.containerPort}
															{d.noTlsVerify ? ' · noTLSVerify' : ''}
														</>
													)}
												</div>
												{d.lastError && <div className="mt-0.5 text-[var(--accent-red)]">{d.lastError}</div>}
											</td>
											<td className="px-3 py-3.5 whitespace-nowrap">
												<span className="inline-flex items-center gap-1.5 text-xs font-medium text-(--text-muted)">
													<span className={`h-2 w-2 rounded-full ${statusDot}`} />
													{statusLabel}
												</span>
											</td>
											<td className="py-3.5 pl-3 pr-5 whitespace-nowrap text-right">
												<div className="inline-flex items-center justify-end gap-1.5">
													<Button size="sm" variant="ghost" className="rounded-full" onClick={() => void handleToggleDomain(d)}>
														{d.enabled ? 'Disable' : 'Enable'}
													</Button>
													<button
														type="button"
														onClick={() => void handleDeleteDomain(d)}
														title="Remove domain"
														aria-label="Remove domain"
														className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-(--text-muted) transition hover:bg-[var(--accent-red)]/10 hover:text-[var(--accent-red)]"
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
		</div>
	);
}
