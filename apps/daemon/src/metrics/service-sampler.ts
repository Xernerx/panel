import os from 'node:os';
import type { DockerAdapter } from '../docker/adapter.js';
import type { GitDeployEngine } from '../git/engine.js';
import type { HostMetricsSampler } from './sampler.js';

export interface ServiceMetricPoint {
	ts: number;
	cpuPercent: number;
	memPercent: number;
	memUsedBytes: number;
	diskPercent: number;
	diskUsedBytes: number;
	netRxBytesPerSec: number;
	netTxBytesPerSec: number;
}

export interface ServiceMetricsSnapshot {
	serviceId: string;
	serviceName: string;
	runningContainers: number;
	current: ServiceMetricPoint;
	history: ServiceMetricPoint[];
}

interface ServiceState {
	history: ServiceMetricPoint[];
	prevNet?: { rx: number; tx: number; ts: number };
	cachedDiskBytes: number;
	diskCheckedAt: number;
	lastSampleAt: number;
	inFlight?: Promise<ServiceMetricsSnapshot>;
}

const MAX_POINTS = 60;
const MIN_SAMPLE_INTERVAL_MS = 1400;
const DISK_INSPECT_TTL_MS = 15_000;

export class ServiceMetricsSampler {
	private readonly docker: DockerAdapter;
	private readonly gitEngine: GitDeployEngine;
	private readonly hostMetrics: HostMetricsSampler;
	private readonly states = new Map<string, ServiceState>();

	constructor(docker: DockerAdapter, gitEngine: GitDeployEngine, hostMetrics: HostMetricsSampler) {
		this.docker = docker;
		this.gitEngine = gitEngine;
		this.hostMetrics = hostMetrics;
	}

	private getOrCreateState(serviceId: string): ServiceState {
		let state = this.states.get(serviceId);
		if (!state) {
			state = {
				history: [],
				cachedDiskBytes: 0,
				diskCheckedAt: 0,
				lastSampleAt: 0,
			};
			this.states.set(serviceId, state);
		}
		return state;
	}

	public async sampleService(serviceId: string): Promise<ServiceMetricsSnapshot | null> {
		const service = this.gitEngine.getService(serviceId);
		if (!service) return null;

		const state = this.getOrCreateState(serviceId);
		const now = Date.now();

		if (state.inFlight) {
			return state.inFlight;
		}
		if (state.history.length > 0 && now - state.lastSampleAt < MIN_SAMPLE_INTERVAL_MS) {
			return {
				serviceId: service.id,
				serviceName: service.name,
				runningContainers: (await this.gitEngine.getServiceContainers(serviceId)).filter((c) => c.state === 'running').length,
				current: state.history[state.history.length - 1]!,
				history: [...state.history],
			};
		}

		const run = this.collect(service.id, service.name, state);
		state.inFlight = run;
		try {
			return await run;
		} finally {
			state.inFlight = undefined;
		}
	}

	private async collect(serviceId: string, serviceName: string, state: ServiceState): Promise<ServiceMetricsSnapshot> {
		const containers = await this.gitEngine.getServiceContainers(serviceId);
		const running = containers.filter((c) => c.state === 'running');
		const hostSnap = this.hostMetrics.getSnapshot();
		const hostCores = hostSnap.cores || os.cpus().length || 1;
		const hostMemTotal = hostSnap.current.memTotalBytes || os.totalmem() || 1;
		const hostDiskTotal = hostSnap.current.diskTotalBytes || 0;
		const now = Date.now();

		let rawCpuSum = 0;
		let memUsedBytes = 0;
		let netRxTotal = 0;
		let netTxTotal = 0;

		if (running.length > 0) {
			const statsList = await Promise.all(running.map((c) => this.docker.getContainerStats(c.id).catch(() => null)));
			for (const st of statsList) {
				if (!st) continue;
				rawCpuSum += st.cpuPercent || 0;
				memUsedBytes += st.memoryUsageBytes || 0;
				netRxTotal += st.networkRxBytes || 0;
				netTxTotal += st.networkTxBytes || 0;
			}

			// Refresh writable container disk usage periodically so we don't thrash Docker inspect every 2s
			if (now - state.diskCheckedAt >= DISK_INSPECT_TTL_MS) {
				state.diskCheckedAt = now;
				let diskSum = 0;
				const inspects = await Promise.all(running.map((c) => this.docker.inspectContainer(c.id, { size: true }).catch(() => null)));
				for (const info of inspects) {
					if (!info) continue;
					const sizeRw = typeof info.SizeRw === 'number' ? info.SizeRw : 0;
					diskSum += Math.max(0, sizeRw);
				}
				state.cachedDiskBytes = diskSum;
			}
		} else {
			state.prevNet = undefined;
			state.cachedDiskBytes = 0;
		}

		// Normalize Docker CPU% (where 100% = 1 core) onto host 0..100% scale so it overlays cleanly on Host CPU
		const cpuPercent = Math.min(100, Math.max(0, Math.round((rawCpuSum / hostCores) * 10) / 10));
		const memPercent = Math.min(100, Math.max(0, Math.round((memUsedBytes / hostMemTotal) * 1000) / 10));
		const diskUsedBytes = state.cachedDiskBytes;
		const diskPercent = hostDiskTotal > 0 ? Math.min(100, Math.max(0, Math.round((diskUsedBytes / hostDiskTotal) * 1000) / 10)) : 0;

		let netRxBytesPerSec = 0;
		let netTxBytesPerSec = 0;
		if (running.length > 0) {
			if (state.prevNet) {
				const elapsedSec = Math.max(0.25, (now - state.prevNet.ts) / 1000);
				if (netRxTotal >= state.prevNet.rx) {
					netRxBytesPerSec = Math.round(((netRxTotal - state.prevNet.rx) / elapsedSec) * 10) / 10;
				}
				if (netTxTotal >= state.prevNet.tx) {
					netTxBytesPerSec = Math.round(((netTxTotal - state.prevNet.tx) / elapsedSec) * 10) / 10;
				}
			}
			state.prevNet = { rx: netRxTotal, tx: netTxTotal, ts: now };
		}

		const point: ServiceMetricPoint = {
			ts: now,
			cpuPercent,
			memPercent,
			memUsedBytes,
			diskPercent,
			diskUsedBytes,
			netRxBytesPerSec,
			netTxBytesPerSec,
		};

		state.history.push(point);
		if (state.history.length > MAX_POINTS) {
			state.history.shift();
		}
		state.lastSampleAt = now;

		return {
			serviceId,
			serviceName,
			runningContainers: running.length,
			current: point,
			history: [...state.history],
		};
	}
}
