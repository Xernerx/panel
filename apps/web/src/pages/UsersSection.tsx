/** @format */

import React, { useEffect, useRef, useState } from 'react';
import { Cloud, FolderKanban, Plus, Shield, ShieldCheck, Trash2, UserCheck, Users } from 'lucide-react';
import { getDefaultPermissionsForRole, type PanelPermissionKey, type PanelPermissions, type PanelRole, type PanelUser, type PulseAccessEntry } from '@xernerx/panel-shared';
import { useRefresh, useUniversalRefresh } from '@xernerx/react-providers';
import { Badge, Button, Input, RadioGroup, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader, Toggle } from '@xernerx/react-ui';
import { EmptyState, ErrorState, LoadingState, Modal } from '@xernerx/react-components';
import { useDialog } from '../components/suite/DialogProvider';
import { apiFetch } from '../lib/api';
import { postMessageToPulseParent } from '../lib/embed';

const PERMISSION_LABELS: Array<{ key: PanelPermissionKey; label: string; desc: string }> = [
	{ key: 'manageContainers', label: 'Start / Stop Services', desc: 'Start, stop, and restart service containers' },
	{ key: 'viewLogs', label: 'View Live Logs', desc: 'Inspect and stream build and container logs' },
	{ key: 'manageProjects', label: 'Manage Projects & Services', desc: 'Create, edit, deploy, and delete allowed projects' },
	{ key: 'manageEnv', label: 'Environment Variables', desc: 'View, reveal, import, and edit encrypted env vars' },
	{ key: 'manageFiles', label: 'File Browser (Write)', desc: 'Create, edit, upload, rename, and delete service files' },
	{ key: 'manageSettings', label: 'Server & Pulse Settings', desc: 'Change server name, Cloudflare domain, and Pulse links' },
	{ key: 'manageUsers', label: 'Manage Users & Access', desc: 'Modify server admins and local users' },
];

const ROLE_OPTIONS = [
	{ value: 'admin', label: 'Admin' },
	{ value: 'operator', label: 'Operator' },
	{ value: 'viewer', label: 'Viewer' },
] as const;

export function UsersSection({ currentUser, notify }: { currentUser: PanelUser; notify: (type: 'ok' | 'err', text: string) => void }) {
	const dialog = useDialog();
	const { trackRefresh } = useRefresh();
	const [users, setUsers] = useState<PanelUser[]>([]);
	const [userProjects, setUserProjects] = useState<Record<string, Array<{ id: string; name: string }>>>({});
	const [pulseAccess, setPulseAccess] = useState<PulseAccessEntry[]>([]);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const hasLoadedOnceRef = useRef(false);

	// Grant Pulse Admin inline input
	const [newPulseAdmin, setNewPulseAdmin] = useState('');
	const [updatingPulse, setUpdatingPulse] = useState<string | null>(null);

	// Local user creation/editing (only for local-mode servers)
	const [showAddLocal, setShowAddLocal] = useState(false);
	const [editingUser, setEditingUser] = useState<PanelUser | null>(null);
	const [username, setUsername] = useState('');
	const [displayName, setDisplayName] = useState('');
	const [password, setPassword] = useState('');
	const [role, setRole] = useState<'admin' | 'operator' | 'viewer'>('operator');
	const [perms, setPerms] = useState<PanelPermissions>(getDefaultPermissionsForRole('operator'));
	const [busy, setBusy] = useState(false);

	const notifyParentShares = (sharedPulseUsernames?: string[]) => {
		if (!sharedPulseUsernames) return;
		postMessageToPulseParent({ type: 'xernerx-panel:shares', sharedWithUsernames: sharedPulseUsernames });
	};

	const load = async () => {
		if (hasLoadedOnceRef.current) {
			setRefreshing(true);
		} else {
			setLoading(true);
		}
		setLoadError(null);
		try {
			const res = await apiFetch<{
				users: PanelUser[];
				userProjects?: Record<string, Array<{ id: string; name: string }>>;
				pulseAccess?: PulseAccessEntry[];
				sharedPulseUsernames?: string[];
			}>('/api/v1/users');
			setUsers(res.users);
			setUserProjects(res.userProjects ?? {});
			setPulseAccess(res.pulseAccess ?? []);
			hasLoadedOnceRef.current = true;
			notifyParentShares(res.sharedPulseUsernames);
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to load access list';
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
		void load();
	}, []);

	useUniversalRefresh(() => trackRefresh(() => loadRef.current(), 'panel:users'));

	const handleTogglePulseAdmin = async (targetUsername: string, nextIsAdmin: boolean) => {
		setUpdatingPulse(targetUsername);
		try {
			const res = await apiFetch<{ pulseAccess: PulseAccessEntry[]; sharedPulseUsernames: string[] }>('/api/v1/users/pulse-access', {
				method: 'PUT',
				body: JSON.stringify({ username: targetUsername, isAdmin: nextIsAdmin }),
			});
			setPulseAccess(res.pulseAccess);
			notifyParentShares(res.sharedPulseUsernames);
			notify('ok', nextIsAdmin ? `@${targetUsername} is now Server Admin (entire server)` : `Removed Server Admin from @${targetUsername}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to update admin status');
		} finally {
			setUpdatingPulse(null);
		}
	};

	const handleAddPulseAdmin = async (e: React.FormEvent) => {
		e.preventDefault();
		const clean = newPulseAdmin.trim().replace(/^@/, '').toLowerCase();
		if (!clean) return;
		await handleTogglePulseAdmin(clean, true);
		setNewPulseAdmin('');
	};

	const handleRemovePulseAccess = async (targetUsername: string) => {
		const ok = await dialog.confirm({
			title: 'Revoke Access',
			message: `Revoke all access for @${targetUsername} on this server?`,
			confirmLabel: 'Revoke',
		});
		if (!ok) return;
		setUpdatingPulse(targetUsername);
		try {
			const res = await apiFetch<{ pulseAccess: PulseAccessEntry[]; sharedPulseUsernames: string[] }>(`/api/v1/users/pulse-access/${encodeURIComponent(targetUsername)}`, {
				method: 'DELETE',
			});
			setPulseAccess(res.pulseAccess);
			notifyParentShares(res.sharedPulseUsernames);
			notify('ok', `Revoked access for @${targetUsername}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to revoke access');
		} finally {
			setUpdatingPulse(null);
		}
	};

	const handleToggleLocalAdmin = async (u: PanelUser, nextIsAdmin: boolean) => {
		try {
			const nextRole: 'admin' | 'operator' = nextIsAdmin ? 'admin' : 'operator';
			await apiFetch(`/api/v1/users/${u.id}`, {
				method: 'PATCH',
				body: JSON.stringify({ role: nextRole, permissions: getDefaultPermissionsForRole(nextRole) }),
			});
			await load();
			notify('ok', nextIsAdmin ? `${u.username} is now Server Admin` : `Removed Server Admin from ${u.username}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Update failed');
		}
	};

	const handleRolePreset = (nextRole: 'admin' | 'operator' | 'viewer') => {
		setRole(nextRole);
		setPerms(getDefaultPermissionsForRole(nextRole));
	};

	const handleCreateLocal = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		try {
			await apiFetch('/api/v1/users', {
				method: 'POST',
				body: JSON.stringify({
					username: username.trim(),
					displayName: displayName.trim() || username.trim(),
					authType: 'local',
					password,
					role,
					permissions: perms,
				}),
			});
			setShowAddLocal(false);
			setUsername('');
			setDisplayName('');
			setPassword('');
			await load();
			notify('ok', `Local user "${username.trim()}" created`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to create user');
		} finally {
			setBusy(false);
		}
	};

	const handleSaveEdit = async () => {
		if (!editingUser) return;
		setBusy(true);
		try {
			await apiFetch(`/api/v1/users/${editingUser.id}`, {
				method: 'PATCH',
				body: JSON.stringify({
					displayName: editingUser.displayName,
					role: editingUser.role === 'owner' ? undefined : editingUser.role,
					permissions: editingUser.permissions,
				}),
			});
			setEditingUser(null);
			await load();
			notify('ok', `Updated permissions for ${editingUser.username}`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Update failed');
		} finally {
			setBusy(false);
		}
	};

	const handleDeleteLocal = async (u: PanelUser) => {
		const ok = await dialog.confirm({
			title: 'Delete Local User',
			message: `Delete local user "${u.username}"?`,
			confirmLabel: 'Delete',
		});
		if (!ok) return;
		try {
			await apiFetch(`/api/v1/users/${u.id}`, { method: 'DELETE' });
			await load();
			notify('ok', `Removed user "${u.username}"`);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Delete failed');
		}
	};

	const roleBadgeVariant = (r: PanelRole) => (r === 'owner' ? 'accent' : r === 'admin' ? 'green' : r === 'operator' ? 'orange' : 'muted');

	const totalCount = users.length + pulseAccess.length;

	return (
		<div className="space-y-5">
			{/* Top bar: grant Pulse admin + optional local user creation */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<form onSubmit={handleAddPulseAdmin} className="flex flex-1 min-w-[260px] max-w-lg items-center gap-2">
					<Input
						size="sm"
						value={newPulseAdmin}
						onChange={(e) => setNewPulseAdmin(e.target.value)}
						placeholder="Grant Pulse username full server admin..."
						className="flex-1"
					/>
					<Button type="submit" size="sm" disabled={!newPulseAdmin.trim()} className="shrink-0 whitespace-nowrap">
						<Plus className="h-3.5 w-3.5" /> Add Admin
					</Button>
				</form>
				{currentUser.authType === 'local' && (
					<Button size="sm" variant="secondary" onClick={() => setShowAddLocal(true)} className="shrink-0 whitespace-nowrap">
						<Plus className="h-3.5 w-3.5" /> Add Local User
					</Button>
				)}
			</div>

			<LoadingState
				loading={loading}
				refreshing={refreshing}
				error={
					loadError ? (
						<ErrorState layout="compact" title="Failed to load users" description={loadError} blame="server" onRetry={() => void load()} />
					) : null
				}
				isEmpty={totalCount === 0}
				empty={
					<EmptyState
						icon={<Users className="h-6 w-6" />}
						title="No users configured yet"
						description="Grant a Pulse user admin access above or add a local user."
					/>
				}
			>
				<Table size="sm" stickyHeader hoverable ariaLabel="Server users and access">
					<TableHead>
						<TableRow>
							<TableHeader>User</TableHeader>
							<TableHeader>Source</TableHeader>
							<TableHeader>Role</TableHeader>
							<TableHeader>Access</TableHeader>
							<TableHeader align="right">Actions</TableHeader>
						</TableRow>
					</TableHead>
					<TableBody>
						{/* Enrolled Owner & Local Users */}
						{(loading && users.length === 0
							? ([
									{ id: '__u1', username: 'owner', displayName: 'Administrator', role: 'owner', authType: 'local' },
									{ id: '__u2', username: 'teammate', displayName: 'Teammate', role: 'member', authType: 'pulse' },
								] as PanelUser[])
							: users
						).map((u) => {
							const isFullServer = u.role === 'owner' || u.role === 'admin';
							const visibleProjects = userProjects[u.id] ?? [];
							return (
								<TableRow key={u.id}>
									<TableRowHeader className="whitespace-nowrap">
										<div className="flex items-center gap-2">
											<span className="text-sm font-bold text-(--text)">{u.displayName || u.username}</span>
											<span className="font-mono text-xs text-(--text-muted)">@{u.username}</span>
											{u.id === currentUser.id && <Badge variant="green">You</Badge>}
										</div>
									</TableRowHeader>
									<TableCell className="whitespace-nowrap">
										<Badge variant="muted" icon={u.authType === 'pulse' ? <Cloud className="h-3 w-3" /> : <Shield className="h-3 w-3" />}>
											{u.authType === 'pulse' ? 'Pulse' : 'Local'}
										</Badge>
									</TableCell>
									<TableCell className="whitespace-nowrap">
										<Badge variant={roleBadgeVariant(u.role)}>{u.role}</Badge>
									</TableCell>
									<TableCell>
										{isFullServer ? (
											<span className="inline-flex items-center gap-1.5 whitespace-nowrap text-(--accent)">
												<ShieldCheck className="h-3.5 w-3.5 shrink-0" /> Entire server (all projects &amp; settings)
											</span>
										) : visibleProjects.length > 0 ? (
											<div className="flex flex-wrap items-center gap-1.5">
												<FolderKanban className="h-3.5 w-3.5 shrink-0 text-(--text-muted)" />
												{visibleProjects.map((p) => (
													<Badge key={p.id} variant="outline" size="sm" className="font-mono">
														{p.name}
													</Badge>
												))}
											</div>
										) : (
											<span className="text-(--text-muted)">No projects assigned</span>
										)}
									</TableCell>
									<TableCell align="right" className="whitespace-nowrap">
										{u.role !== 'owner' && u.authType === 'local' ? (
											<div className="inline-flex items-center justify-end gap-1.5">
												<Button
													size="xs"
													variant={u.role === 'admin' ? 'secondary' : 'outline'}
													accent={u.role === 'admin' ? 'success' : undefined}
													shape="pill"
													onClick={() => void handleToggleLocalAdmin(u, u.role !== 'admin')}
												>
													{u.role === 'admin' ? 'Admin: On' : 'Make Admin'}
												</Button>
												<Button size="icon-xs" variant="secondary" ghost title="Edit permissions" onClick={() => setEditingUser({ ...u })}>
													<UserCheck className="h-3.5 w-3.5" />
												</Button>
												{u.id !== currentUser.id && (
													<Button size="icon-xs" variant="danger" ghost title="Delete user" onClick={() => void handleDeleteLocal(u)}>
														<Trash2 className="h-3.5 w-3.5" />
													</Button>
												)}
											</div>
										) : (
											<span className="text-(--text-muted)/50">—</span>
										)}
									</TableCell>
								</TableRow>
							);
						})}

						{/* Pulse Users with Project or Admin Access */}
						{pulseAccess.map((entry) => {
							const busyItem = updatingPulse === entry.username;
							return (
								<TableRow key={`pulse:${entry.username}`}>
									<TableRowHeader className="whitespace-nowrap">
										<span className="font-mono text-sm font-bold text-(--text)">@{entry.username}</span>
									</TableRowHeader>
									<TableCell className="whitespace-nowrap">
										<Badge variant="muted" icon={<Cloud className="h-3 w-3" />}>
											Pulse
										</Badge>
									</TableCell>
									<TableCell className="whitespace-nowrap">
										<Badge variant={entry.isAdmin ? 'green' : 'muted'}>{entry.isAdmin ? 'admin' : 'project access'}</Badge>
									</TableCell>
									<TableCell>
										{entry.isAdmin ? (
											<span className="inline-flex items-center gap-1.5 whitespace-nowrap text-(--accent)">
												<ShieldCheck className="h-3.5 w-3.5 shrink-0" /> Entire server (all projects &amp; settings)
											</span>
										) : entry.projects.length > 0 ? (
											<div className="flex flex-wrap items-center gap-1.5">
												<FolderKanban className="h-3.5 w-3.5 shrink-0 text-(--text-muted)" />
												{entry.projects.map((p) => (
													<Badge key={p.id} variant="outline" size="sm" className="font-mono">
														{p.name}
													</Badge>
												))}
											</div>
										) : (
											<span className="text-(--text-muted)">No projects assigned</span>
										)}
									</TableCell>
									<TableCell align="right" className="whitespace-nowrap">
										<div className="inline-flex items-center justify-end gap-1.5">
											<Button
												size="xs"
												variant={entry.isAdmin ? 'secondary' : 'outline'}
												accent={entry.isAdmin ? 'success' : undefined}
												shape="pill"
												disabled={busyItem}
												onClick={() => void handleTogglePulseAdmin(entry.username, !entry.isAdmin)}
											>
												{entry.isAdmin ? 'Admin: On' : 'Make Admin'}
											</Button>
											<Button
												size="icon-xs"
												variant="danger"
												ghost
												disabled={busyItem}
												title="Revoke access"
												onClick={() => void handleRemovePulseAccess(entry.username)}
											>
												<Trash2 className="h-3.5 w-3.5" />
											</Button>
										</div>
									</TableCell>
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</LoadingState>

			{/* Add Local User Modal */}
			<Modal open={showAddLocal} onClose={() => setShowAddLocal(false)} title="Add Local User" subtitle="Grant direct local access to this Panel node." size="xl">
				<form onSubmit={handleCreateLocal} className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
					<div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
						<Input required autoFocus value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" />
						<Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Display name" />
					</div>

					<Input variant="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password (min 8 chars)" />

					<RadioGroup
						variant="segmented"
						size="sm"
						fullWidth
						label="Role Preset"
						value={role}
						onChange={(v) => handleRolePreset(v as 'admin' | 'operator' | 'viewer')}
						options={ROLE_OPTIONS}
					/>

					<div className="space-y-2">
						<div className="text-xs font-semibold text-(--text-muted) flex items-center gap-1.5">
							<Users className="h-3.5 w-3.5" /> Permissions
						</div>
						{PERMISSION_LABELS.map((p) => (
							<Toggle key={p.key} checked={perms[p.key]} onCheckedChange={(next) => setPerms((prev) => ({ ...prev, [p.key]: next }))} label={p.label} description={p.desc} />
						))}
					</div>

					<div className="flex justify-end gap-2 pt-2">
						<Button type="button" ghost onClick={() => setShowAddLocal(false)}>
							Cancel
						</Button>
						<Button type="submit" loading={busy}>
							Create Local User
						</Button>
					</div>
				</form>
			</Modal>

			{/* Edit Local User Permissions Modal */}
			<Modal open={Boolean(editingUser)} onClose={() => setEditingUser(null)} title={editingUser ? `Edit Permissions — ${editingUser.username}` : ''} size="xl">
				{editingUser && (
					<div className="space-y-3 max-h-[75vh] overflow-y-auto pr-1">
						<RadioGroup
							variant="segmented"
							size="sm"
							fullWidth
							label="Role Preset"
							value={editingUser.role === 'owner' ? 'admin' : editingUser.role}
							onChange={(v) => {
								const nextRole = v as 'admin' | 'operator' | 'viewer';
								setEditingUser({ ...editingUser, role: nextRole, permissions: getDefaultPermissionsForRole(nextRole) });
							}}
							options={ROLE_OPTIONS}
						/>
						<div className="space-y-2">
							{PERMISSION_LABELS.map((p) => (
								<Toggle
									key={p.key}
									checked={editingUser.permissions[p.key]}
									onCheckedChange={(next) =>
										setEditingUser({
											...editingUser,
											permissions: { ...editingUser.permissions, [p.key]: next },
										})
									}
									label={p.label}
									description={p.desc}
								/>
							))}
						</div>
						<div className="flex justify-end gap-2 pt-2">
							<Button type="button" ghost onClick={() => setEditingUser(null)}>
								Cancel
							</Button>
							<Button loading={busy} onClick={() => void handleSaveEdit()}>
								Save Changes
							</Button>
						</div>
					</div>
				)}
			</Modal>
		</div>
	);
}
