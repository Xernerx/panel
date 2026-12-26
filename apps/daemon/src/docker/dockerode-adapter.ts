import path from 'node:path';
import Docker from 'dockerode';
import type { ContainerLogChunk, ContainerStats, ContainerSummary, DockerHostInfo, FileEntry, ImageSummary, NetworkSummary, VolumeSummary } from '@xernerx/panel-shared';
import { demuxDockerLogBuffer, splitLogLines, type CreateContainerOptions, type DockerAdapter, type StreamHandle } from './adapter.js';

function buildSingleFileTar(filename: string, content: Buffer): Buffer {
	const nameBuf = Buffer.from(filename, 'utf8');
	if (nameBuf.length > 100) {
		throw new Error('Filename too long for tar header');
	}
	const header = Buffer.alloc(512, 0);
	nameBuf.copy(header, 0);
	header.write('0000644\0', 100, 'ascii');
	header.write('0000000\0', 108, 'ascii');
	header.write('0000000\0', 116, 'ascii');
	header.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
	header.write(
		Math.floor(Date.now() / 1000)
			.toString(8)
			.padStart(11, '0') + '\0',
		136,
		'ascii'
	);
	header.fill(0x20, 148, 156);
	header.write('0', 156, 'ascii');
	header.write('ustar\0', 257, 'ascii');
	header.write('00', 263, 'ascii');

	let checksum = 0;
	for (let i = 0; i < 512; i += 1) checksum += header[i]!;
	header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');

	const padLen = (512 - (content.length % 512)) % 512;
	return Buffer.concat([header, content, Buffer.alloc(padLen, 0), Buffer.alloc(1024, 0)]);
}

function demuxDockerRawStreams(buf: Buffer): { stdout: Buffer; stderr: Buffer } {
	if (buf.length === 0) return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
	const stdoutChunks: Buffer[] = [];
	const stderrChunks: Buffer[] = [];
	let offset = 0;
	let parsedFrames = 0;

	while (offset + 8 <= buf.length) {
		const streamType = buf[offset];
		const zero1 = buf[offset + 1];
		const zero2 = buf[offset + 2];
		const zero3 = buf[offset + 3];
		const payloadLen = buf.readUInt32BE(offset + 4);
		if ((streamType === 1 || streamType === 2 || streamType === 0) && zero1 === 0 && zero2 === 0 && zero3 === 0 && offset + 8 + payloadLen <= buf.length) {
			const slice = buf.subarray(offset + 8, offset + 8 + payloadLen);
			if (streamType === 2) stderrChunks.push(slice);
			else stdoutChunks.push(slice);
			offset += 8 + payloadLen;
			parsedFrames += 1;
		} else {
			break;
		}
	}

	if (parsedFrames === 0) return { stdout: buf, stderr: Buffer.alloc(0) };
	if (offset < buf.length) stdoutChunks.push(buf.subarray(offset));
	return { stdout: Buffer.concat(stdoutChunks), stderr: Buffer.concat(stderrChunks) };
}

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

	public async inspectContainer(id: string, options?: { size?: boolean }): Promise<Record<string, unknown>> {
		const container = this.docker.getContainer(id);
		const inspected = options?.size ? await (container.inspect as unknown as (opts: { size: boolean }) => Promise<unknown>)({ size: true }) : await container.inspect();
		return inspected as Record<string, unknown>;
	}

	public async startContainer(id: string): Promise<void> {
		await this.docker.getContainer(id).start();
	}

	public async stopContainer(id: string, timeoutSeconds = 3): Promise<void> {
		await this.docker.getContainer(id).stop({ t: timeoutSeconds });
	}

	public async restartContainer(id: string, timeoutSeconds = 3): Promise<void> {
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
				Init: true,
				PortBindings: portBindings,
				Binds: binds.length > 0 ? binds : undefined,
				RestartPolicy: { Name: options.restartPolicy || 'unless-stopped' },
				NetworkMode: options.networkName || undefined,
				ExtraHosts: options.extraHosts && options.extraHosts.length > 0 ? options.extraHosts : undefined,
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

	private async execRaw(containerId: string, cmd: string[]): Promise<{ stdout: Buffer; stderr: Buffer; exitCode: number }> {
		const container = this.docker.getContainer(containerId);
		const exec = await container.exec({
			Cmd: cmd,
			AttachStdout: true,
			AttachStderr: true,
		});
		const stream = (await exec.start({ hijack: true, stdin: false })) as unknown as NodeJS.ReadableStream;
		const chunks: Buffer[] = [];
		await new Promise<void>((resolve, reject) => {
			stream.on('data', (chunk: Buffer | string) => {
				chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
			});
			stream.on('error', reject);
			stream.on('end', () => resolve());
		});
		const inspected = await exec.inspect();
		const { stdout, stderr } = demuxDockerRawStreams(Buffer.concat(chunks));
		return { stdout, stderr, exitCode: inspected.ExitCode ?? 0 };
	}

	public async listContainerFiles(containerId: string, dirPath: string): Promise<FileEntry[]> {
		const absDir = '/' + dirPath.replace(/^\/+/, '');
		const script = [
			'cd "$1" 2>/dev/null || exit 2',
			'for f in .* *; do',
			'  [ "$f" = "." ] || [ "$f" = ".." ] && continue',
			'  [ -e "$f" ] || [ -L "$f" ] || continue',
			'  if [ -L "$f" ]; then',
			'    if [ -d "$f" ]; then k=d; else k=l; fi; s=0',
			'  elif [ -d "$f" ]; then',
			'    k=d; s=0',
			'  else',
			'    k=f; s=$(stat -c "%s" "$f" 2>/dev/null || ls -ln "$f" 2>/dev/null | awk "{print \\$5}" || echo 0)',
			'  fi',
			'  printf "%s\\t%s\\t%s\\n" "$k" "$s" "$f"',
			'done',
		].join('\n');

		const res = await this.execRaw(containerId, ['sh', '-c', script, '_', absDir]);
		if (res.exitCode !== 0) {
			throw new Error(res.stderr.toString('utf8').trim() || `Unable to list "${absDir}" inside container`);
		}

		const normalizedPrefix = dirPath.replace(/^\/+|\/+$/g, '');
		const now = new Date().toISOString();
		const entries: FileEntry[] = [];

		for (const line of res.stdout.toString('utf8').split(/\r?\n/)) {
			if (!line) continue;
			const firstTab = line.indexOf('\t');
			const secondTab = firstTab >= 0 ? line.indexOf('\t', firstTab + 1) : -1;
			if (firstTab < 0 || secondTab < 0) continue;
			const kindCode = line.slice(0, firstTab);
			const sizeRaw = line.slice(firstTab + 1, secondTab);
			const name = line.slice(secondTab + 1);
			if (!name || name === '.' || name === '..') continue;
			const entryPath = normalizedPrefix ? `${normalizedPrefix}/${name}` : name;
			entries.push({
				name,
				path: entryPath,
				kind: kindCode === 'd' ? 'directory' : kindCode === 'l' ? 'symlink' : 'file',
				sizeBytes: kindCode === 'd' ? 0 : Number.parseInt(sizeRaw, 10) || 0,
				modifiedAt: now,
			});
		}

		entries.sort((a, b) => {
			if (a.kind === 'directory' && b.kind !== 'directory') return -1;
			if (a.kind !== 'directory' && b.kind === 'directory') return 1;
			return a.name.localeCompare(b.name);
		});
		return entries;
	}

	public async readContainerFile(containerId: string, filePath: string): Promise<{ buffer: Buffer; sizeBytes: number }> {
		const absPath = '/' + filePath.replace(/^\/+/, '');
		const sizeCheck = await this.execRaw(containerId, ['sh', '-c', '[ -f "$1" ] || exit 2; stat -c "%s" "$1" 2>/dev/null || ls -ln "$1" | awk "{print \\$5}"', '_', absPath]);
		if (sizeCheck.exitCode !== 0) {
			throw new Error(`File "${absPath}" not found inside container`);
		}
		const sizeBytes = Number.parseInt(sizeCheck.stdout.toString('utf8').trim(), 10) || 0;
		if (sizeBytes > 25 * 1024 * 1024) {
			return { buffer: Buffer.alloc(0), sizeBytes };
		}
		const read = await this.execRaw(containerId, ['cat', absPath]);
		if (read.exitCode !== 0) {
			throw new Error(read.stderr.toString('utf8').trim() || `Failed to read "${absPath}"`);
		}
		return { buffer: read.stdout, sizeBytes: read.stdout.length };
	}

	public async writeContainerFile(containerId: string, filePath: string, content: Buffer): Promise<void> {
		const absPath = '/' + filePath.replace(/^\/+/, '');
		const parentDir = path.posix.dirname(absPath);
		const baseName = path.posix.basename(absPath);
		if (!baseName || baseName === '/' || baseName === '.') {
			throw new Error('Invalid container file path');
		}
		await this.execRaw(containerId, ['mkdir', '-p', parentDir]).catch(() => {});
		const tarBuf = buildSingleFileTar(baseName, content);
		await this.docker.getContainer(containerId).putArchive(tarBuf, { path: parentDir });
	}

	public async createContainerDir(containerId: string, dirPath: string): Promise<void> {
		const absPath = '/' + dirPath.replace(/^\/+/, '');
		const res = await this.execRaw(containerId, ['mkdir', '-p', absPath]);
		if (res.exitCode !== 0) {
			throw new Error(res.stderr.toString('utf8').trim() || `Failed to create folder "${absPath}"`);
		}
	}

	public async renameContainerPath(containerId: string, fromPath: string, toPath: string): Promise<void> {
		const fromAbs = '/' + fromPath.replace(/^\/+/, '');
		const toAbs = '/' + toPath.replace(/^\/+/, '');
		const res = await this.execRaw(containerId, ['mv', fromAbs, toAbs]);
		if (res.exitCode !== 0) {
			throw new Error(res.stderr.toString('utf8').trim() || `Failed to rename "${fromAbs}"`);
		}
	}

	public async deleteContainerPath(containerId: string, targetPath: string): Promise<void> {
		const absPath = '/' + targetPath.replace(/^\/+/, '').replace(/\/+$/, '');
		if (absPath === '/' || !absPath) {
			throw new Error('Cannot delete container root directory');
		}
		const res = await this.execRaw(containerId, ['rm', '-rf', absPath]);
		if (res.exitCode !== 0) {
			throw new Error(res.stderr.toString('utf8').trim() || `Failed to delete "${absPath}"`);
		}
	}

	public async putContainerArchive(containerId: string, targetDir: string, tarBuffer: Buffer): Promise<void> {
		const absDir = '/' + targetDir.replace(/^\/+/, '');
		await this.execRaw(containerId, ['mkdir', '-p', absDir]).catch(() => {});
		await this.docker.getContainer(containerId).putArchive(tarBuffer, { path: absDir });
	}

	public async getContainerArchive(containerId: string, targetPath: string): Promise<Buffer> {
		const absPath = '/' + targetPath.replace(/^\/+/, '');
		const stream = (await this.docker.getContainer(containerId).getArchive({ path: absPath })) as unknown as NodeJS.ReadableStream;
		const chunks: Buffer[] = [];
		await new Promise<void>((resolve, reject) => {
			stream.on('data', (chunk: Buffer | string) => {
				chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
			});
			stream.on('error', reject);
			stream.on('end', () => resolve());
		});
		return Buffer.concat(chunks);
	}
}
