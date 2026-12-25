/** @format */

import React, { useEffect, useState } from 'react';
import type { DeploymentRecord, DockerHostInfo, PanelProject, PanelServerSettings, PulseHeadlessStatus, PulseLinkStatus } from '@xernerx/panel-shared';
import { apiFetch, formatBytes } from '../lib/api';
import { ProjectsSection } from './ProjectsSection';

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

export interface OverviewSystemInfo {
	version: string;
	settings: PanelServerSettings;
	host: {
		hostname: string;
		platform: string;
		arch: string;
		release: string;
		uptimeSeconds: number;
		cpus: number;
		memoryTotalBytes: number;
		memoryUsedBytes: number;
		memoryPercent: number;
		panelPort: number;
		headlessPort: number;
	};
	docker: DockerHostInfo;
	metrics?: HostMetricsSnapshot;
	projectsCount: number;
	servicesCount?: number;
	projects?: PanelProject[];
	recentDeployments: DeploymentRecord[];
	pulse: PulseLinkStatus;
	headless: PulseHeadlessStatus;
}

function formatRate(bytesPerSec: number): string {
	if (!bytesPerSec || bytesPerSec <= 0) return '0 B/s';
	if (bytesPerSec < 1024) return `${bytesPerSec.toFixed(1)} B/s`;
	if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
	return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

function formatGb(bytes: number): string {
	if (!bytes || bytes <= 0) return '0 GB';
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function ProgressRing({ percent, color, label, size = 52, stroke = 4.5 }: { percent: number; color: string; label: string; size?: number; stroke?: number }) {
	const clamped = Math.max(0, Math.min(100, percent));
	const radius = (size - stroke) / 2;
	const circumference = 2 * Math.PI * radius;
	const offset = circumference - (clamped / 100) * circumference;

	return (
		<div className="relative flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
			<svg width={size} height={size} className="-rotate-90">
				<circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-(--border)/15" />
				<circle
					cx={size / 2}
					cy={size / 2}
					r={radius}
					fill="none"
					stroke={color}
					strokeWidth={stroke}
					strokeLinecap="round"
					strokeDasharray={circumference}
					strokeDashoffset={offset}
					style={{ transition: 'stroke-dashoffset 450ms ease' }}
				/>
			</svg>
			<span className="absolute text-[10.5px] font-bold font-mono text-(--text)">{label}</span>
		</div>
	);
}

function Sparkline({ values, color, maxFixed, id }: { values: number[]; color: string; maxFixed?: number; id: string }) {
	const width = 220;
	const height = 40;
	const padY = 4;
	const pts = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
	const maxVal = maxFixed ?? Math.max(10, ...pts) * 1.15;

	const coords = pts.map((v, i) => {
		const x = (i / Math.max(1, pts.length - 1)) * width;
		const clamped = Math.max(0, Math.min(maxVal, v));
		const y = height - padY - (clamped / maxVal) * (height - padY * 2);
		return { x, y };
	});

	let lineD = `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)}`;
	for (let i = 1; i < coords.length; i += 1) {
		const prev = coords[i - 1]!;
		const cur = coords[i]!;
		const cx = ((prev.x + cur.x) / 2).toFixed(1);
		lineD += ` C ${cx} ${prev.y.toFixed(1)}, ${cx} ${cur.y.toFixed(1)}, ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}`;
	}
	const areaD = `${lineD} L ${width} ${height} L 0 ${height} Z`;

	return (
		<svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="mt-2.5 h-9 w-full overflow-visible">
			<defs>
				<linearGradient id={`grad-${id}`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor={color} stopOpacity="0.18" />
					<stop offset="100%" stopColor={color} stopOpacity="0.0" />
				</linearGradient>
			</defs>
			<path d={areaD} fill={`url(#grad-${id})`} />
			<path d={lineD} fill="none" stroke={color} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	);
}

export function OverviewSection({
	sysInfo,
	canOpenSettings,
	onOpenSettings,
	notify,
}: {
	sysInfo: OverviewSystemInfo | null;
	canOpenSettings?: boolean;
	onOpenSettings?: () => void;
	notify: (type: 'ok' | 'err', text: string) => void;
}) {
	const [metrics, setMetrics] = useState<HostMetricsSnapshot | null>(sysInfo?.metrics ?? null);
	const [projectSelected, setProjectSelected] = useState(false);

	useEffect(() => {
		if (sysInfo?.metrics) setMetrics(sysInfo.metrics);
	}, [sysInfo?.metrics]);

	useEffect(() => {
		let cancelled = false;
		const tick = async () => {
			try {
				const res = await apiFetch<{ metrics: HostMetricsSnapshot }>('/api/v1/system/metrics');
				if (!cancelled && res.metrics) setMetrics(res.metrics);
			} catch {
				// ignore transient glitches
			}
		};
		const timer = setInterval(() => void tick(), 2000);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, []);

	const cur = metrics?.current;
	const hist = metrics?.history ?? [];
	const cpuVal = cur?.cpuPercent ?? 0;
	const memVal = cur?.memPercent ?? sysInfo?.host.memoryPercent ?? 0;
	const diskVal = cur?.diskPercent ?? 0;
	const netInPeak = Math.max(1024, ...hist.map((p) => p.netRxBytesPerSec));
	const netOutPeak = Math.max(1024, ...hist.map((p) => p.netTxBytesPerSec));
	const netInPct = cur ? Math.min(100, (cur.netRxBytesPerSec / netInPeak) * 100) : 0;
	const netOutPct = cur ? Math.min(100, (cur.netTxBytesPerSec / netOutPeak) * 100) : 0;
	const diskColor = diskVal >= 90 ? '#ef4444' : diskVal >= 80 ? '#f59e0b' : '#22c55e';

	return (
		<div className="space-y-6">
			{sysInfo && !sysInfo.docker.connected && (
				<div className="rounded-2xl border border-[var(--accent-orange)]/35 bg-[var(--accent-orange)]/10 px-4 py-3 text-xs text-(--text)">
					<strong>Docker daemon not reachable:</strong> {sysInfo.docker.error}
				</div>
			)}

			{/* Flat, borderless 5-Column Live Telemetry Strip */}
			{!projectSelected && (
				<div className="border-b border-(--border)/12 pb-5">
					<div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 lg:divide-x divide-(--border)/10">
						{/* CPU */}
						<div className="py-2 lg:px-5 lg:first:pl-1 lg:last:pr-1 flex flex-col justify-between">
							<div className="flex items-center gap-3">
								<ProgressRing percent={cpuVal} color="#f97316" label={`${Math.round(cpuVal)}%`} />
								<div className="min-w-0">
									<div className="text-xs font-semibold text-(--text)">CPU</div>
									<div className="text-xs font-mono font-bold text-[#f97316]">{cpuVal.toFixed(1)}%</div>
									<div className="text-[10.5px] text-(--text-muted) font-mono truncate">
										{metrics?.cores ?? sysInfo?.host.cpus ?? 1}c · {(metrics?.loadAvg ?? [0, 0, 0]).map((n) => n.toFixed(2)).join(', ')}
									</div>
								</div>
							</div>
							<Sparkline id="cpu" values={hist.map((p) => p.cpuPercent)} color="#f97316" maxFixed={100} />
						</div>

						{/* Memory */}
						<div className="py-2 lg:px-5 flex flex-col justify-between">
							<div className="flex items-center gap-3">
								<ProgressRing percent={memVal} color="#3b82f6" label={`${Math.round(memVal)}%`} />
								<div className="min-w-0">
									<div className="text-xs font-semibold text-(--text)">Memory</div>
									<div className="text-xs font-mono font-bold text-[#3b82f6]">{memVal.toFixed(1)}%</div>
									<div className="text-[10.5px] text-(--text-muted) font-mono truncate">
										{formatBytes(cur?.memUsedBytes ?? sysInfo?.host.memoryUsedBytes)} / {formatBytes(cur?.memTotalBytes ?? sysInfo?.host.memoryTotalBytes)}
									</div>
								</div>
							</div>
							<Sparkline id="mem" values={hist.map((p) => p.memPercent)} color="#3b82f6" maxFixed={100} />
						</div>

						{/* Disk */}
						<div className="py-2 lg:px-5 flex flex-col justify-between">
							<div className="flex items-center gap-3">
								<ProgressRing percent={diskVal} color={diskColor} label={`${Math.round(diskVal)}%`} />
								<div className="min-w-0">
									<div className="text-xs font-semibold text-(--text)">Disk</div>
									<div className="text-xs font-mono font-bold" style={{ color: diskColor }}>
										{diskVal.toFixed(1)}%
									</div>
									<div className="text-[10.5px] text-(--text-muted) font-mono truncate">
										{formatGb(cur?.diskUsedBytes ?? 0)} / {formatGb(cur?.diskTotalBytes ?? 0)}
									</div>
								</div>
							</div>
							<Sparkline id="disk" values={hist.map((p) => p.diskPercent)} color={diskColor} maxFixed={100} />
						</div>

						{/* Network In */}
						<div className="py-2 lg:px-5 flex flex-col justify-between">
							<div className="flex items-center gap-3">
								<ProgressRing percent={netInPct} color="#06b6d4" label="IN" />
								<div className="min-w-0">
									<div className="text-xs font-semibold text-(--text)">Network In</div>
									<div className="text-xs font-mono font-bold text-[#06b6d4] truncate">{formatRate(cur?.netRxBytesPerSec ?? 0)}</div>
									<div className="text-[10.5px] text-(--text-muted) truncate">ingress</div>
								</div>
							</div>
							<Sparkline id="netin" values={hist.map((p) => p.netRxBytesPerSec)} color="#06b6d4" />
						</div>

						{/* Network Out */}
						<div className="py-2 lg:px-5 lg:last:pr-1 flex flex-col justify-between">
							<div className="flex items-center gap-3">
								<ProgressRing percent={netOutPct} color="#8b7cf6" label="OUT" />
								<div className="min-w-0">
									<div className="text-xs font-semibold text-(--text)">Network Out</div>
									<div className="text-xs font-mono font-bold text-(--accent) truncate">{formatRate(cur?.netTxBytesPerSec ?? 0)}</div>
									<div className="text-[10.5px] text-(--text-muted) truncate">egress</div>
								</div>
							</div>
							<Sparkline id="netout" values={hist.map((p) => p.netTxBytesPerSec)} color="#8b7cf6" />
						</div>
					</div>
				</div>
			)}

			{/* Direct Projects -> Services Page */}
			<ProjectsSection canOpenServerSettings={canOpenSettings} onOpenServerSettings={onOpenSettings} notify={notify} onSelectedChange={setProjectSelected} />
		</div>
	);
}
