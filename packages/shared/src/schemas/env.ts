import { z } from 'zod';

export const EnvScopeSchema = z.enum(['runtime', 'build', 'both']);
export type EnvScope = z.infer<typeof EnvScopeSchema>;

export const EnvKeySchema = z
	.string()
	.trim()
	.min(1, 'Key is required')
	.max(128)
	.regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Env key must start with a letter or _ and contain only letters, digits, or _');

export const EnvVariableViewSchema = z.object({
	id: z.string(),
	key: EnvKeySchema,
	value: z.string(),
	masked: z.boolean(),
	secret: z.boolean(),
	scope: EnvScopeSchema,
	comment: z.string().max(255).optional(),
	updatedAt: z.string(),
});
export type EnvVariableView = z.infer<typeof EnvVariableViewSchema>;

export const UpsertEnvItemSchema = z.object({
	key: EnvKeySchema,
	value: z.string().max(32_768),
	secret: z.boolean().default(true),
	scope: EnvScopeSchema.default('both'),
	comment: z.string().trim().max(255).optional(),
});
export type UpsertEnvItem = z.infer<typeof UpsertEnvItemSchema>;

export const BulkUpsertEnvInputSchema = z.object({
	items: z.array(UpsertEnvItemSchema).min(1).max(500),
});
export type BulkUpsertEnvInput = z.infer<typeof BulkUpsertEnvInputSchema>;

export const ImportDotEnvInputSchema = z.object({
	content: z.string().max(256_000),
	defaultSecret: z.boolean().default(true),
	defaultScope: EnvScopeSchema.default('both'),
	overwrite: z.boolean().default(true),
});
export type ImportDotEnvInput = z.infer<typeof ImportDotEnvInputSchema>;

export interface ParsedDotEnvEntry {
	key: string;
	value: string;
	comment?: string;
}

/**
 * Parses a Vercel-style pasted `.env` block into structured key/value pairs.
 * Supports `export KEY=VALUE`, single/double quotes, escaped `\n`, inline comments, and empty lines.
 */
export function parseDotEnv(raw: string): ParsedDotEnvEntry[] {
	const results = new Map<string, ParsedDotEnvEntry>();
	const lines = raw.replace(/\r\n/g, '\n').split('\n');
	let pendingComment: string | undefined;

	for (let i = 0; i < lines.length; i += 1) {
		const rawLine = lines[i] ?? '';
		const trimmed = rawLine.trim();
		if (!trimmed) {
			pendingComment = undefined;
			continue;
		}
		if (trimmed.startsWith('#')) {
			pendingComment = trimmed.replace(/^#+\s*/, '').slice(0, 255) || undefined;
			continue;
		}

		const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
		const eqIdx = withoutExport.indexOf('=');
		if (eqIdx <= 0) continue;

		const key = withoutExport.slice(0, eqIdx).trim();
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

		let valuePart = withoutExport.slice(eqIdx + 1).trim();
		let value = valuePart;

		if (valuePart.startsWith('"')) {
			let buf = valuePart.slice(1);
			while (!/(?<!\\)"$/.test(buf) && i + 1 < lines.length) {
				i += 1;
				buf += '\n' + (lines[i] ?? '');
			}
			const endQuote = buf.lastIndexOf('"');
			const inner = endQuote >= 0 ? buf.slice(0, endQuote) : buf;
			value = inner.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
		} else if (valuePart.startsWith("'")) {
			let buf = valuePart.slice(1);
			while (!buf.endsWith("'") && i + 1 < lines.length) {
				i += 1;
				buf += '\n' + (lines[i] ?? '');
			}
			const endQuote = buf.lastIndexOf("'");
			value = endQuote >= 0 ? buf.slice(0, endQuote) : buf;
		} else {
			const commentIdx = valuePart.search(/\s+#/);
			if (commentIdx >= 0) {
				value = valuePart.slice(0, commentIdx).trim();
			}
		}

		results.set(key, {
			key,
			value,
			...(pendingComment ? { comment: pendingComment } : {}),
		});
		pendingComment = undefined;
	}

	return Array.from(results.values());
}

/**
 * Serializes key/value pairs into a safe `.env` file format suitable for `docker compose --env-file`.
 */
export function serializeDotEnv(entries: Array<{ key: string; value: string; comment?: string }>): string {
	const lines: string[] = [];
	for (const entry of entries) {
		if (entry.comment) {
			lines.push(`# ${entry.comment.replace(/[\r\n]+/g, ' ')}`);
		}
		const needsQuotes = /[\s#"'`$\\\r\n]/.test(entry.value) || entry.value === '';
		if (needsQuotes) {
			const escaped = entry.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
			lines.push(`${entry.key}="${escaped}"`);
		} else {
			lines.push(`${entry.key}=${entry.value}`);
		}
	}
	return lines.join('\n') + (lines.length ? '\n' : '');
}
