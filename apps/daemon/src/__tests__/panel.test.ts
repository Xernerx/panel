import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { CLOUDFLARED_CONTAINER_NAME, CLOUDFLARE_TUNNEL_NETWORK, type FetchLike } from '../cloudflare/service.js';
import { demuxDockerLogBuffer } from '../docker/adapter.js';
import { MockDockerAdapter } from '../docker/mock-adapter.js';
import { createTarGzArchive, parseTarArchive } from '../files/archive.js';
import { createPanelServer, type PanelServerInstance } from '../server.js';

const tempDirs: string[] = [];
const servers: PanelServerInstance[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (servers.length) {
		await servers.pop()!.stop();
	}
	while (tempDirs.length) {
		try {
			fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		} catch {
			// Windows async git subprocess may briefly hold a handle in temp dir
		}
	}
});

describe('Xernerx Panel Daemon', () => {
	it('demuxes Docker 8-byte multiplexed stream frames cleanly', () => {
		const msg1 = Buffer.from('hello stdout\n', 'utf8');
		const msg2 = Buffer.from('error stderr\n', 'utf8');
		const frame1 = Buffer.alloc(8 + msg1.length);
		frame1[0] = 1;
		frame1.writeUInt32BE(msg1.length, 4);
		msg1.copy(frame1, 8);

		const frame2 = Buffer.alloc(8 + msg2.length);
		frame2[0] = 2;
		frame2.writeUInt32BE(msg2.length, 4);
		msg2.copy(frame2, 8);

		const demuxed = demuxDockerLogBuffer(Buffer.concat([frame1, frame2]));
		expect(demuxed).toEqual([
			{ stream: 'stdout', text: 'hello stdout\n' },
			{ stream: 'stderr', text: 'error stderr\n' },
		]);
	});

	it('enforces local auth, projects -> services with shared Docker network, encrypted env vars, and sandboxed files', async () => {
		const dataDir = makeTempDir('xernerx-panel-test-');
		const mockDocker = new MockDockerAdapter();
		const panel = await createPanelServer({
			config: { dataDir, autoPulseHeadless: false, logger: false },
			dockerAdapter: mockDocker,
			dryRunDocker: true,
		});
		servers.push(panel);

		// Unauthenticated request rejected before setup
		const unauth = await panel.app.inject({ method: 'GET', url: '/api/v1/containers' });
		expect(unauth.statusCode).toBe(401);

		// Step 1: Verify bootstrap secret (fallback on non-Linux)
		const verifyRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/verify-ssh',
			payload: { username: 'root', password: panel.auth.fallbackBootstrapSecret },
		});
		expect(verifyRes.statusCode).toBe(200);
		const { bootstrapToken } = verifyRes.json() as { bootstrapToken: string };

		// Step 2: Create local Owner user
		const ownerRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/create-owner',
			headers: { authorization: `Bearer ${bootstrapToken}` },
			payload: { authType: 'local', username: 'dummi', displayName: 'Dummi', password: 'SuperSecretPassword1!' },
		});
		expect(ownerRes.statusCode).toBe(200);

		// Step 3: Complete server setup wizard
		const completeRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/complete',
			headers: { authorization: `Bearer ${bootstrapToken}` },
			payload: { serverName: 'three-dummi', cloudflareDomain: 'panel.xernerx.com', pulseMode: 'localhost' },
		});
		expect(completeRes.statusCode).toBe(200);
		const { token } = completeRes.json() as { token: string };
		const authHeaders = { authorization: `Bearer ${token}` };

		// RBAC check: create a read-only viewer user and verify 403 on mutations
		const viewerCreate = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/users',
			headers: authHeaders,
			payload: { username: 'readonly', authType: 'local', password: 'ViewerPass1!', role: 'viewer' },
		});
		expect(viewerCreate.statusCode).toBe(201);
		const viewerLogin = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/auth/login',
			payload: { username: 'readonly', password: 'ViewerPass1!' },
		});
		expect(viewerLogin.statusCode).toBe(200);
		const viewerHeaders = { authorization: `Bearer ${(viewerLogin.json() as { token: string }).token}` };

		expect((await panel.app.inject({ method: 'GET', url: '/api/v1/containers', headers: viewerHeaders })).statusCode).toBe(200);
		expect((await panel.app.inject({ method: 'GET', url: '/api/v1/users', headers: viewerHeaders })).statusCode).toBe(403);
		expect(
			(
				await panel.app.inject({
					method: 'POST',
					url: '/api/v1/projects',
					headers: viewerHeaders,
					payload: { name: 'Blocked' },
				})
			).statusCode
		).toBe(403);

		// Create Project (automatically creates shared Docker bridge network `xernerx-proj-xernerx-stack`)
		const projectRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/projects',
			headers: authHeaders,
			payload: {
				name: 'Xernerx Stack',
				description: 'Shared Docker network project',
			},
		});
		expect(projectRes.statusCode).toBe(201);
		const { project } = projectRes.json() as { project: { id: string; slug: string; networkName: string } };
		expect(project.networkName).toBe('xernerx-proj-xernerx-stack');

		const networks = await mockDocker.listNetworks();
		expect(networks.some((n) => n.name === 'xernerx-proj-xernerx-stack')).toBe(true);

		// Create a Docker Image service (e.g. Postgres) inside the project
		const dbRes = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/projects/${project.id}/services`,
			headers: authHeaders,
			payload: {
				name: 'postgres',
				kind: 'image',
				preset: 'postgres',
				image: 'postgres:16-alpine',
				initialEnv: [{ key: 'POSTGRES_PASSWORD', value: 'db-secret-pass', secret: true }],
				deployNow: true,
			},
		});
		expect(dbRes.statusCode).toBe(201);
		const { service: dbService, deployment: dbDeploy } = dbRes.json() as {
			service: { id: string; networkName: string; networkAlias: string; containerName: string };
			deployment: { id: string };
		};
		expect(dbService.networkName).toBe('xernerx-proj-xernerx-stack');
		expect(dbService.networkAlias).toBe('postgres');

		for (let i = 0; i < 40; i += 1) {
			const rec = panel.gitEngine.getDeployment(dbDeploy.id);
			if (rec && (rec.status === 'running' || rec.status === 'failed')) break;
			await new Promise((r) => setTimeout(r, 50));
		}
		const containersAfterDb = await mockDocker.listContainers(true);
		const dbContainer = containersAfterDb.find((c) => c.name === dbService.containerName);
		expect(dbContainer).toBeDefined();
		expect(dbContainer?.networks).toContain('xernerx-proj-xernerx-stack');

		// Create a Git Repo service inside the same project
		const apiRes = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/projects/${project.id}/services`,
			headers: authHeaders,
			payload: {
				name: 'api',
				kind: 'git',
				repoUrl: 'https://github.com/Xernerx/demo-api.git',
				branch: 'main',
			},
		});
		expect(apiRes.statusCode).toBe(201);
		const { service: apiService } = apiRes.json() as { service: { id: string; webhookSecret: string } };

		// Bulk .env import & secret masking on the service
		const importRes = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/services/${apiService.id}/env/import`,
			headers: authHeaders,
			payload: {
				content: 'DATABASE_URL="postgres://postgres:secret-pass@postgres:5432/app"\nPUBLIC_PORT=3000\n',
				defaultSecret: true,
				defaultScope: 'both',
			},
		});
		expect(importRes.statusCode).toBe(200);
		const imported = importRes.json() as { imported: number; variables: Array<{ id: string; key: string; value: string; masked: boolean }> };
		expect(imported.imported).toBe(2);
		const dbVar = imported.variables.find((v) => v.key === 'DATABASE_URL')!;
		expect(dbVar.masked).toBe(true);
		expect(dbVar.value).not.toContain('secret-pass');

		const rawEnvFile = fs.readFileSync(path.join(dataDir, 'env-vars.json'), 'utf8');
		expect(rawEnvFile).not.toContain('secret-pass');

		const revealRes = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/services/${apiService.id}/env/${dbVar.id}/reveal`,
			headers: authHeaders,
		});
		expect(revealRes.statusCode).toBe(200);
		expect((revealRes.json() as { variable: { value: string } }).variable.value).toBe('postgres://postgres:secret-pass@postgres:5432/app');

		// File browser write/read & path traversal block scoped to service
		const rootId = `service:${apiService.id}`;
		const writeRes = await panel.app.inject({
			method: 'PUT',
			url: '/api/v1/files/write',
			headers: authHeaders,
			payload: { rootId, path: 'config/app.json', content: '{"ok":true}' },
		});
		expect(writeRes.statusCode).toBe(200);

		const readRes = await panel.app.inject({
			method: 'GET',
			url: `/api/v1/files/read?rootId=${encodeURIComponent(rootId)}&path=config/app.json`,
			headers: authHeaders,
		});
		expect(readRes.statusCode).toBe(200);
		expect((readRes.json() as { content: string }).content).toBe('{"ok":true}');

		const traversalRes = await panel.app.inject({
			method: 'GET',
			url: `/api/v1/files/read?rootId=${encodeURIComponent(rootId)}&path=../../master.key`,
			headers: authHeaders,
		});
		expect(traversalRes.statusCode).toBe(403);
	});

	it('clones a local git repo service onto the project shared network and verifies webhook HMAC', async () => {
		const dataDir = makeTempDir('xernerx-panel-git-');
		const repoSrc = makeTempDir('xernerx-sample-repo-');

		execFileSync('git', ['init', '-b', 'main'], { cwd: repoSrc });
		execFileSync('git', ['config', 'user.email', 'test@xernerx.com'], { cwd: repoSrc });
		execFileSync('git', ['config', 'user.name', 'Xernerx Test'], { cwd: repoSrc });
		fs.writeFileSync(path.join(repoSrc, 'Dockerfile'), 'FROM alpine:3.20\nCMD ["echo", "hello"]\n');
		execFileSync('git', ['add', '.'], { cwd: repoSrc });
		execFileSync('git', ['commit', '-m', 'Initial Dockerfile'], { cwd: repoSrc });

		const mockDocker = new MockDockerAdapter();
		const panel = await createPanelServer({
			config: { dataDir, adminPasswordSeed: 'TestPass123!', autoPulseHeadless: false, logger: false },
			dockerAdapter: mockDocker,
			dryRunDocker: true,
		});
		servers.push(panel);

		const project = await panel.gitEngine.createProject({ name: 'My Platform' });
		const repoUrl = `file://${repoSrc.replace(/\\/g, '/')}`;
		const service = panel.gitEngine.createService(project.id, {
			name: 'web',
			kind: 'git',
			repoUrl,
			branch: 'main',
			rootDir: '.',
			buildMode: 'auto',
			command: [],
			ports: [{ hostPort: 3001, containerPort: 3000, protocol: 'tcp' }],
			volumes: [],
			restartPolicy: 'unless-stopped',
			autoDeployWebhook: true,
			initialEnv: [],
			deployNow: false,
		});

		const deployment = panel.gitEngine.triggerDeploy(service.id, 'manual');
		for (let i = 0; i < 40; i += 1) {
			const rec = panel.gitEngine.getDeployment(deployment.id);
			if (rec && (rec.status === 'running' || rec.status === 'failed')) break;
			await new Promise((r) => setTimeout(r, 100));
		}

		const finalRec = panel.gitEngine.getDeployment(deployment.id)!;
		expect(finalRec.status).toBe('running');
		expect(finalRec.detectedMode).toBe('dockerfile');
		expect(finalRec.commitMessage).toBe('Initial Dockerfile');

		const containers = await mockDocker.listContainers(true);
		const webContainer = containers.find((c) => c.name === 'xernerx-my-platform-web');
		expect(webContainer).toBeDefined();
		expect(webContainer?.networks).toContain('xernerx-proj-my-platform');

		// Verify GitHub-style HMAC webhook signature on the service
		const body = JSON.stringify({ ref: 'refs/heads/main' });
		const sig = 'sha256=' + crypto.createHmac('sha256', service.webhookSecret!).update(body).digest('hex');
		const okWebhook = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/webhooks/git/${service.id}`,
			headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' },
			payload: body,
		});
		expect(okWebhook.statusCode).toBe(202);

		const badWebhook = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/webhooks/git/${service.id}`,
			headers: { 'x-hub-signature-256': 'sha256=invalid', 'content-type': 'application/json' },
			payload: body,
		});
		expect(badWebhook.statusCode).toBe(401);
	});

	it('enforces per-project ACLs across services, env, files, containers, blocks secret files, and hardens auth/cookies/rate-limits', async () => {
		const dataDir = makeTempDir('xernerx-panel-sec-');
		const mountDir = makeTempDir('xernerx-panel-mount-');
		fs.writeFileSync(path.join(mountDir, '.panel.env'), 'SECRET=1\n');
		fs.writeFileSync(path.join(mountDir, 'users.json'), '[]');
		fs.writeFileSync(path.join(mountDir, 'pulse-link.json'), '{}');
		fs.writeFileSync(path.join(mountDir, 'panel-services.json'), '[]');
		fs.writeFileSync(path.join(mountDir, 'panel-projects.json'), '[]');

		const mockDocker = new MockDockerAdapter();
		const panel = await createPanelServer({
			config: {
				dataDir,
				mountRoots: [{ id: 'mount:0:host', label: 'Host', absPath: mountDir }],
				autoPulseHeadless: false,
				logger: false,
			},
			dockerAdapter: mockDocker,
			dryRunDocker: true,
		});
		servers.push(panel);

		// 1. Rate-limiting on /api/v1/setup/verify-ssh (5 bad attempts -> 6th returns 429)
		for (let i = 0; i < 5; i += 1) {
			const bad = await panel.app.inject({
				method: 'POST',
				url: '/api/v1/setup/verify-ssh',
				headers: { 'x-forwarded-for': '203.0.113.10' },
				payload: { username: 'root', password: 'wrong-password' },
			});
			expect(bad.statusCode).toBe(401);
		}
		const throttledSsh = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/verify-ssh',
			headers: { 'x-forwarded-for': '203.0.113.10' },
			payload: { username: 'root', password: 'wrong-password' },
		});
		expect(throttledSsh.statusCode).toBe(429);
		expect(throttledSsh.headers['retry-after']).toBeDefined();

		// Valid bootstrap from clean IP
		const okBootstrap = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/verify-ssh',
			headers: { 'x-forwarded-for': '203.0.113.11' },
			payload: { username: 'root', password: panel.auth.fallbackBootstrapSecret },
		});
		expect(okBootstrap.statusCode).toBe(200);
		const { bootstrapToken } = okBootstrap.json() as { bootstrapToken: string };

		// 2. Password minimum >= 8 characters on create-owner
		const shortOwner = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/create-owner',
			headers: { authorization: `Bearer ${bootstrapToken}` },
			payload: { authType: 'local', username: 'owner', password: 'short1!' },
		});
		expect(shortOwner.statusCode).toBe(400);

		const okOwner = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/create-owner',
			headers: { authorization: `Bearer ${bootstrapToken}` },
			payload: { authType: 'local', username: 'owner', password: 'StrongOwnerPass1!' },
		});
		expect(okOwner.statusCode).toBe(200);

		// 3. Complete setup behind HTTPS sets Secure cookie
		const completeRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/complete',
			headers: { authorization: `Bearer ${bootstrapToken}`, 'x-forwarded-proto': 'https' },
			payload: { serverName: 'sec-node', pulseMode: 'localhost' },
		});
		expect(completeRes.statusCode).toBe(200);
		const setCookie = String(completeRes.headers['set-cookie'] || '');
		expect(setCookie).toContain('xernerx_panel_session=');
		expect(setCookie).toContain('Secure');
		const ownerHeaders = { authorization: `Bearer ${(completeRes.json() as { token: string }).token}` };

		// 4. Create two projects (Project A assigned to operator, Project B restricted)
		const projA = await panel.gitEngine.createProject({ name: 'Project A' });
		const projB = await panel.gitEngine.createProject({ name: 'Project B' });

		const svcA = panel.gitEngine.createService(projA.id, {
			name: 'svc-a',
			kind: 'image',
			image: 'alpine:3.20',
			branch: 'main',
			rootDir: '.',
			buildMode: 'auto',
			command: [],
			ports: [],
			volumes: [],
			restartPolicy: 'unless-stopped',
			autoDeployWebhook: false,
			initialEnv: [],
			deployNow: false,
		});
		const svcB = panel.gitEngine.createService(projB.id, {
			name: 'svc-b',
			kind: 'image',
			image: 'alpine:3.20',
			branch: 'main',
			rootDir: '.',
			buildMode: 'auto',
			command: [],
			ports: [],
			volumes: [],
			restartPolicy: 'unless-stopped',
			autoDeployWebhook: false,
			initialEnv: [{ key: 'TOP_SECRET', value: 'b-secret', secret: true }],
			deployNow: false,
		});
		panel.envService.upsertMany(svcB.id, [{ key: 'TOP_SECRET', value: 'b-secret', secret: true, scope: 'both' }]);

		// Create container for Project B
		const { id: containerBId } = await mockDocker.createAndStartContainer({
			name: svcB.containerName,
			image: 'alpine:3.20',
			labels: {
				'xernerx.panel.project': projB.id,
				'xernerx.panel.service': svcB.id,
			},
		});

		// Create operator user (short password rejected first)
		const shortUserRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/users',
			headers: ownerHeaders,
			payload: { username: 'op1', authType: 'local', password: '1234567', role: 'operator' },
		});
		expect(shortUserRes.statusCode).toBe(400);

		const opCreate = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/users',
			headers: ownerHeaders,
			payload: { username: 'op1', authType: 'local', password: 'OperatorPass1!', role: 'operator' },
		});
		expect(opCreate.statusCode).toBe(201);
		const opUser = (opCreate.json() as { user: { id: string } }).user;
		panel.gitEngine.updateProject(projA.id, { allowedUserIds: [opUser.id] });

		const opLogin = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/auth/login',
			headers: { 'x-forwarded-for': '203.0.113.12' },
			payload: { username: 'op1', password: 'OperatorPass1!' },
		});
		expect(opLogin.statusCode).toBe(200);
		const opHeaders = { authorization: `Bearer ${(opLogin.json() as { token: string }).token}` };

		// 5. Operator is blocked (403) from Project B's services, env, files, and containers
		expect((await panel.app.inject({ method: 'PATCH', url: `/api/v1/services/${svcB.id}`, headers: opHeaders, payload: { name: 'hijacked' } })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'DELETE', url: `/api/v1/services/${svcB.id}`, headers: opHeaders })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'POST', url: `/api/v1/services/${svcB.id}/deploy`, headers: opHeaders })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'POST', url: `/api/v1/services/${svcB.id}/action`, headers: opHeaders, payload: { action: 'restart' } })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'GET', url: `/api/v1/services/${svcB.id}/env`, headers: opHeaders })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'GET', url: `/api/v1/services/${svcB.id}/env/export`, headers: opHeaders })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'GET', url: `/api/v1/files/list?rootId=${encodeURIComponent(`service:${svcB.id}`)}`, headers: opHeaders })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'GET', url: `/api/v1/files/list?rootId=${encodeURIComponent(`container:${svcB.id}`)}`, headers: opHeaders })).statusCode).toBe(
			403
		);
		expect((await panel.app.inject({ method: 'GET', url: `/api/v1/files/list?rootId=${encodeURIComponent('mount:0:host')}`, headers: opHeaders })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'GET', url: `/api/v1/containers/${containerBId}`, headers: opHeaders })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'POST', url: `/api/v1/containers/${containerBId}/restart`, headers: opHeaders })).statusCode).toBe(403);
		expect((await panel.app.inject({ method: 'GET', url: `/api/v1/containers/${containerBId}/logs`, headers: opHeaders })).statusCode).toBe(403);

		// Operator CAN access Project A's service env & file root, and sees only Project A roots / no Project B containers
		expect((await panel.app.inject({ method: 'GET', url: `/api/v1/services/${svcA.id}/env`, headers: opHeaders })).statusCode).toBe(200);
		const opRoots = (await panel.app.inject({ method: 'GET', url: '/api/v1/files/roots', headers: opHeaders })).json() as { roots: Array<{ id: string }> };
		expect(opRoots.roots.map((r) => r.id)).toEqual([`container:${svcA.id}`]);
		const opContainers = (await panel.app.inject({ method: 'GET', url: '/api/v1/containers', headers: opHeaders })).json() as { containers: Array<{ id: string }> };
		expect(opContainers.containers.some((c) => c.id === containerBId)).toBe(false);

		// 6. BLOCKED_SEGMENTS blocks secret files even for Owner on an allowed mount root
		for (const blockedFile of ['.panel.env', 'users.json', 'pulse-link.json', 'panel-services.json', 'panel-projects.json']) {
			const readBlocked = await panel.app.inject({
				method: 'GET',
				url: `/api/v1/files/read?rootId=${encodeURIComponent('mount:0:host')}&path=${encodeURIComponent(blockedFile)}`,
				headers: ownerHeaders,
			});
			expect(readBlocked.statusCode).toBe(403);
			const dlBlocked = await panel.app.inject({
				method: 'GET',
				url: `/api/v1/files/download?rootId=${encodeURIComponent('mount:0:host')}&path=${encodeURIComponent(blockedFile)}`,
				headers: ownerHeaders,
			});
			expect(dlBlocked.statusCode).toBe(403);
		}
		const mountList = (await panel.app.inject({ method: 'GET', url: `/api/v1/files/list?rootId=${encodeURIComponent('mount:0:host')}`, headers: ownerHeaders })).json() as {
			entries: Array<{ name: string }>;
		};
		expect(mountList.entries).toHaveLength(0);

		// 7. Login rate limiting (10 failed attempts -> 11th returns 429)
		for (let i = 0; i < 10; i += 1) {
			const badLogin = await panel.app.inject({
				method: 'POST',
				url: '/api/v1/auth/login',
				headers: { 'x-forwarded-for': '203.0.113.99' },
				payload: { username: 'owner', password: 'WrongPassword!' },
			});
			expect(badLogin.statusCode).toBe(401);
		}
		const throttledLogin = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/auth/login',
			headers: { 'x-forwarded-for': '203.0.113.99' },
			payload: { username: 'owner', password: 'WrongPassword!' },
		});
		expect(throttledLogin.statusCode).toBe(429);
		expect(throttledLogin.headers['retry-after']).toBeDefined();
	});

	it('manages Cloudflare Tunnels (zero-Traefik), DNS CNAMEs, ingress reconciliation, and service deletion cleanup', async () => {
		const dataDir = makeTempDir('xernerx-panel-cf-');
		const mountDir = makeTempDir('xernerx-panel-cf-mount-');
		fs.writeFileSync(path.join(mountDir, 'cloudflare-config.json'), '{}');
		fs.writeFileSync(path.join(mountDir, 'cloudflare-domains.json'), '[]');

		const calls: Array<{ method: string; url: string; body?: unknown }> = [];
		const dnsRecords = new Map<string, { id: string; type?: string; name: string; content?: string; proxied?: boolean; data?: Record<string, unknown> }>();
		let lastIngress: Array<Record<string, unknown>> = [];

		const mockCfFetch: FetchLike = async (input, init) => {
			const url = String(input);
			const method = (init?.method || 'GET').toUpperCase();
			const body = init?.body ? JSON.parse(String(init.body)) : undefined;
			calls.push({ method, url, body });

			const jsonRes = (result: unknown, status = 200) =>
				new Response(JSON.stringify({ success: true, result }), {
					status,
					headers: { 'content-type': 'application/json' },
				});

			if (url.includes('/accounts?')) return jsonRes([{ id: 'acc-1', name: 'Xernerx Account' }]);
			if (url.includes('/zones?')) return jsonRes([{ id: 'zone-1', name: 'example.com', status: 'active' }]);
			if (method === 'GET' && url.includes('/accounts/acc-1/cfd_tunnel?')) return jsonRes([]);
			if (method === 'POST' && url.endsWith('/accounts/acc-1/cfd_tunnel')) {
				return jsonRes({ id: 'tun-123', name: (body as { name: string }).name });
			}
			if (method === 'GET' && url.endsWith('/accounts/acc-1/cfd_tunnel/tun-123/token')) {
				return jsonRes('mock-cloudflared-tunnel-token-xyz');
			}
			if (method === 'PUT' && url.endsWith('/accounts/acc-1/cfd_tunnel/tun-123/configurations')) {
				lastIngress = ((body as { config: { ingress: Array<Record<string, unknown>> } }).config.ingress || []) as Array<Record<string, unknown>>;
				return jsonRes({ config: { ingress: lastIngress } });
			}
			if (method === 'GET' && url.includes('/zones/zone-1/dns_records')) {
				return jsonRes([]);
			}
			if (method === 'POST' && url.endsWith('/zones/zone-1/dns_records')) {
				const rec = body as { type?: string; name: string; content?: string; proxied?: boolean; data?: Record<string, unknown> };
				const id = `dns-${dnsRecords.size + 1}`;
				dnsRecords.set(id, { id, type: rec.type, name: rec.name, content: rec.content, proxied: rec.proxied, data: rec.data });
				return jsonRes({ id, ...rec });
			}
			if (method === 'DELETE' && url.includes('/zones/zone-1/dns_records/')) {
				const id = url.split('/').pop()!;
				dnsRecords.delete(id);
				return jsonRes({ id });
			}
			return new Response(JSON.stringify({ success: false, errors: [{ message: `Unhandled ${method} ${url}` }] }), { status: 404 });
		};

		const mockDocker = new MockDockerAdapter();
		const panel = await createPanelServer({
			config: {
				dataDir,
				mountRoots: [{ id: 'mount:0:cf', label: 'CF', absPath: mountDir }],
				autoPulseHeadless: false,
				logger: false,
			},
			dockerAdapter: mockDocker,
			dryRunDocker: true,
			cloudflareFetch: mockCfFetch,
		});
		servers.push(panel);

		// Bootstrap owner session
		const verifyRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/verify-ssh',
			payload: { username: 'root', password: panel.auth.fallbackBootstrapSecret },
		});
		const { bootstrapToken } = verifyRes.json() as { bootstrapToken: string };
		await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/create-owner',
			headers: { authorization: `Bearer ${bootstrapToken}` },
			payload: { authType: 'local', username: 'owner', password: 'CfOwnerPass1!' },
		});
		const completeRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/complete',
			headers: { authorization: `Bearer ${bootstrapToken}` },
			payload: { serverName: 'cf-node', pulseMode: 'localhost' },
		});
		const ownerHeaders = { authorization: `Bearer ${(completeRes.json() as { token: string }).token}` };

		// Step 1: Connect Cloudflare API token
		const connectRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/cloudflare/connect',
			headers: ownerHeaders,
			payload: { apiToken: 'cf-super-secret-api-token-123456' },
		});
		expect(connectRes.statusCode).toBe(200);
		const connectJson = connectRes.json() as { accounts: Array<{ id: string }>; zones: Array<{ id: string; name: string }> };
		expect(connectJson.accounts[0]?.id).toBe('acc-1');
		expect(connectJson.zones[0]?.name).toBe('example.com');

		// Verify API token is encrypted on disk
		const rawCfCfg = fs.readFileSync(path.join(dataDir, 'cloudflare-config.json'), 'utf8');
		expect(rawCfCfg).not.toContain('cf-super-secret-api-token-123456');

		// Step 2: Setup managed cloudflared tunnel
		const setupRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/cloudflare/tunnel/setup',
			headers: ownerHeaders,
			payload: {
				accountId: 'acc-1',
				accountName: 'Xernerx Account',
				defaultZoneId: 'zone-1',
				defaultZoneName: 'example.com',
				tunnelName: 'xernerx-cf-node',
			},
		});
		expect(setupRes.statusCode).toBe(200);
		const setupJson = setupRes.json() as { status: { configured: boolean; tunnelId: string; containerStatus: string } };
		expect(setupJson.status.configured).toBe(true);
		expect(setupJson.status.tunnelId).toBe('tun-123');
		expect(setupJson.status.containerStatus).toBe('running');

		const containers = await mockDocker.listContainers(true);
		const cfContainer = containers.find((c) => c.name === CLOUDFLARED_CONTAINER_NAME);
		expect(cfContainer).toBeDefined();
		expect(cfContainer?.networks).toContain(CLOUDFLARE_TUNNEL_NETWORK);

		// Create project + two services (stremio & asf)
		const proj = await panel.gitEngine.createProject({ name: 'media' });
		const stremio = panel.gitEngine.createService(proj.id, {
			name: 'stremio',
			kind: 'image',
			image: 'tsaridas/stremio-docker:v1.2.16',
			branch: 'main',
			rootDir: '.',
			buildMode: 'auto',
			command: [],
			ports: [],
			volumes: [],
			restartPolicy: 'unless-stopped',
			autoDeployWebhook: false,
			initialEnv: [],
			deployNow: false,
		});
		const asf = panel.gitEngine.createService(proj.id, {
			name: 'asf',
			kind: 'image',
			image: 'justarchi/archisteamfarm:latest',
			branch: 'main',
			rootDir: '.',
			buildMode: 'auto',
			command: [],
			ports: [],
			volumes: [],
			restartPolicy: 'unless-stopped',
			autoDeployWebhook: false,
			initialEnv: [],
			deployNow: false,
		});

		// Deploy stremio first so its container exists
		const dep = panel.gitEngine.triggerDeploy(stremio.id, 'manual');
		for (let i = 0; i < 40; i += 1) {
			const rec = panel.gitEngine.getDeployment(dep.id);
			if (rec && (rec.status === 'running' || rec.status === 'failed')) break;
			await new Promise((r) => setTimeout(r, 30));
		}

		// Attach domains to both services
		const d1Res = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/services/${stremio.id}/domains`,
			headers: ownerHeaders,
			payload: { hostname: 'stremio.example.com', zoneId: 'zone-1', containerPort: 8080, protocol: 'http' },
		});
		expect(d1Res.statusCode).toBe(201);

		const d2Res = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/services/${asf.id}/domains`,
			headers: ownerHeaders,
			payload: { hostname: 'asf.example.com', zoneId: 'zone-1', containerPort: 1242, protocol: 'http' },
		});
		expect(d2Res.statusCode).toBe(201);

		// Verify stremio container joined xernerx-tunnel network
		const stremioContainer = (await mockDocker.listContainers(true)).find((c) => c.name === stremio.containerName);
		expect(stremioContainer?.networks).toContain(CLOUDFLARE_TUNNEL_NETWORK);

		// Verify ingress rules contain both services + mandatory 404 catch-all
		expect(lastIngress.some((r) => r.hostname === 'stremio.example.com' && r.service === `http://${stremio.containerName}:8080`)).toBe(true);
		expect(lastIngress.some((r) => r.hostname === 'asf.example.com' && r.service === `http://${asf.containerName}:1242`)).toBe(true);
		expect(lastIngress[lastIngress.length - 1]).toEqual({ service: 'http_status:404' });
		expect(dnsRecords.size).toBe(2);

		// Delete asf service -> DNS CNAME cleaned up and ingress reconciled
		const delSvcRes = await panel.app.inject({
			method: 'DELETE',
			url: `/api/v1/services/${asf.id}`,
			headers: ownerHeaders,
		});
		expect(delSvcRes.statusCode).toBe(200);
		expect(dnsRecords.size).toBe(1);
		expect(lastIngress.some((r) => r.hostname === 'asf.example.com')).toBe(false);
		expect(lastIngress.some((r) => r.hostname === 'stremio.example.com')).toBe(true);
		expect(lastIngress[lastIngress.length - 1]).toEqual({ service: 'http_status:404' });

		// Enable Direct DNS (A-records) with public IP and create a DNS-only A + SRV record (e.g. Minecraft)
		const directDnsCfgRes = await panel.app.inject({
			method: 'PATCH',
			url: '/api/v1/cloudflare/direct-dns',
			headers: ownerHeaders,
			payload: { enabled: true, publicIpOverride: '172.239.6.77' },
		});
		expect(directDnsCfgRes.statusCode).toBe(200);
		expect((directDnsCfgRes.json() as { status: { directDnsEnabled: boolean; effectivePublicIp: string } }).status).toMatchObject({
			directDnsEnabled: true,
			effectivePublicIp: '172.239.6.77',
		});

		const dnsDomRes = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/services/${stremio.id}/domains`,
			headers: ownerHeaders,
			payload: {
				mode: 'dns',
				hostname: 'play.example.com',
				zoneId: 'zone-1',
				hostPort: 25565,
				protocol: 'tcp',
				srv: { service: '_minecraft', proto: '_tcp', priority: 0, weight: 5 },
			},
		});
		expect(dnsDomRes.statusCode).toBe(201);
		const dnsDom = (dnsDomRes.json() as { domain: { id: string; mode: string; dnsRecordId?: string; srvRecordId?: string; targetIp?: string } }).domain;
		expect(dnsDom.mode).toBe('dns');
		expect(dnsDom.targetIp).toBe('172.239.6.77');
		expect(dnsDom.dnsRecordId).toBeTruthy();
		expect(dnsDom.srvRecordId).toBeTruthy();

		const allDnsValues = Array.from(dnsRecords.values());
		expect(allDnsValues.some((r) => r.type === 'A' && r.name === 'play.example.com' && r.content === '172.239.6.77' && r.proxied === false)).toBe(true);
		expect(allDnsValues.some((r) => r.type === 'SRV' && r.name === '_minecraft._tcp.play.example.com' && r.data?.port === 25565 && r.data?.target === 'play.example.com')).toBe(
			true
		);
		// Direct DNS domains must NOT be added into Cloudflare Tunnel ingress
		expect(lastIngress.some((r) => r.hostname === 'play.example.com')).toBe(false);

		// Global Domains & Used Ports overview endpoint
		const overviewDomRes = await panel.app.inject({
			method: 'GET',
			url: '/api/v1/cloudflare/domains',
			headers: ownerHeaders,
		});
		expect(overviewDomRes.statusCode).toBe(200);
		const overviewDom = overviewDomRes.json() as {
			domains: Array<{ hostname: string; projectName: string; serviceName: string }>;
			ports: Array<{ hostPort: number; kind: string }>;
		};
		expect(overviewDom.domains.some((d) => d.hostname === 'play.example.com' && d.projectName === 'media' && d.serviceName === 'stremio')).toBe(true);
		expect(overviewDom.ports.some((p) => p.kind === 'system' && p.hostPort === 4060)).toBe(true);

		// Deleting the Direct DNS domain cleans up both A and SRV records in Cloudflare
		const delDnsRes = await panel.app.inject({
			method: 'DELETE',
			url: `/api/v1/services/${stremio.id}/domains/${dnsDom.id}`,
			headers: ownerHeaders,
		});
		expect(delDnsRes.statusCode).toBe(200);
		expect(dnsRecords.size).toBe(1);

		// FileBrowser blocks cloudflare-config.json & cloudflare-domains.json
		for (const f of ['cloudflare-config.json', 'cloudflare-domains.json']) {
			const res = await panel.app.inject({
				method: 'GET',
				url: `/api/v1/files/read?rootId=${encodeURIComponent('mount:0:cf')}&path=${encodeURIComponent(f)}`,
				headers: ownerHeaders,
			});
			expect(res.statusCode).toBe(403);
		}
	});

	it('supports editable service settings (configDirtySince), inline Dockerfile/Compose deploys, and secure archive upload/download', async () => {
		const dataDir = makeTempDir('xernerx-panel-phases234-');
		const mockDocker = new MockDockerAdapter();
		const panel = await createPanelServer({
			config: { dataDir, autoPulseHeadless: false, logger: false },
			dockerAdapter: mockDocker,
			dryRunDocker: true,
		});
		servers.push(panel);

		// Setup owner
		const verifyRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/verify-ssh',
			payload: { username: 'root', password: panel.auth.fallbackBootstrapSecret },
		});
		const { bootstrapToken } = verifyRes.json() as { bootstrapToken: string };
		await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/create-owner',
			headers: { authorization: `Bearer ${bootstrapToken}` },
			payload: { authType: 'local', username: 'owner', password: 'PhaseOwner1!' },
		});
		const completeRes = await panel.app.inject({
			method: 'POST',
			url: '/api/v1/setup/complete',
			headers: { authorization: `Bearer ${bootstrapToken}` },
			payload: { serverName: 'dev-node', pulseMode: 'localhost' },
		});
		const ownerHeaders = { authorization: `Bearer ${(completeRes.json() as { token: string }).token}` };

		const proj = await panel.gitEngine.createProject({ name: 'apps' });

		// Phase 3: Create & deploy inline Dockerfile service
		const dfCreate = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/projects/${proj.id}/services`,
			headers: ownerHeaders,
			payload: {
				name: 'custom-df',
				kind: 'dockerfile',
				inlineDockerfile: 'FROM alpine:3.20\nCMD ["sleep", "3600"]\n',
				ports: [{ hostPort: 8091, containerPort: 80, protocol: 'tcp' }],
				volumes: [{ source: 'df-data', target: '/data', readOnly: false }],
				restartPolicy: 'unless-stopped',
				deployNow: true,
			},
		});
		expect(dfCreate.statusCode).toBe(201);
		const { service: dfSvc, deployment: dfDep } = dfCreate.json() as {
			service: { id: string; configDirtySince: string | null };
			deployment: { id: string };
		};
		for (let i = 0; i < 40; i += 1) {
			const rec = panel.gitEngine.getDeployment(dfDep.id);
			if (rec && (rec.status === 'running' || rec.status === 'failed')) break;
			await new Promise((r) => setTimeout(r, 30));
		}
		expect(panel.gitEngine.getDeployment(dfDep.id)?.status).toBe('running');
		expect(panel.gitEngine.getService(dfSvc.id)?.configDirtySince).toBeNull();

		// Workspace root is exposed for inline Dockerfile service
		const readDf = await panel.app.inject({
			method: 'GET',
			url: `/api/v1/files/read?rootId=${encodeURIComponent(`service:${dfSvc.id}`)}&path=Dockerfile`,
			headers: ownerHeaders,
		});
		expect(readDf.statusCode).toBe(200);
		expect((readDf.json() as { content: string }).content).toContain('FROM alpine:3.20');

		// Phase 3: Create & deploy inline Compose service
		const compCreate = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/projects/${proj.id}/services`,
			headers: ownerHeaders,
			payload: {
				name: 'custom-comp',
				kind: 'compose',
				inlineCompose: 'services:\n  web:\n    image: nginx:alpine\n',
				deployNow: true,
			},
		});
		expect(compCreate.statusCode).toBe(201);
		const { deployment: compDep } = compCreate.json() as { deployment: { id: string } };
		for (let i = 0; i < 40; i += 1) {
			const rec = panel.gitEngine.getDeployment(compDep.id);
			if (rec && (rec.status === 'running' || rec.status === 'failed')) break;
			await new Promise((r) => setTimeout(r, 30));
		}
		expect(panel.gitEngine.getDeployment(compDep.id)?.status).toBe('running');

		// Empty Folder service -> upload standalone main.js (no Dockerfile!) -> auto-detect runtime & deploy succeeds
		const folderCreate = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/projects/${proj.id}/services`,
			headers: ownerHeaders,
			payload: { name: 'upload-test', kind: 'folder', deployNow: false },
		});
		expect(folderCreate.statusCode).toBe(201);
		const { service: folderSvc } = folderCreate.json() as { service: { id: string; kind: string } };
		expect(folderSvc.kind).toBe('folder');

		const writeFolderMain = await panel.app.inject({
			method: 'PUT',
			url: '/api/v1/files/write',
			headers: ownerHeaders,
			payload: { rootId: `service:${folderSvc.id}`, path: 'main.js', content: "console.log('hello world');\n" },
		});
		expect(writeFolderMain.statusCode).toBe(200);

		const folderDepRes = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/services/${folderSvc.id}/deploy`,
			headers: ownerHeaders,
		});
		expect(folderDepRes.statusCode).toBe(202);
		const { deployment: folderDep } = folderDepRes.json() as { deployment: { id: string } };
		for (let i = 0; i < 40; i += 1) {
			const rec = panel.gitEngine.getDeployment(folderDep.id);
			if (rec && (rec.status === 'running' || rec.status === 'failed')) break;
			await new Promise((r) => setTimeout(r, 30));
		}
		expect(panel.gitEngine.getDeployment(folderDep.id)?.status).toBe('running');
		const folderLogs = panel.gitEngine.readDeploymentLogs(folderDep.id);
		expect(folderLogs.some((l) => l.line.includes('auto-detected Node.js') && l.line.includes('main.js'))).toBe(true);

		// Phase 2: PATCH service ports/volumes/restartPolicy -> sets configDirtySince; redeploy clears it
		const patchRes = await panel.app.inject({
			method: 'PATCH',
			url: `/api/v1/services/${dfSvc.id}`,
			headers: ownerHeaders,
			payload: {
				ports: [{ hostPort: 8092, containerPort: 8080, protocol: 'tcp' }],
				volumes: [{ source: 'df-data-v2', target: '/app/data', readOnly: true }],
				restartPolicy: 'always',
			},
		});
		expect(patchRes.statusCode).toBe(200);
		const patched = (patchRes.json() as { service: { configDirtySince: string | null; ports: Array<{ hostPort: number }>; restartPolicy: string } }).service;
		expect(patched.configDirtySince).toBeTruthy();
		expect(patched.ports[0]?.hostPort).toBe(8092);
		expect(patched.restartPolicy).toBe('always');

		const redeployRes = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/services/${dfSvc.id}/deploy`,
			headers: ownerHeaders,
		});
		expect(redeployRes.statusCode).toBe(202);
		const { deployment: redep } = redeployRes.json() as { deployment: { id: string } };
		for (let i = 0; i < 40; i += 1) {
			const rec = panel.gitEngine.getDeployment(redep.id);
			if (rec && (rec.status === 'running' || rec.status === 'failed')) break;
			await new Promise((r) => setTimeout(r, 30));
		}
		expect(panel.gitEngine.getService(dfSvc.id)?.configDirtySince).toBeNull();

		// Per-service live metrics overlay endpoint
		const svcMetricsRes = await panel.app.inject({
			method: 'GET',
			url: `/api/v1/services/${dfSvc.id}/metrics`,
			headers: ownerHeaders,
		});
		expect(svcMetricsRes.statusCode).toBe(200);
		const svcMetrics = (
			svcMetricsRes.json() as {
				metrics: {
					serviceId: string;
					runningContainers: number;
					current: { cpuPercent: number; memUsedBytes: number; memPercent: number };
					history: unknown[];
				};
			}
		).metrics;
		expect(svcMetrics.serviceId).toBe(dfSvc.id);
		expect(svcMetrics.runningContainers).toBeGreaterThanOrEqual(1);
		expect(svcMetrics.current.memUsedBytes).toBeGreaterThan(0);
		expect(svcMetrics.history.length).toBeGreaterThanOrEqual(1);

		// Phase 4: Archive upload/extract (.tar.gz), zip-slip block (403), and folder .tar.gz download
		const buildMultipart = (filename: string, buf: Buffer) => {
			const boundary = '----XernerxTestBoundary';
			const head = Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
				'utf8'
			);
			const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
			return {
				payload: Buffer.concat([head, buf, tail]),
				contentType: `multipart/form-data; boundary=${boundary}`,
			};
		};

		const goodTarGz = createTarGzArchive([
			{ path: 'config', kind: 'directory' },
			{ path: 'config/ASF.json', kind: 'file', content: Buffer.from('{"IPC":true}', 'utf8') },
			{ path: 'config/bot.json', kind: 'file', content: Buffer.from('{"Enabled":true}', 'utf8') },
		]);
		const mpGood = buildMultipart('asf-config.tar.gz', goodTarGz);
		const uploadOk = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/files/upload-archive?rootId=${encodeURIComponent(`service:${dfSvc.id}`)}&dir=imported`,
			headers: { ...ownerHeaders, 'content-type': mpGood.contentType },
			payload: mpGood.payload,
		});
		expect(uploadOk.statusCode).toBe(201);
		expect((uploadOk.json() as { extractedFiles: number }).extractedFiles).toBe(2);

		const readExtracted = await panel.app.inject({
			method: 'GET',
			url: `/api/v1/files/read?rootId=${encodeURIComponent(`service:${dfSvc.id}`)}&path=imported/config/ASF.json`,
			headers: ownerHeaders,
		});
		expect(readExtracted.statusCode).toBe(200);
		expect((readExtracted.json() as { content: string }).content).toBe('{"IPC":true}');

		// Valid .zip archive upload & extract (Deflate compressed)
		const buildSingleFileZip = (entryName: string, content: Buffer): Buffer => {
			const nameBuf = Buffer.from(entryName, 'utf8');
			const compressed = zlib.deflateRawSync(content);
			const local = Buffer.alloc(30 + nameBuf.length);
			local.writeUInt32LE(0x04034b50, 0);
			local.writeUInt16LE(20, 4);
			local.writeUInt16LE(8, 8); // deflate
			local.writeUInt32LE(compressed.length, 18);
			local.writeUInt32LE(content.length, 22);
			local.writeUInt16LE(nameBuf.length, 26);
			nameBuf.copy(local, 30);

			const cdOffset = local.length + compressed.length;
			const cd = Buffer.alloc(46 + nameBuf.length);
			cd.writeUInt32LE(0x02014b50, 0);
			cd.writeUInt16LE(20, 4);
			cd.writeUInt16LE(20, 6);
			cd.writeUInt16LE(8, 10); // deflate
			cd.writeUInt32LE(compressed.length, 20);
			cd.writeUInt32LE(content.length, 24);
			cd.writeUInt16LE(nameBuf.length, 28);
			cd.writeUInt32LE(0, 42);
			nameBuf.copy(cd, 46);

			const eocd = Buffer.alloc(22);
			eocd.writeUInt32LE(0x06054b50, 0);
			eocd.writeUInt16LE(1, 8);
			eocd.writeUInt16LE(1, 10);
			eocd.writeUInt32LE(cd.length, 12);
			eocd.writeUInt32LE(cdOffset, 16);

			return Buffer.concat([local, compressed, cd, eocd]);
		};
		const mpZip = buildMultipart('bundle.zip', buildSingleFileZip('nested/hello.txt', Buffer.from('hello from zip', 'utf8')));
		const uploadZip = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/files/upload-archive?rootId=${encodeURIComponent(`service:${dfSvc.id}`)}&dir=zipped`,
			headers: { ...ownerHeaders, 'content-type': mpZip.contentType },
			payload: mpZip.payload,
		});
		expect(uploadZip.statusCode).toBe(201);
		const readZipped = await panel.app.inject({
			method: 'GET',
			url: `/api/v1/files/read?rootId=${encodeURIComponent(`service:${dfSvc.id}`)}&path=zipped/nested/hello.txt`,
			headers: ownerHeaders,
		});
		expect(readZipped.statusCode).toBe(200);
		expect((readZipped.json() as { content: string }).content).toBe('hello from zip');

		// Zip-slip traversal archive MUST be rejected with 403
		const evilTarGz = createTarGzArchive([{ path: '../escaped.txt', kind: 'file', content: Buffer.from('pwned', 'utf8') }]);
		const mpEvil = buildMultipart('evil.tar.gz', evilTarGz);
		const uploadEvil = await panel.app.inject({
			method: 'POST',
			url: `/api/v1/files/upload-archive?rootId=${encodeURIComponent(`service:${dfSvc.id}`)}&dir=imported`,
			headers: { ...ownerHeaders, 'content-type': mpEvil.contentType },
			payload: mpEvil.payload,
		});
		expect(uploadEvil.statusCode).toBe(403);

		// Folder download (.tar.gz) contains extracted files
		const dlArchive = await panel.app.inject({
			method: 'GET',
			url: `/api/v1/files/download-archive?rootId=${encodeURIComponent(`service:${dfSvc.id}`)}&path=imported`,
			headers: ownerHeaders,
		});
		expect(dlArchive.statusCode).toBe(200);
		const downloadedEntries = parseTarArchive(zlib.gunzipSync(dlArchive.rawPayload), new Set());
		expect(downloadedEntries.some((e) => e.path === 'config/ASF.json' && e.content?.toString('utf8') === '{"IPC":true}')).toBe(true);
	});

	it('optimistically verifies new deploys, rolls back on startup crash while keeping old container running, and cuts over when healthy', async () => {
		const dataDir = makeTempDir('xernerx-panel-optdeploy-');
		const mockDocker = new MockDockerAdapter();
		const panel = await createPanelServer({
			config: { dataDir, adminPasswordSeed: 'TestPass123!', autoPulseHeadless: false, logger: false },
			dockerAdapter: mockDocker,
			dryRunDocker: true,
		});
		servers.push(panel);

		const project = await panel.gitEngine.createProject({ name: 'Canary Project' });
		const service = panel.gitEngine.createService(project.id, {
			name: 'worker',
			kind: 'image',
			image: 'node:22-alpine',
			branch: 'main',
			rootDir: '.',
			buildMode: 'auto',
			command: ['node', 'main.mjs'],
			ports: [],
			volumes: [],
			restartPolicy: 'unless-stopped',
			autoDeployWebhook: false,
			initialEnv: [],
			deployNow: false,
		});

		const waitForDeploy = async (deployId: string) => {
			for (let i = 0; i < 40; i += 1) {
				const rec = panel.gitEngine.getDeployment(deployId);
				if (rec && (rec.status === 'running' || rec.status === 'failed' || rec.status === 'rolled_back')) {
					return rec;
				}
				await new Promise((r) => setTimeout(r, 40));
			}
			throw new Error(`Deployment ${deployId} did not finish in time`);
		};

		// 1. First deploy succeeds -> v1 container is running
		const dep1 = panel.gitEngine.triggerDeploy(service.id, 'manual');
		const res1 = await waitForDeploy(dep1.id);
		expect(res1.status).toBe('running');

		const v1Containers = await panel.gitEngine.getServiceContainers(service.id);
		expect(v1Containers.length).toBe(1);
		const v1Id = v1Containers[0]!.id;
		expect(v1Containers[0]!.state).toBe('running');

		// 2. Second deploy crashes on startup -> rolled_back, v1 container stays running, failed candidate removed
		mockDocker.nextContainerCrash = {
			exitCode: 1,
			logs: ['file:///app/main.mjs:14', 'e', '^', 'ReferenceError: e is not defined', '    at file:///app/main.mjs:14:1'],
		};
		const dep2 = panel.gitEngine.triggerDeploy(service.id, 'manual');
		const res2 = await waitForDeploy(dep2.id);
		expect(res2.status).toBe('rolled_back');
		expect(res2.rolledBack).toBe(true);
		expect(res2.error).toContain('ReferenceError: e is not defined');
		expect(res2.errorStack).toContain('file:///app/main.mjs:14:1');

		const afterRollbackContainers = await panel.gitEngine.getServiceContainers(service.id);
		expect(afterRollbackContainers.length).toBe(1);
		expect(afterRollbackContainers[0]!.id).toBe(v1Id);
		expect(afterRollbackContainers[0]!.state).toBe('running');

		// No lingering -next- candidate containers
		const allContainersAfterRollback = await mockDocker.listContainers(true);
		expect(allContainersAfterRollback.some((c) => c.name.includes('-next-'))).toBe(false);

		// Service status remains running because previous process was kept alive
		const svcAfterRollback = panel.gitEngine.listServices(project.id).find((s) => s.id === service.id)!;
		expect(svcAfterRollback.lastDeploymentStatus).toBe('running');

		// 3. Third deploy is healthy -> v1 stopped & replaced by v2 under the exact service containerName
		const dep3 = panel.gitEngine.triggerDeploy(service.id, 'manual');
		const res3 = await waitForDeploy(dep3.id);
		expect(res3.status).toBe('running');

		const v2Containers = await panel.gitEngine.getServiceContainers(service.id);
		expect(v2Containers.length).toBe(1);
		expect(v2Containers[0]!.id).not.toBe(v1Id);
		expect(v2Containers[0]!.name).toBe(service.containerName);
		expect(v2Containers[0]!.state).toBe('running');
		expect(mockDocker.containers.has(v1Id)).toBe(false);
	});
});
