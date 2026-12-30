import crypto from 'node:crypto';
import type { ContainerLogChunk, ContainerStats, ContainerSummary, DockerHostInfo, FileEntry, ImageSummary, NetworkSummary, VolumeSummary } from '@xernerx/panel-shared';
import type { CreateContainerOptions, DockerAdapter, StreamHandle } from './adapter.js';

export class MockDockerAdapter implements DockerAdapter {
	public connected = true;
	public containers = new Map<string, ContainerSummary>();
	public logs = new Map<string, ContainerLogChunk[]>();
	public images = new Map<string, ImageSummary>();
	public volumes = new Map<string, VolumeSummary>();
	public networks = new Map<string, NetworkSummary>();
	public containerMeta = new Map<string, { exitCode: number; oomKilled?: boolean; restartPolicy?: string }>();
	/** Test helper: if set, the next created container immediately exits with this crash state. */
	public nextContainerCrash: { exitCode: number; oomKilled?: boolean; logs?: string[] } | null = null;

	constructor() {
		const id = '1111111111112222222222223333333333334444444444445555555555556666';
		this.containers.set(id, {
			id,
			shortId: id.slice(0, 12),
			name: 'demo-nginx',
			image: 'nginx:alpine',
			state: 'running',
			status: 'Up 2 hours',
			createdAt: new Date().toISOString(),
			ports: [{ privatePort: 80, publicPort: 8080, type: 'tcp' }],
			labels: {},
			networks: ['bridge'],
		});
		this.logs.set(id, [
			{ stream: 'stdout', line: 'nginx ready on :80', timestamp: new Date().toISOString() },
			{ stream: 'stderr', line: 'notice: worker process started', timestamp: new Date().toISOString() },
		]);
		this.images.set('sha256:aaaabbbbcccc', {
			id: 'sha256:aaaabbbbcccc',
			shortId: 'aaaabbbbcccc',
			repoTags: ['nginx:alpine'],
			sizeBytes: 42_000_000,
			createdAt: new Date().toISOString(),
		});
		this.volumes.set('panel_data', {
			name: 'panel_data',
			driver: 'local',
			mountpoint: '/var/lib/docker/volumes/panel_data/_data',
			labels: {},
		});
		this.networks.set('net-bridge', {
			id: 'net-bridge',
			shortId: 'net-bridge',
			name: 'bridge',
			driver: 'bridge',
			scope: 'local',
			internal: false,
			attachable: false,
			containersCount: 1,
			subnet: '172.17.0.0/16',
		});
	}

	public async getHostInfo(): Promise<DockerHostInfo> {
		if (!this.connected) {
			return {
				connected: false,
				error: 'Mock Docker offline',
				containersTotal: 0,
				containersRunning: 0,
				containersPaused: 0,
				containersStopped: 0,
				imagesCount: 0,
			};
		}
		const all = Array.from(this.containers.values());
		const running = all.filter((c) => c.state === 'running').length;
		return {
			connected: true,
			dockerVersion: '27.4.0-mock',
			apiVersion: '1.47',
			operatingSystem: 'Linux (Mock)',
			architecture: 'x86_64',
			cpus: 4,
			memoryTotalBytes: 8 * 1024 * 1024 * 1024,
			containersTotal: all.length,
			containersRunning: running,
			containersPaused: 0,
			containersStopped: all.length - running,
			imagesCount: this.images.size,
			socketPath: 'mock://docker',
		};
	}

	public async listContainers(all = true): Promise<ContainerSummary[]> {
		const list = Array.from(this.containers.values());
		return all ? list : list.filter((c) => c.state === 'running');
	}

	public async inspectContainer(id: string): Promise<Record<string, unknown>> {
		const c = this.containers.get(id);
		if (!c) throw new Error(`Container ${id} not found`);
		const meta = this.containerMeta.get(id);
		const running = c.state === 'running';
		return {
			Id: c.id,
			Name: `/${c.name}`,
			State: {
				Status: c.state,
				Running: running,
				Restarting: c.state === 'restarting',
				OOMKilled: Boolean(meta?.oomKilled),
				ExitCode: meta?.exitCode ?? 0,
			},
			RestartCount: 0,
			Config: { Image: c.image, Labels: c.labels },
		};
	}

	public async startContainer(id: string): Promise<void> {
		const c = this.containers.get(id);
		if (!c) throw new Error(`Container ${id} not found`);
		c.state = 'running';
		c.status = 'Up 1 second';
	}

	public async stopContainer(id: string): Promise<void> {
		const c = this.containers.get(id);
		if (!c) throw new Error(`Container ${id} not found`);
		c.state = 'exited';
		c.status = 'Exited (0) just now';
	}

	public async restartContainer(id: string): Promise<void> {
		await this.stopContainer(id);
		await this.startContainer(id);
	}

	public async killContainer(id: string): Promise<void> {
		await this.stopContainer(id);
	}

	public async removeContainer(id: string): Promise<void> {
		if (!this.containers.delete(id)) throw new Error(`Container ${id} not found`);
		this.logs.delete(id);
		this.containerMeta.delete(id);
	}

	public async renameContainer(id: string, newName: string): Promise<void> {
		const c = this.containers.get(id);
		if (!c) throw new Error(`Container ${id} not found`);
		c.name = newName;
	}

	public async updateContainerRestartPolicy(id: string, restartPolicy: 'no' | 'always' | 'unless-stopped' | 'on-failure'): Promise<void> {
		if (!this.containers.has(id)) throw new Error(`Container ${id} not found`);
		const prev = this.containerMeta.get(id) ?? { exitCode: 0 };
		this.containerMeta.set(id, { ...prev, restartPolicy });
	}

	public async createAndStartContainer(options: CreateContainerOptions): Promise<{ id: string }> {
		const id = crypto.randomBytes(32).toString('hex');
		const crash = this.nextContainerCrash;
		this.nextContainerCrash = null;

		const state = crash ? 'exited' : 'running';
		const status = crash ? `Exited (${crash.exitCode}) just now` : 'Up 1 second';

		this.containers.set(id, {
			id,
			shortId: id.slice(0, 12),
			name: options.name,
			image: options.image,
			state,
			status,
			createdAt: new Date().toISOString(),
			ports: (options.ports || []).map((p) => ({
				privatePort: p.containerPort,
				publicPort: p.hostPort,
				type: p.protocol || 'tcp',
			})),
			labels: options.labels || {},
			networks: options.networkName ? [options.networkName] : ['bridge'],
			projectId: options.labels?.['xernerx.panel.project'],
		});
		this.containerMeta.set(id, {
			exitCode: crash ? crash.exitCode : 0,
			oomKilled: Boolean(crash?.oomKilled),
			restartPolicy: options.restartPolicy,
		});
		const now = new Date().toISOString();
		if (crash?.logs?.length) {
			this.logs.set(
				id,
				crash.logs.map((line) => ({ stream: 'stderr' as const, line, timestamp: now }))
			);
		} else {
			this.logs.set(id, [{ stream: 'stdout', line: `Started ${options.name} (${options.image})`, timestamp: now }]);
		}
		return { id };
	}

	public async getContainerLogs(id: string, options?: { tail?: number }): Promise<ContainerLogChunk[]> {
		const list = this.logs.get(id) || [];
		return list.slice(-(options?.tail ?? 200));
	}

	public async streamContainerLogs(id: string, options: { tail?: number }, onChunk: (chunk: ContainerLogChunk) => void, onEnd: () => void): Promise<StreamHandle> {
		const initial = await this.getContainerLogs(id, options);
		for (const item of initial) onChunk(item);
		const timer = setInterval(() => {
			onChunk({ stream: 'stdout', line: `[mock] heartbeat ${id.slice(0, 8)}`, timestamp: new Date().toISOString() });
		}, 1000);
		return {
			close: () => {
				clearInterval(timer);
				onEnd();
			},
		};
	}

	public async getContainerStats(id: string): Promise<ContainerStats> {
		return {
			containerId: id,
			cpuPercent: 4.2,
			memoryUsageBytes: 64 * 1024 * 1024,
			memoryLimitBytes: 1024 * 1024 * 1024,
			memoryPercent: 6.25,
			networkRxBytes: 102400,
			networkTxBytes: 51200,
			blockReadBytes: 4096,
			blockWriteBytes: 2048,
			pids: 6,
			timestamp: new Date().toISOString(),
		};
	}

	public async streamContainerStats(id: string, onStats: (stats: ContainerStats) => void, onEnd: () => void): Promise<StreamHandle> {
		const send = async () => onStats(await this.getContainerStats(id));
		void send();
		const timer = setInterval(() => void send(), 1500);
		return {
			close: () => {
				clearInterval(timer);
				onEnd();
			},
		};
	}

	public async listImages(): Promise<ImageSummary[]> {
		return Array.from(this.images.values());
	}

	public async pullImage(imageRef: string): Promise<void> {
		const id = `sha256:${crypto.randomBytes(12).toString('hex')}`;
		this.images.set(id, {
			id,
			shortId: id.slice(7, 19),
			repoTags: [imageRef],
			sizeBytes: 25_000_000,
			createdAt: new Date().toISOString(),
		});
	}

	public async removeImage(id: string): Promise<void> {
		this.images.delete(id);
	}

	public async pruneImages(): Promise<{ spaceReclaimedBytes: number; deletedCount: number }> {
		return { spaceReclaimedBytes: 0, deletedCount: 0 };
	}

	public async listVolumes(): Promise<VolumeSummary[]> {
		return Array.from(this.volumes.values());
	}

	public async createVolume(name: string, labels?: Record<string, string>): Promise<VolumeSummary> {
		const v: VolumeSummary = {
			name,
			driver: 'local',
			mountpoint: `/var/lib/docker/volumes/${name}/_data`,
			labels: labels || {},
		};
		this.volumes.set(name, v);
		return v;
	}

	public async removeVolume(name: string): Promise<void> {
		this.volumes.delete(name);
	}

	public async pruneVolumes(): Promise<{ spaceReclaimedBytes: number; deletedCount: number }> {
		return { spaceReclaimedBytes: 0, deletedCount: 0 };
	}

	public async listNetworks(): Promise<NetworkSummary[]> {
		return Array.from(this.networks.values());
	}

	public async ensureNetwork(name: string): Promise<NetworkSummary> {
		for (const net of this.networks.values()) {
			if (net.name === name) return net;
		}
		const id = `net-${crypto.randomBytes(6).toString('hex')}`;
		const created: NetworkSummary = {
			id,
			shortId: id.slice(0, 12),
			name,
			driver: 'bridge',
			scope: 'local',
			internal: false,
			attachable: true,
			containersCount: 0,
			subnet: '172.24.0.0/16',
		};
		this.networks.set(id, created);
		return created;
	}

	public async connectContainerToNetwork(networkName: string, containerId: string): Promise<void> {
		const c = this.containers.get(containerId);
		if (c && !c.networks.includes(networkName)) {
			c.networks.push(networkName);
		}
	}

	public async disconnectContainerFromNetwork(networkName: string, containerId: string): Promise<void> {
		const c = this.containers.get(containerId);
		if (c) {
			c.networks = c.networks.filter((n) => n !== networkName);
		}
	}

	public async removeNetwork(id: string): Promise<void> {
		this.networks.delete(id);
	}

	public async listContainerFiles(_containerId: string, dirPath: string): Promise<FileEntry[]> {
		const prefix = dirPath.replace(/^\/+|\/+$/g, '');
		const now = new Date().toISOString();
		if (!prefix) {
			return [
				{ name: 'app', path: 'app', kind: 'directory', sizeBytes: 0, modifiedAt: now },
				{ name: 'etc', path: 'etc', kind: 'directory', sizeBytes: 0, modifiedAt: now },
			];
		}
		return [{ name: 'config.json', path: `${prefix}/config.json`, kind: 'file', sizeBytes: 16, modifiedAt: now }];
	}

	public async readContainerFile(): Promise<{ buffer: Buffer; sizeBytes: number }> {
		const buf = Buffer.from('{"mock":true}\n', 'utf8');
		return { buffer: buf, sizeBytes: buf.length };
	}

	public async writeContainerFile(): Promise<void> {}
	public async createContainerDir(): Promise<void> {}
	public async renameContainerPath(): Promise<void> {}
	public async deleteContainerPath(): Promise<void> {}
	public async putContainerArchive(): Promise<void> {}
	public async getContainerArchive(): Promise<Buffer> {
		// Minimal valid empty ustar tar (1024 zero bytes)
		return Buffer.alloc(1024, 0);
	}
}
