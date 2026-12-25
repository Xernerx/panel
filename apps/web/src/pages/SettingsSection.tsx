/** @format */

import React, { useEffect, useState } from 'react';
import { ArrowLeft, Cloud, Download, ExternalLink, Globe, Link2, Play, Radio, RefreshCw, Save, Server, Shield, Unlink, Users } from 'lucide-react';
import type { PanelServerSettings, PanelUser, PulseHeadlessStatus, PulseLinkStatus } from '@xernerx/panel-shared';
import { Badge, Button, Input } from '../components/suite/primitives';
import { apiFetch } from '../lib/api';
import { UsersSection } from './UsersSection';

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
	const [subTab, setSubTab] = useState<'general' | 'users'>(canManageSettings || !showUsersTab ? 'general' : 'users');
	const [pulse, setPulse] = useState<PulseLinkStatus | null>(null);
	const [headless, setHeadless] = useState<PulseHeadlessStatus | null>(null);
	const [settingsName, setSettingsName] = useState('');
	const [cloudflareDomain, setCloudflareDomain] = useState('');

	const [hostMode, setHostMode] = useState<'cloud' | 'selfhost'>('cloud');
	const [apiBaseUrl, setApiBaseUrl] = useState('https://pulse.xernerx.com');
	const [relayWsUrl, setRelayWsUrl] = useState('wss://relay.pulse.xernerx.com');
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

	const loadUpdateStatus = async (fetchRemote = false) => {
		if (!canManageSettings) return;
		setCheckingUpdate(true);
		try {
			const res = await apiFetch<{ update: UpdateStatusPayload }>(`/api/v1/system/update${fetchRemote ? '?check=1' : ''}`);
			setUpdateInfo(res.update);
			if (res.update.updating) setApplyingUpdate(true);
		} catch {
			// ignore
		} finally {
			setCheckingUpdate(false);
		}
	};

	const triggerPanelUpdate = async (force = false) => {
		setApplyingUpdate(true);
		try {
			const res = await apiFetch<{ ok: boolean; updated: boolean; message: string }>('/api/v1/system/update', {
				method: 'POST',
				body: JSON.stringify({ force }),
			});
			notify(res.ok ? 'ok' : 'err', res.message);
			if (!res.updated) {
				setApplyingUpdate(false);
				return;
			}
			// Poll until restarted daemon comes back online, then reload cleanly
			const startedAt = Date.now();
			let wentDown = false;
			const poll = setInterval(async () => {
				if (Date.now() - startedAt > 180_000) {
					clearInterval(poll);
					setApplyingUpdate(false);
					return;
				}
				try {
					const h = await fetch('/api/v1/health', { cache: 'no-store' });
					if (h.ok) {
						if (wentDown || Date.now() - startedAt > 15_000) {
							clearInterval(poll);
							window.location.reload();
						}
					} else {
						wentDown = true;
					}
				} catch {
					wentDown = true;
				}
			}, 2500);
		} catch (err) {
			setApplyingUpdate(false);
			notify('err', err instanceof Error ? err.message : 'Update failed');
		}
	};

	const load = async () => {
		if (!canManageSettings) return;
		try {
			const [res, sys] = await Promise.all([
				apiFetch<{ pulse: PulseLinkStatus; headless: PulseHeadlessStatus }>('/api/v1/pulse/status'),
				apiFetch<{ settings: PanelServerSettings }>('/api/v1/system/info').catch(() => null),
			]);
			setPulse(res.pulse);
			setHeadless(res.headless);
			if (sys?.settings) {
				setSettingsName(sys.settings.serverName || '');
				setCloudflareDomain(sys.settings.cloudflareDomain || '');
			}
			setServerName((prev) => prev || sys?.settings?.serverName || res.pulse.config.serverName || '');
			setPanelPublicUrl((prev) => prev || (sys?.settings?.cloudflareDomain ? `https://${sys.settings.cloudflareDomain}` : ''));
			if (res.pulse.config.apiBaseUrl && res.pulse.config.apiBaseUrl !== 'https://pulse.xernerx.com') {
				setHostMode('selfhost');
				setApiBaseUrl(res.pulse.config.apiBaseUrl);
				setRelayWsUrl(res.pulse.config.relayWsUrl);
			}
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load settings');
		}
	};

	useEffect(() => {
		void load();
		void loadUpdateStatus(false);
	}, [canManageSettings]);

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
					apiBaseUrl: hostMode === 'cloud' ? 'https://pulse.xernerx.com' : apiBaseUrl,
					relayWsUrl: hostMode === 'cloud' ? 'wss://relay.pulse.xernerx.com' : relayWsUrl,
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

			{/* Underline Tabs: only shown when Local Users management applies */}
			{showUsersTab && (
				<div className="flex gap-5 border-b border-(--border)/12">
					{canManageSettings && (
						<button
							type="button"
							onClick={() => setSubTab('general')}
							className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
								subTab === 'general' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
							}`}
						>
							<Server className={`h-3.5 w-3.5 ${subTab === 'general' ? 'text-(--accent)' : ''}`} /> General &amp; Pulse
							{subTab === 'general' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
						</button>
					)}
					<button
						type="button"
						onClick={() => setSubTab('users')}
						className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
							subTab === 'users' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
						}`}
					>
						<Users className={`h-3.5 w-3.5 ${subTab === 'users' ? 'text-(--accent)' : ''}`} /> Users
						{subTab === 'users' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
					</button>
				</div>
			)}

			{showUsersTab && subTab === 'users' && currentUser ? (
				<UsersSection currentUser={currentUser} notify={notify} />
			) : (
				<div className="max-w-3xl divide-y divide-(--border)/12">
					{/* Software Updates */}
					<div className="pb-6 space-y-3">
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
						className="py-6 space-y-3"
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

					{/* Xernerx Pulse Master Link */}
					<div className="py-6 space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div>
								<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
									<Cloud className="h-4 w-4 text-(--accent)" /> Xernerx Pulse Master Link
								</h3>
								<p className="text-xs text-(--text-muted) mt-0.5">Connect this server to Pulse Cloud or your own self-hosted Pulse instance.</p>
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
								<div className="flex gap-4 border-b border-(--border)/10">
									<button
										type="button"
										onClick={() => {
											setHostMode('cloud');
											setApiBaseUrl('https://pulse.xernerx.com');
											setRelayWsUrl('wss://relay.pulse.xernerx.com');
										}}
										className={`relative pb-2 text-xs font-semibold cursor-pointer ${
											hostMode === 'cloud' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
										}`}
									>
										Pulse Cloud
										{hostMode === 'cloud' && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-(--accent)" />}
									</button>
									<button
										type="button"
										onClick={() => setHostMode('selfhost')}
										className={`relative pb-2 text-xs font-semibold cursor-pointer ${
											hostMode === 'selfhost' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
										}`}
									>
										Self-Hosted
										{hostMode === 'selfhost' && <span className="absolute inset-x-0 -bottom-px h-0.5 bg-(--accent)" />}
									</button>
								</div>

								{hostMode === 'selfhost' && (
									<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
										<Input
											required
											value={apiBaseUrl}
											onChange={(e) => setApiBaseUrl(e.target.value)}
											placeholder="https://pulse.yourdomain.com"
											className="font-mono"
										/>
										<Input
											required
											value={relayWsUrl}
											onChange={(e) => setRelayWsUrl(e.target.value)}
											placeholder="wss://relay.yourdomain.com"
											className="font-mono"
										/>
									</div>
								)}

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
					<div className="py-6 space-y-3">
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
								<Input required type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="New password (min 6 chars)" />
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
