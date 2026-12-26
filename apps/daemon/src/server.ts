import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { PanelAuthService } from './auth/service.js';
import { PulseHeadlessSupervisor } from './bridge/headless-supervisor.js';
import { PulseBridge } from './bridge/pulse-bridge.js';
import { CloudflareTunnelService, type FetchLike } from './cloudflare/service.js';
import { loadDaemonConfig, type PanelDaemonConfig } from './config.js';
import type { DockerAdapter } from './docker/adapter.js';
import { DockerodeAdapter } from './docker/dockerode-adapter.js';
import { EnvVaultService } from './env/service.js';
import { FileBrowserService } from './files/service.js';
import { GitDeployEngine } from './git/engine.js';
import { HostMetricsSampler } from './metrics/sampler.js';
import { ServiceMetricsSampler } from './metrics/service-sampler.js';
import { PanelUpdaterService } from './updater/service.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCloudflareRoutes } from './routes/cloudflare.js';
import { registerContainerRoutes } from './routes/containers.js';
import { registerEnvRoutes } from './routes/env.js';
import { registerFileRoutes } from './routes/files.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerPulseRoutes } from './routes/pulse.js';
import { registerResourceRoutes } from './routes/resources.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerUserRoutes } from './routes/users.js';
import { PanelVault } from './store/vault.js';

export interface PanelServerInstance {
	app: FastifyInstance;
	config: PanelDaemonConfig;
	vault: PanelVault;
	auth: PanelAuthService;
	docker: DockerAdapter;
	envService: EnvVaultService;
	gitEngine: GitDeployEngine;
	fileService: FileBrowserService;
	cloudflare: CloudflareTunnelService;
	pulseBridge: PulseBridge;
	headlessSupervisor: PulseHeadlessSupervisor;
	start: () => Promise<string>;
	stop: () => Promise<void>;
}

function resolveWebDistDir(explicit?: string): string | null {
	const candidates = [explicit, path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist'), path.resolve(process.cwd(), 'apps/web/dist')].filter(
		Boolean
	) as string[];
	for (const c of candidates) {
		if (fs.existsSync(path.join(c, 'index.html'))) return c;
	}
	return null;
}

export async function createPanelServer(options?: {
	config?: Partial<PanelDaemonConfig>;
	dockerAdapter?: DockerAdapter;
	dryRunDocker?: boolean;
	cloudflareFetch?: FetchLike;
}): Promise<PanelServerInstance> {
	const config = loadDaemonConfig(options?.config);
	const vault = new PanelVault(config.dataDir, config.encryptionKeyHex);
	const auth = new PanelAuthService(vault, config.adminPasswordSeed);
	const docker = options?.dockerAdapter ?? new DockerodeAdapter({ dockerHost: config.dockerHost, socketPath: config.dockerSocketPath });
	const envService = new EnvVaultService(vault);
	const gitEngine = new GitDeployEngine(vault, envService, docker, { dryRunDocker: options?.dryRunDocker });
	gitEngine.setDefaultGitCredentialsProvider(() => auth.getDefaultGitCredentials());
	const cloudflare = new CloudflareTunnelService({
		vault,
		docker,
		gitEngine,
		panelPort: config.port,
		fetchImpl: options?.cloudflareFetch,
	});
	gitEngine.setCloudflareHooks({
		listDomains: (serviceId) => cloudflare.listDomains(serviceId),
		onServiceDeployed: (serviceId, containerIds, log) => cloudflare.attachServiceToTunnel(serviceId, containerIds, log),
		onServiceDeleted: (serviceId) => cloudflare.handleServiceDeleted(serviceId),
	});
	auth.setPulseProjectAccessChecker((username) => gitEngine.hasPulseUsernameAccess(username));
	const fileService = new FileBrowserService(gitEngine, docker, config.mountRoots);
	const metrics = new HostMetricsSampler(60);
	const serviceMetrics = new ServiceMetricsSampler(docker, gitEngine, metrics);
	const updater = new PanelUpdaterService(vault);
	const headlessSupervisor = new PulseHeadlessSupervisor(config);
	const pulseBridge = new PulseBridge({
		vault,
		daemonConfig: config,
		docker,
		gitEngine,
		internalBridgeToken: auth.internalBridgeToken,
		getServerSettings: () => auth.getServerSettings(),
		getSharedPulseUsernames: () => gitEngine.getAllAllowedPulseUsernames(auth.getPulseAdmins()),
	});

	const app = Fastify({ logger: config.logger, bodyLimit: 10 * 1024 * 1024 });
	await app.register(cors, { origin: true, credentials: true });
	await app.register(cookie);
	await app.register(multipart, { limits: { fileSize: 250 * 1024 * 1024 } });
	await app.register(websocket);

	await registerAuthRoutes(app, auth);
	await registerSetupRoutes(app, { config, auth, pulseBridge, headlessSupervisor });
	await registerUserRoutes(app, auth, gitEngine, {
		onSharesChanged: (usernames) => void pulseBridge.syncSharedUsers(usernames),
	});
	await registerSystemRoutes(app, { config, auth, docker, gitEngine, metrics, updater, pulseBridge, headlessSupervisor });
	await registerContainerRoutes(app, auth, docker, gitEngine);
	await registerResourceRoutes(app, auth, docker);
	await registerProjectRoutes(app, auth, gitEngine, {
		onSharesChanged: (usernames) => void pulseBridge.syncSharedUsers(usernames),
		serviceMetrics,
	});
	await registerCloudflareRoutes(app, auth, cloudflare, gitEngine, pulseBridge, {
		panelPort: config.port,
		headlessPort: config.pulseHeadlessPort,
	});
	await registerEnvRoutes(app, auth, envService, gitEngine);
	await registerFileRoutes(app, auth, fileService, gitEngine);
	await registerPulseRoutes(app, { config, auth, pulseBridge, headlessSupervisor });

	// Serve built Local Web UI SPA when available
	const webDistDir = resolveWebDistDir(config.webDistDir);
	if (webDistDir) {
		await app.register(fastifyStatic, {
			root: webDistDir,
			prefix: '/',
			wildcard: true,
			setHeaders: (res, filePath) => {
				if (filePath.endsWith('index.html')) {
					res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
				}
			},
		});
		app.setNotFoundHandler((req, reply) => {
			if (req.url.startsWith('/api/') || req.url.startsWith('/ws/') || req.url.startsWith('/assets/')) {
				return reply.code(404).send({ error: 'Not found' });
			}
			reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
			return reply.sendFile('index.html');
		});
	}

	pulseBridge.attachApp(app);

	return {
		app,
		config,
		vault,
		auth,
		docker,
		envService,
		gitEngine,
		fileService,
		cloudflare,
		pulseBridge,
		headlessSupervisor,
		async start(): Promise<string> {
			metrics.start(2000);
			const addr = await app.listen({ port: config.port, host: config.host });
			pulseBridge.start();
			if (config.autoPulseHeadless) {
				void headlessSupervisor.start();
			}
			return addr;
		},
		async stop(): Promise<void> {
			metrics.stop();
			pulseBridge.stop();
			headlessSupervisor.stop();
			await app.close();
		},
	};
}
