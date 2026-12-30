/** @format */

import React, { useCallback, useEffect, useState } from 'react';
import type { DeploymentRecord, DockerHostInfo, PanelProject, PanelServerSettings, PulseHeadlessStatus, PulseLinkStatus } from '@xernerx/panel-shared';
import { useRefresh, useUniversalRefresh } from '@xernerx/react-providers';
import { Progress } from '@xernerx/react-ui';
import { Alert, Graph } from '@xernerx/react-components';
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

export function OverviewSection({
	enabled = true,
	sysInfo,
	canOpenSettings,
	onOpenSettings,
	notify,
}: {
	enabled?: boolean;
	sysInfo: OverviewSystemInfo | null;
	canOpenSettings?: boolean;
	onOpenSettings?: () => void;
	notify: (type: 'ok' | 'err', text: string) => void;
}) {
	const { trackRefresh } = useRefresh();
	const [metrics, setMetrics] = useState<HostMetricsSnapshot | null>(sysInfo?.metrics ?? null);
	const [selectedService, setSelectedService] = useState<SelectedServiceContext | null>(null);
	const [serviceMetrics, setServiceMetrics] = useState<ServiceMetricsSnapshot | null>(null);

	const refreshMetricsNow = useCallback(async () => {
		const jobs: Array<Promise<unknown>> = [
			apiFetch<{ metrics: HostMetricsSnapshot }>('/api/v1/system/metrics')
				.then((res) => {
					if (res.metrics) setMetrics(res.metrics);
				})
				.catch(() => {}),
		];
		if (selectedService?.serviceId) {
			jobs.push(
				apiFetch<{ metrics: ServiceMetricsSnapshot }>(`/api/v1/services/${selectedService.serviceId}/metrics`)
					.then((res) => {
						if (res.metrics) setServiceMetrics(res.metrics);
					})
					.catch(() => {})
			);
		}
		await Promise.all(jobs);
	}, [selectedService?.serviceId]);

	useUniversalRefresh(() => trackRefresh(refreshMetricsNow, 'panel:metrics'), enabled);

	useEffect(() => {
		if (sysInfo?.metrics) setMetrics(sysInfo.metrics);
	}, [sysInfo?.metrics]);

	useEffect(() => {
		if (!enabled) return;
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
	}, [enabled]);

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
		<div className="flex min-h-0 flex-1 flex-col gap-5">
			{sysInfo && !sysInfo.docker.connected && (
				<Alert variant="warning" size="sm" title="Docker daemon not reachable" description={sysInfo.docker.error} className="shrink-0" />
			)}

			{/* Persistent 5-Column Live Telemetry Strip (with dual-layer circle + graph overlay for selected service) */}
			<div className="shrink-0 border-b border-(--border)/12 pb-5">
				<div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 lg:divide-x divide-(--border)/10">
					{/* CPU */}
					<div className="py-2 lg:px-5 lg:first:pl-1 lg:last:pr-1 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<Progress
								variant={hasServiceOverlay ? 'double-ring' : 'ring'}
								value={cpuVal}
								secondaryValue={hasServiceOverlay ? (svcCur?.cpuPercent ?? 0) : undefined}
								color="#f97316"
								secondaryColor={SERVICE_LAYER_COLOR}
								diameter="3.375rem"
								shape="pill"
								center={<span className="text-[10px] font-bold font-mono text-(--text)">{Math.round(cpuVal)}%</span>}
								aria-label="CPU usage"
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
						<Graph
							variant="sparkline"
							values={hist.map((p) => p.cpuPercent)}
							color="#f97316"
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.cpuPercent) : undefined}
							overlayColor={SERVICE_LAYER_COLOR}
							max={100}
							height="2.25rem"
							animate={false}
							className="mt-2.5"
							aria-label="CPU history"
						/>
					</div>

					{/* Memory */}
					<div className="py-2 lg:px-5 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<Progress
								variant={hasServiceOverlay ? 'double-ring' : 'ring'}
								value={memVal}
								secondaryValue={hasServiceOverlay ? (svcCur?.memPercent ?? 0) : undefined}
								color="#3b82f6"
								secondaryColor={SERVICE_LAYER_COLOR}
								diameter="3.375rem"
								shape="pill"
								center={<span className="text-[10px] font-bold font-mono text-(--text)">{Math.round(memVal)}%</span>}
								aria-label="Memory usage"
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
						<Graph
							variant="sparkline"
							values={hist.map((p) => p.memPercent)}
							color="#3b82f6"
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.memPercent) : undefined}
							overlayColor={SERVICE_LAYER_COLOR}
							max={100}
							height="2.25rem"
							animate={false}
							className="mt-2.5"
							aria-label="Memory history"
						/>
					</div>

					{/* Disk */}
					<div className="py-2 lg:px-5 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<Progress
								variant={hasServiceOverlay ? 'double-ring' : 'ring'}
								value={diskVal}
								secondaryValue={hasServiceOverlay ? (svcCur?.diskPercent ?? 0) : undefined}
								color={diskColor}
								secondaryColor={SERVICE_LAYER_COLOR}
								diameter="3.375rem"
								shape="pill"
								center={<span className="text-[10px] font-bold font-mono text-(--text)">{Math.round(diskVal)}%</span>}
								aria-label="Disk usage"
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
						<Graph
							variant="sparkline"
							values={hist.map((p) => p.diskPercent)}
							color={diskColor}
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.diskPercent) : undefined}
							overlayColor={SERVICE_LAYER_COLOR}
							max={100}
							height="2.25rem"
							animate={false}
							className="mt-2.5"
							aria-label="Disk history"
						/>
					</div>

					{/* Network In */}
					<div className="py-2 lg:px-5 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<Progress
								variant={hasServiceOverlay ? 'double-ring' : 'ring'}
								value={netInPct}
								secondaryValue={hasServiceOverlay ? (svcNetInPct ?? 0) : undefined}
								color="#06b6d4"
								secondaryColor={SERVICE_LAYER_COLOR}
								diameter="3.375rem"
								shape="pill"
								center={<span className="text-[10px] font-bold font-mono text-(--text)">IN</span>}
								aria-label="Network ingress"
							/>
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
						<Graph
							variant="sparkline"
							values={hist.map((p) => p.netRxBytesPerSec)}
							color="#06b6d4"
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.netRxBytesPerSec) : undefined}
							overlayColor={SERVICE_LAYER_COLOR}
							height="2.25rem"
							animate={false}
							className="mt-2.5"
							aria-label="Network ingress history"
						/>
					</div>

					{/* Network Out */}
					<div className="py-2 lg:px-5 lg:last:pr-1 flex flex-col justify-between">
						<div className="flex items-center gap-3">
							<Progress
								variant={hasServiceOverlay ? 'double-ring' : 'ring'}
								value={netOutPct}
								secondaryValue={hasServiceOverlay ? (svcNetOutPct ?? 0) : undefined}
								color="#8b7cf6"
								secondaryColor={SERVICE_LAYER_COLOR}
								diameter="3.375rem"
								shape="pill"
								center={<span className="text-[10px] font-bold font-mono text-(--text)">OUT</span>}
								aria-label="Network egress"
							/>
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
						<Graph
							variant="sparkline"
							values={hist.map((p) => p.netTxBytesPerSec)}
							color="#8b7cf6"
							overlayValues={hasServiceOverlay ? svcHist.map((p) => p.netTxBytesPerSec) : undefined}
							overlayColor={SERVICE_LAYER_COLOR}
							height="2.25rem"
							animate={false}
							className="mt-2.5"
							aria-label="Network egress history"
						/>
					</div>
				</div>
			</div>

			{/* Direct Projects -> Services Page */}
			<ProjectsSection
				enabled={enabled}
				canOpenServerSettings={canOpenSettings}
				onOpenServerSettings={onOpenSettings}
				hasDefaultGitToken={Boolean(sysInfo?.settings?.hasDefaultGitToken)}
				notify={notify}
				onSelectedServiceChange={setSelectedService}
			/>
		</div>
	);
}
