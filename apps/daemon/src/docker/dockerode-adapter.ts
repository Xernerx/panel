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

	public async renameContainer(id: string, newName: string): Promise<void> {
		await this.docker.getContainer(id).rename({ name: newName });
	}

	public async updateContainerRestartPolicy(id: string, restartPolicy: 'no' | 'always' | 'unless-stopped' | 'on-failure'): Promise<void> {
		await this.docker.getContainer(id).update({
			RestartPolicy: { Name: restartPolicy },
		});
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

	private formatDockerLifecycleEvent(
		raw: { Action?: string; time?: number; timeNano?: number; Actor?: { Attributes?: Record<string, string> } },
		state: { seenDie: boolean; pendingOomAtMs: number | null }
	): ContainerLogChunk | null {
		const action = raw.Action;
		if (!action) return null;
		const tsMs =
			typeof raw.timeNano === 'number' && raw.timeNano > 0
				? Math.floor(raw.timeNano / 1_000_000)
				: typeof raw.time === 'number' && raw.time > 0
					? raw.time * 1000
					: Date.now();
		const timestamp = new Date(tsMs).toISOString();
		const attrs = raw.Actor?.Attributes || {};

		if (action === 'oom') {
			state.pendingOomAtMs = tsMs;
			return {
				stream: 'stderr',
				timestamp,
				line: 'CRITICAL · Container killed by OOM (Out of Memory)',
				event: { kind: 'oom', oomKilled: true },
			};
		}

		if (action === 'die') {
			state.seenDie = true;
			const exitCode = Number.parseInt(attrs.exitCode ?? '0', 10);
			const safeExitCode = Number.isFinite(exitCode) ? exitCode : 0;
			const restarting = attrs.restarting === 'true';
			const execDuration = attrs.execDuration !== undefined ? Number.parseFloat(attrs.execDuration) : undefined;
			const execDurationSec = execDuration !== undefined && Number.isFinite(execDuration) ? execDuration : undefined;
			const oomKilled = state.pendingOomAtMs !== null && Math.abs(tsMs - state.pendingOomAtMs) <= 3000;
			state.pendingOomAtMs = null;

			const durText = execDurationSec !== undefined ? ` after ${execDurationSec}s` : '';
			const restartText = restarting ? ' — Docker will restart container' : '';

			if (oomKilled) {
				return {
					stream: 'stderr',
					timestamp,
					line: `CRITICAL · Process killed by OOM (exit code ${safeExitCode})${durText}${restartText}`,
					event: { kind: 'oom', exitCode: safeExitCode, oomKilled: true, restarting, execDurationSec },
				};
			}
			if (safeExitCode !== 0) {
				return {
					stream: 'stderr',
					timestamp,
					line: `CRITICAL · Process crashed (exit code ${safeExitCode})${durText}${restartText}`,
					event: { kind: 'crash', exitCode: safeExitCode, restarting, execDurationSec },
				};
			}
			return {
				stream: 'system',
				timestamp,
				line: `Process exited cleanly (exit code 0)${durText}${restartText}`,
				event: { kind: 'exit', exitCode: 0, restarting, execDurationSec },
			};
		}

		if (action === 'start') {
			const isRestart = state.seenDie;
			return {
				stream: 'system',
				timestamp,
				line: isRestart ? 'Process restarted by Docker' : 'Container started',
				event: { kind: isRestart ? 'restart' : 'start' },
			};
		}

		if (action === 'stop') {
			return {
				stream: 'system',
				timestamp,
				line: 'Container stopped',
				event: { kind: 'stop' },
			};
		}

		return null;
	}

	private async fetchHistoricalContainerEvents(id: string, sinceSec: number, untilSec: number): Promise<ContainerLogChunk[]> {
		if (untilSec < sinceSec) return [];
		try {
			const stream = (await this.docker.getEvents({
				since: sinceSec,
				until: untilSec,
				filters: JSON.stringify({
					type: ['container'],
					container: [id],
					event: ['start', 'die', 'oom', 'stop'],
				}),
			})) as unknown as NodeJS.ReadableStream & { destroy?: () => void };

			return await new Promise<ContainerLogChunk[]>((resolve) => {
				const rawEvents: Array<{ Action?: string; time?: number; timeNano?: number; Actor?: { Attributes?: Record<string, string> } }> = [];
				let buf = '';
				let settled = false;

				const finish = () => {
					if (settled) return;
					settled = true;
					clearTimeout(timeout);
					const state = { seenDie: false, pendingOomAtMs: null as number | null };
					const chunks: ContainerLogChunk[] = [];
					for (const ev of rawEvents) {
						const mapped = this.formatDockerLifecycleEvent(ev, state);
						if (!mapped) continue;
						// Collapse standalone 'oom' immediately followed by oom-enriched 'die'
						if (mapped.event?.kind === 'oom' && mapped.event.exitCode !== undefined && chunks[chunks.length - 1]?.event?.kind === 'oom' && chunks[chunks.length - 1]?.event?.exitCode === undefined) {
							chunks.pop();
						}
						chunks.push(mapped);
					}
					resolve(chunks);
				};

				const timeout = setTimeout(() => {
					try {
						stream.destroy?.();
					} catch {
						// ignore
					}
					finish();
				}, 2500);

				stream.on('data', (chunk: Buffer | string) => {
					buf += chunk.toString('utf8');
					const parts = buf.split('\n');
					buf = parts.pop() ?? '';
					for (const line of parts) {
						const trimmed = line.trim();
						if (!trimmed) continue;
						try {
							rawEvents.push(JSON.parse(trimmed));
						} catch {
							// ignore malformed event frame
						}
					}
				});
				stream.on('end', finish);
				stream.on('error', finish);
			});
		} catch {
			return [];
		}
	}

	private mergeLogsAndEvents(
		logs: ContainerLogChunk[],
		events: ContainerLogChunk[],
		inspectData: Docker.ContainerInspectInfo | null
	): ContainerLogChunk[] {
		const mergedEvents = [...events];

		// Fallback boundary synthesis from container inspect when Docker's event ring buffer evicted older restarts
		if (inspectData && logs.length > 0) {
			const state = inspectData.State || {};
			const restartCount = Number(inspectData.RestartCount ?? 0);
			const firstLogMs = Date.parse(logs[0]!.timestamp);
			const lastLogMs = Date.parse(logs[logs.length - 1]!.timestamp);
			const startedMs = state.StartedAt ? Date.parse(state.StartedAt) : NaN;
			const finishedMs = state.FinishedAt && !state.FinishedAt.startsWith('0001-') ? Date.parse(state.FinishedAt) : NaN;

			if (restartCount > 0 && !Number.isNaN(startedMs) && !Number.isNaN(firstLogMs) && startedMs > firstLogMs + 500 && startedMs <= lastLogMs + 2000) {
				const hasNearbyStart = mergedEvents.some(
					(e) => (e.event?.kind === 'start' || e.event?.kind === 'restart') && Math.abs(Date.parse(e.timestamp) - startedMs) <= 3000
				);
				if (!hasNearbyStart) {
					if (!Number.isNaN(finishedMs) && finishedMs >= firstLogMs && finishedMs <= startedMs) {
						const exitCode = typeof state.ExitCode === 'number' ? state.ExitCode : 0;
						const oom = Boolean(state.OOMKilled);
						mergedEvents.push({
							stream: oom || exitCode !== 0 ? 'stderr' : 'system',
							timestamp: new Date(finishedMs).toISOString(),
							line: oom
								? `CRITICAL · Process killed by OOM (exit code ${exitCode}) — Docker restarted container`
								: exitCode !== 0
									? `CRITICAL · Process crashed (exit code ${exitCode}) — Docker restarted container`
									: 'Process exited cleanly (exit code 0) — Docker restarted container',
							event: { kind: oom ? 'oom' : exitCode !== 0 ? 'crash' : 'exit', exitCode, oomKilled: oom || undefined, restarting: true },
						});
					}
					mergedEvents.push({
						stream: 'system',
						timestamp: new Date(startedMs).toISOString(),
						line: 'Process restarted by Docker',
						event: { kind: 'restart' },
					});
				}
			}
		}

		// Only keep historical lifecycle events relevant to the fetched log window
		let scopedEvents = mergedEvents;
		if (logs.length > 0) {
			const firstLogMs = Date.parse(logs[0]!.timestamp);
			if (!Number.isNaN(firstLogMs)) {
				scopedEvents = mergedEvents.filter((e) => {
					const t = Date.parse(e.timestamp);
					return Number.isNaN(t) || t >= firstLogMs - 2000;
				});
			}
		}

		const priority = (c: ContainerLogChunk): number => {
			if (!c.event) return 1;
			if (c.event.kind === 'start' || c.event.kind === 'restart') return 0;
			return 2; // exit/crash/oom/stop right after the run's last line
		};

		return [...logs, ...scopedEvents]
			.map((item, idx) => ({ item, idx, ts: Date.parse(item.timestamp) }))
			.sort((a, b) => {
				const aValid = !Number.isNaN(a.ts);
				const bValid = !Number.isNaN(b.ts);
				if (aValid && bValid && a.ts !== b.ts) return a.ts - b.ts;
				const pDiff = priority(a.item) - priority(b.item);
				if (pDiff !== 0) return pDiff;
				return a.idx - b.idx;
			})
			.map((entry) => entry.item);
	}

	public async getContainerLogs(id: string, options?: { tail?: number; timestamps?: boolean }): Promise<ContainerLogChunk[]> {
		const container = this.docker.getContainer(id);
		const [raw, inspectData] = await Promise.all([
			container.logs({
				stdout: true,
				stderr: true,
				follow: false,
				tail: options?.tail ?? 200,
				timestamps: options?.timestamps ?? true,
			}),
			container.inspect().catch(() => null),
		]);
		const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
		const logs = splitLogLines(demuxDockerLogBuffer(buf));
		const nowSec = Math.floor(Date.now() / 1000);
		const oldestMs = logs[0] ? Date.parse(logs[0].timestamp) : NaN;
		const sinceSec = !Number.isNaN(oldestMs) ? Math.max(0, Math.floor(oldestMs / 1000) - 5) : Math.max(0, nowSec - 3600);
		const events = await this.fetchHistoricalContainerEvents(id, sinceSec, nowSec);
		return this.mergeLogsAndEvents(logs, events, inspectData);
	}

	public async streamContainerLogs(
		id: string,
		options: { tail?: number; timestamps?: boolean },
		onChunk: (chunk: ContainerLogChunk) => void,
		onEnd: (error?: string) => void
	): Promise<StreamHandle> {
		const container = this.docker.getContainer(id);
		let closed = false;
		let activeLogStream: (NodeJS.ReadableStream & { destroy?: () => void }) | null = null;
		let activeEventStream: (NodeJS.ReadableStream & { destroy?: () => void }) | null = null;
		let endGraceTimer: ReturnType<typeof setTimeout> | null = null;

		const cleanup = () => {
			if (endGraceTimer) {
				clearTimeout(endGraceTimer);
				endGraceTimer = null;
			}
			try {
				activeLogStream?.destroy?.();
			} catch {
				// ignore
			}
			activeLogStream = null;
			try {
				activeEventStream?.destroy?.();
			} catch {
				// ignore
			}
			activeEventStream = null;
		};

		const finish = (error?: string) => {
			if (closed) return;
			closed = true;
			cleanup();
			onEnd(error);
		};

		// 1. Fetch historical tail + container inspect + historical Docker lifecycle events
		const nowMs = Date.now();
		const nowSec = Math.floor(nowMs / 1000);
		const [rawHist, inspectData] = await Promise.all([
			container.logs({
				stdout: true,
				stderr: true,
				follow: false,
				tail: options.tail ?? 150,
				timestamps: options.timestamps ?? true,
			}),
			container.inspect().catch(() => null),
		]);

		if (closed) return { close: () => {} };

		const histBuf = Buffer.isBuffer(rawHist) ? rawHist : Buffer.from(String(rawHist), 'utf8');
		const histLogs = splitLogLines(demuxDockerLogBuffer(histBuf));
		const oldestMs = histLogs[0] ? Date.parse(histLogs[0].timestamp) : NaN;
		const sinceSec = !Number.isNaN(oldestMs) ? Math.max(0, Math.floor(oldestMs / 1000) - 5) : Math.max(0, nowSec - 3600);
		const histEvents = await this.fetchHistoricalContainerEvents(id, sinceSec, nowSec);

		if (closed) return { close: () => {} };

		const mergedHistory = this.mergeLogsAndEvents(histLogs, histEvents, inspectData);
		const recentKeys = new Set<string>();
		const trackKey = (c: ContainerLogChunk) => {
			const k = `${c.timestamp}|${c.stream}|${c.line}`;
			recentKeys.add(k);
			if (recentKeys.size > 400) {
				const first = recentKeys.values().next().value;
				if (first !== undefined) recentKeys.delete(first);
			}
			return k;
		};

		for (const item of mergedHistory) {
			trackKey(item);
			onChunk(item);
		}

		// Determine if container is currently alive or auto-restarting
		const inspectState = (inspectData?.State || {}) as { Running?: boolean; Restarting?: boolean };
		let containerExpectsRestart = Boolean(inspectState.Restarting);
		const liveEventState = {
			seenDie: mergedHistory.some((m) => m.event?.kind === 'crash' || m.event?.kind === 'exit' || m.event?.kind === 'oom') || Number(inspectData?.RestartCount ?? 0) > 0,
			pendingOomAtMs: null as number | null,
		};

		const attachLiveLogs = async (followSinceSec: number) => {
			if (closed) return;
			try {
				activeLogStream?.destroy?.();
			} catch {
				// ignore
			}
			try {
				const stream = (await container.logs({
					stdout: true,
					stderr: true,
					follow: true,
					since: followSinceSec,
					timestamps: options.timestamps ?? true,
				})) as unknown as NodeJS.ReadableStream & { destroy?: () => void };
				if (closed) {
					stream.destroy?.();
					return;
				}
				activeLogStream = stream;

				stream.on('data', (chunk: Buffer | string) => {
					if (closed) return;
					const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
					const lines = splitLogLines(demuxDockerLogBuffer(buf));
					for (const line of lines) {
						const k = `${line.timestamp}|${line.stream}|${line.line}`;
						if (recentKeys.has(k)) continue;
						trackKey(line);
						onChunk(line);
					}
				});

				stream.on('error', (err: Error) => {
					if (closed) return;
					if (!containerExpectsRestart) {
						finish(err.message);
					}
				});

				stream.on('end', () => {
					if (closed || activeLogStream !== stream) return;
					activeLogStream = null;
					// Give Docker's die/restart event a brief moment to arrive before deciding whether to close
					if (endGraceTimer) clearTimeout(endGraceTimer);
					endGraceTimer = setTimeout(async () => {
						if (closed || activeLogStream) return;
						if (containerExpectsRestart) return;
						const latest = (await container.inspect().catch(() => null)) as { State?: { Running?: boolean; Restarting?: boolean } } | null;
						if (closed) return;
						if (latest?.State?.Restarting) {
							containerExpectsRestart = true;
							return;
						}
						if (latest?.State?.Running) {
							void attachLiveLogs(Math.floor(Date.now() / 1000) - 1);
							return;
						}
						finish();
					}, 600);
				});
			} catch (err) {
				if (!containerExpectsRestart) {
					finish(err instanceof Error ? err.message : 'Log stream failed');
				}
			}
		};

		// 2. If container is stopped and not restarting, we already emitted history — end cleanly
		if (!inspectState.Running && !inspectState.Restarting) {
			finish();
			return { close: () => {} };
		}

		// 3. Subscribe to live Docker lifecycle events for this container (stays open across restarts!)
		try {
			const evStream = (await this.docker.getEvents({
				since: nowSec,
				filters: JSON.stringify({
					type: ['container'],
					container: [id],
					event: ['start', 'die', 'oom', 'stop'],
				}),
			})) as unknown as NodeJS.ReadableStream & { destroy?: () => void };

			if (!closed) {
				activeEventStream = evStream;
				let evBuf = '';
				evStream.on('data', (chunk: Buffer | string) => {
					if (closed) return;
					evBuf += chunk.toString('utf8');
					const parts = evBuf.split('\n');
					evBuf = parts.pop() ?? '';
					for (const line of parts) {
						const trimmed = line.trim();
						if (!trimmed) continue;
						try {
							const parsed = JSON.parse(trimmed) as { Action?: string; time?: number; timeNano?: number; Actor?: { Attributes?: Record<string, string> } };
							const mapped = this.formatDockerLifecycleEvent(parsed, liveEventState);
							if (!mapped) continue;
							const k = `${mapped.timestamp}|${mapped.stream}|${mapped.line}`;
							if (recentKeys.has(k)) continue;
							trackKey(mapped);
							if (mapped.event?.kind === 'crash' || mapped.event?.kind === 'exit' || mapped.event?.kind === 'oom') {
								containerExpectsRestart = Boolean(mapped.event.restarting);
							} else if (mapped.event?.kind === 'stop') {
								containerExpectsRestart = false;
							}
							onChunk(mapped);
							if (mapped.event?.kind === 'start' || mapped.event?.kind === 'restart') {
								containerExpectsRestart = false;
								if (endGraceTimer) {
									clearTimeout(endGraceTimer);
									endGraceTimer = null;
								}
								const startSec = Math.max(0, Math.floor(Date.parse(mapped.timestamp) / 1000) - 1);
								void attachLiveLogs(startSec);
							}
						} catch {
							// ignore malformed event JSON
						}
					}
				});
				evStream.on('error', () => {
					// non-fatal; log stream still runs
				});
			} else {
				evStream.destroy?.();
			}
		} catch {
			// non-fatal if Docker events unavailable
		}

		// 4. Attach live log follow stream (if currently running; if currently in restart backoff, live events will attach on 'start')
		if (inspectState.Running) {
			await attachLiveLogs(Math.max(0, nowSec - 1));
		}

		return {
			close: () => {
				if (closed) return;
				closed = true;
				cleanup();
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

	public async disconnectContainerFromNetwork(networkName: string, containerId: string): Promise<void> {
		try {
			await this.docker.getNetwork(networkName).disconnect({ Container: containerId, Force: false });
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (msg.toLowerCase().includes('is not connected') || msg.toLowerCase().includes('not found')) {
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
