import fs from 'node:fs';
import os from 'node:os';

export interface HostMetricPoint {
	ts: number;
	cpuPercent: number;
	memPercent: number;
	memUsedBytes: number;
	memTotalBytes: number;
	diskPercent: number;
	diskUsedBytes: number;
	diskTotalBytes: number;
	netRxBytesPerSec: number;
	netTxBytesPerSec: number;
}

export interface HostMetricsSnapshot {
	cores: number;
	loadAvg: [number, number, number];
	current: HostMetricPoint;
	history: HostMetricPoint[];
}

function readCpuTotals(): { idle: number; total: number } {
	const cpus = os.cpus();
	let idle = 0;
	let total = 0;
	for (const cpu of cpus) {
		const t = cpu.times;
		idle += t.idle;
		total += t.user + t.nice + t.sys + t.idle + t.irq;
	}
	return { idle, total };
}

function readMemoryBytes(): { used: number; total: number; percent: number } {
	const total = os.totalmem();
	if (process.platform === 'linux') {
		try {
			const info = fs.readFileSync('/proc/meminfo', 'utf8');
			let memTotalKb = 0;
			let memAvailKb = 0;
			for (const line of info.split('\n')) {
				if (line.startsWith('MemTotal:')) memTotalKb = Number.parseInt(line.replace(/[^\d]/g, ''), 10) || 0;
				else if (line.startsWith('MemAvailable:')) memAvailKb = Number.parseInt(line.replace(/[^\d]/g, ''), 10) || 0;
			}
			if (memTotalKb > 0 && memAvailKb >= 0) {
				const totalBytes = memTotalKb * 1024;
				const usedBytes = Math.max(0, (memTotalKb - memAvailKb) * 1024);
				return {
					used: usedBytes,
					total: totalBytes,
					percent: Math.round((usedBytes / totalBytes) * 1000) / 10,
				};
			}
		} catch {
			// fallback below
		}
	}
	const free = os.freemem();
	const used = Math.max(0, total - free);
	return {
		used,
		total,
		percent: total > 0 ? Math.round((used / total) * 1000) / 10 : 0,
	};
}

function readDiskBytes(): { used: number; total: number; percent: number } {
	try {
		const target = process.platform === 'win32' ? process.cwd() : '/';
		const st = fs.statfsSync(target);
		const total = Number(st.blocks) * Number(st.bsize);
		const free = Number(st.bavail) * Number(st.bsize);
		const used = Math.max(0, total - free);
		return {
			used,
			total,
			percent: total > 0 ? Math.round((used / total) * 1000) / 10 : 0,
		};
	} catch {
		return { used: 0, total: 0, percent: 0 };
	}
}

function readLinuxNetTotals(): { rx: number; tx: number } | null {
	if (process.platform !== 'linux') return null;
	try {
		const raw = fs.readFileSync('/proc/net/dev', 'utf8');
		let rx = 0;
		let tx = 0;
		for (const line of raw.split('\n').slice(2)) {
			const trimmed = line.trim();
			if (!trimmed || !trimmed.includes(':')) continue;
			const [ifaceRaw, rest] = trimmed.split(':', 2);
			const iface = (ifaceRaw || '').trim();
			if (!iface || iface === 'lo' || iface.startsWith('veth') || iface.startsWith('docker') || iface.startsWith('br-')) {
				continue;
			}
			const cols = (rest || '').trim().split(/\s+/);
			rx += Number(cols[0]) || 0;
			tx += Number(cols[8]) || 0;
		}
		return { rx, tx };
	} catch {
		return null;
	}
}

/**
 * Samples host CPU, Memory, Disk, and Network I/O every 2 seconds into a 60-point ring buffer
 * so the Easypanel-style Overview sparklines have instant live history.
 */
export class HostMetricsSampler {
	private readonly maxPoints: number;
	private readonly history: HostMetricPoint[] = [];
	private prevCpu = readCpuTotals();
	private prevNet = readLinuxNetTotals();
	private prevTs = Date.now();
	private timer: ReturnType<typeof setInterval> | null = null;

	constructor(maxPoints = 60) {
		this.maxPoints = maxPoints;
		this.sample();
	}

	public start(intervalMs = 2000): void {
		if (this.timer) return;
		this.timer = setInterval(() => this.sample(), intervalMs);
		this.timer.unref?.();
	}

	public stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	private sample(): void {
		const now = Date.now();
		const elapsedSec = Math.max(0.25, (now - this.prevTs) / 1000);

		const curCpu = readCpuTotals();
		const totalDelta = curCpu.total - this.prevCpu.total;
		const idleDelta = curCpu.idle - this.prevCpu.idle;
		const cpuPercent = totalDelta > 0 ? Math.min(100, Math.max(0, Math.round(((totalDelta - idleDelta) / totalDelta) * 1000) / 10)) : 0;
		this.prevCpu = curCpu;

		const mem = readMemoryBytes();
		const disk = readDiskBytes();

		let netRxBytesPerSec = 0;
		let netTxBytesPerSec = 0;
		const curNet = readLinuxNetTotals();
		if (curNet && this.prevNet) {
			netRxBytesPerSec = Math.max(0, Math.round(((curNet.rx - this.prevNet.rx) / elapsedSec) * 10) / 10);
			netTxBytesPerSec = Math.max(0, Math.round(((curNet.tx - this.prevNet.tx) / elapsedSec) * 10) / 10);
		}
		this.prevNet = curNet;
		this.prevTs = now;

		const point: HostMetricPoint = {
			ts: now,
			cpuPercent,
			memPercent: mem.percent,
			memUsedBytes: mem.used,
			memTotalBytes: mem.total,
			diskPercent: disk.percent,
			diskUsedBytes: disk.used,
			diskTotalBytes: disk.total,
			netRxBytesPerSec,
			netTxBytesPerSec,
		};

		this.history.push(point);
		if (this.history.length > this.maxPoints) {
			this.history.shift();
		}
	}

	public getSnapshot(): HostMetricsSnapshot {
		const load = os.loadavg();
		const current = this.history[this.history.length - 1]!;
		return {
			cores: os.cpus().length || 1,
			loadAvg: [Math.round((load[0] || 0) * 100) / 100, Math.round((load[1] || 0) * 100) / 100, Math.round((load[2] || 0) * 100) / 100],
			current,
			history: [...this.history],
		};
	}
}
