/** @format */

import React, { useEffect, useState } from 'react';
import { ArrowLeft, Cloud, Download, ExternalLink, Globe, Link2, Play, Radio, RefreshCw, Save, Server, Shield, Unlink, Users } from 'lucide-react';
import type {
	CloudflareAccount,
	CloudflareTunnelStatus,
	CloudflareTunnelSummary,
	CloudflareZone,
	PanelServerSettings,
	PanelUser,
	PulseHeadlessStatus,
	PulseLinkStatus,
} from '@xernerx/panel-shared';
import { Badge, Button, Input } from '../components/suite/primitives';
import { apiFetch } from '../lib/api';
import { UsersSection } from './UsersSection';

type SettingsSubTab = 'general' | 'cloudflare' | 'pulse' | 'users';

export function SettingsSection({
	currentUser,
	canManageUsers,
	canManageSettings,
	onBack,
	notify,
	onStatusChange,
}: {
	currentUser: PanelUser | null;
	canManageUsers: boolean;
	canManageSettings: boolean;
	onBack: () => void;
	notify: (type: 'ok' | 'err', text: string) => void;
	onStatusChange: () => void;
}) {
	const showUsersTab = Boolean(canManageUsers && currentUser);
	const [subTab, setSubTab] = useState<SettingsSubTab>(canManageSettings || !showUsersTab ? 'general' : 'users');
	const [pulse, setPulse] = useState<PulseLinkStatus | null>(null);
	const [headless, setHeadless] = useState<PulseHeadlessStatus | null>(null);
	const [settingsName, setSettingsName] = useState('');
	const [cloudflareDomain, setCloudflareDomain] = useState('');

	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const [step, setStep] = useState<'login' | 'enroll'>('login');
	const [sites, setSites] = useState<Array<{ id: string; name: string }>>([]);
	const [siteId, setSiteId] = useState('');
	const [serverName, setServerName] = useState('');
	const [panelPublicUrl, setPanelPublicUrl] = useState('');
	const [alsoEnrollHeadless, setAlsoEnrollHeadless] = useState(true);
	const [busy, setBusy] = useState(false);

	const [currentPassword, setCurrentPassword] = useState('');
	const [newPassword, setNewPassword] = useState('');

	// Cloudflare Tunnel state
	const [cfStatus, setCfStatus] = useState<CloudflareTunnelStatus | null>(null);
	const [cfApiToken, setCfApiToken] = useState('');
	const [cfAccounts, setCfAccounts] = useState<CloudflareAccount[]>([]);
	const [cfZones, setCfZones] = useState<CloudflareZone[]>([]);
	const [cfTunnelsByAccount, setCfTunnelsByAccount] = useState<Record<string, CloudflareTunnelSummary[]>>({});
	const [cfAccountId, setCfAccountId] = useState('');
	const [cfDefaultZoneId, setCfDefaultZoneId] = useState('');
	const [cfSelectedTunnelId, setCfSelectedTunnelId] = useState('');
	const [cfNewTunnelName, setCfNewTunnelName] = useState('');
	const [cfExposePanelHost, setCfExposePanelHost] = useState('');
	const [cfEditing, setCfEditing] = useState(false);
	const [cfBusy, setCfBusy] = useState(false);

	// Self-update state
	interface UpdateStatusPayload {
		currentVersion: string;
		currentCommit?: string;
		latestCommit?: string;
		latestCommitMessage?: string;
		latestCommitDate?: string;
		behindCount: number;
		updateAvailable: boolean;
		updating: boolean;
		branch: string;
		hasGitRepo: boolean;
		canSelfUpdate: boolean;
		lastLog?: string;
		error?: string;
	}
	const [updateInfo, setUpdateInfo] = useState<UpdateStatusPayload | null>(null);
	const [checkingUpdate, setCheckingUpdate] = useState(false);
	const [applyingUpdate, setApplyingUpdate] = useState(false);
	const [preUpdateBootId, setPreUpdateBootId] = useState<string | null>(null);

	const loadUpdateStatus = async (fetchRemote = false) => {
		if (!canManageSettings) return;
		setCheckingUpdate(true);
		try {
			const [res, health] = await Promise.all([
				apiFetch<{ update: UpdateStatusPayload }>(`/api/v1/system/update${fetchRemote ? '?check=1' : ''}`),
				fetch('/api/v1/health', { cache: 'no-store' })
					.then((r) => (r.ok ? (r.json() as Promise<{ bootId?: string }>) : null))
					.catch(() => null),
			]);
			setUpdateInfo(res.update);
			if (health?.bootId) {
				setPreUpdateBootId((prev) => prev || health.bootId || null);
			}
			if (res.update.updating) setApplyingUpdate(true);
		} catch {
			// ignore
		} finally {
			setCheckingUpdate(false);
		}
	};

	useEffect(() => {
		if (!applyingUpdate) return;
		let cancelled = false;
		let wentDown = false;
		const startedAt = Date.now();
		let initialBoot = preUpdateBootId;

		const poll = setInterval(async () => {
			if (cancelled) return;
			if (Date.now() - startedAt > 240_000) {
				clearInterval(poll);
				setApplyingUpdate(false);
				return;
			}
			try {
				const h = await fetch('/api/v1/health', { cache: 'no-store' });
				if (h.ok) {
					const data = (await h.json().catch(() => ({}))) as { bootId?: string };
					if (!initialBoot && data.bootId) {
						initialBoot = data.bootId;
					}
					const bootChanged = Boolean(initialBoot && data.bootId && data.bootId !== initialBoot);
					if (wentDown || bootChanged) {
						clearInterval(poll);
						window.location.reload();
						return;
					}
					// Daemon still building — refresh live update log & check if build finished without restart
					try {
						const st = await apiFetch<{ update: UpdateStatusPayload }>('/api/v1/system/update');
						if (!cancelled) {
							setUpdateInfo(st.update);
							if (!st.update.updating && Date.now() - startedAt > 5_000) {
								clearInterval(poll);
								setApplyingUpdate(false);
							}
						}
					} catch {
						wentDown = true;
					}
				} else {
					wentDown = true;
				}
			} catch {
				wentDown = true;
			}
		}, 2500);

		return () => {
			cancelled = true;
			clearInterval(poll);
		};
	}, [applyingUpdate, preUpdateBootId]);

	const triggerPanelUpdate = async (force = false) => {
		setApplyingUpdate(true);
		try {
			const health = await fetch('/api/v1/health', { cache: 'no-store' })
				.then((r) => (r.ok ? (r.json() as Promise<{ bootId?: string }>) : null))
				.catch(() => null);
			if (health?.bootId) setPreUpdateBootId(health.bootId);

			const res = await apiFetch<{ ok: boolean; updated: boolean; message: string }>('/api/v1/system/update', {
				method: 'POST',
				body: JSON.stringify({ force }),
			});
			notify(res.ok ? 'ok' : 'err', res.message);
			if (!res.updated) {
				setApplyingUpdate(false);
			}
		} catch (err) {
			setApplyingUpdate(false);
			notify('err', err instanceof Error ? err.message : 'Update failed');
		}
	};

	const load = async () => {
		if (!canManageSettings) return;
		try {
			const [res, sys, cfRes] = await Promise.all([
				apiFetch<{ pulse: PulseLinkStatus; headless: PulseHeadlessStatus }>('/api/v1/pulse/status'),
				apiFetch<{ settings: PanelServerSettings }>('/api/v1/system/info').catch(() => null),
				apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/status').catch(() => null),
			]);
			setPulse(res.pulse);
			setHeadless(res.headless);
			if (sys?.settings) {
				setSettingsName(sys.settings.serverName || '');
				setCloudflareDomain(sys.settings.cloudflareDomain || '');
			}
			if (cfRes?.status) {
				setCfStatus(cfRes.status);
				setCfZones(cfRes.status.zones || []);
				if (cfRes.status.accountId) setCfAccountId(cfRes.status.accountId);
				if (cfRes.status.defaultZoneId) setCfDefaultZoneId(cfRes.status.defaultZoneId);
				if (cfRes.status.exposePanelHost) setCfExposePanelHost(cfRes.status.exposePanelHost);
			}
			const resolvedName = sys?.settings?.serverName || res.pulse.config.serverName || '';
			setServerName((prev) => prev || resolvedName);
			setCfNewTunnelName((prev) => prev || (resolvedName ? `xernerx-${resolvedName.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}` : 'xernerx-panel'));
			setPanelPublicUrl((prev) => prev || (sys?.settings?.cloudflareDomain ? `https://${sys.settings.cloudflareDomain}` : ''));
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load settings');
		}
	};

	const handleCfConnect = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!cfApiToken.trim()) return;
		setCfBusy(true);
		try {
			const res = await apiFetch<{
				accounts: CloudflareAccount[];
				zones: CloudflareZone[];
				tunnelsByAccount: Record<string, CloudflareTunnelSummary[]>;
				status: CloudflareTunnelStatus;
			}>('/api/v1/cloudflare/connect', {
				method: 'POST',
				body: JSON.stringify({ apiToken: cfApiToken.trim() }),
			});
			setCfAccounts(res.accounts);
			setCfZones(res.zones);
			setCfTunnelsByAccount(res.tunnelsByAccount);
			setCfStatus(res.status);
			if (res.accounts[0]) setCfAccountId(res.accounts[0].id);
			if (res.zones[0]) setCfDefaultZoneId(res.zones[0].id);
			setCfApiToken('');
			setCfEditing(true);
			notify('ok', `Cloudflare connected (${res.zones.length} zone${res.zones.length === 1 ? '' : 's'} found)`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Cloudflare connection failed');
		} finally {
			setCfBusy(false);
		}
	};

	const handleCfOpenReconfigure = async () => {
		setCfBusy(true);
		try {
			const res = await apiFetch<{
				accounts: CloudflareAccount[];
				zones: CloudflareZone[];
				tunnelsByAccount: Record<string, CloudflareTunnelSummary[]>;
			}>('/api/v1/cloudflare/resources');
			setCfAccounts(res.accounts);
			setCfZones(res.zones);
			setCfTunnelsByAccount(res.tunnelsByAccount);
			if (!cfAccountId && res.accounts[0]) setCfAccountId(res.accounts[0].id);
			if (!cfDefaultZoneId && res.zones[0]) setCfDefaultZoneId(res.zones[0].id);
			if (cfStatus?.tunnelId) setCfSelectedTunnelId(cfStatus.tunnelId);
			setCfEditing(true);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load Cloudflare accounts');
		} finally {
			setCfBusy(false);
		}
	};

	const handleCfSetupTunnel = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!cfAccountId) return;
		setCfBusy(true);
		try {
			const acc = cfAccounts.find((a) => a.id === cfAccountId);
			const zone = cfZones.find((z) => z.id === cfDefaultZoneId);
			const existingTunnel = (cfTunnelsByAccount[cfAccountId] || []).find((t) => t.id === cfSelectedTunnelId);
			const res = await apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/tunnel/setup', {
				method: 'POST',
				body: JSON.stringify({
					accountId: cfAccountId,
					accountName: acc?.name,
					defaultZoneId: zone?.id,
					defaultZoneName: zone?.name,
					tunnelId: cfSelectedTunnelId || undefined,
					tunnelName: cfSelectedTunnelId ? existingTunnel?.name : cfNewTunnelName.trim() || undefined,
					exposePanelHost: cfExposePanelHost.trim() || null,
				}),
			});
			setCfStatus(res.status);
			setCfEditing(false);
			notify('ok', `Cloudflare Tunnel "${res.status.tunnelName || res.status.tunnelId}" is active!`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to start Cloudflare Tunnel');
		} finally {
			setCfBusy(false);
		}
	};

	useEffect(() => {
		void load();
		void loadUpdateStatus(false);
	}, [canManageSettings]);

	useEffect(() => {
		if (!canManageSettings && showUsersTab && subTab !== 'users') {
			setSubTab('users');
		} else if (!showUsersTab && subTab === 'users') {
			setSubTab('general');
		}
	}, [canManageSettings, showUsersTab, subTab]);

	const handlePulseLogin = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		try {
			const res = await apiFetch<{
				user: { username: string };
				sites: Array<{ id: string; name: string }>;
			}>('/api/v1/pulse/login', {
				method: 'POST',
				body: JSON.stringify({
					username,
					password,
				}),
			});
			setSites(res.sites);
			if (res.sites[0]) setSiteId(res.sites[0].id);
			setStep('enroll');
			notify('ok', `Signed in to Pulse as ${res.user.username}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Pulse login failed');
		} finally {
			setBusy(false);
		}
	};

	const handlePulseEnroll = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		try {
			const site = sites.find((s) => s.id === siteId);
			const res = await apiFetch<{
				ok: boolean;
				pulse: PulseLinkStatus;
				headlessEnroll?: { ok: boolean; error?: string };
			}>('/api/v1/pulse/enroll', {
				method: 'POST',
				body: JSON.stringify({
					serverName: serverName.trim() || undefined,
					siteId: siteId || undefined,
					siteName: site?.name,
					panelPublicUrl: panelPublicUrl.trim() || undefined,
					alsoEnrollHeadless,
				}),
			});
			setPulse(res.pulse);
			setStep('login');
			setPassword('');
			onStatusChange();
			await load();
			if (res.headlessEnroll && !res.headlessEnroll.ok) {
				notify('ok', `Panel linked to Pulse! (Headless note: ${res.headlessEnroll.error})`);
			} else {
				notify('ok', 'Server linked to Xernerx Pulse Master!');
			}
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Enrollment failed');
		} finally {
			setBusy(false);
		}
	};

	const headlessExternalUrl = headless ? `${window.location.protocol}//${window.location.hostname}:${headless.port}` : '';
	const showTabs = canManageSettings || showUsersTab;

	return (
		<div className="space-y-5">
			{/* Back + Title */}
			<div className="flex items-center gap-3">
				<button
					type="button"
					onClick={onBack}
					className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-(--text-muted) transition hover:bg-(--foreground)/50 hover:text-(--text)"
				>
					<ArrowLeft className="h-4 w-4" />
				</button>
				<h2 className="text-base font-bold text-(--text)">Server Settings</h2>
			</div>

			{/* Underline Tabs */}
			{showTabs && (
				<div className="flex flex-wrap gap-5 border-b border-(--border)/12">
					{canManageSettings && (
						<>
							<button
								type="button"
								onClick={() => setSubTab('general')}
								className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
									subTab === 'general' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								<Server className={`h-3.5 w-3.5 ${subTab === 'general' ? 'text-(--accent)' : ''}`} />
								<span>General</span>
								{updateInfo?.updateAvailable && <span className="h-1.5 w-1.5 rounded-full bg-(--accent)" title="Update available" />}
								{subTab === 'general' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
							</button>

							<button
								type="button"
								onClick={() => setSubTab('cloudflare')}
								className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
									subTab === 'cloudflare' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								<Cloud className={`h-3.5 w-3.5 ${subTab === 'cloudflare' ? 'text-(--accent)' : ''}`} />
								<span>Cloudflare</span>
								{cfStatus?.configured && (
									<span
										className={`h-1.5 w-1.5 rounded-full ${cfStatus.containerStatus === 'running' ? 'bg-[var(--accent-green)]' : 'bg-[var(--accent-orange)]'}`}
										title={`cloudflared: ${cfStatus.containerStatus}`}
									/>
								)}
								{subTab === 'cloudflare' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
							</button>

							<button
								type="button"
								onClick={() => setSubTab('pulse')}
								className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
									subTab === 'pulse' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								<Radio className={`h-3.5 w-3.5 ${subTab === 'pulse' ? 'text-(--accent)' : ''}`} />
								<span>Pulse</span>
								{pulse?.linked && (
									<span
										className={`h-1.5 w-1.5 rounded-full ${pulse.connected ? 'bg-[var(--accent-green)]' : 'bg-[var(--accent-orange)]'}`}
										title={pulse.connected ? 'Connected to Pulse' : 'Reconnecting to Pulse'}
									/>
								)}
								{subTab === 'pulse' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
							</button>
						</>
					)}
					{showUsersTab && (
						<button
							type="button"
							onClick={() => setSubTab('users')}
							className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
								subTab === 'users' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
							}`}
						>
							<Users className={`h-3.5 w-3.5 ${subTab === 'users' ? 'text-(--accent)' : ''}`} />
							<span>Users</span>
							{subTab === 'users' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
						</button>
					)}
				</div>
			)}

			{showUsersTab && subTab === 'users' && currentUser ? (
				<UsersSection currentUser={currentUser} notify={notify} />
			) : subTab === 'cloudflare' && canManageSettings ? (
				<div className="max-w-3xl">
					{/* Cloudflare Tunnels (Zero-Traefik) */}
					<div className="space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div>
								<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
									<Cloud className="h-4 w-4 text-(--accent)" /> Cloudflare Tunnels
								</h3>
								<p className="text-xs text-(--text-muted) mt-0.5">
									Route public HTTPS domains directly to Docker services via one managed <code>xernerx-cloudflared</code> container — no Traefik or open router
									ports.
								</p>
							</div>
							{cfStatus && (
								<Badge variant={cfStatus.configured && cfStatus.containerStatus === 'running' ? 'green' : cfStatus.configured ? 'orange' : 'muted'}>
									{cfStatus.configured ? `cloudflared: ${cfStatus.containerStatus}` : 'Not configured'}
								</Badge>
							)}
						</div>

						{cfStatus?.configured && !cfEditing ? (
							<div className="space-y-3">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
									<div>
										<div className="text-(--text-muted)">Tunnel</div>
										<div className="font-mono font-semibold text-(--text)">{cfStatus.tunnelName || cfStatus.tunnelId}</div>
									</div>
									<div>
										<div className="text-(--text-muted)">Default Zone</div>
										<div className="font-mono text-(--text)">{cfStatus.defaultZoneName || cfStatus.zones[0]?.name || '—'}</div>
									</div>
									<div>
										<div className="text-(--text-muted)">CNAME Target</div>
										<div className="font-mono text-(--text) truncate">{cfStatus.tunnelCnameTarget}</div>
									</div>
									<div>
										<div className="text-(--text-muted)">Active Service Domains</div>
										<div className="font-semibold text-(--text)">{cfStatus.activeDomainsCount}</div>
									</div>
									{cfStatus.exposePanelHost && (
										<div className="sm:col-span-2 text-(--text-muted)">
											Panel UI Host:{' '}
											<a href={`https://${cfStatus.exposePanelHost}`} target="_blank" rel="noreferrer" className="font-mono text-(--accent) hover:underline">
												https://{cfStatus.exposePanelHost}
											</a>
										</div>
									)}
									{cfStatus.lastSyncedAt && (
										<div className="sm:col-span-2 text-(--text-muted)">Last synced: {new Date(cfStatus.lastSyncedAt).toLocaleString()}</div>
									)}
									{cfStatus.lastError && <div className="sm:col-span-2 text-[var(--accent-red)] font-mono">{cfStatus.lastError}</div>}
								</div>
								<div className="flex flex-wrap gap-2">
									<Button
										size="sm"
										variant="ghost"
										loading={cfBusy}
										onClick={async () => {
											setCfBusy(true);
											try {
												const res = await apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/tunnel/sync', { method: 'POST' });
												setCfStatus(res.status);
												notify('ok', 'Synced Cloudflare Tunnel ingress & container attachments');
											} catch (err) {
												notify('err', err instanceof Error ? err.message : 'Sync failed');
											} finally {
												setCfBusy(false);
											}
										}}
									>
										<RefreshCw className="h-3.5 w-3.5" /> Sync Ingress
									</Button>
									<Button
										size="sm"
										variant="ghost"
										loading={cfBusy}
										onClick={async () => {
											setCfBusy(true);
											try {
												const res = await apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/tunnel/restart', { method: 'POST' });
												setCfStatus(res.status);
												notify('ok', 'Restarted xernerx-cloudflared container');
											} catch (err) {
												notify('err', err instanceof Error ? err.message : 'Restart failed');
											} finally {
												setCfBusy(false);
											}
										}}
									>
										<Play className="h-3.5 w-3.5" /> Restart Tunnel
									</Button>
									<Button size="sm" variant="ghost" disabled={cfBusy} onClick={() => void handleCfOpenReconfigure()}>
										Reconfigure
									</Button>
									<Button
										size="sm"
										variant="danger"
										disabled={cfBusy}
										onClick={async () => {
											if (!window.confirm('Disconnect Cloudflare Tunnel and remove the local xernerx-cloudflared container?')) return;
											setCfBusy(true);
											try {
												const res = await apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/disconnect', { method: 'POST' });
												setCfStatus(res.status);
												setCfAccounts([]);
												notify('ok', 'Disconnected Cloudflare Tunnel');
											} catch (err) {
												notify('err', err instanceof Error ? err.message : 'Disconnect failed');
											} finally {
												setCfBusy(false);
											}
										}}
									>
										<Unlink className="h-3.5 w-3.5" /> Disconnect
									</Button>
								</div>
							</div>
						) : cfEditing && cfAccounts.length > 0 ? (
							<form onSubmit={handleCfSetupTunnel} className="space-y-3">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
									<div className="space-y-1">
										<label className="text-[11px] font-semibold text-(--text-muted)">Cloudflare Account</label>
										<select
											value={cfAccountId}
											onChange={(e) => {
												setCfAccountId(e.target.value);
												setCfSelectedTunnelId('');
											}}
											className="h-10 w-full rounded-2xl border border-(--border)/15 bg-(--background)/80 px-3 text-sm text-(--text) outline-none focus:border-(--accent)"
										>
											{cfAccounts.map((a) => (
												<option key={a.id} value={a.id}>
													{a.name}
												</option>
											))}
										</select>
									</div>
									<div className="space-y-1">
										<label className="text-[11px] font-semibold text-(--text-muted)">Default Domain Zone</label>
										<select
											value={cfDefaultZoneId}
											onChange={(e) => setCfDefaultZoneId(e.target.value)}
											className="h-10 w-full rounded-2xl border border-(--border)/15 bg-(--background)/80 px-3 font-mono text-sm text-(--text) outline-none focus:border-(--accent)"
										>
											{cfZones.map((z) => (
												<option key={z.id} value={z.id}>
													{z.name}
												</option>
											))}
										</select>
									</div>
									<div className="space-y-1">
										<label className="text-[11px] font-semibold text-(--text-muted)">Tunnel</label>
										<select
											value={cfSelectedTunnelId}
											onChange={(e) => setCfSelectedTunnelId(e.target.value)}
											className="h-10 w-full rounded-2xl border border-(--border)/15 bg-(--background)/80 px-3 text-sm text-(--text) outline-none focus:border-(--accent)"
										>
											<option value="">+ Create new tunnel automatically</option>
											{(cfTunnelsByAccount[cfAccountId] || []).map((t) => (
												<option key={t.id} value={t.id}>
													Existing: {t.name} ({t.status || 'active'})
												</option>
											))}
										</select>
									</div>
									{!cfSelectedTunnelId && (
										<div className="space-y-1">
											<label className="text-[11px] font-semibold text-(--text-muted)">New Tunnel Name</label>
											<Input
												value={cfNewTunnelName}
												onChange={(e) => setCfNewTunnelName(e.target.value)}
												placeholder="xernerx-my-server"
												className="font-mono"
											/>
										</div>
									)}
									<div className="sm:col-span-2 space-y-1">
										<label className="text-[11px] font-semibold text-(--text-muted)">Optional: Expose Panel UI (:4060) via this Tunnel</label>
										<Input
											value={cfExposePanelHost}
											onChange={(e) => setCfExposePanelHost(e.target.value)}
											placeholder="e.g. panel.yourdomain.com (leave blank to skip)"
											className="font-mono"
										/>
									</div>
								</div>
								<div className="flex gap-2">
									<Button type="button" size="sm" variant="ghost" onClick={() => setCfEditing(false)}>
										Cancel
									</Button>
									<Button type="submit" size="sm" loading={cfBusy}>
										<Cloud className="h-3.5 w-3.5" /> {cfBusy ? 'Starting Tunnel...' : 'Save & Start Tunnel'}
									</Button>
								</div>
							</form>
						) : (
							<form onSubmit={handleCfConnect} className="space-y-2.5">
								<div className="flex flex-wrap gap-2">
									<Input
										required
										type="password"
										value={cfApiToken}
										onChange={(e) => setCfApiToken(e.target.value)}
										placeholder="Cloudflare API Token (encrypted in vault)"
										className="flex-1 min-w-[240px] font-mono"
									/>
									<Button type="submit" size="sm" loading={cfBusy}>
										<Link2 className="h-3.5 w-3.5" /> {cfBusy ? 'Verifying...' : 'Verify & Connect'}
									</Button>
								</div>
								<p className="text-[11px] text-(--text-muted)">
									Create a Custom API Token in Cloudflare with <code>Account → Cloudflare Tunnel → Edit</code> and <code>Zone → DNS → Edit</code>.
								</p>
							</form>
						)}
					</div>
				</div>
			) : subTab === 'pulse' && canManageSettings ? (
				<div className="max-w-3xl divide-y divide-(--border)/12">
					{/* Xernerx Pulse Master Link */}
					<div className="pb-6 space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div>
								<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
									<Cloud className="h-4 w-4 text-(--accent)" /> Xernerx Pulse Master Link
								</h3>
								<p className="text-xs text-(--text-muted) mt-0.5">
									Connect this server to official Xernerx Pulse Cloud (<code>pulse.xernerx.com</code>) or run standalone locally.
								</p>
							</div>
							{pulse && (
								<Badge variant={pulse.connected ? 'green' : pulse.linked ? 'orange' : 'muted'}>
									{pulse.connected ? 'Connected' : pulse.linked ? 'Reconnecting' : 'Standalone'}
								</Badge>
							)}
						</div>

						{pulse?.linked ? (
							<div className="space-y-3">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
									<div>
										<div className="text-(--text-muted)">Server Name</div>
										<div className="font-semibold text-(--text)">{pulse.config.serverName}</div>
									</div>
									<div>
										<div className="text-(--text-muted)">Pulse Account</div>
										<div className="font-semibold text-(--text)">{pulse.config.username || pulse.config.userId}</div>
									</div>
									<div>
										<div className="text-(--text-muted)">Pulse API</div>
										<div className="font-mono text-(--text) truncate">{pulse.apiBaseUrl}</div>
									</div>
									<div>
										<div className="text-(--text-muted)">Relay WebSocket</div>
										<div className="font-mono text-(--text) truncate">{pulse.relayWsUrl}</div>
									</div>
									{pulse.lastHeartbeatAt && (
										<div className="sm:col-span-2 text-(--text-muted)">Last heartbeat: {new Date(pulse.lastHeartbeatAt).toLocaleString()}</div>
									)}
									{pulse.lastError && <div className="sm:col-span-2 text-[var(--accent-red)]">Last error: {pulse.lastError}</div>}
								</div>
								<div className="flex flex-wrap gap-2">
									<Button
										size="sm"
										variant="ghost"
										onClick={async () => {
											await apiFetch('/api/v1/pulse/reconnect', { method: 'POST' });
											notify('ok', 'Reconnecting to Pulse Relay...');
											setTimeout(() => void load(), 1000);
										}}
									>
										<RefreshCw className="h-3.5 w-3.5" /> Reconnect
									</Button>
									<Button
										size="sm"
										variant="danger"
										onClick={async () => {
											if (!window.confirm('Unlink this Panel server from Xernerx Pulse?')) return;
											await apiFetch('/api/v1/pulse/unlink', { method: 'POST' });
											onStatusChange();
											await load();
											notify('ok', 'Unlinked from Pulse');
										}}
									>
										<Unlink className="h-3.5 w-3.5" /> Unlink
									</Button>
								</div>
							</div>
						) : step === 'login' ? (
							<form onSubmit={handlePulseLogin} className="space-y-3">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
									<Input required value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Pulse username" />
									<Input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Pulse password" />
								</div>
								<Button type="submit" size="sm" loading={busy}>
									<Link2 className="h-3.5 w-3.5" /> {busy ? 'Signing in...' : 'Sign In & Link'}
								</Button>
							</form>
						) : (
							<form onSubmit={handlePulseEnroll} className="space-y-3">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
									<Input required value={serverName} onChange={(e) => setServerName(e.target.value)} placeholder="Server display name" />
									<select
										value={siteId}
										onChange={(e) => setSiteId(e.target.value)}
										className="h-10 rounded-2xl border border-(--border)/15 bg-(--background)/80 px-4 text-sm text-(--text) focus:border-(--accent) focus:outline-none"
									>
										<option value="">No Site (Cloud VPS / Standalone)</option>
										{sites.map((s) => (
											<option key={s.id} value={s.id}>
												Site: {s.name}
											</option>
										))}
									</select>
									<Input
										value={panelPublicUrl}
										onChange={(e) => setPanelPublicUrl(e.target.value)}
										placeholder="Optional direct Panel URL (e.g. https://panel.server.com)"
										className="sm:col-span-2 font-mono"
									/>
								</div>
								<label className="inline-flex cursor-pointer items-center gap-2 text-xs text-(--text-muted)">
									<input type="checkbox" checked={alsoEnrollHeadless} onChange={(e) => setAlsoEnrollHeadless(e.target.checked)} className="accent-(--accent)" />
									Also enroll Pulse Headless companion (:4050) into the selected Site
								</label>
								<div className="flex gap-2">
									<Button type="button" size="sm" variant="ghost" onClick={() => setStep('login')}>
										Back
									</Button>
									<Button type="submit" size="sm" loading={busy}>
										<Server className="h-3.5 w-3.5" /> {busy ? 'Connecting...' : 'Connect to Pulse'}
									</Button>
								</div>
							</form>
						)}
					</div>

					{/* Pulse Headless Companion (:4050) */}
					<div className="pt-6 space-y-3">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div>
								<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
									<Radio className="h-4 w-4 text-(--accent)" /> Pulse Headless Companion (:{headless?.port ?? 4050})
								</h3>
								<p className="text-xs text-(--text-muted) mt-0.5">Managed WOL-bridge, LAN scanner &amp; host agent for Pulse&apos;s Devices tab.</p>
							</div>
							{headless && (
								<Badge variant={headless.state === 'running' ? 'green' : headless.state === 'installing' || headless.state === 'starting' ? 'orange' : 'muted'}>
									{headless.state} ({headless.mode})
								</Badge>
							)}
						</div>

						{headless && (
							<div className="space-y-3 text-xs">
								<div className="flex flex-wrap items-center gap-2">
									<a
										href={headlessExternalUrl}
										target="_blank"
										rel="noreferrer"
										className="inline-flex h-8 items-center gap-1.5 rounded-2xl px-3 text-xs font-semibold text-(--text-muted) hover:bg-(--foreground)/45 hover:text-(--text)"
									>
										<ExternalLink className="h-3.5 w-3.5" /> Open :{headless.port}
									</a>
									<Button
										size="sm"
										variant="ghost"
										onClick={async () => {
											await apiFetch('/api/v1/pulse/headless/restart', { method: 'POST' });
											notify('ok', 'Restarting Pulse Headless companion...');
											setTimeout(() => void load(), 1200);
										}}
									>
										<RefreshCw className="h-3.5 w-3.5" /> Restart
									</Button>
									{headless.state !== 'running' && (
										<Button
											size="sm"
											onClick={async () => {
												await apiFetch('/api/v1/pulse/headless/start', { method: 'POST' });
												notify('ok', 'Installing / starting Pulse Headless on :4050...');
												setTimeout(() => void load(), 1500);
											}}
										>
											<Play className="h-3.5 w-3.5" /> Install &amp; Start
										</Button>
									)}
								</div>
								{headless.lastError && <div className="text-[var(--accent-red)] font-mono">{headless.lastError}</div>}
							</div>
						)}
					</div>
				</div>
			) : (
				<div className="max-w-3xl divide-y divide-(--border)/12">
					{/* Server Identity & Cloudflare Domain */}
					<form
						onSubmit={async (e) => {
							e.preventDefault();
							try {
								await apiFetch('/api/v1/system/settings', {
									method: 'PATCH',
									body: JSON.stringify({ serverName: settingsName.trim(), cloudflareDomain: cloudflareDomain.trim() || null }),
								});
								onStatusChange();
								notify('ok', 'Server settings saved');
							} catch (err) {
								notify('err', err instanceof Error ? err.message : 'Save failed');
							}
						}}
						className="pb-6 space-y-3"
					>
						<div className="flex items-center gap-2">
							<Globe className="h-4 w-4 text-(--accent)" />
							<h3 className="text-sm font-bold text-(--text)">Server Identity &amp; Cloudflare Domain</h3>
						</div>
						<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
							<Input required value={settingsName} onChange={(e) => setSettingsName(e.target.value)} placeholder="Server Name (e.g. three-dummi)" />
							<Input
								value={cloudflareDomain}
								onChange={(e) => setCloudflareDomain(e.target.value)}
								placeholder="Cloudflare Domain (e.g. panel.yourdomain.com)"
								className="font-mono"
							/>
						</div>
						<Button type="submit" size="sm">
							<Save className="h-3.5 w-3.5" /> Save
						</Button>
					</form>

					{/* Software Updates */}
					<div className={`${currentUser?.authType === 'local' ? 'py-6' : 'pt-6'} space-y-3`}>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div>
								<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
									<Download className="h-4 w-4 text-(--accent)" /> Xernerx Panel Updates
								</h3>
								<p className="text-xs text-(--text-muted) mt-0.5 font-mono">
									v{updateInfo?.currentVersion || '0.1.0'}
									{updateInfo?.currentCommit ? ` (${updateInfo.currentCommit})` : ''}
									{updateInfo?.latestCommit && updateInfo.latestCommit !== updateInfo.currentCommit ? ` → ${updateInfo.latestCommit}` : ''}
								</p>
							</div>
							{updateInfo && (
								<Badge variant={applyingUpdate || updateInfo.updating ? 'orange' : updateInfo.updateAvailable ? 'accent' : 'green'}>
									{applyingUpdate || updateInfo.updating
										? 'Updating...'
										: updateInfo.updateAvailable
											? updateInfo.behindCount > 0
												? `${updateInfo.behindCount} update${updateInfo.behindCount === 1 ? '' : 's'} available`
												: 'Update available'
											: 'Up to date'}
								</Badge>
							)}
						</div>

						{updateInfo?.latestCommitMessage && updateInfo.updateAvailable && (
							<div className="text-xs text-(--text-muted) font-mono truncate">Latest: {updateInfo.latestCommitMessage}</div>
						)}
						{updateInfo?.error && <div className="text-xs text-[var(--accent-red)] font-mono">{updateInfo.error}</div>}

						<div className="flex flex-wrap items-center gap-2">
							<Button size="sm" variant="ghost" disabled={checkingUpdate || applyingUpdate} onClick={() => void loadUpdateStatus(true)}>
								<RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} /> Check for Updates
							</Button>
							{updateInfo?.canSelfUpdate && (
								<Button
									size="sm"
									variant={updateInfo.updateAvailable ? 'primary' : 'secondary'}
									loading={applyingUpdate}
									onClick={() => void triggerPanelUpdate(!updateInfo.updateAvailable)}
								>
									<Download className="h-3.5 w-3.5" />
									{applyingUpdate ? 'Updating & Restarting...' : updateInfo.updateAvailable ? 'Update Now' : 'Pull & Rebuild'}
								</Button>
							)}
						</div>

						{updateInfo?.lastLog && (applyingUpdate || updateInfo.updating) && (
							<pre className="rounded-2xl border border-(--border)/12 bg-(--background)/70 p-3 font-mono text-[11px] text-(--text-muted) max-h-40 overflow-auto whitespace-pre-wrap">
								{updateInfo.lastLog}
							</pre>
						)}
					</div>

					{/* Local Password (only relevant for local accounts) */}
					{currentUser?.authType === 'local' && (
						<form
							onSubmit={async (e) => {
								e.preventDefault();
								try {
									await apiFetch('/api/v1/auth/change-password', {
										method: 'POST',
										body: JSON.stringify({ currentPassword, newPassword }),
									});
									setCurrentPassword('');
									setNewPassword('');
									notify('ok', 'Local password updated');
								} catch (err) {
									notify('err', err instanceof Error ? err.message : 'Password change failed');
								}
							}}
							className="pt-6 space-y-3"
						>
							<div className="flex items-center gap-2">
								<Shield className="h-4 w-4 text-(--accent)" />
								<h3 className="text-sm font-bold text-(--text)">Local Password</h3>
							</div>
							<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
								<Input required type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="Current password" />
								<Input
									required
									minLength={8}
									type="password"
									value={newPassword}
									onChange={(e) => setNewPassword(e.target.value)}
									placeholder="New password (min 8 chars)"
								/>
							</div>
							<Button type="submit" size="sm" variant="secondary">
								Update Password
							</Button>
						</form>
					)}
				</div>
			)}
		</div>
	);
}
