/** @format */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Cloud, FolderKanban, LogOut, Settings } from 'lucide-react';
import { createPanelTranslator, type PanelLocale, type PanelServerSettings, type PanelUser } from '@xernerx/panel-shared';
import { useRefresh, useSafeToast, useUniversalRefresh } from '@xernerx/react-providers';
import { Button, Card, Heading, Input } from '@xernerx/react-ui';
import {
	Alert,
	AppShell,
	type AppShellNavItem,
	ErrorState,
	HeaderRefreshButton,
	LoadingState,
	XERNERX_INSET_VIEWPORT_STYLE,
	XernerxLogo,
} from '@xernerx/react-components';
import { SetupWizard } from './components/SetupWizard';
import { apiFetch, setStoredToken } from './lib/api';
import { isTrustedPulseParentEvent, postMessageToPulseParent } from './lib/embed';
import { usePanelRoute } from './lib/router';
import { OverviewSection, type OverviewSystemInfo } from './pages/OverviewSection';
import { SettingsSection } from './pages/SettingsSection';

const LEGAL_LINKS = [
	{ label: 'Terms', href: 'https://xernerx.com/terms' },
	{ label: 'Privacy', href: 'https://xernerx.com/privacy' },
	{ label: 'Cookies', href: 'https://xernerx.com/cookies' },
	{ label: 'Security', href: 'https://xernerx.com/security' },
	{ label: 'License', href: 'https://xernerx.com/license' },
] as const;

type TabId = 'overview' | 'projects' | 'containers' | 'files' | 'resources' | 'users' | 'settings';

interface SystemInfoPayload extends OverviewSystemInfo {
	user: PanelUser;
}

export default function App() {
	const [locale] = useState<PanelLocale>(() => (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('nl') ? 'nl' : 'en'));
	const t = createPanelTranslator(locale);
	const { toast } = useSafeToast();
	const { trackRefresh, triggerRefresh } = useRefresh();

	const [isEmbed] = useState<boolean>(() => (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('embed') === '1' : false));
	const [route, navigate] = usePanelRoute();
	const tab: TabId = route.kind === 'settings' ? 'settings' : 'overview';

	useEffect(() => {
		if (isEmbed) {
			document.documentElement.classList.add('panel-embed');
		}
		return () => document.documentElement.classList.remove('panel-embed');
	}, [isEmbed]);

	const [authReady, setAuthReady] = useState(false);
	const [authInitError, setAuthInitError] = useState<string | null>(null);
	const [setupCompleted, setSetupCompleted] = useState(true);
	const [authenticated, setAuthenticated] = useState(false);
	const [currentUser, setCurrentUser] = useState<PanelUser | null>(null);
	const [serverSettings, setServerSettings] = useState<PanelServerSettings | null>(null);

	useEffect(() => {
		const brand = serverSettings?.serverName ? `${serverSettings.serverName} — Xernerx Panel` : 'Xernerx Panel';
		if (route.kind === 'settings') {
			document.title = `Settings · ${brand}`;
		} else if (route.kind === 'projects') {
			document.title = brand;
		}
	}, [route.kind, serverSettings?.serverName]);
	const [loginUsername, setLoginUsername] = useState('');
	const [loginPassword, setLoginPassword] = useState('');
	const [authError, setAuthError] = useState<string | null>(null);
	const [authBusy, setAuthBusy] = useState(false);

	const [sysInfo, setSysInfo] = useState<SystemInfoPayload | null>(null);

	const notify = useCallback(
		(type: 'ok' | 'err', text: string) => {
			toast({
				title: text,
				type: type === 'ok' ? 'success' : 'error',
			});
		},
		[toast]
	);

	const loadSystemInfo = useCallback(async () => {
		try {
			const data = await apiFetch<SystemInfoPayload>('/api/v1/system/info');
			setSysInfo(data);
			if (data.user) setCurrentUser(data.user);
			if (data.settings) setServerSettings(data.settings);
		} catch {
			// ignore when logged out
		}
	}, []);

	useUniversalRefresh(() => trackRefresh(() => loadSystemInfo(), 'panel:system-info'), authenticated);

	const checkAuth = useCallback(async () => {
		setAuthReady(false);
		setAuthInitError(null);
		try {
			const res = await apiFetch<{
				setupCompleted: boolean;
				authenticated: boolean;
				user: PanelUser | null;
				settings: PanelServerSettings;
			}>('/api/v1/auth/status');
			setSetupCompleted(Boolean(res.setupCompleted));
			setAuthenticated(Boolean(res.authenticated));
			setCurrentUser(res.user ?? null);
			setServerSettings(res.settings ?? null);
			if (res.authenticated) {
				await loadSystemInfo();
			}
		} catch (err) {
			setAuthInitError(err instanceof Error ? err.message : 'Unable to reach Xernerx Panel daemon');
		} finally {
			setAuthReady(true);
		}
	}, [loadSystemInfo]);

	useEffect(() => {
		void checkAuth();
	}, [checkAuth]);

	// Automatic SSO + parent sidebar navigation & header refresh sync when embedded inside Xernerx Pulse (`?embed=1`)
	useEffect(() => {
		if (!isEmbed) return;
		const onNavMessage = (event: MessageEvent) => {
			if (!isTrustedPulseParentEvent(event)) return;
			const data = event.data as { type?: string; tab?: TabId } | null;
			if (data?.type === 'xernerx-pulse:navigate' && data.tab) {
				navigate(data.tab === 'settings' ? { kind: 'settings' } : { kind: 'projects' });
			} else if (data?.type === 'xernerx-pulse:refresh') {
				void triggerRefresh();
			}
		};
		window.addEventListener('message', onNavMessage);
		return () => window.removeEventListener('message', onNavMessage);
	}, [isEmbed, navigate, triggerRefresh]);

	const pendingSsoTokenRef = useRef<string | null>(null);
	const ssoAttemptedRef = useRef<boolean>(false);

	const runPulseSso = useCallback(
		async (pulseToken: string) => {
			if (!pulseToken || ssoAttemptedRef.current) return;
			ssoAttemptedRef.current = true;
			setAuthBusy(true);
			setAuthError(null);
			try {
				const res = await apiFetch<{ ok: boolean; token: string; user: PanelUser }>('/api/v1/auth/pulse-sso', {
					method: 'POST',
					body: JSON.stringify({ pulseToken }),
				});
				setStoredToken(res.token);
				setCurrentUser(res.user);
				setAuthenticated(true);
				await loadSystemInfo();
			} catch (err) {
				setAuthError(err instanceof Error ? err.message : 'Pulse SSO sign-in failed');
			} finally {
				setAuthBusy(false);
			}
		},
		[loadSystemInfo]
	);

	// Listen for Pulse SSO token immediately on mount (even before authReady completes) so onLoad postMessage is never missed
	useEffect(() => {
		if (!isEmbed) return;
		const onSsoMessage = (event: MessageEvent) => {
			if (!isTrustedPulseParentEvent(event)) return;
			const data = event.data as { type?: string; pulseToken?: string } | null;
			if (!data || data.type !== 'xernerx-pulse:sso' || typeof data.pulseToken !== 'string' || !data.pulseToken) {
				return;
			}
			pendingSsoTokenRef.current = data.pulseToken;
			if (authReady && setupCompleted && !authenticated) {
				void runPulseSso(data.pulseToken);
			}
		};
		window.addEventListener('message', onSsoMessage);
		return () => window.removeEventListener('message', onSsoMessage);
	}, [isEmbed, authReady, setupCompleted, authenticated, runPulseSso]);

	useEffect(() => {
		if (!isEmbed || !authReady || !setupCompleted || authenticated) return;
		if (pendingSsoTokenRef.current && !ssoAttemptedRef.current) {
			void runPulseSso(pendingSsoTokenRef.current);
			return;
		}
		postMessageToPulseParent({ type: 'xernerx-panel:ready' });
	}, [isEmbed, authReady, setupCompleted, authenticated, runPulseSso]);

	useEffect(() => {
		if (!isEmbed) return;
		const canUsers = Boolean(currentUser && (currentUser.role === 'owner' || currentUser.permissions.manageUsers));
		const canSettings = Boolean(currentUser && (currentUser.role === 'owner' || currentUser.permissions.manageSettings));
		postMessageToPulseParent({
			type: 'xernerx-panel:state',
			tab,
			authenticated,
			canManageUsers: canUsers,
			canManageSettings: canSettings,
			dockerConnected: sysInfo?.docker.connected,
		});
	}, [isEmbed, tab, authenticated, currentUser, sysInfo?.docker.connected]);

	const handleLoginSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setAuthError(null);
		setAuthBusy(true);
		try {
			const res = await apiFetch<{ ok: boolean; token: string; user: PanelUser }>('/api/v1/auth/login', {
				method: 'POST',
				body: JSON.stringify({ username: loginUsername.trim(), password: loginPassword }),
			});
			setStoredToken(res.token);
			setCurrentUser(res.user);
			setAuthenticated(true);
			setLoginPassword('');
			await loadSystemInfo();
		} catch (err) {
			setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
		} finally {
			setAuthBusy(false);
		}
	};

	const handleLogout = async () => {
		await apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => {});
		setStoredToken(null);
		setCurrentUser(null);
		setAuthenticated(false);
	};

	if (authReady && !authInitError && !setupCompleted) {
		return (
			<SetupWizard
				isEmbed={isEmbed}
				onCompleted={({ token, user, settings }) => {
					setStoredToken(token);
					setCurrentUser(user);
					setServerSettings(settings);
					setSetupCompleted(true);
					setAuthenticated(true);
					void loadSystemInfo();
				}}
			/>
		);
	}

	if (authReady && !authInitError && !authenticated) {
		return (
			<div className="relative flex min-h-screen items-center justify-center p-4" style={isEmbed ? undefined : XERNERX_INSET_VIEWPORT_STYLE}>
				<Card size="lg" className="w-full max-w-md border-(--accent)/30 shadow-[0_0_40px_color-mix(in_srgb,var(--accent)_18%,transparent)]">
					<div className="mb-6 flex items-center gap-3.5">
						<div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-(--accent)/30 bg-(--accent)/12 text-(--accent)">
							<XernerxLogo className="h-7 w-7" />
						</div>
						<Heading as="h1" size="xl" subtitle="Sign in with your Local or Xernerx Pulse account.">
							{serverSettings?.serverName || 'Xernerx Panel'}
						</Heading>
					</div>

					<form onSubmit={handleLoginSubmit} className="space-y-4">
						{authError && <Alert variant="danger" size="sm" description={authError} />}

						<Input required autoFocus autoComplete="username" value={loginUsername} onChange={(e) => setLoginUsername(e.target.value)} placeholder="Username" />

						<Input
							variant="password"
							required
							autoComplete="current-password"
							value={loginPassword}
							onChange={(e) => setLoginPassword(e.target.value)}
							placeholder="Password"
						/>

						<Button type="submit" size="lg" loading={authBusy} className="w-full">
							{authBusy ? 'Signing in...' : t('auth.loginAction')}
						</Button>

						<div className="pt-1 text-center text-[11px] text-(--text-muted)">Xernerx Suite OAuth — coming soon</div>
					</form>

					<div className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t border-(--border)/10 pt-3.5 text-[10.5px] text-(--text-muted)">
						{LEGAL_LINKS.map((link, idx) => (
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

	const canManageUsers = Boolean(currentUser && (currentUser.role === 'owner' || currentUser.permissions.manageUsers));
	const canManageSettings = Boolean(currentUser && (currentUser.role === 'owner' || currentUser.permissions.manageSettings));

	const mainContent = (
		<div className="mx-auto flex h-full min-h-0 w-full max-w-(--page-width) flex-1 flex-col gap-5">
			<LoadingState
				loading={!authReady}
				label="Loading Xernerx Panel…"
				error={
					authInitError ? (
						<div className="mx-auto my-auto flex min-h-[55vh] w-full max-w-lg items-center justify-center">
							<ErrorState title="Could not reach Xernerx Panel" description={authInitError} blame="network" onRetry={() => void checkAuth()} />
						</div>
					) : null
				}
				className="flex min-h-0 flex-1 flex-col"
			>
				{tab === 'settings' && (canManageSettings || canManageUsers) ? (
					<div className="pb-6">
						<SettingsSection
							currentUser={currentUser}
							canManageUsers={canManageUsers}
							canManageSettings={canManageSettings}
							onBack={() => navigate({ kind: 'projects' })}
							notify={notify}
							onStatusChange={() => void loadSystemInfo()}
						/>
					</div>
				) : (
					<OverviewSection
						enabled={authReady && authenticated}
						sysInfo={sysInfo}
						canOpenSettings={canManageSettings || canManageUsers}
						onOpenSettings={() => navigate({ kind: 'settings' })}
						notify={notify}
					/>
				)}
			</LoadingState>
		</div>
	);

	if (isEmbed) {
		return (
			<div className="flex h-full w-full flex-col overflow-y-auto overflow-x-hidden bg-transparent" style={{ padding: 'var(--ui-gap)' }}>
				{mainContent}
			</div>
		);
	}

	const navCategory = serverSettings?.serverName || 'Navigation';
	const showSettingsNav = !authReady || canManageSettings || canManageUsers;
	const navItems: AppShellNavItem[] = [
		{ id: 'overview', label: t('nav.projects'), icon: FolderKanban, category: navCategory, disabled: !authReady },
		...(showSettingsNav ? [{ id: 'settings', label: t('nav.settings'), icon: Settings, category: navCategory, disabled: !authReady }] : []),
	];

	return (
		<AppShell
			bannerLabel="PANEL"
			accentStripe
			gradient
			insetGlow
			onBrandClick={() => navigate({ kind: 'projects' })}
			navItems={navItems}
			activeNavId={tab === 'settings' ? 'settings' : 'overview'}
			onSelectNav={(id) => {
				if (authReady) navigate(id === 'settings' ? { kind: 'settings' } : { kind: 'projects' });
			}}
			headerRight={<HeaderRefreshButton />}
			sidebarFooter={({ isCollapsed }) => (
				<div className="border-t border-(--border)/10 pt-3">
					<LoadingState loading={!authReady}>
						{isCollapsed ? (
							<div className="flex justify-center">
								<Button size="icon-sm" variant="secondary" title={t('auth.logout')} onClick={() => void handleLogout()}>
									<LogOut className="h-4 w-4" />
								</Button>
							</div>
						) : (
							<>
								<Card
									size="sm"
									interactive={canManageSettings || canManageUsers}
									gradient
									onClick={() => (canManageSettings || canManageUsers) && navigate({ kind: 'settings' })}
									className="cursor-pointer border-(--accent)/30 p-2.5!"
								>
									<div className="flex items-center justify-between gap-2">
										<div className="flex min-w-0 items-center gap-2.5">
											<div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-(--background)/70 text-(--accent)">
												<Cloud className="h-4 w-4" />
												<span
													className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-(--background) ${
														sysInfo?.pulse.connected ? 'bg-[var(--accent-green)]' : 'bg-[var(--accent-orange)]'
													}`}
												/>
											</div>
											<div className="min-w-0">
												<div className="truncate text-xs font-bold text-(--text)">{currentUser?.displayName || currentUser?.username || 'Panel Node'}</div>
												<div className="truncate text-[10px] text-(--text-muted)">
													{currentUser?.authType === 'pulse' ? 'Pulse Account' : currentUser?.role || 'Local'}
												</div>
											</div>
										</div>
										<Button
											size="icon-xs"
											variant="danger"
											ghost
											title={t('auth.logout')}
											onClick={(e) => {
												e.stopPropagation();
												void handleLogout();
											}}
										>
											<LogOut className="h-3.5 w-3.5" />
										</Button>
									</div>
								</Card>

								<div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-[10px] text-(--text-muted)">
									{LEGAL_LINKS.map((link, idx) => (
										<React.Fragment key={link.href}>
											{idx > 0 && <span aria-hidden="true">·</span>}
											<Button variant="link" ghost inline linkIcon={false} size="xs" href={link.href} target="_blank" rel="noopener noreferrer" className="text-[10px]!">
												{link.label}
											</Button>
										</React.Fragment>
									))}
								</div>
							</>
						)}
					</LoadingState>
				</div>
			)}
		>
			<div className="flex h-full min-h-0 flex-col" style={{ padding: 'var(--ui-gap)' }}>
				{mainContent}
			</div>
		</AppShell>
	);
}
