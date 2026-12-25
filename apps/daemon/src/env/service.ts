import crypto from 'node:crypto';
import { parseDotEnv, serializeDotEnv, type EnvScope, type EnvVariableView, type UpsertEnvItem } from '@xernerx/panel-shared';
import type { EncryptedBlob, PanelVault } from '../store/vault.js';

interface StoredEnvVar {
	id: string;
	key: string;
	encryptedValue: EncryptedBlob;
	secret: boolean;
	scope: EnvScope;
	comment?: string;
	updatedAt: string;
}

type StoredEnvStore = Record<string, StoredEnvVar[]>;

const STORE_FILE = 'env-vars.json';

function maskSecret(plain: string): string {
	if (!plain) return '';
	if (plain.length <= 4) return '••••';
	return `${plain.slice(0, 2)}${'•'.repeat(Math.min(12, plain.length - 4))}${plain.slice(-2)}`;
}

export class EnvVaultService {
	private readonly vault: PanelVault;

	constructor(vault: PanelVault) {
		this.vault = vault;
	}

	private readAll(): StoredEnvStore {
		return this.vault.readJson<StoredEnvStore>(STORE_FILE, {});
	}

	private writeAll(store: StoredEnvStore): void {
		this.vault.writeJson(STORE_FILE, store);
	}

	public countForProject(projectId: string): number {
		const store = this.readAll();
		return (store[projectId] || []).length;
	}

	public list(projectId: string, reveal = false): EnvVariableView[] {
		const store = this.readAll();
		const rows = store[projectId] || [];
		return rows
			.map((row) => {
				const plain = this.vault.decrypt(row.encryptedValue);
				const shouldMask = row.secret && !reveal;
				return {
					id: row.id,
					key: row.key,
					value: shouldMask ? maskSecret(plain) : plain,
					masked: shouldMask,
					secret: row.secret,
					scope: row.scope,
					comment: row.comment,
					updatedAt: row.updatedAt,
				};
			})
			.sort((a, b) => a.key.localeCompare(b.key));
	}

	public revealOne(projectId: string, envId: string): EnvVariableView | null {
		const store = this.readAll();
		const row = (store[projectId] || []).find((r) => r.id === envId);
		if (!row) return null;
		const plain = this.vault.decrypt(row.encryptedValue);
		return {
			id: row.id,
			key: row.key,
			value: plain,
			masked: false,
			secret: row.secret,
			scope: row.scope,
			comment: row.comment,
			updatedAt: row.updatedAt,
		};
	}

	public upsertMany(projectId: string, items: UpsertEnvItem[]): EnvVariableView[] {
		const store = this.readAll();
		const rows = [...(store[projectId] || [])];
		const now = new Date().toISOString();

		for (const item of items) {
			const idx = rows.findIndex((r) => r.key === item.key);
			const encryptedValue = this.vault.encrypt(item.value);
			if (idx >= 0) {
				rows[idx] = {
					...rows[idx]!,
					encryptedValue,
					secret: item.secret,
					scope: item.scope,
					comment: item.comment,
					updatedAt: now,
				};
			} else {
				rows.push({
					id: crypto.randomUUID(),
					key: item.key,
					encryptedValue,
					secret: item.secret,
					scope: item.scope,
					comment: item.comment,
					updatedAt: now,
				});
			}
		}

		store[projectId] = rows;
		this.writeAll(store);
		return this.list(projectId, false);
	}

	public importDotEnv(
		projectId: string,
		content: string,
		options?: { defaultSecret?: boolean; defaultScope?: EnvScope; overwrite?: boolean }
	): { imported: number; skipped: number; variables: EnvVariableView[] } {
		const parsed = parseDotEnv(content);
		const store = this.readAll();
		const existing = new Set((store[projectId] || []).map((r) => r.key));
		const overwrite = options?.overwrite ?? true;
		const toUpsert: UpsertEnvItem[] = [];
		let skipped = 0;

		for (const entry of parsed) {
			if (!overwrite && existing.has(entry.key)) {
				skipped += 1;
				continue;
			}
			toUpsert.push({
				key: entry.key,
				value: entry.value,
				secret: options?.defaultSecret ?? true,
				scope: options?.defaultScope ?? 'both',
				comment: entry.comment,
			});
		}

		const variables = toUpsert.length > 0 ? this.upsertMany(projectId, toUpsert) : this.list(projectId, false);
		return { imported: toUpsert.length, skipped, variables };
	}

	public exportDotEnv(projectId: string, scopeFilter?: 'runtime' | 'build' | 'all'): string {
		const plain = this.getPlainMap(projectId, scopeFilter ?? 'all');
		const rows = this.readAll()[projectId] || [];
		const comments = new Map(rows.map((r) => [r.key, r.comment]));
		return serializeDotEnv(
			Object.entries(plain)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([key, value]) => ({ key, value, comment: comments.get(key) }))
		);
	}

	public getPlainMap(projectId: string, scopeFilter: 'runtime' | 'build' | 'all' = 'all'): Record<string, string> {
		const store = this.readAll();
		const rows = store[projectId] || [];
		const out: Record<string, string> = {};
		for (const row of rows) {
			if (scopeFilter === 'runtime' && row.scope === 'build') continue;
			if (scopeFilter === 'build' && row.scope === 'runtime') continue;
			out[row.key] = this.vault.decrypt(row.encryptedValue);
		}
		return out;
	}

	public deleteOne(projectId: string, envId: string): boolean {
		const store = this.readAll();
		const rows = store[projectId] || [];
		const next = rows.filter((r) => r.id !== envId);
		if (next.length === rows.length) return false;
		store[projectId] = next;
		this.writeAll(store);
		return true;
	}

	public deleteProject(projectId: string): void {
		const store = this.readAll();
		if (projectId in store) {
			delete store[projectId];
			this.writeAll(store);
		}
	}
}
