/** @format */

import React, { useEffect, useState } from 'react';
import { Check, Cloud, Eye, EyeOff, Globe, KeyRound, Laptop, Plus, Radio, Server, Shield, Terminal, UserPlus } from 'lucide-react';
import type { PanelServerSettings, PanelUser } from '@xernerx/panel-shared';
import { Badge, Button, Input } from './suite/primitives';
import { XernerxLogo } from './suite/XernerxLogo';
import { apiFetch } from '../lib/api';

interface SetupStatusResponse {
	setupCompleted: boolean;
	hasOwner: boolean;
	ownerAuthType: 'local' | 'pulse' | 'oauth' | null;
	sshAuthAvailable: boolean;
	defaultSshUser: string;
	defaultServerName: string;
	cloudflareDomain: string;
	defaultPulseApiUrl: string;
	defaultPulseRelayUrl: string;
	headlessPort: number;
	panelPort: number;
}

export function SetupWizard({ isEmbed, onCompleted }: { isEmbed: boolean; onCompleted: (payload: { token: string; user: PanelUser; settings: PanelServerSettings }) => void }) {
	const [status, setStatus] = useState<SetupStatusResponse | null>(null);
	const [step, setStep] = useState<1 | 2 | 3>(1);
	const [bootstrapToken, setBootstrapToken] = useState<string>('');
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	// Step 1: SSH / Host bootstrap verification
	const [sshUser, setSshUser] = useState('root');
	const [sshPassword, setSshPassword] = useState('');
	const [showSshPass, setShowSshPass] = useState(false);

	// Step 2: Owner User creation (Pulse or Local)
	const [ownerMode, setOwnerMode] = useState<'pulse' | 'local'>('pulse');
	const [localUsername, setLocalUsername] = useState('');
	const [localDisplayName, setLocalDisplayName] = useState('');
	const [localPassword, setLocalPassword] = useState('');
	const [showOwnerPass, setShowOwnerPass] = useState(false);

	// Pulse login fields (used in Step 2 for Pulse owner OR optionally in Step 3 for Local owner)
	const [pulseHostMode, setPulseHostMode] = useState<'cloud' | 'selfhost'>('cloud');
	const [pulseApiUrl, setPulseApiUrl] = useState('https://pulse.xernerx.com');
	const [pulseRelayUrl, setPulseRelayUrl] = useState('wss://relay.pulse.xernerx.com');
	const [pulseUsername, setPulseUsername] = useState('');
	const [pulsePassword, setPulsePassword] = useState('');

	// Step 3: Server Name, Cloudflare Domain & Pulse Headless (:4050)
	const [serverName, setServerName] = useState('');
	const [cloudflareDomain, setCloudflareDomain] = useState('');
	const [pulseConnectedInWizard, setPulseConnectedInWizard] = useState(false);
	const [pulseChoiceForLocal, setPulseChoiceForLocal] = useState<'localhost' | 'pulse'>('localhost');
	const [pulseSites, setPulseSites] = useState<Array<{ id: string; name: string }>>([]);
	const [selectedSiteId, setSelectedSiteId] = useState('');
	const [newSiteName, setNewSiteName] = useState('');
	const [creatingSite, setCreatingSite] = useState(false);

	useEffect(() => {
		void (async () => {
			try {
				const s = await apiFetch<SetupStatusResponse>('/api/v1/setup/status');
				setStatus(s);
				setSshUser(s.defaultSshUser || 'root');
				setServerName(s.defaultServerName || '');
				setCloudflareDomain(s.cloudflareDomain || '');
				setPulseApiUrl(s.defaultPulseApiUrl || 'https://pulse.xernerx.com');
				setPulseRelayUrl(s.defaultPulseRelayUrl || 'wss://relay.pulse.xernerx.com');
			} catch (err) {
				setError(err instanceof Error ? err.message : 'Unable to load setup status');
			}
		})();
	}, []);

	const bootstrapHeaders = (): Record<string, string> => (bootstrapToken ? { Authorization: `Bearer ${bootstrapToken}` } : {});

	const handleVerifySsh = async (e: React.FormEvent) => {
		e.preventDefault();
		setError(null);
		setBusy(true);
		try {
			const res = await apiFetch<{ ok: boolean; bootstrapToken: string; hasOwner: boolean }>('/api/v1/setup/verify-ssh', {
				method: 'POST',
				body: JSON.stringify({ username: sshUser.trim() || 'root', password: sshPassword }),
			});
			setBootstrapToken(res.bootstrapToken);
			setSshPassword('');
			setStep(2);
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Verification failed');
		} finally {
			setBusy(false);
		}
	};

	const handleCreateOwner = async (e: React.FormEvent) => {
		e.preventDefault();
		setError(null);
		setBusy(true);
		try {
			if (ownerMode === 'local') {
				await apiFetch('/api/v1/setup/create-owner', {
					method: 'POST',
					headers: bootstrapHeaders(),
					body: JSON.stringify({
						authType: 'local',
						username: localUsername.trim(),
						displayName: localDisplayName.trim() || localUsername.trim(),
						password: localPassword,
					}),
				});
				setPulseConnectedInWizard(false);
				setPulseChoiceForLocal('localhost');
				setStep(3);
			} else {
				const res = await apiFetch<{
					ok: boolean;
					pulseConnected: boolean;
					pulseSites: Array<{ id: string; name: string }>;
				}>('/api/v1/setup/create-owner', {
					method: 'POST',
					headers: bootstrapHeaders(),
					body: JSON.stringify({
						authType: 'pulse',
						username: pulseUsername.trim(),
						password: pulsePassword,
						apiBaseUrl: pulseHostMode === 'cloud' ? 'https://pulse.xernerx.com' : pulseApiUrl.trim(),
						relayWsUrl: pulseHostMode === 'cloud' ? 'wss://relay.pulse.xernerx.com' : pulseRelayUrl.trim(),
					}),
				});
				setPulseConnectedInWizard(true);
				setPulseSites(res.pulseSites || []);
				if (res.pulseSites?.[0]) setSelectedSiteId(res.pulseSites[0].id);
				setStep(3);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Could not create owner account');
		} finally {
			setBusy(false);
		}
	};

	const handleStep3PulseLogin = async () => {
		setError(null);
		setBusy(true);
		try {
			const res = await apiFetch<{ sites: Array<{ id: string; name: string }> }>('/api/v1/setup/pulse-login', {
				method: 'POST',
				headers: bootstrapHeaders(),
				body: JSON.stringify({
					username: pulseUsername.trim(),
					password: pulsePassword,
					apiBaseUrl: pulseHostMode === 'cloud' ? 'https://pulse.xernerx.com' : pulseApiUrl.trim(),
					relayWsUrl: pulseHostMode === 'cloud' ? 'wss://relay.pulse.xernerx.com' : pulseRelayUrl.trim(),
				}),
			});
			setPulseConnectedInWizard(true);
			setPulseSites(res.sites || []);
			if (res.sites?.[0]) setSelectedSiteId(res.sites[0].id);
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Pulse sign-in failed');
		} finally {
			setBusy(false);
		}
	};

	const handleCreatePulseSite = async () => {
		if (!newSiteName.trim()) return;
		setCreatingSite(true);
		setError(null);
		try {
			const res = await apiFetch<{ site: { id: string; name: string } }>('/api/v1/setup/pulse-create-site', {
				method: 'POST',
				headers: bootstrapHeaders(),
				body: JSON.stringify({ name: newSiteName.trim() }),
			});
			setPulseSites((prev) => [...prev, res.site]);
			setSelectedSiteId(res.site.id);
			setNewSiteName('');
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to create site');
		} finally {
			setCreatingSite(false);
		}
	};

	const handleCompleteSetup = async (e: React.FormEvent) => {
		e.preventDefault();
		setError(null);
		setBusy(true);
		try {
			const usePulse = pulseConnectedInWizard && (ownerMode === 'pulse' || pulseChoiceForLocal === 'pulse');
			const chosenSite = pulseSites.find((s) => s.id === selectedSiteId);
			const res = await apiFetch<{
				ok: boolean;
				token: string;
				user: PanelUser;
				settings: PanelServerSettings;
			}>('/api/v1/setup/complete', {
				method: 'POST',
				headers: bootstrapHeaders(),
				body: JSON.stringify({
					serverName: serverName.trim(),
					cloudflareDomain: cloudflareDomain.trim() || undefined,
					pulseMode: usePulse ? 'pulse' : 'localhost',
					siteId: usePulse ? selectedSiteId || undefined : undefined,
					siteName: usePulse ? chosenSite?.name : undefined,
				}),
			});
			onCompleted({ token: res.token, user: res.user, settings: res.settings });
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Setup failed');
		} finally {
			setBusy(false);
		}
	};

	const suiteBodyStyle: React.CSSProperties = {
		background:
			'radial-gradient(circle at 50% 15%, color-mix(in srgb, var(--accent) 30%, var(--foreground)) 0%, var(--foreground) 75%), linear-gradient(135deg, color-mix(in srgb, var(--accent) 20%, var(--foreground)) 0%, var(--foreground) 50%, color-mix(in srgb, var(--accent) 20%, var(--foreground)) 100%)',
	};

	const stepsMeta = [
		{ num: 1 as const, label: 'Host SSH', icon: Terminal },
		{ num: 2 as const, label: 'Owner User', icon: UserPlus },
		{ num: 3 as const, label: 'Server & Pulse', icon: Server },
	];

	return (
		<div className="relative flex min-h-screen items-center justify-center p-4" style={isEmbed ? undefined : suiteBodyStyle}>
			<div className="w-full max-w-xl rounded-3xl border border-(--accent)/30 bg-(--background)/80 p-7 sm:p-8 shadow-[0_0_40px_color-mix(in_srgb,var(--accent)_18%,transparent)] backdrop-blur-xl space-y-6">
				{/* Brand Header */}
				<div className="flex items-center justify-between gap-3">
					<div className="flex items-center gap-3.5">
						<div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-(--accent)/30 bg-(--accent)/12 text-(--accent)">
							<XernerxLogo className="h-7 w-7" />
						</div>
						<div>
							<div className="text-[10px] font-bold tracking-[0.2em] uppercase text-(--accent)">First-Time Setup</div>
							<h1 className="text-xl font-bold tracking-tight text-(--text)">Xernerx Panel</h1>
						</div>
					</div>
					<Badge variant="accent">Step {step} / 3</Badge>
				</div>

				{/* Stepper Pills */}
				<div className="grid grid-cols-3 gap-2">
					{stepsMeta.map((s) => {
						const Icon = s.icon;
						const done = step > s.num;
						const active = step === s.num;
						return (
							<div
								key={s.num}
								className={`flex items-center gap-2 rounded-2xl border px-3 py-2 text-xs font-semibold transition ${
									active
										? 'border-(--accent)/50 bg-(--accent)/15 text-(--text)'
										: done
											? 'border-[var(--accent-green)]/35 bg-[var(--accent-green)]/10 text-[var(--accent-green)]'
											: 'border-(--border)/12 bg-(--foreground)/45 text-(--text-muted)'
								}`}
							>
								<span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-(--background)/70 text-[11px]">
									{done ? <Check className="h-3 w-3" /> : <Icon className="h-3 w-3" />}
								</span>
								<span className="truncate">{s.label}</span>
							</div>
						);
					})}
				</div>

				{error && (
					<div className="rounded-2xl border border-[var(--accent-red)]/35 bg-[var(--accent-red)]/12 px-4 py-2.5 text-xs font-semibold text-[var(--accent-red)]">
						{error}
					</div>
				)}

				{/* STEP 1: Verify SSH / Root Password */}
				{step === 1 && (
					<form onSubmit={handleVerifySsh} className="space-y-4">
						<div className="space-y-1">
							<h2 className="text-base font-bold text-(--text)">{status?.sshAuthAvailable ? 'Verify Server SSH Password' : 'Enter Setup Bootstrap Token'}</h2>
							<p className="text-xs text-(--text-muted)">
								{status?.sshAuthAvailable
									? 'To prove you own this server, enter its Linux SSH password (verified directly against /etc/shadow).'
									: 'Enter the one-time setup token printed in your Xernerx Panel server logs.'}
							</p>
						</div>

						{status?.sshAuthAvailable && (
							<div className="space-y-1.5">
								<label className="text-xs font-semibold text-(--text-muted)">SSH Username</label>
								<Input value={sshUser} onChange={(e) => setSshUser(e.target.value)} placeholder="root" autoComplete="username" />
							</div>
						)}

						<div className="space-y-1.5">
							<label className="text-xs font-semibold text-(--text-muted)">{status?.sshAuthAvailable ? 'SSH Password' : 'Bootstrap Token'}</label>
							<div className="relative">
								<Input
									required
									autoFocus
									type={showSshPass ? 'text' : 'password'}
									value={sshPassword}
									onChange={(e) => setSshPassword(e.target.value)}
									placeholder={status?.sshAuthAvailable ? 'Enter root / SSH password' : 'Paste setup token'}
									autoComplete="current-password"
									className="pr-11"
								/>
								<button
									type="button"
									tabIndex={-1}
									onClick={() => setShowSshPass((v) => !v)}
									className="absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer text-(--text-muted) hover:text-(--text)"
								>
									{showSshPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
								</button>
							</div>
						</div>

						<Button type="submit" size="lg" loading={busy} className="w-full">
							<KeyRound className="h-4 w-4" /> {busy ? 'Verifying...' : 'Verify & Continue'}
						</Button>
					</form>
				)}

				{/* STEP 2: Create Owner Account (Pulse or Local) */}
				{step === 2 && (
					<form onSubmit={handleCreateOwner} className="space-y-4">
						<div className="space-y-1">
							<h2 className="text-base font-bold text-(--text)">Create Owner Account</h2>
							<p className="text-xs text-(--text-muted)">Choose how you want to sign in to this Panel. You can add more users with custom permissions later.</p>
						</div>

						<div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-(--border)/12 bg-(--foreground)/60 p-1 text-xs">
							<button
								type="button"
								onClick={() => {
									setOwnerMode('pulse');
									setError(null);
								}}
								className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl py-2 font-semibold transition ${
									ownerMode === 'pulse' ? 'bg-(--accent) text-(--accent-contrast) shadow-sm' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								<Cloud className="h-3.5 w-3.5" /> Xernerx Pulse Account
							</button>
							<button
								type="button"
								onClick={() => {
									setOwnerMode('local');
									setError(null);
								}}
								className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl py-2 font-semibold transition ${
									ownerMode === 'local' ? 'bg-(--accent) text-(--accent-contrast) shadow-sm' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								<Shield className="h-3.5 w-3.5" /> Local Account
							</button>
						</div>

						{ownerMode === 'pulse' ? (
							<div className="space-y-3">
								<div className="flex gap-2">
									<button
										type="button"
										onClick={() => {
											setPulseHostMode('cloud');
											setPulseApiUrl('https://pulse.xernerx.com');
											setPulseRelayUrl('wss://relay.pulse.xernerx.com');
										}}
										className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-semibold ${
											pulseHostMode === 'cloud' ? 'border-(--accent)/45 bg-(--accent)/15 text-(--accent)' : 'border-(--border)/15 text-(--text-muted)'
										}`}
									>
										Pulse Cloud
									</button>
									<button
										type="button"
										onClick={() => setPulseHostMode('selfhost')}
										className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-semibold ${
											pulseHostMode === 'selfhost' ? 'border-(--accent)/45 bg-(--accent)/15 text-(--accent)' : 'border-(--border)/15 text-(--text-muted)'
										}`}
									>
										Self-Hosted Pulse
									</button>
								</div>

								{pulseHostMode === 'selfhost' && (
									<div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
										<Input
											value={pulseApiUrl}
											onChange={(e) => setPulseApiUrl(e.target.value)}
											placeholder="https://pulse.yourdomain.com"
											className="font-mono text-xs"
										/>
										<Input
											value={pulseRelayUrl}
											onChange={(e) => setPulseRelayUrl(e.target.value)}
											placeholder="wss://relay.yourdomain.com"
											className="font-mono text-xs"
										/>
									</div>
								)}

								<Input required value={pulseUsername} onChange={(e) => setPulseUsername(e.target.value)} placeholder="Pulse username" autoComplete="username" />
								<div className="relative">
									<Input
										required
										type={showOwnerPass ? 'text' : 'password'}
										value={pulsePassword}
										onChange={(e) => setPulsePassword(e.target.value)}
										placeholder="Pulse password"
										autoComplete="current-password"
										className="pr-11"
									/>
									<button
										type="button"
										tabIndex={-1}
										onClick={() => setShowOwnerPass((v) => !v)}
										className="absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer text-(--text-muted) hover:text-(--text)"
									>
										{showOwnerPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
									</button>
								</div>
								<p className="text-[11px] text-(--text-muted)">
									Using your Pulse account will also automatically configure <strong>Pulse Headless (:4050)</strong> in the next step.
								</p>
							</div>
						) : (
							<div className="space-y-3">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
									<Input
										required
										value={localUsername}
										onChange={(e) => setLocalUsername(e.target.value)}
										placeholder="Username (e.g. admin)"
										autoComplete="username"
									/>
									<Input value={localDisplayName} onChange={(e) => setLocalDisplayName(e.target.value)} placeholder="Display name (optional)" />
								</div>
								<div className="relative">
									<Input
										required
										type={showOwnerPass ? 'text' : 'password'}
										value={localPassword}
										onChange={(e) => setLocalPassword(e.target.value)}
										placeholder="Password (min 4 characters)"
										autoComplete="new-password"
										className="pr-11"
									/>
									<button
										type="button"
										tabIndex={-1}
										onClick={() => setShowOwnerPass((v) => !v)}
										className="absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer text-(--text-muted) hover:text-(--text)"
									>
										{showOwnerPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
									</button>
								</div>
							</div>
						)}

						<div className="flex items-center justify-between pt-1">
							<span className="text-[11px] text-(--text-muted)">Xernerx Suite OAuth — coming soon</span>
							<Button type="submit" loading={busy}>
								{busy ? 'Creating Owner...' : 'Continue to Server Setup'}
							</Button>
						</div>
					</form>
				)}

				{/* STEP 3: Server Name, Cloudflare Domain & Pulse Headless (:4050) */}
				{step === 3 && (
					<form onSubmit={handleCompleteSetup} className="space-y-4">
						<div className="space-y-1">
							<h2 className="text-base font-bold text-(--text)">Server &amp; Pulse Setup</h2>
							<p className="text-xs text-(--text-muted)">Configure this server&apos;s identity, optional Cloudflare domain, and Pulse Headless (:4050).</p>
						</div>

						<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
							<div className="space-y-1.5">
								<label className="text-xs font-semibold text-(--text-muted)">Server Name</label>
								<Input required value={serverName} onChange={(e) => setServerName(e.target.value)} placeholder="three-dummi" />
							</div>
							<div className="space-y-1.5">
								<label className="text-xs font-semibold text-(--text-muted) flex items-center gap-1">
									<Globe className="h-3.5 w-3.5 text-(--accent)" /> Cloudflare Domain (optional)
								</label>
								<Input
									value={cloudflareDomain}
									onChange={(e) => setCloudflareDomain(e.target.value)}
									placeholder="panel.yourdomain.com"
									className="font-mono text-xs"
								/>
							</div>
						</div>

						{/* Pulse Headless (:4050) setup block */}
						<div className="rounded-2xl border border-(--border)/15 bg-(--foreground)/55 p-4 space-y-3">
							<div className="flex items-center justify-between gap-2">
								<div className="flex items-center gap-2 text-xs font-bold text-(--text)">
									<Radio className="h-4 w-4 text-(--accent)" />
									<span>Pulse Headless Companion (:{status?.headlessPort ?? 4050})</span>
								</div>
								{pulseConnectedInWizard && <Badge variant="green">Pulse Account Ready</Badge>}
							</div>

							{ownerMode === 'local' && !pulseConnectedInWizard && (
								<div className="space-y-3">
									<div className="grid grid-cols-2 gap-1.5 rounded-xl border border-(--border)/12 bg-(--background)/60 p-1 text-xs">
										<button
											type="button"
											onClick={() => setPulseChoiceForLocal('localhost')}
											className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold ${
												pulseChoiceForLocal === 'localhost' ? 'bg-(--accent) text-(--accent-contrast)' : 'text-(--text-muted)'
											}`}
										>
											<Laptop className="h-3.5 w-3.5" /> Localhost / Standalone
										</button>
										<button
											type="button"
											onClick={() => setPulseChoiceForLocal('pulse')}
											className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold ${
												pulseChoiceForLocal === 'pulse' ? 'bg-(--accent) text-(--accent-contrast)' : 'text-(--text-muted)'
											}`}
										>
											<Cloud className="h-3.5 w-3.5" /> Login to Pulse
										</button>
									</div>

									{pulseChoiceForLocal === 'localhost' ? (
										<p className="text-xs text-(--text-muted)">
											Panel will run in standalone/localhost mode. You can connect Xernerx Pulse and configure <code>:4050</code> anytime later under
											Settings.
										</p>
									) : (
										<div className="space-y-2.5">
											<div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
												<Input value={pulseUsername} onChange={(e) => setPulseUsername(e.target.value)} placeholder="Pulse username" />
												<Input type="password" value={pulsePassword} onChange={(e) => setPulsePassword(e.target.value)} placeholder="Pulse password" />
											</div>
											<Button size="sm" variant="secondary" loading={busy} onClick={() => void handleStep3PulseLogin()}>
												Sign In to Pulse &amp; Load Sites
											</Button>
										</div>
									)}
								</div>
							)}

							{pulseConnectedInWizard && (
								<div className="space-y-2.5">
									<p className="text-xs text-(--text-muted)">
										Select a Pulse Site to automatically enroll <strong>Pulse Headless (:4050)</strong> &amp; link this server:
									</p>
									<select
										value={selectedSiteId}
										onChange={(e) => setSelectedSiteId(e.target.value)}
										className="h-10 w-full rounded-2xl border border-(--border)/15 bg-(--background)/75 px-3.5 text-sm text-(--text) outline-none focus:border-(--accent)/60"
									>
										<option value="">No Site (Cloud / Panel only)</option>
										{pulseSites.map((s) => (
											<option key={s.id} value={s.id}>
												Site: {s.name}
											</option>
										))}
									</select>
									<div className="flex gap-2">
										<Input
											value={newSiteName}
											onChange={(e) => setNewSiteName(e.target.value)}
											placeholder="Or create a new Site (e.g. Linode)"
											className="h-9 text-xs"
										/>
										<Button size="sm" variant="secondary" loading={creatingSite} disabled={!newSiteName.trim()} onClick={() => void handleCreatePulseSite()}>
											<Plus className="h-3.5 w-3.5" /> Create Site
										</Button>
									</div>
								</div>
							)}
						</div>

						<div className="flex items-center justify-between pt-1">
							<Button variant="ghost" size="sm" onClick={() => setStep(2)}>
								Back
							</Button>
							<Button type="submit" size="lg" loading={busy}>
								{busy ? 'Finishing Setup...' : 'Finish Setup & Enter Panel'}
							</Button>
						</div>
					</form>
				)}
			</div>
		</div>
	);
}
