import { describe, expect, it } from 'vitest';
import { CreateProjectServiceInputSchema, CreateServiceDomainInputSchema, parseDotEnv, serializeDotEnv, slugifyProjectName } from '../index.js';

describe('@xernerx/panel-shared', () => {
	it('parses Vercel-style .env blocks including exports, quotes, comments, and multiline values', () => {
		const raw = [
			'# Database connection',
			'DATABASE_URL="postgres://user:pass@localhost:5432/db"',
			"export API_KEY='secret-123'",
			'PLAIN_VAR=hello # trailing comment',
			'MULTILINE="line1\\nline2"',
			'INVALID KEY=nope',
		].join('\n');

		const parsed = parseDotEnv(raw);
		expect(parsed).toEqual([
			{ key: 'DATABASE_URL', value: 'postgres://user:pass@localhost:5432/db', comment: 'Database connection' },
			{ key: 'API_KEY', value: 'secret-123' },
			{ key: 'PLAIN_VAR', value: 'hello' },
			{ key: 'MULTILINE', value: 'line1\nline2' },
		]);
	});

	it('round-trips serializeDotEnv and parseDotEnv cleanly', () => {
		const entries = [
			{ key: 'SIMPLE', value: 'abc123' },
			{ key: 'WITH_SPACES', value: 'hello world #1', comment: 'Display title' },
			{ key: 'PRIVATE_KEY', value: '-----BEGIN-----\nLINE2\n-----END-----' },
		];
		const serialized = serializeDotEnv(entries);
		const reparsed = parseDotEnv(serialized);
		expect(reparsed).toEqual(entries);
	});

	it('slugifies project names safely', () => {
		expect(slugifyProjectName('My Awesome App!!')).toBe('my-awesome-app');
		expect(slugifyProjectName('   ')).toBe('project');
	});

	it('validates inline dockerfile/compose services and Cloudflare domain schemas', () => {
		expect(
			CreateProjectServiceInputSchema.safeParse({
				name: 'custom-df',
				kind: 'dockerfile',
				inlineDockerfile: 'FROM alpine:3.20\nCMD ["sh"]\n',
			}).success
		).toBe(true);

		expect(
			CreateProjectServiceInputSchema.safeParse({
				name: 'empty-df',
				kind: 'dockerfile',
				inlineDockerfile: '   ',
			}).success
		).toBe(false);

		expect(
			CreateProjectServiceInputSchema.safeParse({
				name: 'inline-stack',
				kind: 'compose',
				inlineCompose: 'services:\n  web:\n    image: nginx:alpine\n',
			}).success
		).toBe(true);

		expect(
			CreateServiceDomainInputSchema.safeParse({
				hostname: 'stremio.example.com',
				zoneId: 'zone-1',
				containerPort: 8080,
				protocol: 'http',
			}).success
		).toBe(true);

		expect(
			CreateServiceDomainInputSchema.safeParse({
				hostname: 'bad host name!',
				zoneId: 'zone-1',
				containerPort: 8080,
			}).success
		).toBe(false);
	});
});
