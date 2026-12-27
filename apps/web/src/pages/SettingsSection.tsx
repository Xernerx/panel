/** @format */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
	ArrowLeft,
	ArrowRight,
	CheckCircle2,
	Cloud,
	Copy,
	Download,
	ExternalLink,
	Eye,
	EyeOff,
	GitBranch,
	Globe,
	Link2,
	Network,
	Pencil,
	Play,
	Plus,
	Radio,
	RefreshCw,
	Save,
	Server,
	Shield,
	Trash2,
	Unlink,
	Users,
} from 'lucide-react';
import type {
	CloudflareAccount,
	CloudflareTunnelStatus,
	CloudflareTunnelSummary,
	CloudflareZone,
	PanelServerSettings,
	PanelUser,
	PulseHeadlessStatus,
	PulseLinkStatus,
	ServiceDomain,
} from '@xernerx/panel-shared';
import { useDialog } from '../components/suite/DialogProvider';
import { useOptionalToast } from '@xernerx/react-providers';
import { Badge, Button, Input, PreventLossConfirmation, Toggle } from '@xernerx/react-ui';
import { apiFetch } from '../lib/api';
import { UsersSection } from './UsersSection';

type SettingsSubTab = 'general' | 'domains' | 'pulse' | 'users';

interface ServerDomainEntry extends ServiceDomain {
	projectName: string;
	serviceName: string;
	containerName: string;
	serviceStatus: string;
}

interface ServerPortEntry {
	kind: 'system' | 'service';
	hostPort: number;
	containerPort: number;
	protocol: 'tcp' | 'udp';
	label: string;
	projectName?: string;
	serviceName?: string;
	serviceId?: string;
	status?: string;
	conflict: boolean;
}

const SETTINGS_CARD_CLASS = 'rounded-3xl border border-(--border)/12 bg-(--foreground)/65 p-5 sm:p-6 shadow-sm backdrop-blur-md';
const SECONDARY_BTN_CLASS = 'bg-(--background)/70 hover:bg-(--background) border-(--border)/15';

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
	const dialog = useDialog();
	const { remind } = useOptionalToast();
	const showUsersTab = Boolean(canManageUsers && currentUser);
	const [subTab, setSubTab] = useState<SettingsSubTab>(canManageSettings || !showUsersTab ? 'general' : 'users');
	const [pulse, setPulse] = useState<PulseLinkStatus | null>(null);
	const [headless, setHeadless] = useState<PulseHeadlessStatus | null>(null);
	const [settingsName, setSettingsName] = useState('');
	const [cloudflareDomain, setCloudflareDomain] = useState('');
	const [savedGeneral, setSavedGeneral] = useState<{ serverName: string; cloudflareDomain: string; customProxyOverride: boolean } | null>(null);
	const [savingGeneral, setSavingGeneral] = useState(false);

	// Server-wide Default Git PAT state
	const [hasDefaultGitToken, setHasDefaultGitToken] = useState(false);
	const [defaultGitTokenInput, setDefaultGitTokenInput] = useState('');
	const [showDefaultGitToken, setShowDefaultGitToken] = useState(false);
	const [defaultGitUsername, setDefaultGitUsername] = useState('');
	const [savedGitUsername, setSavedGitUsername] = useState('');
	const [savingGitPat, setSavingGitPat] = useState(false);
	const [testingGitPat, setTestingGitPat] = useState(false);
	const [gitPatTestResult, setGitPatTestResult] = useState<{ ok: boolean; text: string } | null>(null);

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
	const [cfDirectDnsEnabled, setCfDirectDnsEnabled] = useState(false);
	const [cfPublicIpOverride, setCfPublicIpOverride] = useState('');
	const [cfDirectDnsBusy, setCfDirectDnsBusy] = useState(false);
	const [customProxyOverride, setCustomProxyOverride] = useState(false);
	const [cfEditing, setCfEditing] = useState(false);
	const [cfBusy, setCfBusy] = useState(false);
	const [allDomains, setAllDomains] = useState<ServerDomainEntry[]>([]);
	const [allPorts, setAllPorts] = useState<ServerPortEntry[]>([]);
	const [panelHostEntry, setPanelHostEntry] = useState<{ hostname: string; port: number; mode?: 'tunnel' | 'external' } | null>(null);
	const [editingPanelHost, setEditingPanelHost] = useState(false);
	const [panelHostInput, setPanelHostInput] = useState('');
	const [panelHostBusy, setPanelHostBusy] = useState(false);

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

	// Pulse Headless Companion self-update state
	interface HeadlessUpdateStatusPayload {
		reachable: boolean;
		version?: string;
		localCommit?: string | null;
		remoteCommit?: string | null;
		updateAvailable: boolean;
		canSelfUpdate: boolean;
		updating: boolean;
		lastMessage?: string;
		lastError?: string;
	}
	const [headlessUpdate, setHeadlessUpdate] = useState<HeadlessUpdateStatusPayload | null>(null);
	const [checkingHeadlessUpdate, setCheckingHeadlessUpdate] = useState(false);
	const [applyingHeadlessUpdate, setApplyingHeadlessUpdate] = useState(false);

	const loadHeadlessUpdateStatus = useCallback(async () => {
		if (!canManageSettings) return;
		setCheckingHeadlessUpdate(true);
		try {
			const res = await apiFetch<{ update: HeadlessUpdateStatusPayload }>('/api/v1/pulse/headless/update');
			setHeadlessUpdate(res.update);
			if (res.update.updating) setApplyingHeadlessUpdate(true);
		} catch {
			// ignore
		} finally {
			setCheckingHeadlessUpdate(false);
		}
	}, [canManageSettings]);

	const triggerHeadlessUpdate = async () => {
		setApplyingHeadlessUpdate(true);
		try {
			const res = await apiFetch<{ ok: boolean; updating: boolean; message: string }>('/api/v1/pulse/headless/update', {
				method: 'POST',
			});
			notify(res.ok ? 'ok' : 'err', res.message);
			if (!res.updating) setApplyingHeadlessUpdate(false);
		} catch (err) {
			setApplyingHeadlessUpdate(false);
			notify('err', err instanceof Error ? err.message : 'Pulse Headless update failed');
		}
	};

	useEffect(() => {
		if (!applyingHeadlessUpdate) return;
		let cancelled = false;
		const startedAt = Date.now();
		const poll = setInterval(async () => {
			if (cancelled) return;
			if (Date.now() - startedAt > 300_000) {
				clearInterval(poll);
				setApplyingHeadlessUpdate(false);
				return;
			}
			try {
				const res = await apiFetch<{ update: HeadlessUpdateStatusPayload }>('/api/v1/pulse/headless/update');
				if (cancelled) return;
				setHeadlessUpdate(res.update);
				if (!res.update.updating && Date.now() - startedAt > 2500) {
					clearInterval(poll);
					setApplyingHeadlessUpdate(false);
					void load();
					if (res.update.lastError) {
						notify('err', res.update.lastError);
					} else if (res.update.lastMessage) {
						notify('ok', res.update.lastMessage);
					}
				}
			} catch {
				// transient glitch while companion restarts
			}
		}, 2500);
		return () => {
			cancelled = true;
			clearInterval(poll);
		};
	}, [applyingHeadlessUpdate]);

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
			const [res, sys, cfRes, domOverview] = await Promise.all([
				apiFetch<{ pulse: PulseLinkStatus; headless: PulseHeadlessStatus }>('/api/v1/pulse/status'),
				apiFetch<{ settings: PanelServerSettings }>('/api/v1/system/info').catch(() => null),
				apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/status').catch(() => null),
				apiFetch<{ panelHost: { hostname: string; port: number } | null; domains: ServerDomainEntry[]; ports: ServerPortEntry[] }>('/api/v1/cloudflare/domains').catch(
					() => null
				),
			]);
			setPulse(res.pulse);
			setHeadless(res.headless);
			if (domOverview) {
				setAllDomains(domOverview.domains || []);
				setAllPorts(domOverview.ports || []);
				setPanelHostEntry(domOverview.panelHost ?? null);
			}
			if (sys?.settings) {
				const loadedName = sys.settings.serverName || '';
				const loadedDomain = sys.settings.cloudflareDomain || '';
				const loadedCustomOverride = Boolean(loadedDomain && !cfRes?.status?.exposePanelHost);
				setSettingsName(loadedName);
				setCloudflareDomain(loadedDomain);
				setCustomProxyOverride(loadedCustomOverride);
				setSavedGeneral({ serverName: loadedName, cloudflareDomain: loadedDomain, customProxyOverride: loadedCustomOverride });
				setHasDefaultGitToken(Boolean(sys.settings.hasDefaultGitToken));
				const loadedGitUser = sys.settings.defaultGitUsername || '';
				setDefaultGitUsername(loadedGitUser);
				setSavedGitUsername(loadedGitUser);
			}
			if (cfRes?.status) {
				setCfStatus(cfRes.status);
				setCfZones(cfRes.status.zones || []);
				setCfDirectDnsEnabled(Boolean(cfRes.status.directDnsEnabled));
				setCfPublicIpOverride(cfRes.status.publicIpOverride || '');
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
			setCloudflareDomain(res.status.exposePanelHost || '');
			setCfEditing(false);
			void load();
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
		void loadHeadlessUpdateStatus();
	}, [canManageSettings, loadHeadlessUpdateStatus]);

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

	const saveGeneralSettings = useCallback(async () => {
		setSavingGeneral(true);
		try {
			const tunnelManagesHost = Boolean(cfStatus?.exposePanelHost);
			const nextName = settingsName.trim();
			const nextDomain = !tunnelManagesHost && customProxyOverride ? cloudflareDomain.trim() : '';
			const payload: { serverName: string; cloudflareDomain?: string | null } = {
				serverName: nextName,
			};
			if (!tunnelManagesHost) {
				payload.cloudflareDomain = nextDomain || null;
			}
			await apiFetch('/api/v1/system/settings', {
				method: 'PATCH',
				body: JSON.stringify(payload),
			});
			setSavedGeneral({ serverName: nextName, cloudflareDomain: nextDomain, customProxyOverride: !tunnelManagesHost && customProxyOverride });
			onStatusChange();
			notify('ok', 'Server settings saved');
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Save failed');
		} finally {
			setSavingGeneral(false);
		}
	}, [cfStatus?.exposePanelHost, settingsName, customProxyOverride, cloudflareDomain, onStatusChange, notify]);

	const resetGeneralSettings = useCallback(() => {
		if (!savedGeneral) return;
		setSettingsName(savedGeneral.serverName);
		setCloudflareDomain(savedGeneral.cloudflareDomain);
		setCustomProxyOverride(savedGeneral.customProxyOverride);
	}, [savedGeneral]);

	const isGeneralDirty = Boolean(
		subTab === 'general' &&
			savedGeneral &&
			(settingsName !== savedGeneral.serverName ||
				(!cfStatus?.exposePanelHost && (customProxyOverride !== savedGeneral.customProxyOverride || (customProxyOverride && cloudflareDomain !== savedGeneral.cloudflareDomain))))
	);

	const isDirectDnsDirty = Boolean(
		subTab === 'domains' &&
			cfStatus?.configured &&
			(cfDirectDnsEnabled !== Boolean(cfStatus.directDnsEnabled) || cfPublicIpOverride.trim() !== (cfStatus.publicIpOverride || '').trim())
	);

	const saveDirectDnsRef = useRef<() => void>(() => {});
	saveDirectDnsRef.current = () => {
		void (async () => {
			setCfDirectDnsBusy(true);
			try {
				const res = await apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/direct-dns', {
					method: 'PATCH',
					body: JSON.stringify({
						directDnsEnabled: cfDirectDnsEnabled,
						publicIpOverride: cfPublicIpOverride.trim() || null,
					}),
				});
				setCfStatus(res.status);
				setCfDirectDnsEnabled(Boolean(res.status.directDnsEnabled));
				setCfPublicIpOverride(res.status.publicIpOverride || '');
				notify('ok', res.status.directDnsEnabled ? `Direct DNS enabled (${res.status.effectivePublicIp || 'IP pending'})` : 'Direct DNS disabled');
			} catch (err) {
				notify('err', err instanceof Error ? err.message : 'Failed to update Direct DNS settings');
			} finally {
				setCfDirectDnsBusy(false);
			}
		})();
	};

	const resetDirectDns = useCallback(() => {
		if (!cfStatus) return;
		setCfDirectDnsEnabled(Boolean(cfStatus.directDnsEnabled));
		setCfPublicIpOverride(cfStatus.publicIpOverride || '');
	}, [cfStatus]);

	const saveGitPatSettings = useCallback(async () => {
		setSavingGitPat(true);
		setGitPatTestResult(null);
		try {
			const payload: { defaultGitToken?: string; defaultGitUsername?: string | null } = {
				defaultGitUsername: defaultGitUsername.trim() || null,
			};
			if (defaultGitTokenInput.trim()) {
				payload.defaultGitToken = defaultGitTokenInput.trim();
			}
			const res = await apiFetch<{ ok: boolean; settings: PanelServerSettings }>('/api/v1/system/settings', {
				method: 'PATCH',
				body: JSON.stringify(payload),
			});
			setHasDefaultGitToken(Boolean(res.settings.hasDefaultGitToken));
			const nextUser = res.settings.defaultGitUsername || '';
			setDefaultGitUsername(nextUser);
			setSavedGitUsername(nextUser);
			setDefaultGitTokenInput('');
			setShowDefaultGitToken(false);
			onStatusChange();
			notify('ok', payload.defaultGitToken ? 'Default Git PAT saved (encrypted)' : 'Default Git settings saved');
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to save Git PAT');
		} finally {
			setSavingGitPat(false);
		}
	}, [defaultGitTokenInput, defaultGitUsername, onStatusChange, notify]);

	const handleRemoveGitPat = async () => {
		const confirmed = await dialog.confirm({
			title: 'Remove Default Git PAT',
			message: 'Remove the server-wide default Git Personal Access Token? Private repositories without a per-service token will no longer authenticate.',
			confirmLabel: 'Remove Token',
		});
		if (!confirmed) return;
		setSavingGitPat(true);
		setGitPatTestResult(null);
		try {
			const res = await apiFetch<{ ok: boolean; settings: PanelServerSettings }>('/api/v1/system/settings', {
				method: 'PATCH',
				body: JSON.stringify({ defaultGitToken: null }),
			});
			setHasDefaultGitToken(Boolean(res.settings.hasDefaultGitToken));
			setDefaultGitTokenInput('');
			onStatusChange();
			notify('ok', 'Default Git PAT removed');
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to remove Git PAT');
		} finally {
			setSavingGitPat(false);
		}
	};

	const handleTestGitPat = async () => {
		setTestingGitPat(true);
		setGitPatTestResult(null);
		try {
			const res = await apiFetch<{ ok: boolean; login?: string; name?: string; scopes?: string; error?: string }>('/api/v1/system/git/test', {
				method: 'POST',
				body: JSON.stringify(defaultGitTokenInput.trim() ? { token: defaultGitTokenInput.trim() } : {}),
			});
			const scopeNote = res.scopes ? ` · scopes: ${res.scopes}` : '';
			const msg = `Authenticated as @${res.login}${res.name ? ` (${res.name})` : ''}${scopeNote}`;
			setGitPatTestResult({ ok: true, text: msg });
			notify('ok', msg);
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Token verification failed';
			setGitPatTestResult({ ok: false, text: msg });
			notify('err', msg);
		} finally {
			setTestingGitPat(false);
		}
	};

	const isGitPatDirty = Boolean(
		subTab === 'general' && (defaultGitTokenInput.trim().length > 0 || defaultGitUsername.trim() !== savedGitUsername.trim())
	);

	const resetGitPatSettings = useCallback(() => {
		setDefaultGitTokenInput('');
		setDefaultGitUsername(savedGitUsername);
		setGitPatTestResult(null);
	}, [savedGitUsername]);

	const anySettingsDirty = isGeneralDirty || isDirectDnsDirty || isGitPatDirty;

	useEffect(() => {
		if (isGeneralDirty && isGitPatDirty) {
			remind(
				true,
				() => {
					void saveGeneralSettings();
					void saveGitPatSettings();
				},
				() => {
					resetGeneralSettings();
					resetGitPatSettings();
				},
				savingGeneral || savingGitPat
			);
		} else if (isGeneralDirty) {
			remind(true, () => void saveGeneralSettings(), resetGeneralSettings, savingGeneral);
		} else if (isGitPatDirty) {
			remind(true, () => void saveGitPatSettings(), resetGitPatSettings, savingGitPat);
		} else if (isDirectDnsDirty) {
			remind(true, () => saveDirectDnsRef.current(), resetDirectDns, cfDirectDnsBusy);
		} else {
			remind(false);
		}
		return () => remind(false);
	}, [
		isGeneralDirty,
		isGitPatDirty,
		isDirectDnsDirty,
		savingGeneral,
		savingGitPat,
		cfDirectDnsBusy,
		remind,
		saveGeneralSettings,
		saveGitPatSettings,
		resetGeneralSettings,
		resetGitPatSettings,
		resetDirectDns,
	]);

	return (
		<div className="space-y-5">
			<PreventLossConfirmation active={anySettingsDirty} />
			{/* Back + Title + Panel Updates (right) */}
			<div className="flex flex-wrap items-center justify-between gap-3">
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

				{canManageSettings && (
					<div className="flex flex-wrap items-center gap-2">
						<span
							className="text-xs text-(--text-muted) font-mono"
							title={updateInfo?.latestCommitMessage && updateInfo.updateAvailable ? `Latest: ${updateInfo.latestCommitMessage}` : undefined}
						>
							v{updateInfo?.currentVersion || '0.1.0'}
							{updateInfo?.currentCommit ? ` (${updateInfo.currentCommit})` : ''}
							{updateInfo?.latestCommit && updateInfo.latestCommit !== updateInfo.currentCommit ? ` → ${updateInfo.latestCommit}` : ''}
						</span>
						{updateInfo && (
							<Badge variant={applyingUpdate || updateInfo.updating ? 'orange' : updateInfo.updateAvailable ? 'accent' : 'green'}>
								{applyingUpdate || updateInfo.updating
									? 'Updating...'
									: updateInfo.updateAvailable
										? updateInfo.behindCount > 0
											? `${updateInfo.behindCount} update${updateInfo.behindCount === 1 ? '' : 's'}`
											: 'Update available'
										: 'Up to date'}
							</Badge>
						)}
						<Button
							size="sm"
							variant="secondary"
							className={SECONDARY_BTN_CLASS}
							disabled={checkingUpdate || applyingUpdate}
							title="Check for Updates"
							onClick={() => void loadUpdateStatus(true)}
						>
							<RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} /> Check
						</Button>
						{updateInfo?.canSelfUpdate && (
							<Button
								size="sm"
								variant={updateInfo.updateAvailable ? 'primary' : 'secondary'}
								className={updateInfo.updateAvailable ? '' : SECONDARY_BTN_CLASS}
								loading={applyingUpdate}
								onClick={() => void triggerPanelUpdate(!updateInfo.updateAvailable)}
							>
								<Download className="h-3.5 w-3.5" />
								{applyingUpdate ? 'Updating...' : updateInfo.updateAvailable ? 'Update Now' : 'Pull & Rebuild'}
							</Button>
						)}
					</div>
				)}
			</div>

			{canManageSettings && (updateInfo?.error || (updateInfo?.lastLog && (applyingUpdate || updateInfo.updating))) && (
				<div className="space-y-2">
					{updateInfo?.error && <div className="text-xs text-[var(--accent-red)] font-mono">{updateInfo.error}</div>}
					{updateInfo?.lastLog && (applyingUpdate || updateInfo.updating) && (
						<pre className="rounded-2xl border border-(--border)/12 bg-(--background)/70 p-3 font-mono text-[11px] text-(--text-muted) max-h-40 overflow-auto whitespace-pre-wrap">
							{updateInfo.lastLog}
						</pre>
					)}
				</div>
			)}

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
								{subTab === 'general' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
							</button>

							<button
								type="button"
								onClick={() => setSubTab('domains')}
								className={`relative inline-flex cursor-pointer items-center gap-1.5 pb-2.5 text-xs font-semibold transition ${
									subTab === 'domains' ? 'text-(--text)' : 'text-(--text-muted) hover:text-(--text)'
								}`}
							>
								<Globe className={`h-3.5 w-3.5 ${subTab === 'domains' ? 'text-(--accent)' : ''}`} />
								<span>Domains</span>
								{cfStatus?.configured && (
									<span
										className={`h-1.5 w-1.5 rounded-full ${cfStatus.containerStatus === 'running' ? 'bg-[var(--accent-green)]' : 'bg-[var(--accent-orange)]'}`}
										title={`cloudflared: ${cfStatus.containerStatus}`}
									/>
								)}
								{subTab === 'domains' && <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-(--accent)" />}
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
			) : subTab === 'domains' && canManageSettings ? (
				<div className="space-y-4">
					{/* All Active Domains across services */}
					<div className={`${SETTINGS_CARD_CLASS} space-y-3`}>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div>
								<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
									<Globe className="h-4 w-4 text-(--accent)" /> Active Domains
								</h3>
								<p className="text-xs text-(--text-muted) mt-0.5">All public hostnames routed on this server (Panel UI :4060 + every service).</p>
							</div>
							<div className="flex items-center gap-2">
								{!panelHostEntry && !editingPanelHost && (
									<Button
										size="sm"
										variant="secondary"
										className={SECONDARY_BTN_CLASS}
										onClick={() => {
											setPanelHostInput(cloudflareDomain || '');
											setEditingPanelHost(true);
										}}
									>
										<Plus className="h-3.5 w-3.5" /> Panel Domain (:4060)
									</Button>
								)}
								<Badge variant="muted">{allDomains.length + (panelHostEntry ? 1 : 0)}</Badge>
							</div>
						</div>

						{editingPanelHost && (
							<form
								onSubmit={async (e) => {
									e.preventDefault();
									setPanelHostBusy(true);
									try {
										const clean = panelHostInput.trim();
										await apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/panel-host', {
											method: 'PATCH',
											body: JSON.stringify({ hostname: clean || null }),
										});
										setEditingPanelHost(false);
										onStatusChange();
										await load();
										notify('ok', clean ? `Panel domain routed to :4060 (${clean})` : 'Panel domain removed');
									} catch (err) {
										notify('err', err instanceof Error ? err.message : 'Failed to save Panel domain');
									} finally {
										setPanelHostBusy(false);
									}
								}}
								className="rounded-2xl border border-(--border)/12 bg-(--background)/55 p-3.5 space-y-2.5"
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<label className="text-[11px] font-semibold text-(--text-muted)">Panel UI Domain</label>
									<Badge variant="accent">→ port 4060</Badge>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<Input
										autoFocus
										value={panelHostInput}
										onChange={(e) => setPanelHostInput(e.target.value)}
										placeholder="e.g. panel.yourdomain.com"
										className="flex-1 min-w-[220px] font-mono"
									/>
									<Button type="submit" size="sm" loading={panelHostBusy}>
										<Save className="h-3.5 w-3.5" /> Save
									</Button>
									<Button
										type="button"
										size="sm"
										variant="secondary"
										className={SECONDARY_BTN_CLASS}
										disabled={panelHostBusy}
										onClick={() => setEditingPanelHost(false)}
									>
										Cancel
									</Button>
								</div>
								<p className="text-[11px] text-(--text-muted)">
									{cfStatus?.configured
										? 'Automatically updates the Cloudflare CNAME & Tunnel ingress rule pointing to http://host.docker.internal:4060.'
										: 'Saves the Panel UI hostname for port 4060. Configure a Cloudflare Tunnel below to auto-route HTTPS traffic.'}
								</p>
							</form>
						)}

						{!panelHostEntry && allDomains.length === 0 && !editingPanelHost ? (
							<div className="py-4 text-xs text-(--text-muted)">
								No domains configured yet. Set a Panel domain (:4060) above or add domains from any service&apos;s Domains tab.
							</div>
						) : (
							<div className="divide-y divide-(--border)/10">
								{panelHostEntry && (
									<div className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
										<div className="min-w-0 flex flex-wrap items-center gap-2">
											<span
												className={`h-2 w-2 shrink-0 rounded-full ${panelHostEntry.mode === 'external' ? 'bg-[var(--accent-orange)]' : 'bg-[#22c55e]'}`}
											/>
											<a
												href={`https://${panelHostEntry.hostname}`}
												target="_blank"
												rel="noreferrer"
												className="inline-flex items-center gap-1 font-mono font-semibold text-(--text) hover:text-(--accent)"
											>
												{panelHostEntry.hostname}
												<ExternalLink className="h-3 w-3 opacity-60" />
											</a>
											<ArrowRight className="h-3 w-3 shrink-0 text-(--text-muted)/60" />
											<span className="font-mono font-bold text-(--accent)">:{panelHostEntry.port}/tcp</span>
											<ArrowRight className="h-3 w-3 shrink-0 text-(--text-muted)/60" />
											<span className="font-semibold text-(--text)">Xernerx Panel UI</span>
											<Badge variant="muted">{panelHostEntry.mode === 'external' ? 'External / Proxy' : 'Tunnel'}</Badge>
										</div>
										<div className="flex items-center gap-1">
											<button
												type="button"
												title="Edit Panel domain"
												onClick={() => {
													setPanelHostInput(panelHostEntry.hostname);
													setEditingPanelHost(true);
												}}
												className="cursor-pointer rounded-lg p-1.5 text-(--text-muted) transition hover:text-(--accent)"
											>
												<Pencil className="h-3.5 w-3.5" />
											</button>
											<button
												type="button"
												title="Remove Panel domain"
												onClick={async () => {
													const ok = await dialog.confirm({
														title: 'Remove Panel Domain',
														message: `Remove "${panelHostEntry.hostname}" from Panel UI (:${panelHostEntry.port})?`,
														confirmLabel: 'Remove',
													});
													if (!ok) return;
													try {
														await apiFetch('/api/v1/cloudflare/panel-host', {
															method: 'PATCH',
															body: JSON.stringify({ hostname: null }),
														});
														onStatusChange();
														await load();
														notify('ok', `Removed ${panelHostEntry.hostname}`);
													} catch (err) {
														notify('err', err instanceof Error ? err.message : 'Failed to remove Panel domain');
													}
												}}
												className="cursor-pointer rounded-lg p-1.5 text-(--text-muted) transition hover:text-[var(--accent-red)]"
											>
												<Trash2 className="h-3.5 w-3.5" />
											</button>
										</div>
									</div>
								)}
								{allDomains.map((d) => {
									const isDns = d.mode === 'dns';
									const targetPort = isDns ? d.hostPort || d.containerPort : d.containerPort;
									const connectAddr = isDns ? (d.srv ? d.hostname : `${d.hostname}:${targetPort}`) : `https://${d.hostname}${d.pathPrefix || ''}`;
									return (
										<div key={d.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
											<div className="min-w-0 flex flex-wrap items-center gap-2">
												<span
													className={`h-2 w-2 shrink-0 rounded-full ${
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
															void navigator.clipboard.writeText(connectAddr);
															notify('ok', `Copied ${connectAddr}`);
														}}
														className="inline-flex cursor-pointer items-center gap-1 font-mono font-semibold text-(--text) hover:text-(--accent)"
													>
														{connectAddr}
														<Copy className="h-3 w-3 opacity-60" />
													</button>
												) : (
													<a
														href={connectAddr}
														target="_blank"
														rel="noreferrer"
														className="inline-flex items-center gap-1 font-mono font-semibold text-(--text) hover:text-(--accent)"
													>
														{d.hostname}
														{d.pathPrefix || ''}
														<ExternalLink className="h-3 w-3 opacity-60" />
													</a>
												)}
												<ArrowRight className="h-3 w-3 shrink-0 text-(--text-muted)/60" />
												<span className="font-mono font-bold text-(--accent)">
													:{targetPort}/{d.protocol}
												</span>
												<ArrowRight className="h-3 w-3 shrink-0 text-(--text-muted)/60" />
												<span className="font-semibold text-(--text)">
													{d.projectName} / {d.serviceName}
												</span>
												<Badge variant={isDns ? 'muted' : 'accent'}>{isDns ? 'Direct DNS' : 'Tunnel'}</Badge>
											</div>
											<button
												type="button"
												title="Remove domain"
												onClick={async () => {
													const ok = await dialog.confirm({
														title: 'Remove Domain',
														message: `Remove "${d.hostname}" from ${d.projectName} / ${d.serviceName}?`,
														confirmLabel: 'Remove',
													});
													if (!ok) return;
													try {
														await apiFetch(`/api/v1/services/${d.serviceId}/domains/${d.id}`, { method: 'DELETE' });
														notify('ok', `Removed ${d.hostname}`);
														await load();
													} catch (err) {
														notify('err', err instanceof Error ? err.message : 'Failed to remove domain');
													}
												}}
												className="cursor-pointer rounded-lg p-1.5 text-(--text-muted) transition hover:text-[var(--accent-red)]"
											>
												<Trash2 className="h-3.5 w-3.5" />
											</button>
										</div>
									);
								})}
							</div>
						)}
					</div>

					{/* Used Ports overview across the server */}
					<div className={`${SETTINGS_CARD_CLASS} space-y-3`}>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div>
								<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
									<Network className="h-4 w-4 text-(--accent)" /> Used Ports
								</h3>
								<p className="text-xs text-(--text-muted) mt-0.5">Routing chain from public domain to host port and target service.</p>
							</div>
							<Badge variant="muted">{allPorts.length}</Badge>
						</div>

						<div className="divide-y divide-(--border)/10">
							{allPorts.map((p, idx) => {
								const matchedDomains: Array<{ label: string; href?: string }> = [];
								if (p.kind === 'system' && panelHostEntry && p.hostPort === panelHostEntry.port) {
									matchedDomains.push({ label: panelHostEntry.hostname, href: `https://${panelHostEntry.hostname}` });
								} else if (p.kind === 'service' && p.serviceId) {
									for (const d of allDomains) {
										if (d.serviceId !== p.serviceId) continue;
										const matchesPort =
											d.mode === 'dns' ? (d.hostPort || d.containerPort) === p.hostPort : d.containerPort === p.containerPort || d.hostPort === p.hostPort;
										if (matchesPort) {
											matchedDomains.push({
												label: d.hostname,
												href: d.mode === 'dns' ? undefined : `https://${d.hostname}${d.pathPrefix || ''}`,
											});
										}
									}
								}

								return (
									<div
										key={`${p.hostPort}-${p.protocol}-${p.serviceId || p.label}-${idx}`}
										className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
									>
										<div className="min-w-0 flex flex-wrap items-center gap-2">
											{matchedDomains.length > 0 ? (
												<div className="flex flex-wrap items-center gap-1.5">
													{matchedDomains.map((md) =>
														md.href ? (
															<a
																key={md.label}
																href={md.href}
																target="_blank"
																rel="noreferrer"
																className="inline-flex items-center gap-1 font-mono font-semibold text-(--text) hover:text-(--accent)"
															>
																{md.label}
																<ExternalLink className="h-3 w-3 opacity-60" />
															</a>
														) : (
															<span key={md.label} className="font-mono font-semibold text-(--text)">
																{md.label}
															</span>
														)
													)}
												</div>
											) : (
												<span className="font-mono text-(--text-muted)/60">local</span>
											)}
											<ArrowRight className="h-3 w-3 shrink-0 text-(--text-muted)/60" />
											<span className="font-mono font-bold text-(--accent)">
												:{p.hostPort}/{p.protocol}
												{p.kind === 'service' && p.containerPort !== p.hostPort ? ` (:${p.containerPort})` : ''}
											</span>
											<ArrowRight className="h-3 w-3 shrink-0 text-(--text-muted)/60" />
											<span className="font-semibold text-(--text) truncate">{p.label}</span>
										</div>
										<div className="flex items-center gap-2 font-mono text-[11px] text-(--text-muted)">
											<span>{p.kind === 'system' ? 'system' : 'service'}</span>
											{p.conflict && <Badge variant="orange">Conflict</Badge>}
										</div>
									</div>
								);
							})}
						</div>
					</div>

					{/* Cloudflare Tunnels (Zero-Traefik) */}
					<div className={`${SETTINGS_CARD_CLASS} space-y-4`}>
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
										variant="secondary"
										className={SECONDARY_BTN_CLASS}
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
										variant="secondary"
										className={SECONDARY_BTN_CLASS}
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
									<Button size="sm" variant="secondary" className={SECONDARY_BTN_CLASS} disabled={cfBusy} onClick={() => void handleCfOpenReconfigure()}>
										Reconfigure
									</Button>
									<Button
										size="sm"
										variant="danger"
										disabled={cfBusy}
										onClick={async () => {
											const ok = await dialog.confirm({
												title: 'Disconnect Cloudflare Tunnel',
												message: 'Disconnect Cloudflare Tunnel and remove the local xernerx-cloudflared container?',
												confirmLabel: 'Disconnect',
											});
											if (!ok) return;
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
									<Button type="button" size="sm" variant="secondary" className={SECONDARY_BTN_CLASS} onClick={() => setCfEditing(false)}>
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

					{/* Direct DNS (A-records for raw TCP/UDP) */}
					{cfStatus?.hasApiToken && (
						<form
							onSubmit={async (e) => {
								e.preventDefault();
								setCfDirectDnsBusy(true);
								try {
									const res = await apiFetch<{ status: CloudflareTunnelStatus }>('/api/v1/cloudflare/direct-dns', {
										method: 'PATCH',
										body: JSON.stringify({
											enabled: cfDirectDnsEnabled,
											publicIpOverride: cfPublicIpOverride.trim() || null,
										}),
									});
									setCfStatus(res.status);
									setCfDirectDnsEnabled(Boolean(res.status.directDnsEnabled));
									setCfPublicIpOverride(res.status.publicIpOverride || '');
									notify('ok', 'Direct DNS settings saved');
								} catch (err) {
									notify('err', err instanceof Error ? err.message : 'Failed to save Direct DNS settings');
								} finally {
									setCfDirectDnsBusy(false);
								}
							}}
							className={`${SETTINGS_CARD_CLASS} space-y-4`}
						>
							<div className="flex flex-wrap items-center justify-between gap-3">
								<div>
									<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
										<Globe className="h-4 w-4 text-(--accent)" /> Direct DNS (A-records &amp; SRV)
									</h3>
									<p className="text-xs text-(--text-muted) mt-0.5">
										Create DNS-only (grey cloud) <code>A</code> and optional <code>SRV</code> records pointing directly to this server&apos;s public IP for raw
										TCP/UDP services (e.g. Minecraft, Factorio, WireGuard).
									</p>
								</div>
								<Badge variant={cfStatus.directDnsEnabled && cfStatus.effectivePublicIp ? 'green' : 'muted'}>
									{cfStatus.hasPublicNic ? 'Public NIC' : 'NAT / External IP'}
								</Badge>
							</div>

							<Toggle
								checked={cfDirectDnsEnabled}
								onCheckedChange={setCfDirectDnsEnabled}
								label="Enable Direct DNS (A-records) on this server"
								description={
									cfStatus.detectedPublicIp
										? `Detected public IPv4: ${cfStatus.detectedPublicIp}${cfStatus.hasPublicNic ? ' (direct cloud interface)' : ' (detected via Cloudflare trace)'}`
										: 'No public IPv4 auto-detected — enter an override IP below to enable.'
								}
							/>

							<div className="max-w-md space-y-1">
								<label className="text-[11px] font-semibold text-(--text-muted)">Public IPv4 Override (optional)</label>
								<Input
									value={cfPublicIpOverride}
									onChange={(e) => setCfPublicIpOverride(e.target.value)}
									placeholder={cfStatus.detectedPublicIp ? `Auto (${cfStatus.detectedPublicIp})` : 'e.g. 172.239.6.77'}
									className="font-mono"
								/>
								{cfStatus.effectivePublicIp && (
									<div className="text-[11px] font-mono text-(--text-muted)">
										Active target IP: <span className="text-(--accent)">{cfStatus.effectivePublicIp}</span>
									</div>
								)}
							</div>

							<Button type="submit" size="sm" loading={cfDirectDnsBusy}>
								<Save className="h-3.5 w-3.5" /> Save Direct DNS
							</Button>
						</form>
					)}
				</div>
			) : subTab === 'pulse' && canManageSettings ? (
				<div className="space-y-4">
					{/* Xernerx Pulse Master Link */}
					<div className={`${SETTINGS_CARD_CLASS} space-y-4`}>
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
										variant="secondary"
										className={SECONDARY_BTN_CLASS}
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
											const ok = await dialog.confirm({
												title: 'Unlink from Pulse',
												message: 'Unlink this Panel server from Xernerx Pulse?',
												confirmLabel: 'Unlink',
											});
											if (!ok) return;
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
									<Button type="button" size="sm" variant="secondary" className={SECONDARY_BTN_CLASS} onClick={() => setStep('login')}>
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
					<div className={`${SETTINGS_CARD_CLASS} space-y-4`}>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div>
								<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
									<Radio className="h-4 w-4 text-(--accent)" /> Pulse Headless Companion (:{headless?.port ?? 4050})
								</h3>
								<p className="text-xs text-(--text-muted) mt-0.5">Managed WOL-bridge, LAN scanner &amp; host agent for Pulse&apos;s Devices tab.</p>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								{headlessUpdate?.version && (
									<span className="font-mono text-xs text-(--text-muted)">
										v{headlessUpdate.version}
										{headlessUpdate.localCommit ? ` (${headlessUpdate.localCommit})` : ''}
										{headlessUpdate.remoteCommit && headlessUpdate.localCommit && headlessUpdate.remoteCommit !== headlessUpdate.localCommit
											? ` → ${headlessUpdate.remoteCommit}`
											: ''}
									</span>
								)}
								{headlessUpdate && (
									<Badge variant={applyingHeadlessUpdate || headlessUpdate.updating ? 'orange' : headlessUpdate.updateAvailable ? 'accent' : 'green'}>
										{applyingHeadlessUpdate || headlessUpdate.updating
											? 'Updating...'
											: headlessUpdate.updateAvailable
												? 'Update available'
												: 'Up to date'}
									</Badge>
								)}
								{headless && (
									<Badge variant={headless.state === 'running' ? 'green' : headless.state === 'installing' || headless.state === 'starting' ? 'orange' : 'muted'}>
										{headless.state} ({headless.mode})
									</Badge>
								)}
							</div>
						</div>

						{headless && (
							<div className="space-y-3 text-xs">
								<div className="flex flex-wrap items-center gap-2">
									<Button
										size="sm"
										variant="secondary"
										className={`${SECONDARY_BTN_CLASS} rounded-full`}
										disabled={checkingHeadlessUpdate || applyingHeadlessUpdate}
										onClick={() => void loadHeadlessUpdateStatus()}
									>
										<RefreshCw className={`h-3.5 w-3.5 ${checkingHeadlessUpdate ? 'animate-spin' : ''}`} /> Check
									</Button>
									{headlessUpdate?.canSelfUpdate && (
										<Button
											size="sm"
											variant={headlessUpdate.updateAvailable ? 'primary' : 'secondary'}
											className={`${headlessUpdate.updateAvailable ? '' : SECONDARY_BTN_CLASS} rounded-full`}
											loading={applyingHeadlessUpdate || headlessUpdate.updating}
											onClick={() => void triggerHeadlessUpdate()}
										>
											<Download className="h-3.5 w-3.5" />
											{applyingHeadlessUpdate || headlessUpdate.updating
												? 'Updating...'
												: headlessUpdate.updateAvailable
													? 'Update Now'
													: 'Pull & Rebuild'}
										</Button>
									)}
									<Button
										size="sm"
										variant="secondary"
										className={`${SECONDARY_BTN_CLASS} rounded-full`}
										disabled={applyingHeadlessUpdate}
										onClick={async () => {
											await apiFetch('/api/v1/pulse/headless/restart', { method: 'POST' });
											notify('ok', 'Restarting Pulse Headless companion...');
											setTimeout(() => void load(), 1200);
										}}
									>
										<RefreshCw className="h-3.5 w-3.5" /> Restart
									</Button>
									<a
										href={headlessExternalUrl}
										target="_blank"
										rel="noreferrer"
										className="inline-flex h-8 cursor-pointer items-center justify-center gap-2 rounded-full border border-(--border)/15 bg-(--background)/70 px-3 text-xs font-semibold text-(--text) backdrop-blur-md transition-all duration-150 hover:bg-(--background) active:scale-[0.98]"
									>
										<ExternalLink className="h-3.5 w-3.5" /> Open :{headless.port}
									</a>
									{headless.state !== 'running' && (
										<Button
											size="sm"
											className="rounded-full"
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
								{headlessUpdate?.lastMessage && (applyingHeadlessUpdate || headlessUpdate.updating) && (
									<div className="font-mono text-[11px] text-(--text-muted)">{headlessUpdate.lastMessage}</div>
								)}
								{headlessUpdate?.lastError && <div className="font-mono text-[11px] text-[var(--accent-red)]">{headlessUpdate.lastError}</div>}
								{headless.lastError && <div className="text-[var(--accent-red)] font-mono">{headless.lastError}</div>}
							</div>
						)}
					</div>
				</div>
			) : (
				<div className="space-y-5">
					<div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
						{/* Identity & Location */}
						<form
							onSubmit={(e) => {
								e.preventDefault();
								void saveGeneralSettings();
							}}
							className={`${SETTINGS_CARD_CLASS} space-y-4`}
						>
							<div className="flex items-center justify-between gap-2">
								<div>
									<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
										<Globe className="h-4 w-4 text-(--accent)" /> Identity &amp; Location
									</h3>
									<p className="text-xs text-(--text-muted) mt-0.5">Server display name and panel domain routing.</p>
								</div>
							</div>
							<div className="space-y-3.5">
								<div className="space-y-1.5">
									<label htmlFor="settings-server-name" className="text-xs font-semibold text-(--text-muted)">
										Server Name
									</label>
									<Input
										id="settings-server-name"
										required
										value={settingsName}
										onChange={(e) => setSettingsName(e.target.value)}
										placeholder="Server Name (e.g. three-dummi)"
									/>
								</div>
								<div className="space-y-1.5">
									<div className="flex items-center justify-between gap-2">
										<label htmlFor="settings-panel-domain" className="text-xs font-semibold text-(--text-muted)">
											Domain
										</label>
										<button
											type="button"
											onClick={() => setSubTab('domains')}
											className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-(--accent) transition hover:underline"
										>
											Domains <ArrowRight className="h-3 w-3" />
										</button>
									</div>
									{cfStatus?.exposePanelHost ? (
										<Input
											id="settings-panel-domain"
											disabled
											value={cfStatus.exposePanelHost}
											placeholder="Managed via Cloudflare Tunnel"
											className="font-mono opacity-65 cursor-not-allowed"
										/>
									) : (
										<div className="space-y-2.5">
											<Input
												id="settings-panel-domain"
												disabled={!customProxyOverride}
												value={customProxyOverride ? cloudflareDomain : ''}
												onChange={(e) => setCloudflareDomain(e.target.value)}
												placeholder={customProxyOverride ? 'e.g. panel.yourdomain.com' : 'Managed via Cloudflare Tunnel'}
												className={`font-mono ${!customProxyOverride ? 'opacity-65 cursor-not-allowed' : ''}`}
											/>
											<Toggle
												checked={customProxyOverride}
												onCheckedChange={setCustomProxyOverride}
												label="Use custom / external reverse-proxy domain"
												description="Only needed if you route Panel without Cloudflare Tunnel."
											/>
										</div>
									)}
								</div>
							</div>
							<div className="pt-1">
								<Button type="submit" size="sm" className="rounded-full" loading={savingGeneral}>
									<Save className="h-3.5 w-3.5" /> Save
								</Button>
							</div>
						</form>

						{/* Git Authentication (Default PAT) */}
						<form
							onSubmit={(e) => {
								e.preventDefault();
								void saveGitPatSettings();
							}}
							className={`${SETTINGS_CARD_CLASS} space-y-4`}
						>
							<div className="flex items-start justify-between gap-2">
								<div>
									<h3 className="text-sm font-bold text-(--text) flex items-center gap-2">
										<GitBranch className="h-4 w-4 text-(--accent)" /> Git Authentication (Default PAT)
									</h3>
									<p className="text-xs text-(--text-muted) mt-0.5">
										Encrypted Personal Access Token used automatically for private repos unless a service overrides it.
									</p>
								</div>
								<Badge variant={hasDefaultGitToken ? 'green' : 'muted'}>{hasDefaultGitToken ? 'Configured' : 'Not set'}</Badge>
							</div>

							<div className="space-y-3.5">
								<div className="space-y-1.5">
									<label htmlFor="settings-git-pat" className="text-xs font-semibold text-(--text-muted)">
										Personal Access Token (PAT)
									</label>
									<div className="relative">
										<Input
											id="settings-git-pat"
											type={showDefaultGitToken ? 'text' : 'password'}
											autoComplete="off"
											autoCorrect="off"
											autoCapitalize="none"
											spellCheck={false}
											value={defaultGitTokenInput}
											onChange={(e) => {
												setDefaultGitTokenInput(e.target.value);
												if (gitPatTestResult) setGitPatTestResult(null);
											}}
											placeholder={hasDefaultGitToken ? '•••••••••••• (saved — enter new token to replace)' : 'ghp_... or github_pat_...'}
											className="font-mono pr-10"
										/>
										<button
											type="button"
											aria-pressed={showDefaultGitToken}
											aria-label={showDefaultGitToken ? 'Hide token' : 'Show token'}
											onClick={() => setShowDefaultGitToken((v) => !v)}
											className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer rounded-lg p-1 text-(--text-muted) transition hover:text-(--text)"
										>
											{showDefaultGitToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
										</button>
									</div>
								</div>

								<div className="space-y-1.5">
									<label htmlFor="settings-git-username" className="text-xs font-semibold text-(--text-muted)">
										Git Username <span className="font-normal opacity-70">(optional — default: x-access-token)</span>
									</label>
									<Input
										id="settings-git-username"
										autoCorrect="off"
										autoCapitalize="none"
										spellCheck={false}
										value={defaultGitUsername}
										onChange={(e) => setDefaultGitUsername(e.target.value)}
										placeholder="x-access-token (GitHub) or oauth2 (GitLab)"
										className="font-mono"
									/>
								</div>

								{gitPatTestResult && (
									<div
										role="status"
										className={`flex items-center gap-2 rounded-2xl border px-3.5 py-2 text-xs font-mono ${
											gitPatTestResult.ok
												? 'border-[var(--accent-green)]/30 bg-[var(--accent-green)]/10 text-[var(--accent-green)]'
												: 'border-[var(--accent-red)]/30 bg-[var(--accent-red)]/10 text-[var(--accent-red)]'
										}`}
									>
										<CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
										<span className="truncate">{gitPatTestResult.text}</span>
									</div>
								)}
							</div>

							<div className="flex flex-wrap items-center justify-between gap-2 pt-1">
								<div className="flex flex-wrap items-center gap-2">
									<Button type="submit" size="sm" className="rounded-full" loading={savingGitPat} disabled={!isGitPatDirty}>
										<Save className="h-3.5 w-3.5" /> Save PAT
									</Button>
									<Button
										type="button"
										size="sm"
										variant="secondary"
										className={`${SECONDARY_BTN_CLASS} rounded-full`}
										loading={testingGitPat}
										disabled={!hasDefaultGitToken && !defaultGitTokenInput.trim()}
										onClick={() => void handleTestGitPat()}
									>
										Test GitHub PAT
									</Button>
								</div>
								{hasDefaultGitToken && (
									<Button type="button" size="sm" variant="danger" className="rounded-full" disabled={savingGitPat} onClick={() => void handleRemoveGitPat()}>
										<Trash2 className="h-3.5 w-3.5" /> Remove
									</Button>
								)}
							</div>
						</form>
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
							className={`${SETTINGS_CARD_CLASS} space-y-4`}
						>
							<div className="flex items-center gap-2">
								<Shield className="h-4 w-4 text-(--accent)" />
								<h3 className="text-sm font-bold text-(--text)">Local Password</h3>
							</div>
							<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
								<div className="space-y-1.5">
									<label htmlFor="settings-cur-pass" className="text-xs font-semibold text-(--text-muted)">
										Current Password
									</label>
									<Input id="settings-cur-pass" required type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="Current password" />
								</div>
								<div className="space-y-1.5">
									<label htmlFor="settings-new-pass" className="text-xs font-semibold text-(--text-muted)">
										New Password
									</label>
									<Input
										id="settings-new-pass"
										required
										minLength={8}
										type="password"
										value={newPassword}
										onChange={(e) => setNewPassword(e.target.value)}
										placeholder="New password (min 8 chars)"
									/>
								</div>
							</div>
							<Button type="submit" size="sm" variant="secondary" className={`${SECONDARY_BTN_CLASS} rounded-full`}>
								Update Password
							</Button>
						</form>
					)}
				</div>
			)}
		</div>
	);
}
