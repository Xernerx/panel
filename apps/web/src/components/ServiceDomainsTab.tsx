/** @format */

import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Cloud, Copy, ExternalLink, Globe, Network, Plus, Settings, Trash2 } from 'lucide-react';
import type { CloudflareTunnelStatus, ProjectService, ServiceDomain, ServiceDomainMode } from '@xernerx/panel-shared';
import { useRefresh, useUniversalRefresh } from '@xernerx/react-providers';
import { Badge, Button, Card, Input, Selector, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader, Toggle } from '@xernerx/react-ui';
import { Alert, EmptyState, ErrorState, LoadingState, Tabs } from '@xernerx/react-components';
import { apiFetch } from '../lib/api';
import { useDialog } from './suite/DialogProvider';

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
	const { trackRefresh } = useRefresh();
	const [status, setStatus] = useState<CloudflareTunnelStatus | null>(null);
	const [domains, setDomains] = useState<ServiceDomain[]>(service.domains || []);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const hasLoadedOnceRef = useRef(false);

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
		if (hasLoadedOnceRef.current) {
			setRefreshing(true);
		} else {
			setLoading(true);
		}
		setLoadError(null);
		try {
			const [stRes, domRes] = await Promise.all([
				apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/status'),
				apiFetch<{ domains: ServiceDomain[] }>(`/api/v1/services/${service.id}/domains`),
			]);
			setStatus(stRes.status);
			setDomains(domRes.domains || []);
			hasLoadedOnceRef.current = true;
			if (!zoneId) {
				const defaultZone = stRes.status.defaultZoneId || stRes.status.zones[0]?.id || '';
				if (defaultZone) setZoneId(defaultZone);
			}
			if (!stRes.status.configured && stRes.status.hasApiToken && stRes.status.directDnsEnabled && stRes.status.effectivePublicIp) {
				setMode('dns');
				setProtocol('tcp');
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to load domains';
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
		void load();
	}, [service.id]);

	useUniversalRefresh(() => trackRefresh(() => loadRef.current(), 'panel:domains'));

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

	return (
		<LoadingState
			loading={loading}
			refreshing={refreshing}
			error={
				loadError ? (
					<ErrorState title="Failed to load domains" description={loadError} blame="server" onRetry={() => void load()} />
				) : null
			}
			isEmpty={!canUseTunnel && !canUseDirectDns}
			empty={
				<EmptyState
					icon={<Cloud className="h-6 w-6" />}
					title="Cloudflare not configured yet"
					description="Connect your Cloudflare API token once in Server Settings → Domains to route HTTPS domains via xernerx-cloudflared or publish Direct DNS (A / SRV) records."
					action={
						canOpenServerSettings && onOpenServerSettings ? (
							<Button size="sm" shape="pill" onClick={onOpenServerSettings}>
								<Settings className="h-3.5 w-3.5" /> Open Domain Settings
							</Button>
						) : undefined
					}
				/>
			}
		>
		<div className="space-y-5">
			{/* Card 1: Expose Service Domain */}
			<Card
				title="Expose Service Domain"
				icon={<Globe className="h-4 w-4 text-(--accent)" />}
				description={
					<span className="inline-flex flex-wrap items-center gap-2">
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
					</span>
				}
				headerActions={
					<div className="flex flex-wrap items-center gap-2">
						{canUseTunnel && <Badge variant={status?.containerStatus === 'running' ? 'green' : 'orange'}>cloudflared: {status?.containerStatus}</Badge>}
						{canUseDirectDns && <Badge variant="accent">Direct DNS ready</Badge>}
					</div>
				}
			>
				<form onSubmit={handleAddDomain} className="space-y-5">
					{canUseTunnel && canUseDirectDns && (
						<Tabs
							variant="primary"
							size="sm"
							activeTab={mode}
							onChange={(id) => handleModeChange(id as ServiceDomainMode)}
							tabs={[
								{ id: 'tunnel', label: 'Cloudflare Tunnel (HTTPS)' },
								{ id: 'dns', label: 'Direct DNS (A-record)' },
							]}
						/>
					)}

					<div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
						<div className="sm:col-span-5">
							<Input
								id="dom-subdomain"
								label="Subdomain (blank for apex)"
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

						<div className="sm:col-span-3">
							{mode === 'tunnel' ? (
								<Input
									id="dom-port"
									label="Container Port"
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
									label="Host Port"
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
							<div className="sm:col-span-5">
								<Input
									id="dom-path-prefix"
									label="Path Prefix (optional)"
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
								{protocol === 'https' && <Toggle checked={noTlsVerify} onCheckedChange={setNoTlsVerify} label="No TLS Verify" className="w-auto gap-2.5" />}
								{service.ports.length > 0 && (
									<div className="flex flex-wrap items-center gap-1.5 text-[11px] text-(--text-muted)">
										<span>Detected ports:</span>
										{service.ports.map((p) => (
											<Button
												key={`${p.hostPort}:${p.containerPort}/${p.protocol}`}
												type="button"
												size="xs"
												variant="secondary"
												shape="pill"
												className="font-mono"
												onClick={() => setContainerPort(String(p.containerPort))}
											>
												:{p.containerPort}
											</Button>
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
									<Toggle checked={enableSrv} onCheckedChange={setEnableSrv} label="Add SRV record" description="Allow portless connect (e.g. Minecraft, TeamSpeak)" />
								</div>

								{service.ports.length > 0 && (
									<div className="sm:col-span-4 flex flex-wrap items-center gap-1.5 pt-4 text-[11px] text-(--text-muted)">
										<span>Host ports:</span>
										{service.ports.map((p) => (
											<Button
												key={`${p.hostPort}:${p.containerPort}/${p.protocol}`}
												type="button"
												size="xs"
												variant="secondary"
												shape="pill"
												className="font-mono"
												onClick={() => {
													setHostPort(String(p.hostPort));
													setProtocol(p.protocol);
												}}
											>
												:{p.hostPort}/{p.protocol}
											</Button>
										))}
									</div>
								)}
							</div>

							{enableSrv && (
								<Card variant="recessed" size="sm">
									<div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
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
										<div className="sm:col-span-4">
											<Input
												id="dom-srv-svc"
												label="Service"
												size="sm"
												value={srvService}
												onChange={(e) => {
													setSrvService(e.target.value);
													setSrvPreset('custom');
												}}
												placeholder="_minecraft"
												className="font-mono text-xs"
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
								</Card>
							)}

							{Number.isInteger(parsedHostPort) && parsedHostPort >= 1 && !isHostPortMapped && (
								<Alert variant="warning" size="sm">
									Host port{' '}
									<code className="font-bold">
										{parsedHostPort}/{protocol === 'udp' ? 'udp' : 'tcp'}
									</code>{' '}
									is not mapped in this service&apos;s <strong>Settings → Port Mappings</strong> yet — map and redeploy it so traffic can reach the container.
								</Alert>
							)}
						</div>
					)}

					{/* Preview + Submit Bar */}
					<Alert
						variant="primary"
						size="sm"
						icon={false}
						action={
							<Button type="submit" size="sm" shape="pill" loading={submitting} disabled={!previewHost}>
								<Plus className="h-3.5 w-3.5" /> {mode === 'dns' ? 'Create DNS Record' : 'Add Domain'}
							</Button>
						}
					>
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
					</Alert>
				</form>
			</Card>

			{/* Card 2: Routed Domains Table */}
			{domains.length === 0 ? (
				<EmptyState
					icon={<Globe className="h-6 w-6" />}
					title="No public domains yet"
					description="Expose this service above via Cloudflare Tunnel or Direct DNS."
				/>
			) : (
			<Table size="sm" stickyHeader hoverable ariaLabel="Service domains">
				<TableHead>
					<TableRow>
						<TableHeader>Domain</TableHeader>
						<TableHeader>Mode</TableHeader>
						<TableHeader>Target</TableHeader>
						<TableHeader>Status</TableHeader>
						<TableHeader align="right">Actions</TableHeader>
					</TableRow>
				</TableHead>
				<TableBody>
					{domains.map((d) => {
						const isDns = d.mode === 'dns';
						const connectAddress = isDns ? (d.srv ? d.hostname : `${d.hostname}:${d.hostPort || d.containerPort}`) : `https://${d.hostname}${d.pathPrefix || ''}`;
						const statusVariant = !d.enabled ? 'muted' : d.status === 'active' ? 'green' : d.status === 'error' ? 'red' : 'orange';
						const statusLabel = !d.enabled ? 'Disabled' : d.status === 'active' ? 'Active' : d.status === 'error' ? 'Error' : 'Pending';
						return (
							<TableRow key={d.id}>
								<TableRowHeader className="whitespace-nowrap">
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
								</TableRowHeader>
								<TableCell className="whitespace-nowrap">
									<Badge variant={isDns ? 'muted' : 'accent'}>{isDns ? 'Direct DNS' : 'Tunnel'}</Badge>
								</TableCell>
								<TableCell className="font-mono text-[11px] text-(--text-muted)">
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
								</TableCell>
								<TableCell className="whitespace-nowrap">
									<Badge variant={statusVariant} size="sm" dot ghost>
										{statusLabel}
									</Badge>
								</TableCell>
								<TableCell align="right" className="whitespace-nowrap">
									<div className="inline-flex items-center justify-end gap-1.5">
										<Button size="xs" variant="secondary" ghost shape="pill" onClick={() => void handleToggleDomain(d)}>
											{d.enabled ? 'Disable' : 'Enable'}
										</Button>
										<Button size="icon-xs" variant="danger" ghost shape="pill" title="Remove domain" aria-label="Remove domain" onClick={() => void handleDeleteDomain(d)}>
											<Trash2 className="h-3.5 w-3.5" />
										</Button>
									</div>
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
			)}
		</div>
		</LoadingState>
	);
}
