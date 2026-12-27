/** @format */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Cloud, Eye, EyeOff, FolderKanban, LogOut, PanelLeftClose, PanelLeftOpen, RefreshCw, Settings } from 'lucide-react';
import { createPanelTranslator, type PanelLocale, type PanelServerSettings, type PanelUser } from '@xernerx/panel-shared';
import { SetupWizard } from './components/SetupWizard';
import { SystemThemeSync, ToastBanner } from '@xernerx/react-providers';
import { Badge, Button, Input } from '@xernerx/react-ui';
import { XernerxBanner, XernerxLogo } from '@xernerx/react-components';
import { apiFetch, setStoredToken } from './lib/api';
import { isTrustedPulseParentEvent, postMessageToPulseParent } from './lib/embed';
import { OverviewSection, type OverviewSystemInfo } from './pages/OverviewSection';
import { SettingsSection } from './pages/SettingsSection';

type TabId = 'overview' | 'projects' | 'containers' | 'files' | 'resources' | 'users' | 'settings';

interface SystemInfoPayload extends OverviewSystemInfo {
	user: PanelUser;
}

export default function App() {
	const [locale, setLocale] = useState<PanelLocale>(() => (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('nl') ? 'nl' : 'en'));
	const t = createPanelTranslator(locale);

	const [isEmbed] = useState<boolean>(() => (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('embed') === '1' : false));
	const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
	const [tab, setTab] = useState<TabId>('overview');

	useEffect(() => {
		if (isEmbed) {
			document.documentElement.classList.add('panel-embed');
		}
		return () => document.documentElement.classList.remove('panel-embed');
	}, [isEmbed]);

	const [authReady, setAuthReady] = useState(false);
	const [setupCompleted, setSetupCompleted] = useState(true);
	const [authenticated, setAuthenticated] = useState(false);
	const [currentUser, setCurrentUser] = useState<PanelUser | null>(null);
	const [serverSettings, setServerSettings] = useState<PanelServerSettings | null>(null);
	const [loginUsername, setLoginUsername] = useState('');
	const [loginPassword, setLoginPassword] = useState('');
	const [showPassword, setShowPassword] = useState(false);
	const [authError, setAuthError] = useState<string | null>(null);
	const [authBusy, setAuthBusy] = useState(false);

	const [sysInfo, setSysInfo] = useState<SystemInfoPayload | null>(null);
	const [loadingInfo, setLoadingInfo] = useState(false);
	const [toast, setToast] = useState<{ type: 'ok' | 'err' | 'pending'; text: string } | null>(null);

	const notify = useCallback((type: 'ok' | 'err', text: string) => {
		setToast({ type, text });
		setTimeout(() => setToast(null), 4000);
	}, []);

	const loadSystemInfo = useCallback(async () => {
		setLoadingInfo(true);
		try {
			const data = await apiFetch<SystemInfoPayload>('/api/v1/system/info');
			setSysInfo(data);
			if (data.user) setCurrentUser(data.user);
			if (data.settings) setServerSettings(data.settings);
		} catch {
			// ignore when logged out
		} finally {
			setLoadingInfo(false);
		}
	}, []);

	const checkAuth = useCallback(async () => {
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
				setTab(data.tab);
			} else if (data?.type === 'xernerx-pulse:refresh') {
				void loadSystemInfo();
			}
		};
		window.addEventListener('message', onNavMessage);
		return () => window.removeEventListener('message', onNavMessage);
	}, [isEmbed, loadSystemInfo]);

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

	const headerIconBtn =
		'flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-(--border)/15 bg-(--foreground)/50 text-(--text-muted) transition-all hover:border-(--accent)/40 hover:bg-(--accent)/20 hover:text-(--accent)';

	const suiteBodyStyle: React.CSSProperties = {
		background:
			'radial-gradient(circle at 50% 15%, color-mix(in srgb, var(--accent) 30%, var(--foreground)) 0%, var(--foreground) 75%), linear-gradient(135deg, color-mix(in srgb, var(--accent) 20%, var(--foreground)) 0%, var(--foreground) 50%, color-mix(in srgb, var(--accent) 20%, var(--foreground)) 100%)',
	};

	if (!authReady) {
		return (
			<div className="flex min-h-screen items-center justify-center bg-(--background)">
				<SystemThemeSync />
				<div className="flex items-center gap-3 rounded-full border border-(--border)/10 bg-(--foreground)/40 px-5 py-3 text-sm text-(--text-muted) backdrop-blur-md">
					<Activity className="h-4 w-4 animate-pulse text-(--accent)" />
					<span>Loading Xernerx Panel...</span>
				</div>
			</div>
		);
	}

	if (!setupCompleted) {
		return (
			<>
				<SystemThemeSync />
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
			</>
		);
	}

	if (!authenticated) {
		return (
			<div className="relative flex min-h-screen items-center justify-center p-4" style={isEmbed ? undefined : suiteBodyStyle}>
				<SystemThemeSync />
				<div className="w-full max-w-md rounded-3xl border border-(--accent)/30 bg-(--background)/75 p-8 shadow-[0_0_40px_color-mix(in_srgb,var(--accent)_18%,transparent)] backdrop-blur-xl">
					<div className="mb-6 flex items-center gap-3.5">
						<div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-(--accent)/30 bg-(--accent)/12 text-(--accent)">
							<XernerxLogo className="h-7 w-7" />
						</div>
						<div>
							<h1 className="text-2xl font-bold tracking-tight text-(--text)">{serverSettings?.serverName || 'Xernerx Panel'}</h1>
							<p className="text-xs text-(--text-muted)">Sign in with your Local or Xernerx Pulse account.</p>
						</div>
					</div>

					<form onSubmit={handleLoginSubmit} className="space-y-4">
						{authError && (
							<div className="rounded-2xl border border-[var(--accent-red)]/35 bg-[var(--accent-red)]/12 px-4 py-2.5 text-xs font-semibold text-[var(--accent-red)]">
								{authError}
							</div>
						)}

						<Input required autoFocus autoComplete="username" value={loginUsername} onChange={(e) => setLoginUsername(e.target.value)} placeholder="Username" />

						<div className="relative">
							<Input
								required
								autoComplete="current-password"
								type={showPassword ? 'text' : 'password'}
								value={loginPassword}
								onChange={(e) => setLoginPassword(e.target.value)}
								placeholder="Password"
								className="pr-11"
							/>
							<button
								type="button"
								onClick={() => setShowPassword((v) => !v)}
								tabIndex={-1}
								className="absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer text-(--text-muted) hover:text-(--text)"
							>
								{showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
							</button>
						</div>

						<Button type="submit" size="lg" loading={authBusy} className="w-full">
							{authBusy ? 'Signing in...' : t('auth.loginAction')}
						</Button>

						<div className="pt-1 text-center text-[11px] text-(--text-muted)">Xernerx Suite OAuth — coming soon</div>
					</form>

					<div className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t border-(--border)/10 pt-3.5 text-[10.5px] text-(--text-muted)">
						<a href="https://xernerx.com/terms" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
							Terms
						</a>
						<span aria-hidden="true">·</span>
						<a href="https://xernerx.com/privacy" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
							Privacy
						</a>
						<span aria-hidden="true">·</span>
						<a href="https://xernerx.com/cookies" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
							Cookies
						</a>
						<span aria-hidden="true">·</span>
						<a href="https://xernerx.com/security" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
							Security
						</a>
						<span aria-hidden="true">·</span>
						<a href="https://xernerx.com/license" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
							License
						</a>
					</div>
				</div>
			</div>
		);
	}

	const canManageUsers = Boolean(currentUser && (currentUser.role === 'owner' || currentUser.permissions.manageUsers));
	const canManageSettings = Boolean(currentUser && (currentUser.role === 'owner' || currentUser.permissions.manageSettings));

	const mainContent = (
		<div className="mx-auto flex h-full min-h-0 w-full max-w-(--page-width) flex-1 flex-col gap-5">
			{tab === 'settings' && (canManageSettings || canManageUsers) ? (
				<div className="pb-6">
					<SettingsSection
						currentUser={currentUser}
						canManageUsers={canManageUsers}
						canManageSettings={canManageSettings}
						onBack={() => setTab('overview')}
						notify={notify}
						onStatusChange={() => void loadSystemInfo()}
					/>
				</div>
			) : (
				<OverviewSection sysInfo={sysInfo} canOpenSettings={canManageSettings || canManageUsers} onOpenSettings={() => setTab('settings')} notify={notify} />
			)}
		</div>
	);

	if (isEmbed) {
		return (
			<div className="flex h-full w-full flex-col overflow-y-auto overflow-x-hidden bg-transparent" style={{ padding: 'var(--ui-gap)' }}>
				<SystemThemeSync />
				{mainContent}
				<ToastBanner toast={toast} />
			</div>
		);
	}

	const navItems: Array<{ id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
		{ id: 'overview', label: t('nav.projects'), icon: FolderKanban },
		...(canManageSettings || canManageUsers ? [{ id: 'settings' as const, label: t('nav.settings'), icon: Settings }] : []),
	];

	return (
		<div className="flex h-screen flex-col overflow-hidden bg-(--background)">
			<SystemThemeSync />

			{/* Seamless Xernerx Suite Top Header */}
			<div className="shrink-0 bg-(--background)">
				<div className="h-[2px] w-full bg-gradient-to-r from-(--accent) via-(--hover-accent) to-(--accent)/70" />
				<header className="flex h-13 items-center justify-between px-3.5">
					<div className="flex items-center gap-3">
						<button
							type="button"
							aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
							onClick={() => setSidebarCollapsed((v) => !v)}
							className={headerIconBtn}
						>
							{sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" strokeWidth={2.2} /> : <PanelLeftClose className="h-4 w-4" strokeWidth={2.2} />}
						</button>

						<button type="button" onClick={() => setTab('overview')} className="flex cursor-pointer items-center select-none">
							<XernerxBanner label="PANEL" className="h-7 w-auto text-(--accent)" />
						</button>
					</div>

					<div className="flex items-center gap-2">
						<Badge variant={sysInfo?.docker.connected ? 'green' : 'red'}>
							<span className={`h-1.5 w-1.5 rounded-full ${sysInfo?.docker.connected ? 'bg-[var(--accent-green)]' : 'bg-[var(--accent-red)]'}`} />
							{sysInfo?.docker.connected ? t('status.dockerConnected') : t('status.dockerOffline')}
						</Badge>
						<button
							type="button"
							title="Switch language"
							onClick={() => setLocale((l) => (l === 'en' ? 'nl' : 'en'))}
							className="flex h-8 cursor-pointer items-center justify-center rounded-full border border-(--border)/15 bg-(--foreground)/50 px-2.5 text-[11px] font-bold text-(--text-muted) transition hover:border-(--accent)/40 hover:text-(--accent)"
						>
							{locale.toUpperCase()}
						</button>
						<button type="button" title="Refresh" onClick={() => void loadSystemInfo()} className={headerIconBtn}>
							<RefreshCw className={`h-3.5 w-3.5 ${loadingInfo ? 'animate-spin text-(--accent)' : ''}`} />
						</button>
					</div>
				</header>
			</div>

			<div className="flex min-h-0 flex-1 overflow-hidden bg-(--background)">
				{/* Seamless Xernerx Suite Sidebar (identical to Pulse & Suite) */}
				<aside className={`flex shrink-0 flex-col justify-between bg-(--background) pb-3 pt-1 transition-all duration-300 ${sidebarCollapsed ? 'w-16 px-2' : 'w-60 px-3'}`}>
					<nav className="flex flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden pt-2">
						<div className={`mt-1 mb-1 min-w-0 transition-all duration-300 ${sidebarCollapsed ? 'flex justify-center' : 'px-3'}`}>
							{sidebarCollapsed ? (
								<div className="h-px w-7 bg-gradient-to-r from-transparent via-(--border)/35 to-transparent" />
							) : (
								<span className="block truncate text-[10px] font-bold tracking-[0.12em] uppercase text-(--text-muted)">
									{serverSettings?.serverName || 'Navigation'}
								</span>
							)}
						</div>

						{navItems.map((item) => {
							const Icon = item.icon;
							const active = item.id === 'settings' ? tab === 'settings' : tab !== 'settings';
							return (
								<button
									key={item.id}
									type="button"
									title={item.label}
									onClick={() => setTab(item.id)}
									className={`group relative flex w-full min-w-0 cursor-pointer items-center rounded-xl text-left text-[13.5px] transition-all duration-200 ${
										active
											? 'bg-(--active-accent)/50 font-semibold text-(--text) shadow-xs'
											: 'font-medium text-(--text-muted) hover:bg-(--foreground)/35 hover:text-(--text)'
									} ${sidebarCollapsed ? 'justify-center px-0 py-2.5' : 'justify-start gap-3 px-3.5 py-2.5'}`}
								>
									{active && !sidebarCollapsed && <div className="absolute left-0 h-5 w-1 rounded-r-full bg-(--accent-readable,var(--accent))" />}
									<Icon className={`h-4 w-4 shrink-0 transition-transform group-hover:scale-110 ${active ? 'text-(--accent)' : ''}`} />
									{!sidebarCollapsed && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
								</button>
							);
						})}
					</nav>

					{/* Bottom User & Pulse Status Card */}
					<div className="mt-3 shrink-0 border-t border-(--border)/10 pt-3">
						{sidebarCollapsed ? (
							<button
								type="button"
								title={t('auth.logout')}
								onClick={() => void handleLogout()}
								className="mx-auto flex h-10 w-10 cursor-pointer items-center justify-center rounded-2xl border border-(--accent)/40 bg-(--accent)/18 text-(--accent) transition hover:border-[var(--accent-red)]/40 hover:text-[var(--accent-red)]"
							>
								<LogOut className="h-4 w-4" />
							</button>
						) : (
							<div
								onClick={() => (canManageSettings || canManageUsers) && setTab('settings')}
								className="flex cursor-pointer items-center justify-between gap-2 rounded-2xl border border-(--accent)/30 p-2.5 shadow-sm transition hover:border-(--accent)/55"
								style={{
									background:
										'linear-gradient(90deg, color-mix(in srgb, var(--accent) 22%, var(--foreground)) 0%, color-mix(in srgb, var(--accent) 36%, var(--foreground)) 100%)',
								}}
							>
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
								<button
									type="button"
									title={t('auth.logout')}
									onClick={(e) => {
										e.stopPropagation();
										void handleLogout();
									}}
									className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-(--background)/50 text-(--text-muted) transition hover:text-[var(--accent-red)]"
								>
									<LogOut className="h-3.5 w-3.5" />
								</button>
							</div>
						)}
						{!sidebarCollapsed && (
							<div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-[10px] text-(--text-muted)">
								<a href="https://xernerx.com/terms" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
									Terms
								</a>
								<span aria-hidden="true">·</span>
								<a href="https://xernerx.com/privacy" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
									Privacy
								</a>
								<span aria-hidden="true">·</span>
								<a href="https://xernerx.com/cookies" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
									Cookies
								</a>
								<span aria-hidden="true">·</span>
								<a href="https://xernerx.com/security" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
									Security
								</a>
								<span aria-hidden="true">·</span>
								<a href="https://xernerx.com/license" target="_blank" rel="noopener noreferrer" className="transition hover:text-(--text)">
									License
								</a>
							</div>
						)}
					</div>
				</aside>

				{/* Xernerx Suite Inset Rounded Body Viewport */}
				<div className="relative h-full min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-y-contain rounded-tl-2xl shadow-inner" style={suiteBodyStyle}>
					<main className="relative z-10 flex h-full min-h-0 flex-col" style={{ padding: 'var(--ui-gap)' }}>
						{mainContent}
					</main>
				</div>
			</div>

			<ToastBanner toast={toast} />
		</div>
	);
}
