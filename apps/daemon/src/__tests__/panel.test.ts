import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { demuxDockerLogBuffer } from '../docker/adapter.js';
import { MockDockerAdapter } from '../docker/mock-adapter.js';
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
});
