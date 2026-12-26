/** @format */

import React, { useEffect, useState } from 'react';
import type { DeploymentRecord, DockerHostInfo, PanelProject, PanelServerSettings, PulseHeadlessStatus, PulseLinkStatus } from '@xernerx/panel-shared';
import { apiFetch, formatBytes } from '../lib/api';
import { ProjectsSection, type SelectedServiceContext } from './ProjectsSection';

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

interface ServiceMetricPoint {
	ts: number;
	cpuPercent: number;
	memPercent: number;
	memUsedBytes: number;
	diskPercent: number;
	diskUsedBytes: number;
	netRxBytesPerSec: number;
	netTxBytesPerSec: number;
}

interface ServiceMetricsSnapshot {
	serviceId: string;
	serviceName: string;
	runningContainers: number;
	current: ServiceMetricPoint;
	history: ServiceMetricPoint[];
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

const SERVICE_LAYER_COLOR = '#e879f9';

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

function ProgressRing({
	percent,
	color,
	label,
	overlayPercent,
	overlayColor = SERVICE_LAYER_COLOR,
	size = 54,
	stroke = 4.5,
}: {
	percent: number;
	color: string;
	label: string;
	overlayPercent?: number;
	overlayColor?: string;
	size?: number;
	stroke?: number;
}) {
	const clamped = Math.max(0, Math.min(100, percent));
	const radius = (size - stroke) / 2;
	const circumference = 2 * Math.PI * radius;
	const offset = circumference - (clamped / 100) * circumference;

	const hasOverlay = overlayPercent !== undefined;
	const innerStroke = 3.2;
	const innerRadius = Math.max(8, radius - stroke - 1.5);
	const innerCircumference = 2 * Math.PI * innerRadius;
	const clampedOverlay = hasOverlay ? Math.max(0, Math.min(100, overlayPercent)) : 0;
	const innerOffset = innerCircumference - (clampedOverlay / 100) * innerCircumference;

	return (
		<div className="relative flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
			<svg width={size} height={size} className="-rotate-90 overflow-visible">
				{/* Outer Host Ring */}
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

				{/* Inner Service/Project Overlay Ring */}
				{hasOverlay && (
					<>
						<circle cx={size / 2} cy={size / 2} r={innerRadius} fill="none" stroke="currentColor" strokeWidth={innerStroke} className="text-(--border)/10" />
						<circle
							cx={size / 2}
							cy={size / 2}
							r={innerRadius}
							fill="none"
							stroke={overlayColor}
							strokeWidth={innerStroke}
							strokeLinecap="round"
							strokeDasharray={innerCircumference}
							strokeDashoffset={innerOffset}
							style={{
								transition: 'stroke-dashoffset 450ms ease',
								filter: 'drop-shadow(0 0 3px rgba(232,121,249,0.55))',
							}}
						/>
					</>
				)}
			</svg>
			<span className="absolute text-[10px] font-bold font-mono text-(--text)">{label}</span>
		</div>
	);
}

function buildSmoothPath(coords: Array<{ x: number; y: number }>, height: number): { lineD: string; areaD: string } {
	let lineD = `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)}`;
	for (let i = 1; i < coords.length; i += 1) {
		const prev = coords[i - 1]!;
		const cur = coords[i]!;
		const cx = ((prev.x + cur.x) / 2).toFixed(1);
		lineD += ` C ${cx} ${prev.y.toFixed(1)}, ${cx} ${cur.y.toFixed(1)}, ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}`;
	}
	const firstX = coords[0]!.x.toFixed(1);
	const lastX = coords[coords.length - 1]!.x.toFixed(1);
	const areaD = `${lineD} L ${lastX} ${height} L ${firstX} ${height} Z`;
	return { lineD, areaD };
}

function Sparkline({
	values,
	color,
	overlayValues,
	overlayColor = SERVICE_LAYER_COLOR,
	maxFixed,
	id,
}: {
	values: number[];
	color: string;
	overlayValues?: number[];
	overlayColor?: string;
	maxFixed?: number;
	id: string;
}) {
	const width = 220;
	const height = 40;
	const padY = 4;
	const pts = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
	const rawOverlay = overlayValues && overlayValues.length > 0 ? overlayValues : null;
	const maxVal = maxFixed ?? Math.max(10, ...pts, ...(rawOverlay ?? [])) * 1.15;

	const toY = (v: number) => {
		const clamped = Math.max(0, Math.min(maxVal, v));
		return height - padY - (clamped / maxVal) * (height - padY * 2);
	};

	const hostCoords = pts.map((v, i) => ({
		x: (i / Math.max(1, pts.length - 1)) * width,
		y: toY(v),
	}));
	const hostPaths = buildSmoothPath(hostCoords, height);

	let overlayPaths: { lineD: string; areaD: string } | null = null;
	if (rawOverlay) {
		// Right-align the service series onto the host timeline slots so both curves stay in lockstep
		const totalSlots = Math.max(2, pts.length);
		const overlayPts = rawOverlay.length === 1 ? [rawOverlay[0]!, rawOverlay[0]!] : rawOverlay.slice(-totalSlots);
		const startSlot = Math.max(0, totalSlots - overlayPts.length);
		const overlayCoords = overlayPts.map((v, i) => ({
			x: ((startSlot + i) / Math.max(1, totalSlots - 1)) * width,
			y: toY(v),
		}));
		overlayPaths = buildSmoothPath(overlayCoords, height);
	}

	return (
		<svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="mt-2.5 h-9 w-full overflow-visible">
			<defs>
				<linearGradient id={`grad-${id}`} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0%" stopColor={color} stopOpacity="0.18" />
					<stop offset="100%" stopColor={color} stopOpacity="0.0" />
				</linearGradient>
				{overlayPaths && (
					<linearGradient id={`grad-overlay-${id}`} x1="0" y1="0" x2="0" y2="1">
						<stop offset="0%" stopColor={overlayColor} stopOpacity="0.32" />
						<stop offset="100%" stopColor={overlayColor} stopOpacity="0.02" />
					</linearGradient>
				)}
			</defs>
			{/* Base Host Graph Layer */}
			<path d={hostPaths.areaD} fill={`url(#grad-${id})`} />
			<path d={hostPaths.lineD} fill="none" stroke={color} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />

			{/* Additional Service/Project Graph Layer */}
			{overlayPaths && (
				<>
					<path d={overlayPaths.areaD} fill={`url(#grad-overlay-${id})`} />
					<path d={overlayPaths.lineD} fill="none" stroke={overlayColor} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
				</>
			)}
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
	const [selectedService, setSelectedService] = useState<SelectedServiceContext | null>(null);
	const [serviceMetrics, setServiceMetrics] = useState<ServiceMetricsSnapshot | null>(null);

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

	// Poll selected service's live resource usage for the overlay circle + graph layer
	useEffect(() => {
		if (!selectedService) {
			setServiceMetrics(null);
			return;
		}
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		setServiceMetrics(null);

		const poll = async () => {
			try {
				const res = await apiFetch<{ metrics: ServiceMetricsSnapshot }>(`/api/v1/services/${selectedService.serviceId}/metrics`);
				if (!cancelled && res.metrics) {
					setServiceMetrics(res.metrics);
				}
			} catch {
				// ignore transient errors while container starts/stops
			} finally {
				if (!cancelled) {
					timer = setTimeout(() => void poll(), 2000);
				}
			}
		};

		void poll();
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
		};
	}, [selectedService?.serviceId]);

	const cur = metrics?.current;
	const hist = metrics?.history ?? [];
	const svcCur = serviceMetrics?.current;
	const svcHist = serviceMetrics?.history ?? [];

	const cpuVal = cur?.cpuPercent ?? 0;
	const memVal = cur?.memPercent ?? sysInfo?.host.memoryPercent ?? 0;
	const diskVal = cur?.diskPercent ?? 0;

	const netInPeak = Math.max(1024, ...hist.map((p) => p.netRxBytesPerSec), ...svcHist.map((p) => p.netRxBytesPerSec));
	const netOutPeak = Math.max(1024, ...hist.map((p) => p.netTxBytesPerSec), ...svcHist.map((p) => p.netTxBytesPerSec));
	const netInPct = cur ? Math.min(100, (cur.netRxBytesPerSec / netInPeak) * 100) : 0;
	const netOutPct = cur ? Math.min(100, (cur.netTxBytesPerSec / netOutPeak) * 100) : 0;
	const svcNetInPct = svcCur ? Math.min(100, (svcCur.netRxBytesPerSec / netInPeak) * 100) : undefined;
	const svcNetOutPct = svcCur ? Math.min(100, (svcCur.netTxBytesPerSec / netOutPeak) * 100) : undefined;

	const diskColor = diskVal >= 90 ? '#ef4444' : diskVal >= 80 ? '#f59e0b' : '#22c55e';
	const hasServiceOverlay = Boolean(selectedService);

	return (
		<div className="space-y-6">
			{sysInfo && !sysInfo.docker.connected && (
				<div className="rounded-2xl border border-[var(--accent-orange)]/35 bg-[var(--accent-orange)]/10 px-4 py-3 text-xs text-(--text)">
					<strong>Docker daemon not reachable:</strong> {sysInfo.docker.error}
				</div>
			)}

			{/* Persistent 5-Column Live Telemetry Strip (with dual-layer circle + graph overlay for selected service) */}
			<div className="border-b border-(--border)/12 pb-5">
				{selectedService && (
					<div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-(--text-muted)">
						<div className="flex items-center gap-3">
							<span className="inline-flex items-center gap-1.5">
								<span className="h-2 w-2 rounded-full bg-(--text-muted)/60" />
								Host Total
							</span>
							<span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: SERVICE_LAYER_COLOR }}>
								<span className="h-2 w-2 rounded-full" style={{ backgroundColor: SERVICE_LAYER_COLOR }} />
								{selectedService.projectName} / {selectedService.serviceName}
								{serviceMetrics && serviceMetrics.runningContainers === 0 ? ' (stopped)' : ''}
							</span>
						</div>
					</div>
				)}

				<div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 lg:divide-x divide-(--border)/10">
					{/* CPU */}
					<div className="py-2 lg:px-5 lg:first:pl-1 lg:last:pr-1 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<ProgressRing
								percent={cpuVal}
								color="#f97316"
								label={`${Math.round(cpuVal)}%`}
								overlayPercent={hasServiceOverlay ? (svcCur?.cpuPercent ?? 0) : undefined}
							/>
							<div className="min-w-0">
								<div className="text-xs font-semibold text-(--text)">CPU</div>
								<div className="text-xs font-mono font-bold text-[#f97316]">{cpuVal.toFixed(1)}%</div>
								{hasServiceOverlay ? (
									<div className="text-[10.5px] font-mono truncate" style={{ color: SERVICE_LAYER_COLOR }}>
										{selectedService?.serviceName} · {(svcCur?.cpuPercent ?? 0).toFixed(1)}%
									</div>
								) : (
									<div className="text-[10.5px] text-(--text-muted) font-mono truncate">
										{metrics?.cores ?? sysInfo?.host.cpus ?? 1}c · {(metrics?.loadAvg ?? [0, 0, 0]).map((n) => n.toFixed(2)).join(', ')}
									</div>
								)}
							</div>
						</div>
						<Sparkline
							id="cpu"
							values={hist.map((p) => p.cpuPercent)}
							color="#f97316"
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.cpuPercent) : undefined}
							maxFixed={100}
						/>
					</div>

					{/* Memory */}
					<div className="py-2 lg:px-5 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<ProgressRing
								percent={memVal}
								color="#3b82f6"
								label={`${Math.round(memVal)}%`}
								overlayPercent={hasServiceOverlay ? (svcCur?.memPercent ?? 0) : undefined}
							/>
							<div className="min-w-0">
								<div className="text-xs font-semibold text-(--text)">Memory</div>
								<div className="text-xs font-mono font-bold text-[#3b82f6]">{memVal.toFixed(1)}%</div>
								{hasServiceOverlay ? (
									<div className="text-[10.5px] font-mono truncate" style={{ color: SERVICE_LAYER_COLOR }}>
										{formatBytes(svcCur?.memUsedBytes ?? 0)} ({(svcCur?.memPercent ?? 0).toFixed(1)}%)
									</div>
								) : (
									<div className="text-[10.5px] text-(--text-muted) font-mono truncate">
										{formatBytes(cur?.memUsedBytes ?? sysInfo?.host.memoryUsedBytes)} / {formatBytes(cur?.memTotalBytes ?? sysInfo?.host.memoryTotalBytes)}
									</div>
								)}
							</div>
						</div>
						<Sparkline
							id="mem"
							values={hist.map((p) => p.memPercent)}
							color="#3b82f6"
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.memPercent) : undefined}
							maxFixed={100}
						/>
					</div>

					{/* Disk */}
					<div className="py-2 lg:px-5 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<ProgressRing
								percent={diskVal}
								color={diskColor}
								label={`${Math.round(diskVal)}%`}
								overlayPercent={hasServiceOverlay ? (svcCur?.diskPercent ?? 0) : undefined}
							/>
							<div className="min-w-0">
								<div className="text-xs font-semibold text-(--text)">Disk</div>
								<div className="text-xs font-mono font-bold" style={{ color: diskColor }}>
									{diskVal.toFixed(1)}%
								</div>
								{hasServiceOverlay ? (
									<div className="text-[10.5px] font-mono truncate" style={{ color: SERVICE_LAYER_COLOR }}>
										{formatBytes(svcCur?.diskUsedBytes ?? 0)} ({(svcCur?.diskPercent ?? 0).toFixed(1)}%)
									</div>
								) : (
									<div className="text-[10.5px] text-(--text-muted) font-mono truncate">
										{formatGb(cur?.diskUsedBytes ?? 0)} / {formatGb(cur?.diskTotalBytes ?? 0)}
									</div>
								)}
							</div>
						</div>
						<Sparkline
							id="disk"
							values={hist.map((p) => p.diskPercent)}
							color={diskColor}
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.diskPercent) : undefined}
							maxFixed={100}
						/>
					</div>

					{/* Network In */}
					<div className="py-2 lg:px-5 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<ProgressRing percent={netInPct} color="#06b6d4" label="IN" overlayPercent={hasServiceOverlay ? (svcNetInPct ?? 0) : undefined} />
							<div className="min-w-0">
								<div className="text-xs font-semibold text-(--text)">Network In</div>
								<div className="text-xs font-mono font-bold text-[#06b6d4] truncate">{formatRate(cur?.netRxBytesPerSec ?? 0)}</div>
								{hasServiceOverlay ? (
									<div className="text-[10.5px] font-mono truncate" style={{ color: SERVICE_LAYER_COLOR }}>
										{selectedService?.serviceName} · {formatRate(svcCur?.netRxBytesPerSec ?? 0)}
									</div>
								) : (
									<div className="text-[10.5px] text-(--text-muted) truncate">ingress</div>
								)}
							</div>
						</div>
						<Sparkline
							id="netin"
							values={hist.map((p) => p.netRxBytesPerSec)}
							color="#06b6d4"
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.netRxBytesPerSec) : undefined}
						/>
					</div>

					{/* Network Out */}
					<div className="py-2 lg:px-5 lg:last:pr-1 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<ProgressRing percent={netOutPct} color="#8b7cf6" label="OUT" overlayPercent={hasServiceOverlay ? (svcNetOutPct ?? 0) : undefined} />
							<div className="min-w-0">
								<div className="text-xs font-semibold text-(--text)">Network Out</div>
								<div className="text-xs font-mono font-bold text-(--accent) truncate">{formatRate(cur?.netTxBytesPerSec ?? 0)}</div>
								{hasServiceOverlay ? (
									<div className="text-[10.5px] font-mono truncate" style={{ color: SERVICE_LAYER_COLOR }}>
										{selectedService?.serviceName} · {formatRate(svcCur?.netTxBytesPerSec ?? 0)}
									</div>
								) : (
									<div className="text-[10.5px] text-(--text-muted) truncate">egress</div>
								)}
							</div>
						</div>
						<Sparkline
							id="netout"
							values={hist.map((p) => p.netTxBytesPerSec)}
							color="#8b7cf6"
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.netTxBytesPerSec) : undefined}
						/>
					</div>
				</div>
			</div>

			{/* Direct Projects -> Services Page */}
			<ProjectsSection
				canOpenServerSettings={canOpenSettings}
				onOpenServerSettings={onOpenSettings}
				hasDefaultGitToken={Boolean(sysInfo?.settings?.hasDefaultGitToken)}
				notify={notify}
				onSelectedServiceChange={setSelectedService}
			/>
		</div>
	);
}
