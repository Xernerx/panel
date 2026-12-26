/** @format */

import React, { useEffect, useState } from 'react';
import { Cloud, FolderKanban, Plus, Shield, ShieldCheck, Trash2, UserCheck, Users } from 'lucide-react';
import { getDefaultPermissionsForRole, type PanelPermissionKey, type PanelPermissions, type PanelRole, type PanelUser, type PulseAccessEntry } from '@xernerx/panel-shared';
import { useDialog } from '../components/suite/DialogProvider';
import { Badge, Button, Input, Modal, Toggle } from '@xernerx/react-ui';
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

export function UsersSection({ currentUser, notify }: { currentUser: PanelUser; notify: (type: 'ok' | 'err', text: string) => void }) {
	const dialog = useDialog();
	const [users, setUsers] = useState<PanelUser[]>([]);
	const [userProjects, setUserProjects] = useState<Record<string, Array<{ id: string; name: string }>>>({});
	const [pulseAccess, setPulseAccess] = useState<PulseAccessEntry[]>([]);
	const [loading, setLoading] = useState(true);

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
		setLoading(true);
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
			notifyParentShares(res.sharedPulseUsernames);
		} catch (err) {
			notify('err', err instanceof Error ? err.message : 'Failed to load access list');
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load();
	}, []);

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
						value={newPulseAdmin}
						onChange={(e) => setNewPulseAdmin(e.target.value)}
						placeholder="Grant Pulse username full server admin..."
						className="h-9 flex-1 text-xs"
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

			<div className="rounded-3xl border border-(--border)/12 bg-(--foreground)/65 shadow-sm backdrop-blur-md overflow-hidden">
				<div tabIndex={0} role="region" aria-label="Server users and access" className="overflow-x-auto focus:outline-none">
					<table className="w-full border-collapse text-left text-xs">
						<thead className="sticky top-0 z-10 border-b border-(--border)/12 bg-(--foreground)/85 backdrop-blur-md">
							<tr className="text-[11px] font-semibold uppercase tracking-wider text-(--text-muted)">
								<th scope="col" className="py-3 pl-5 pr-3">
									User
								</th>
								<th scope="col" className="px-3 py-3">
									Source
								</th>
								<th scope="col" className="px-3 py-3">
									Role
								</th>
								<th scope="col" className="px-3 py-3">
									Access
								</th>
								<th scope="col" className="py-3 pl-3 pr-5 text-right">
									Actions
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-(--border)/10">
							{loading ? (
								<tr>
									<td colSpan={5} className="py-10 text-center text-xs text-(--text-muted)">
										Loading users...
									</td>
								</tr>
							) : totalCount === 0 ? (
								<tr>
									<td colSpan={5} className="py-10 text-center text-xs text-(--text-muted)">
										No users configured yet.
									</td>
								</tr>
							) : (
								<>
									{/* Enrolled Owner & Local Users */}
									{users.map((u) => {
										const isFullServer = u.role === 'owner' || u.role === 'admin';
										const visibleProjects = userProjects[u.id] ?? [];
										return (
											<tr key={u.id} className="transition hover:bg-(--foreground)/45">
												<th scope="row" className="py-3.5 pl-5 pr-3 font-normal whitespace-nowrap">
													<div className="flex items-center gap-2">
														<span className="text-sm font-bold text-(--text)">{u.displayName || u.username}</span>
														<span className="font-mono text-xs text-(--text-muted)">@{u.username}</span>
														{u.id === currentUser.id && <Badge variant="green">You</Badge>}
													</div>
												</th>
												<td className="px-3 py-3.5 whitespace-nowrap">
													<Badge variant="muted">
														{u.authType === 'pulse' ? <Cloud className="h-3 w-3" /> : <Shield className="h-3 w-3" />}
														{u.authType === 'pulse' ? 'Pulse' : 'Local'}
													</Badge>
												</td>
												<td className="px-3 py-3.5 whitespace-nowrap">
													<Badge variant={roleBadgeVariant(u.role)}>{u.role}</Badge>
												</td>
												<td className="px-3 py-3.5">
													{isFullServer ? (
														<span className="inline-flex items-center gap-1.5 whitespace-nowrap text-(--accent)">
															<ShieldCheck className="h-3.5 w-3.5 shrink-0" /> Entire server (all projects &amp; settings)
														</span>
													) : visibleProjects.length > 0 ? (
														<div className="flex flex-wrap items-center gap-1.5">
															<FolderKanban className="h-3.5 w-3.5 shrink-0 text-(--text-muted)" />
															{visibleProjects.map((p) => (
																<span
																	key={p.id}
																	className="rounded-md border border-(--border)/15 bg-(--background)/55 px-2 py-0.5 font-mono text-[11px] text-(--text)"
																>
																	{p.name}
																</span>
															))}
														</div>
													) : (
														<span className="text-(--text-muted)">No projects assigned</span>
													)}
												</td>
												<td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
													{u.role !== 'owner' && u.authType === 'local' ? (
														<div className="inline-flex items-center justify-end gap-1.5">
															<button
																type="button"
																onClick={() => void handleToggleLocalAdmin(u, u.role !== 'admin')}
																className={`cursor-pointer rounded-full border px-3 py-1 text-[11px] font-semibold transition ${
																	u.role === 'admin'
																		? 'border-[var(--accent-green)]/40 bg-[var(--accent-green)]/12 text-[var(--accent-green)]'
																		: 'border-(--border)/15 text-(--text-muted) hover:border-(--accent)/40 hover:text-(--text)'
																}`}
															>
																{u.role === 'admin' ? 'Admin: On' : 'Make Admin'}
															</button>
															<Button size="sm" variant="ghost" title="Edit permissions" onClick={() => setEditingUser({ ...u })}>
																<UserCheck className="h-3.5 w-3.5" />
															</Button>
															{u.id !== currentUser.id && (
																<Button size="sm" variant="ghost" title="Delete user" onClick={() => void handleDeleteLocal(u)}>
																	<Trash2 className="h-3.5 w-3.5 text-[var(--accent-red)]" />
																</Button>
															)}
														</div>
													) : (
														<span className="text-(--text-muted)/50">—</span>
													)}
												</td>
											</tr>
										);
									})}

									{/* Pulse Users with Project or Admin Access (never locally fabricated accounts) */}
									{pulseAccess.map((entry) => {
										const busyItem = updatingPulse === entry.username;
										return (
											<tr key={`pulse:${entry.username}`} className="transition hover:bg-(--foreground)/45">
												<th scope="row" className="py-3.5 pl-5 pr-3 font-normal whitespace-nowrap">
													<span className="font-mono text-sm font-bold text-(--text)">@{entry.username}</span>
												</th>
												<td className="px-3 py-3.5 whitespace-nowrap">
													<Badge variant="muted">
														<Cloud className="h-3 w-3" /> Pulse
													</Badge>
												</td>
												<td className="px-3 py-3.5 whitespace-nowrap">
													<Badge variant={entry.isAdmin ? 'green' : 'muted'}>{entry.isAdmin ? 'admin' : 'project access'}</Badge>
												</td>
												<td className="px-3 py-3.5">
													{entry.isAdmin ? (
														<span className="inline-flex items-center gap-1.5 whitespace-nowrap text-(--accent)">
															<ShieldCheck className="h-3.5 w-3.5 shrink-0" /> Entire server (all projects &amp; settings)
														</span>
													) : entry.projects.length > 0 ? (
														<div className="flex flex-wrap items-center gap-1.5">
															<FolderKanban className="h-3.5 w-3.5 shrink-0 text-(--text-muted)" />
															{entry.projects.map((p) => (
																<span
																	key={p.id}
																	className="rounded-md border border-(--border)/15 bg-(--background)/55 px-2 py-0.5 font-mono text-[11px] text-(--text)"
																>
																	{p.name}
																</span>
															))}
														</div>
													) : (
														<span className="text-(--text-muted)">No projects assigned</span>
													)}
												</td>
												<td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
													<div className="inline-flex items-center justify-end gap-1.5">
														<button
															type="button"
															disabled={busyItem}
															onClick={() => void handleTogglePulseAdmin(entry.username, !entry.isAdmin)}
															className={`cursor-pointer rounded-full border px-3 py-1 text-[11px] font-semibold transition disabled:opacity-45 ${
																entry.isAdmin
																	? 'border-[var(--accent-green)]/40 bg-[var(--accent-green)]/12 text-[var(--accent-green)]'
																	: 'border-(--border)/15 text-(--text-muted) hover:border-(--accent)/40 hover:text-(--text)'
															}`}
														>
															{entry.isAdmin ? 'Admin: On' : 'Make Admin'}
														</button>
														<Button size="sm" variant="ghost" disabled={busyItem} title="Revoke access" onClick={() => void handleRemovePulseAccess(entry.username)}>
															<Trash2 className="h-3.5 w-3.5 text-[var(--accent-red)]" />
														</Button>
													</div>
												</td>
											</tr>
										);
									})}
								</>
							)}
						</tbody>
					</table>
				</div>
			</div>

			{/* Add Local User Modal */}
			<Modal open={showAddLocal} onClose={() => setShowAddLocal(false)} title="Add Local User" subtitle="Grant direct local access to this Panel node." maxWidth="max-w-xl">
				<form onSubmit={handleCreateLocal} className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
					<div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
						<Input required autoFocus value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" />
						<Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Display name" />
					</div>

					<Input required minLength={8} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password (min 8 chars)" />

					<div className="space-y-1.5">
						<label className="text-xs font-semibold text-(--text-muted)">Role Preset</label>
						<div className="grid grid-cols-3 gap-2">
							{(['admin', 'operator', 'viewer'] as const).map((r) => (
								<button
									key={r}
									type="button"
									onClick={() => handleRolePreset(r)}
									className={`cursor-pointer rounded-xl border py-2 text-xs font-semibold capitalize transition ${
										role === r ? 'border-(--accent) bg-(--accent)/15 text-(--accent)' : 'border-(--border)/15 text-(--text-muted)'
									}`}
								>
									{r}
								</button>
							))}
						</div>
					</div>

					<div className="space-y-2">
						<div className="text-xs font-semibold text-(--text-muted) flex items-center gap-1.5">
							<Users className="h-3.5 w-3.5" /> Permissions
						</div>
						{PERMISSION_LABELS.map((p) => (
							<Toggle key={p.key} checked={perms[p.key]} onCheckedChange={(next) => setPerms((prev) => ({ ...prev, [p.key]: next }))} label={p.label} description={p.desc} />
						))}
					</div>

					<div className="flex justify-end gap-2 pt-2">
						<Button variant="ghost" onClick={() => setShowAddLocal(false)}>
							Cancel
						</Button>
						<Button type="submit" loading={busy}>
							Create Local User
						</Button>
					</div>
				</form>
			</Modal>

			{/* Edit Local User Permissions Modal */}
			<Modal open={Boolean(editingUser)} onClose={() => setEditingUser(null)} title={editingUser ? `Edit Permissions — ${editingUser.username}` : ''} maxWidth="max-w-xl">
				{editingUser && (
					<div className="space-y-3 max-h-[75vh] overflow-y-auto pr-1">
						<div className="grid grid-cols-3 gap-2">
							{(['admin', 'operator', 'viewer'] as const).map((r) => (
								<button
									key={r}
									type="button"
									onClick={() => setEditingUser({ ...editingUser, role: r, permissions: getDefaultPermissionsForRole(r) })}
									className={`cursor-pointer rounded-xl border py-2 text-xs font-semibold capitalize ${
										editingUser.role === r ? 'border-(--accent) bg-(--accent)/15 text-(--accent)' : 'border-(--border)/15 text-(--text-muted)'
									}`}
								>
									{r}
								</button>
							))}
						</div>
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
							<Button variant="ghost" onClick={() => setEditingUser(null)}>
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
