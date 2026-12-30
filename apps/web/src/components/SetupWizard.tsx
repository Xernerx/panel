/** @format */

import React, { useEffect, useState } from 'react';
import { Check, Cloud, Globe, KeyRound, Laptop, Plus, Radio, Server, Shield, Terminal, UserPlus } from 'lucide-react';
import type { PanelServerSettings, PanelUser } from '@xernerx/panel-shared';
import { Badge, Button, Card, Heading, Input, Selector } from '@xernerx/react-ui';
import { Alert, Tabs, XERNERX_INSET_VIEWPORT_STYLE, XernerxLogo } from '@xernerx/react-components';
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

	// Step 2: Owner User creation (Pulse or Local)
	const [ownerMode, setOwnerMode] = useState<'pulse' | 'local'>('pulse');
	const [localUsername, setLocalUsername] = useState('');
	const [localDisplayName, setLocalDisplayName] = useState('');
	const [localPassword, setLocalPassword] = useState('');

	// Pulse login fields (used in Step 2 for Pulse owner OR optionally in Step 3 for Local owner)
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

	const stepsMeta = [
		{ num: 1 as const, label: 'Host SSH', icon: Terminal },
		{ num: 2 as const, label: 'Owner User', icon: UserPlus },
		{ num: 3 as const, label: 'Server & Pulse', icon: Server },
	];

	return (
		<div className="relative flex min-h-screen items-center justify-center p-4" style={isEmbed ? undefined : XERNERX_INSET_VIEWPORT_STYLE}>
			<Card size="lg" className="w-full max-w-xl border-(--accent)/30 shadow-[0_0_40px_color-mix(in_srgb,var(--accent)_18%,transparent)] space-y-6">
				{/* Brand Header */}
				<div className="flex items-center justify-between gap-3">
					<div className="flex items-center gap-3.5">
						<div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-(--accent)/30 bg-(--accent)/12 text-(--accent)">
							<XernerxLogo className="h-7 w-7" />
						</div>
						<Heading as="h1" size="lg" eyebrow="First-Time Setup">
							Xernerx Panel
						</Heading>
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

				{error && <Alert variant="danger" size="sm" description={error} />}

				{/* STEP 1: Verify SSH / Root Password */}
				{step === 1 && (
					<form onSubmit={handleVerifySsh} className="space-y-4">
						<Heading
							as="h2"
							size="sm"
							subtitle={
								status?.sshAuthAvailable
									? 'To prove you own this server, enter its Linux SSH password (verified directly against /etc/shadow).'
									: 'Enter the one-time setup token printed in your Xernerx Panel server logs.'
							}
						>
							{status?.sshAuthAvailable ? 'Verify Server SSH Password' : 'Enter Setup Bootstrap Token'}
						</Heading>

						{status?.sshAuthAvailable && (
							<Input label="SSH Username" value={sshUser} onChange={(e) => setSshUser(e.target.value)} placeholder="root" autoComplete="username" />
						)}

						<Input
							variant="password"
							label={status?.sshAuthAvailable ? 'SSH Password' : 'Bootstrap Token'}
							required
							autoFocus
							value={sshPassword}
							onChange={(e) => setSshPassword(e.target.value)}
							placeholder={status?.sshAuthAvailable ? 'Enter root / SSH password' : 'Paste setup token'}
							autoComplete="current-password"
						/>

						<Button type="submit" size="lg" loading={busy} className="w-full">
							<KeyRound className="h-4 w-4" /> {busy ? 'Verifying...' : 'Verify & Continue'}
						</Button>
					</form>
				)}

				{/* STEP 2: Create Owner Account (Pulse or Local) */}
				{step === 2 && (
					<form onSubmit={handleCreateOwner} className="space-y-4">
						<Heading
							as="h2"
							size="sm"
							subtitle="Choose how you want to sign in to this Panel. You can add more users with custom permissions later."
						>
							Create Owner Account
						</Heading>

						<Tabs
							variant="primary"
							size="sm"
							fullWidth
							activeTab={ownerMode}
							onChange={(id) => {
								setOwnerMode(id as 'pulse' | 'local');
								setError(null);
							}}
							tabs={[
								{ id: 'pulse', label: 'Xernerx Pulse Account', icon: <Cloud className="h-3.5 w-3.5" /> },
								{ id: 'local', label: 'Local Account', icon: <Shield className="h-3.5 w-3.5" /> },
							]}
						/>

						{ownerMode === 'pulse' ? (
							<div className="space-y-3">
								<Alert variant="primary" size="sm" icon={<Cloud className="h-4 w-4" />}>
									Connects to official <strong className="text-(--text)">Xernerx Pulse Cloud</strong> (<code>pulse.xernerx.com</code>)
								</Alert>

								<Input required value={pulseUsername} onChange={(e) => setPulseUsername(e.target.value)} placeholder="Pulse username" autoComplete="username" />
								<Input
									variant="password"
									required
									value={pulsePassword}
									onChange={(e) => setPulsePassword(e.target.value)}
									placeholder="Pulse password"
									autoComplete="current-password"
								/>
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
								<Input
									variant="password"
									required
									minLength={8}
									value={localPassword}
									onChange={(e) => setLocalPassword(e.target.value)}
									placeholder="Password (min 8 characters)"
									autoComplete="new-password"
								/>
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
						<Heading
							as="h2"
							size="sm"
							subtitle="Configure this server's identity, optional Cloudflare domain, and Pulse Headless (:4050)."
						>
							Server &amp; Pulse Setup
						</Heading>

						<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
							<Input label="Server Name" required value={serverName} onChange={(e) => setServerName(e.target.value)} placeholder="three-dummi" />
							<Input
								label={
									<span className="inline-flex items-center gap-1">
										<Globe className="h-3.5 w-3.5 text-(--accent)" /> Cloudflare Domain (optional)
									</span>
								}
								value={cloudflareDomain}
								onChange={(e) => setCloudflareDomain(e.target.value)}
								placeholder="panel.yourdomain.com"
								className="font-mono text-xs"
							/>
						</div>

						{/* Pulse Headless (:4050) setup block */}
						<Card
							variant="recessed"
							size="sm"
							title={`Pulse Headless Companion (:${status?.headlessPort ?? 4050})`}
							icon={<Radio className="h-4 w-4 text-(--accent)" />}
							headerActions={pulseConnectedInWizard ? <Badge variant="green">Pulse Account Ready</Badge> : undefined}
						>
							<div className="space-y-3">
								{ownerMode === 'local' && !pulseConnectedInWizard && (
									<div className="space-y-3">
										<Tabs
											variant="primary"
											size="sm"
											fullWidth
											activeTab={pulseChoiceForLocal}
											onChange={(id) => setPulseChoiceForLocal(id as 'localhost' | 'pulse')}
											tabs={[
												{ id: 'localhost', label: 'Localhost / Standalone', icon: <Laptop className="h-3.5 w-3.5" /> },
												{ id: 'pulse', label: 'Login to Pulse', icon: <Cloud className="h-3.5 w-3.5" /> },
											]}
										/>

										{pulseChoiceForLocal === 'localhost' ? (
											<p className="text-xs text-(--text-muted)">
												Panel will run in standalone/localhost mode. You can connect Xernerx Pulse and configure <code>:4050</code> anytime later under
												Settings.
											</p>
										) : (
											<div className="space-y-2.5">
												<div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
													<Input value={pulseUsername} onChange={(e) => setPulseUsername(e.target.value)} placeholder="Pulse username" />
													<Input variant="password" value={pulsePassword} onChange={(e) => setPulsePassword(e.target.value)} placeholder="Pulse password" />
												</div>
												<Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => void handleStep3PulseLogin()}>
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
										<Selector
											variant="single"
											value={selectedSiteId}
											onChange={setSelectedSiteId}
											options={[
												{ value: '', label: 'No Site (Cloud / Panel only)' },
												...pulseSites.map((s) => ({ value: s.id, label: `Site: ${s.name}` })),
											]}
										/>
										<div className="flex gap-2">
											<Input
												size="sm"
												value={newSiteName}
												onChange={(e) => setNewSiteName(e.target.value)}
												placeholder="Or create a new Site (e.g. Linode)"
												className="flex-1"
											/>
											<Button type="button" size="sm" variant="secondary" loading={creatingSite} disabled={!newSiteName.trim()} onClick={() => void handleCreatePulseSite()}>
												<Plus className="h-3.5 w-3.5" /> Create Site
											</Button>
										</div>
									</div>
								)}
							</div>
						</Card>

						<div className="flex items-center justify-between pt-1">
							<Button type="button" ghost size="sm" onClick={() => setStep(2)}>
								Back
							</Button>
							<Button type="submit" size="lg" loading={busy}>
								{busy ? 'Finishing Setup...' : 'Finish Setup & Enter Panel'}
							</Button>
						</div>
					</form>
				)}

				<div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 border-t border-(--border)/10 pt-3 text-[10.5px] text-(--text-muted)">
					{[
						{ label: 'Terms', href: 'https://xernerx.com/terms' },
						{ label: 'Privacy', href: 'https://xernerx.com/privacy' },
						{ label: 'Cookies', href: 'https://xernerx.com/cookies' },
						{ label: 'Security', href: 'https://xernerx.com/security' },
						{ label: 'License', href: 'https://xernerx.com/license' },
					].map((link, idx) => (
						<React.Fragment key={link.href}>
							{idx > 0 && <span aria-hidden="true">·</span>}
							<Button variant="link" ghost inline linkIcon={false} size="xs" href={link.href} target="_blank" rel="noopener noreferrer" className="text-[10.5px]!">
								{link.label}
							</Button>
						</React.Fragment>
					))}
				</div>
			</Card>
		</div>
	);
}
