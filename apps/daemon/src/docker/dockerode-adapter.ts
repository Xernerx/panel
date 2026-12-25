import Docker from 'dockerode';
import type { ContainerLogChunk, ContainerStats, ContainerSummary, DockerHostInfo, ImageSummary, NetworkSummary, VolumeSummary } from '@xernerx/panel-shared';
import { demuxDockerLogBuffer, splitLogLines, type CreateContainerOptions, type DockerAdapter, type StreamHandle } from './adapter.js';

function createDockerClient(options?: { dockerHost?: string; socketPath?: string }): { docker: Docker; socketLabel: string } {
	if (options?.dockerHost) {
		try {
			const url = new URL(options.dockerHost);
			if (url.protocol === 'unix:') {
				return { docker: new Docker({ socketPath: url.pathname }), socketLabel: url.pathname };
			}
			if (url.protocol === 'npipe:') {
				return { docker: new Docker({ socketPath: url.pathname }), socketLabel: options.dockerHost };
			}
			return {
				docker: new Docker({
					protocol: url.protocol === 'https:' ? 'https' : 'http',
					host: url.hostname,
					port: Number(url.port || (url.protocol === 'https:' ? 2376 : 2375)),
				}),
				socketLabel: options.dockerHost,
			};
		} catch {
			return { docker: new Docker({ socketPath: options.dockerHost }), socketLabel: options.dockerHost };
		}
	}
	const defaultSocket = options?.socketPath || (process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock');
	return { docker: new Docker({ socketPath: defaultSocket }), socketLabel: defaultSocket };
}

function computeStats(containerId: string, raw: Record<string, unknown>): ContainerStats {
	const cpuStats = (raw.cpu_stats || {}) as {
		cpu_usage?: { total_usage?: number; percpu_usage?: number[] };
		system_cpu_usage?: number;
		online_cpus?: number;
	};
	const preCpuStats = (raw.precpu_stats || {}) as {
		cpu_usage?: { total_usage?: number };
		system_cpu_usage?: number;
	};

	const cpuDelta = (cpuStats.cpu_usage?.total_usage ?? 0) - (preCpuStats.cpu_usage?.total_usage ?? 0);
	const systemDelta = (cpuStats.system_cpu_usage ?? 0) - (preCpuStats.system_cpu_usage ?? 0);
	const cpuCount = cpuStats.online_cpus || cpuStats.cpu_usage?.percpu_usage?.length || 1;
	const cpuPercent = systemDelta > 0 && cpuDelta > 0 ? Math.round((cpuDelta / systemDelta) * cpuCount * 100 * 100) / 100 : 0;

	const memStats = (raw.memory_stats || {}) as { usage?: number; limit?: number; stats?: { cache?: number; inactive_file?: number } };
	const cache = memStats.stats?.inactive_file ?? memStats.stats?.cache ?? 0;
	const memoryUsageBytes = Math.max(0, (memStats.usage ?? 0) - cache);
	const memoryLimitBytes = memStats.limit ?? 0;
	const memoryPercent = memoryLimitBytes > 0 ? Math.round((memoryUsageBytes / memoryLimitBytes) * 100 * 100) / 100 : 0;

	const networks = (raw.networks || {}) as Record<string, { rx_bytes?: number; tx_bytes?: number }>;
	let networkRxBytes = 0;
	let networkTxBytes = 0;
	for (const iface of Object.values(networks)) {
		networkRxBytes += iface.rx_bytes ?? 0;
		networkTxBytes += iface.tx_bytes ?? 0;
	}

	const blkio = (raw.blkio_stats as { io_service_bytes_recursive?: Array<{ op?: string; value?: number }> } | undefined)?.io_service_bytes_recursive || [];
	let blockReadBytes = 0;
	let blockWriteBytes = 0;
	for (const entry of blkio) {
		const op = (entry.op || '').toLowerCase();
		if (op === 'read') blockReadBytes += entry.value ?? 0;
		if (op === 'write') blockWriteBytes += entry.value ?? 0;
	}

	const pids = (raw.pids_stats as { current?: number } | undefined)?.current ?? 0;

	return {
		containerId,
		cpuPercent,
		memoryUsageBytes,
		memoryLimitBytes,
		memoryPercent,
		networkRxBytes,
		networkTxBytes,
		blockReadBytes,
		blockWriteBytes,
		pids,
		timestamp: new Date().toISOString(),
	};
}

export class DockerodeAdapter implements DockerAdapter {
	private readonly docker: Docker;
	private readonly socketLabel: string;

	constructor(options?: { dockerHost?: string; socketPath?: string }) {
		const created = createDockerClient(options);
		this.docker = created.docker;
		this.socketLabel = created.socketLabel;
	}

	public async getHostInfo(): Promise<DockerHostInfo> {
		try {
			const [info, version] = await Promise.all([this.docker.info(), this.docker.version()]);
			return {
				connected: true,
				dockerVersion: version.Version,
				apiVersion: version.ApiVersion,
				operatingSystem: info.OperatingSystem,
				architecture: info.Architecture,
				cpus: info.NCPU,
				memoryTotalBytes: info.MemTotal,
				containersTotal: info.Containers ?? 0,
				containersRunning: info.ContainersRunning ?? 0,
				containersPaused: info.ContainersPaused ?? 0,
				containersStopped: info.ContainersStopped ?? 0,
				imagesCount: info.Images ?? 0,
				socketPath: this.socketLabel,
			};
		} catch (err) {
			return {
				connected: false,
				error: err instanceof Error ? err.message : 'Unable to connect to Docker daemon',
				containersTotal: 0,
				containersRunning: 0,
				containersPaused: 0,
				containersStopped: 0,
				imagesCount: 0,
				socketPath: this.socketLabel,
			};
		}
	}

	public async listContainers(all = true): Promise<ContainerSummary[]> {
		const list = await this.docker.listContainers({ all });
		return list.map((c) => {
			const rawName = c.Names?.[0] || c.Id.slice(0, 12);
			const labels = c.Labels || {};
			return {
				id: c.Id,
				shortId: c.Id.slice(0, 12),
				name: rawName.replace(/^\//, ''),
				image: c.Image,
				imageId: c.ImageID,
				command: c.Command,
				state: c.State,
				status: c.Status,
				createdAt: new Date((c.Created ?? 0) * 1000).toISOString(),
				ports: (c.Ports || []).map((p) => ({
					ip: p.IP,
					privatePort: p.PrivatePort,
					publicPort: p.PublicPort,
					type: p.Type || 'tcp',
				})),
				labels,
				networks: Object.keys(c.NetworkSettings?.Networks || {}),
				projectId: labels['xernerx.panel.project'] || labels['com.docker.compose.project'],
			};
		});
	}

	public async inspectContainer(id: string): Promise<Record<string, unknown>> {
		const inspected = await this.docker.getContainer(id).inspect();
		return inspected as unknown as Record<string, unknown>;
	}

	public async startContainer(id: string): Promise<void> {
		await this.docker.getContainer(id).start();
	}

	public async stopContainer(id: string, timeoutSeconds = 10): Promise<void> {
		await this.docker.getContainer(id).stop({ t: timeoutSeconds });
	}

	public async restartContainer(id: string, timeoutSeconds = 10): Promise<void> {
		await this.docker.getContainer(id).restart({ t: timeoutSeconds });
	}

	public async killContainer(id: string): Promise<void> {
		await this.docker.getContainer(id).kill();
	}

	public async removeContainer(id: string, force = false): Promise<void> {
		await this.docker.getContainer(id).remove({ force, v: false });
	}

	public async createAndStartContainer(options: CreateContainerOptions): Promise<{ id: string }> {
		const exposedPorts: Record<string, Record<string, never>> = {};
		const portBindings: Record<string, Array<{ HostPort: string }>> = {};

		for (const p of options.ports || []) {
			const key = `${p.containerPort}/${p.protocol || 'tcp'}`;
			exposedPorts[key] = {};
			portBindings[key] = [{ HostPort: String(p.hostPort) }];
		}

		const binds = (options.volumes || []).map((v) => `${v.source}:${v.target}${v.readOnly ? ':ro' : ''}`);
		const env = Object.entries(options.env || {}).map(([k, v]) => `${k}=${v}`);

		const container = await this.docker.createContainer({
			name: options.name,
			Image: options.image,
			Cmd: options.command && options.command.length > 0 ? options.command : undefined,
			Env: env,
			Labels: options.labels,
			ExposedPorts: exposedPorts,
			HostConfig: {
				PortBindings: portBindings,
				Binds: binds.length > 0 ? binds : undefined,
				RestartPolicy: { Name: options.restartPolicy || 'unless-stopped' },
				NetworkMode: options.networkName || undefined,
			},
			NetworkingConfig: options.networkName
				? {
						EndpointsConfig: {
							[options.networkName]: {
								Aliases: options.networkAliases && options.networkAliases.length > 0 ? options.networkAliases : undefined,
							},
						},
					}
				: undefined,
		});
		await container.start();
		return { id: container.id };
	}

	public async getContainerLogs(id: string, options?: { tail?: number; timestamps?: boolean }): Promise<ContainerLogChunk[]> {
		const raw = await this.docker.getContainer(id).logs({
			stdout: true,
			stderr: true,
			follow: false,
			tail: options?.tail ?? 200,
			timestamps: options?.timestamps ?? true,
		});
		const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
		return splitLogLines(demuxDockerLogBuffer(buf));
	}

	public async streamContainerLogs(
		id: string,
		options: { tail?: number; timestamps?: boolean },
		onChunk: (chunk: ContainerLogChunk) => void,
		onEnd: (error?: string) => void
	): Promise<StreamHandle> {
		const stream = (await this.docker.getContainer(id).logs({
			stdout: true,
			stderr: true,
			follow: true,
			tail: options.tail ?? 100,
			timestamps: options.timestamps ?? true,
		})) as unknown as NodeJS.ReadableStream & { destroy?: () => void };

		let closed = false;

		stream.on('data', (chunk: Buffer | string) => {
			if (closed) return;
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
			const lines = splitLogLines(demuxDockerLogBuffer(buf));
			for (const line of lines) {
				onChunk(line);
			}
		});

		stream.on('error', (err: Error) => {
			if (closed) return;
			closed = true;
			onEnd(err.message);
		});

		stream.on('end', () => {
			if (closed) return;
			closed = true;
			onEnd();
		});

		return {
			close: () => {
				if (closed) return;
				closed = true;
				try {
					stream.destroy?.();
				} catch {
					// ignore
				}
			},
		};
	}

	public async getContainerStats(id: string): Promise<ContainerStats> {
		const raw = (await this.docker.getContainer(id).stats({ stream: false })) as unknown as Record<string, unknown>;
		return computeStats(id, raw);
	}

	public async streamContainerStats(id: string, onStats: (stats: ContainerStats) => void, onEnd: (error?: string) => void): Promise<StreamHandle> {
		const stream = (await this.docker.getContainer(id).stats({ stream: true })) as unknown as NodeJS.ReadableStream & { destroy?: () => void };
		let closed = false;
		let buffer = '';

		stream.on('data', (chunk: Buffer | string) => {
			if (closed) return;
			buffer += chunk.toString('utf8');
			const parts = buffer.split('\n');
			buffer = parts.pop() ?? '';
			for (const line of parts) {
				const trimmed = line.trim();
				if (!trimmed) continue;
				try {
					const parsed = JSON.parse(trimmed) as Record<string, unknown>;
					onStats(computeStats(id, parsed));
				} catch {
					// ignore partial frame
				}
			}
		});

		stream.on('error', (err: Error) => {
			if (closed) return;
			closed = true;
			onEnd(err.message);
		});

		stream.on('end', () => {
			if (closed) return;
			closed = true;
			onEnd();
		});

		return {
			close: () => {
				if (closed) return;
				closed = true;
				try {
					stream.destroy?.();
				} catch {
					// ignore
				}
			},
		};
	}

	public async listImages(): Promise<ImageSummary[]> {
		const list = await this.docker.listImages({ all: false });
		return list.map((img) => ({
			id: img.Id,
			shortId: img.Id.replace(/^sha256:/, '').slice(0, 12),
			repoTags: img.RepoTags && img.RepoTags.length > 0 ? img.RepoTags : ['<none>:<none>'],
			sizeBytes: img.Size ?? 0,
			createdAt: new Date((img.Created ?? 0) * 1000).toISOString(),
			containers: img.Containers,
		}));
	}

	public async pullImage(imageRef: string): Promise<void> {
		const stream = await this.docker.pull(imageRef);
		await new Promise<void>((resolve, reject) => {
			this.docker.modem.followProgress(stream, (err: Error | null) => {
				if (err) reject(err);
				else resolve();
			});
		});
	}

	public async removeImage(id: string, force = false): Promise<void> {
		await this.docker.getImage(id).remove({ force });
	}

	public async pruneImages(): Promise<{ spaceReclaimedBytes: number; deletedCount: number }> {
		const res = await this.docker.pruneImages();
		return {
			spaceReclaimedBytes: res.SpaceReclaimed ?? 0,
			deletedCount: res.ImagesDeleted?.length ?? 0,
		};
	}

	public async listVolumes(): Promise<VolumeSummary[]> {
		const res = await this.docker.listVolumes();
		return (res.Volumes || []).map((v) => ({
			name: v.Name,
			driver: v.Driver,
			mountpoint: v.Mountpoint,
			createdAt: (v as unknown as { CreatedAt?: string }).CreatedAt,
			labels: v.Labels || {},
			scope: v.Scope,
		}));
	}

	public async createVolume(name: string, labels?: Record<string, string>): Promise<VolumeSummary> {
		const v = (await this.docker.createVolume({ Name: name, Labels: labels })) as unknown as {
			Name: string;
			Driver: string;
			Mountpoint: string;
			Labels?: Record<string, string>;
			Scope?: string;
		};
		return {
			name: v.Name,
			driver: v.Driver || 'local',
			mountpoint: v.Mountpoint || '',
			labels: v.Labels || {},
			scope: v.Scope,
		};
	}

	public async removeVolume(name: string, force = false): Promise<void> {
		await this.docker.getVolume(name).remove({ force });
	}

	public async pruneVolumes(): Promise<{ spaceReclaimedBytes: number; deletedCount: number }> {
		const res = await this.docker.pruneVolumes();
		return {
			spaceReclaimedBytes: res.SpaceReclaimed ?? 0,
			deletedCount: res.VolumesDeleted?.length ?? 0,
		};
	}

	public async listNetworks(): Promise<NetworkSummary[]> {
		const list = await this.docker.listNetworks();
		return list.map((n) => ({
			id: n.Id,
			shortId: n.Id.slice(0, 12),
			name: n.Name,
			driver: n.Driver || 'bridge',
			scope: n.Scope || 'local',
			internal: Boolean(n.Internal),
			attachable: Boolean(n.Attachable),
			containersCount: Object.keys(n.Containers || {}).length,
			subnet: n.IPAM?.Config?.[0]?.Subnet,
		}));
	}

	public async ensureNetwork(name: string, labels?: Record<string, string>): Promise<NetworkSummary> {
		const existing = (await this.listNetworks()).find((n) => n.name === name);
		if (existing) return existing;
		try {
			await this.docker.createNetwork({
				Name: name,
				Driver: 'bridge',
				Attachable: true,
				CheckDuplicate: true,
				Labels: {
					'xernerx.panel.managed': 'true',
					...(labels || {}),
				},
			});
		} catch (err) {
			// Handle concurrent creation race cleanly
			const retry = (await this.listNetworks()).find((n) => n.name === name);
			if (retry) return retry;
			throw err;
		}
		const created = (await this.listNetworks()).find((n) => n.name === name);
		if (!created) throw new Error(`Failed to create Docker network "${name}"`);
		return created;
	}

	public async connectContainerToNetwork(networkName: string, containerId: string, aliases?: string[]): Promise<void> {
		try {
			await this.docker.getNetwork(networkName).connect({
				Container: containerId,
				EndpointConfig: aliases && aliases.length > 0 ? { Aliases: aliases } : undefined,
			});
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (msg.toLowerCase().includes('already exists') || msg.toLowerCase().includes('already connected')) {
				return;
			}
			throw err;
		}
	}

	public async removeNetwork(id: string): Promise<void> {
		await this.docker.getNetwork(id).remove();
	}
}
