/** @format */

import React, { useEffect, useState } from 'react';
import { Cloud, ExternalLink, Globe, Loader2, Plus, Settings, Trash2 } from 'lucide-react';
import type { CloudflareTunnelStatus, ProjectService, ServiceDomain } from '@xernerx/panel-shared';
import { apiFetch } from '../lib/api';
import { Badge, Button, Input } from './suite/primitives';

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
	const [status, setStatus] = useState<CloudflareTunnelStatus | null>(null);
	const [domains, setDomains] = useState<ServiceDomain[]>(service.domains || []);
	const [loading, setLoading] = useState(true);
	const [submitting, setSubmitting] = useState(false);

	const [subdomain, setSubdomain] = useState('');
	const [zoneId, setZoneId] = useState('');
	const [containerPort, setContainerPort] = useState(() => String(service.ports[0]?.containerPort || 80));
	const [protocol, setProtocol] = useState<'http' | 'https' | 'tcp'>('http');
	const [pathPrefix, setPathPrefix] = useState('');
	const [noTlsVerify, setNoTlsVerify] = useState(false);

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
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load domains');
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load();
	}, [service.id]);

	const selectedZone = status?.zones.find((z) => z.id === zoneId) || status?.zones[0];
	const cleanSub = subdomain
		.trim()
		.toLowerCase()
		.replace(/^\.+|\.+$/g, '');
	const previewHost = selectedZone ? (cleanSub ? `${cleanSub}.${selectedZone.name}` : selectedZone.name) : '';

	const handleAddDomain = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!selectedZone || !previewHost) return;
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
		if (!window.confirm(`Remove domain "${domain.hostname}" and its Cloudflare DNS CNAME?`)) return;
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
				<Loader2 className="h-4 w-4 animate-spin text-(--accent)" /> Loading Cloudflare Tunnel domains...
			</div>
		);
	}

	if (!status?.configured) {
		return (
			<div className="max-w-2xl py-6 space-y-3">
				<div className="flex items-center gap-2 text-sm font-bold text-(--text)">
					<Cloud className="h-4 w-4 text-(--accent)" /> Cloudflare Tunnel not configured yet
				</div>
				<p className="text-xs text-(--text-muted)">
					Connect your Cloudflare API token once in <strong>Server Settings</strong> to route public HTTPS domains straight into this container via{' '}
					<code>xernerx-cloudflared</code> — no Traefik, no Caddy, and no open router ports required.
				</p>
				{canOpenServerSettings && onOpenServerSettings && (
					<Button size="sm" onClick={onOpenServerSettings}>
						<Settings className="h-3.5 w-3.5" /> Configure Cloudflare Tunnel
					</Button>
				)}
			</div>
		);
	}

	return (
		<div className="max-w-3xl space-y-6">
			{/* Tunnel Status Strip */}
			<div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-(--border)/12 text-xs">
				<div className="flex items-center gap-2 text-(--text-muted)">
					<Cloud className="h-3.5 w-3.5 text-(--accent)" />
					<span>
						Tunnel <strong className="text-(--text) font-mono">{status.tunnelName || status.tunnelId?.slice(0, 8)}</strong>
					</span>
					<span>·</span>
					<span className="font-mono">{service.containerName}</span>
				</div>
				<Badge variant={status.containerStatus === 'running' ? 'green' : 'orange'}>cloudflared: {status.containerStatus}</Badge>
			</div>

			{/* Add Domain Form */}
			<form onSubmit={handleAddDomain} className="space-y-3 pb-5 border-b border-(--border)/12">
				<div className="text-xs font-bold text-(--text)">Expose Service via Cloudflare Tunnel</div>
				<div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
					<div className="sm:col-span-5">
						<Input value={subdomain} onChange={(e) => setSubdomain(e.target.value)} placeholder="Subdomain (blank for apex)" className="font-mono h-9 text-xs" />
					</div>
					<div className="sm:col-span-4">
						<select
							value={selectedZone?.id || ''}
							onChange={(e) => setZoneId(e.target.value)}
							className="h-9 w-full rounded-2xl border border-(--border)/15 bg-(--background)/80 px-3 font-mono text-xs text-(--text) outline-none focus:border-(--accent)"
						>
							{status.zones.map((z) => (
								<option key={z.id} value={z.id}>
									.{z.name}
								</option>
							))}
						</select>
					</div>
					<div className="sm:col-span-3">
						<Input
							type="number"
							min={1}
							max={65535}
							required
							value={containerPort}
							onChange={(e) => setContainerPort(e.target.value)}
							placeholder="Port (e.g. 8080)"
							className="font-mono h-9 text-xs"
						/>
					</div>
				</div>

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
									key={`${p.hostPort}:${p.containerPort}`}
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

				<div className="flex flex-wrap items-center justify-between gap-2 pt-1">
					<div className="text-xs font-mono text-(--text-muted) truncate">
						{previewHost && (
							<>
								<span className="text-(--accent)">https://{previewHost}</span> → {protocol}://{service.containerName}:{containerPort || '?'}
							</>
						)}
					</div>
					<Button type="submit" size="sm" loading={submitting} disabled={!previewHost}>
						<Plus className="h-3.5 w-3.5" /> Add Domain
					</Button>
				</div>
			</form>

			{/* Configured Domains List */}
			{domains.length === 0 ? (
				<div className="py-8 text-center text-xs text-(--text-muted)">No public domains routed to this service yet.</div>
			) : (
				<div className="divide-y divide-(--border)/10">
					{domains.map((d) => (
						<div key={d.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
							<div className="min-w-0 space-y-0.5">
								<div className="flex items-center gap-2">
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
									<a
										href={`https://${d.hostname}${d.pathPrefix || ''}`}
										target="_blank"
										rel="noreferrer"
										className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-(--text) hover:text-(--accent) truncate"
									>
										<Globe className="h-3.5 w-3.5 text-(--accent) shrink-0" />
										https://{d.hostname}
										{d.pathPrefix || ''}
										<ExternalLink className="h-3 w-3 opacity-60 shrink-0" />
									</a>
								</div>
								<div className="pl-4 text-[11px] font-mono text-(--text-muted)">
									→ {d.protocol}://{service.containerName}:{d.containerPort}
									{d.noTlsVerify ? ' · noTLSVerify' : ''}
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
					))}
				</div>
			)}
		</div>
	);
}
