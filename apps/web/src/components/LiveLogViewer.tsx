/** @format */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertOctagon, CheckCircle2, Download, History, Layers, RefreshCw, RotateCw, Square, Terminal as TerminalIcon } from 'lucide-react';
import type { ContainerLogEvent } from '@xernerx/panel-shared';
import { useSafeToast } from '@xernerx/react-providers';
import { Badge, Button, Card } from '@xernerx/react-ui';
import { Drawer, EmptyState, Tabs, Terminal, type TerminalLine, type TerminalLineType, type TerminalStatus, stripAnsi } from '@xernerx/react-components';
import { buildWsUrl } from '../lib/api';
import { classifyLogSeverity, isNativeXernerxTerminalLine } from '../lib/ansi';

export interface LogLineItem {
	stream: 'stdout' | 'stderr' | 'system';
	line: string;
	timestamp: string;
	event?: ContainerLogEvent;
}

export interface StreamDonePayload {
	deployment?: {
		id: string;
		status: string;
		rolledBack?: boolean;
		error?: string;
		errorStack?: string;
	};
	error?: string;
}

interface ProcessRun {
	index: number;
	status: 'running' | 'crashed' | 'oom' | 'exited' | 'stopped';
	exitCode?: number;
	oomKilled?: boolean;
	restarting?: boolean;
	execDurationSec?: number;
	startedAt?: string;
	endedAt?: string;
	errorPreview?: string;
	crashLines: LogLineItem[];
	lines: LogLineItem[];
}

const SAME_CALL_WINDOW_MS = 40;

function formatClockTime(iso?: string): string {
	if (!iso) return '';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) {
		return iso.slice(11, 19) || '';
	}
	return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function parseTimestampMs(iso: string): number {
	const ms = Date.parse(iso);
	return Number.isNaN(ms) ? NaN : ms;
}

function formatRunDuration(run: ProcessRun): string {
	if (run.execDurationSec !== undefined) {
		if (run.execDurationSec < 60) return `${Math.round(run.execDurationSec)}s`;
		const m = Math.floor(run.execDurationSec / 60);
		const s = Math.round(run.execDurationSec % 60);
		return `${m}m ${s}s`;
	}
	if (run.startedAt && run.endedAt) {
		const diffSec = Math.max(0, Math.round((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000));
		if (diffSec < 60) return `${diffSec}s`;
		return `${Math.floor(diffSec / 60)}m ${diffSec % 60}s`;
	}
	return '';
}

function mapSeverityToLineType(item: LogLineItem): TerminalLineType {
	if (item.event) {
		if (item.event.kind === 'crash' || item.event.kind === 'oom') return 'stderr';
		if (item.event.kind === 'exit') return 'warning';
		if (item.event.kind === 'restart' || item.event.kind === 'start') return 'system';
		if (item.event.kind === 'stop') return 'warning';
	}
	if (item.stream === 'system') return 'system';
	const sev = classifyLogSeverity(item.line, item.stream);
	if (sev === 'error') return 'stderr';
	if (sev === 'warn') return 'warning';
	if (sev === 'success') return 'success';
	if (sev === 'debug') return 'stdout';
	return 'info';
}

function buildTerminalLines(items: LogLineItem[], scopeLabel: string): TerminalLine[] {
	const out: TerminalLine[] = [];
	let currentGroupId: string | undefined;
	let prevStream: LogLineItem['stream'] | null = null;
	let prevTsMs = NaN;
	let prevWasNative = false;
	let prevWasEvent = false;

	for (let i = 0; i < items.length; i += 1) {
		const item = items[i]!;
		const tsMs = parseTimestampMs(item.timestamp);
		const isEvent = Boolean(item.event);
		const isNative = !isEvent && isNativeXernerxTerminalLine(item.line);
		const plain = stripAnsi(item.line);
		const isBuildKitStep = /^#\d+\s+/.test(plain.trimStart());

		const canJoin =
			!isEvent &&
			!prevWasEvent &&
			!isNative &&
			!prevWasNative &&
			!isBuildKitStep &&
			prevStream === item.stream &&
			!Number.isNaN(prevTsMs) &&
			!Number.isNaN(tsMs) &&
			tsMs - prevTsMs >= 0 &&
			tsMs - prevTsMs <= SAME_CALL_WINDOW_MS;

		if (!canJoin) {
			currentGroupId = isNative || isEvent ? undefined : `grp-${item.timestamp}-${i}`;
		}

		const isCriticalEvent = isEvent && (item.event?.kind === 'crash' || item.event?.kind === 'oom');
		const prefix = isEvent ? (isCriticalEvent ? 'CRITICAL' : 'DOCKER') : isNative ? undefined : scopeLabel || undefined;
		const displayText = isCriticalEvent ? item.line.replace(/^CRITICAL\s*[·:-]\s*/i, '') : item.line;

		out.push({
			id: `${item.timestamp}-${i}`,
			text: displayText,
			type: mapSeverityToLineType(item),
			timestamp: formatClockTime(item.timestamp),
			prefix,
			groupId: currentGroupId,
		});

		prevStream = item.stream;
		prevTsMs = tsMs;
		prevWasNative = isNative;
		prevWasEvent = isEvent;
	}

	return out;
}

function pickErrorPreview(stderrLines: LogLineItem[]): string | undefined {
	const cleaned = stderrLines
		.filter((l) => !l.event)
		.map((l) => stripAnsi(l.line).trim())
		.filter(Boolean);
	if (cleaned.length === 0) return undefined;
	const explicitErr = cleaned.find((l) => /\b(error|exception|fatal|panic|traceback|throw)\b/i.test(l));
	if (explicitErr && cleaned[0] && explicitErr !== cleaned[0]) {
		return `${explicitErr} (${cleaned[0]})`;
	}
	return explicitErr || cleaned[0];
}

function extractCrashLines(runLines: LogLineItem[]): LogLineItem[] {
	// Collect trailing stderr/error lines leading up to the crash/oom event (preserving full stack traces)
	const crashItems = runLines.filter((l) => l.stream === 'stderr' || l.event?.kind === 'crash' || l.event?.kind === 'oom');
	if (crashItems.length > 0) return crashItems.slice(-80);
	// Fallback: last 15 lines before exit
	return runLines.slice(-15);
}

function segmentProcessRuns(lines: LogLineItem[]): ProcessRun[] {
	const hasLifecycle = lines.some((l) => Boolean(l.event));
	if (!hasLifecycle) return [];

	const runs: ProcessRun[] = [];
	let current: ProcessRun | null = null;

	const ensureCurrent = (startedAt?: string): ProcessRun => {
		if (!current) {
			current = {
				index: runs.length + 1,
				status: 'running',
				startedAt,
				crashLines: [],
				lines: [],
			};
			runs.push(current);
		}
		return current;
	};

	const finalizeRun = (run: ProcessRun) => {
		if (run.status === 'crashed' || run.status === 'oom') {
			run.crashLines = extractCrashLines(run.lines);
			run.errorPreview = pickErrorPreview(run.crashLines);
		}
	};

	for (const item of lines) {
		const ev = item.event;
		if (ev && (ev.kind === 'start' || ev.kind === 'restart')) {
			if (!current || current.lines.length > 0 || current.status !== 'running') {
				if (current) finalizeRun(current);
				current = {
					index: runs.length + 1,
					status: 'running',
					startedAt: item.timestamp,
					crashLines: [],
					lines: [item],
				};
				runs.push(current);
			} else {
				current.startedAt = current.startedAt || item.timestamp;
				current.lines.push(item);
			}
			continue;
		}

		const run = ensureCurrent(item.timestamp);
		run.lines.push(item);

		if (ev && (ev.kind === 'crash' || ev.kind === 'oom' || ev.kind === 'exit' || ev.kind === 'stop')) {
			run.endedAt = item.timestamp;
			run.exitCode = ev.exitCode;
			run.oomKilled = ev.oomKilled;
			run.restarting = ev.restarting;
			run.execDurationSec = ev.execDurationSec;
			run.status = ev.kind === 'oom' ? 'oom' : ev.kind === 'crash' ? 'crashed' : ev.kind === 'stop' ? 'stopped' : 'exited';
			finalizeRun(run);
			current = null;
		}
	}

	return runs;
}

function RunDrawerCard({
	run,
	isLatest,
	defaultOpen,
	scopeLabel,
	onFocusInTerminal,
}: {
	run: ProcessRun;
	isLatest: boolean;
	defaultOpen: boolean;
	scopeLabel: string;
	onFocusInTerminal: () => void;
}) {
	const isCritical = run.status === 'crashed' || run.status === 'oom';
	const hasCrashBlock = isCritical && run.crashLines.length > 0 && run.crashLines.length < run.lines.length;
	const [tab, setTab] = useState<'stack' | 'full'>(hasCrashBlock ? 'stack' : 'full');

	const dur = formatRunDuration(run);
	const timeRange =
		run.startedAt && run.endedAt
			? `${formatClockTime(run.startedAt)} – ${formatClockTime(run.endedAt)}`
			: formatClockTime(run.startedAt || run.endedAt);

	const badgeProps =
		run.status === 'oom'
			? { variant: 'danger' as const, label: `OOM · exit ${run.exitCode ?? 137}`, icon: <AlertOctagon className="h-3 w-3" /> }
			: run.status === 'crashed'
				? { variant: 'danger' as const, label: `CRITICAL · exit ${run.exitCode ?? 1}`, icon: <AlertOctagon className="h-3 w-3" /> }
				: run.status === 'exited'
					? { variant: 'warning' as const, label: `Exited · code ${run.exitCode ?? 0}`, icon: <CheckCircle2 className="h-3 w-3" /> }
					: run.status === 'stopped'
						? { variant: 'muted' as const, label: 'Stopped', icon: <Square className="h-3 w-3" /> }
						: { variant: 'green' as const, label: 'Running', icon: undefined };

	const activeLines = useMemo(
		() => buildTerminalLines(hasCrashBlock && tab === 'stack' ? run.crashLines : run.lines, scopeLabel),
		[hasCrashBlock, tab, run.crashLines, run.lines, scopeLabel]
	);

	return (
		<Card
			size="sm"
			variant={isCritical ? 'danger' : 'default'}
			collapsible
			defaultOpen={defaultOpen}
			title={
				<span className="inline-flex items-center gap-2">
					<span>Run #{run.index}</span>
					{isLatest && (
						<Badge variant="accent" size="sm">
							Latest
						</Badge>
					)}
				</span>
			}
			description={
				<span className="flex flex-col gap-1">
					<span className="font-mono text-[11px]">
						{timeRange}
						{dur ? ` · ${dur}` : ''} · {run.lines.length} line{run.lines.length === 1 ? '' : 's'}
						{run.restarting ? ' · Docker restarted' : ''}
					</span>
					{run.errorPreview && <span className="truncate font-mono text-[11px] text-[var(--accent-red)]">{run.errorPreview}</span>}
				</span>
			}
			headerActions={
				<Badge variant={badgeProps.variant} size="sm" dot={run.status === 'running'} icon={badgeProps.icon}>
					{badgeProps.label}
				</Badge>
			}
		>
			<div className="space-y-2.5 pt-1">
				{hasCrashBlock && (
					<Tabs
						variant="secondary"
						size="sm"
						fullWidth
						activeTab={tab}
						onChange={(id) => setTab(id as 'stack' | 'full')}
						tabs={[
							{ id: 'stack', label: `Error & Stack (${run.crashLines.length})`, icon: <AlertOctagon className="h-3 w-3" /> },
							{ id: 'full', label: `Full Log (${run.lines.length})`, icon: <TerminalIcon className="h-3 w-3" /> },
						]}
					/>
				)}
				<Terminal
					ansi
					copyLine
					showTimestamps
					copyable
					autoScroll
					maxHeight="18rem"
					size="sm"
					lines={activeLines}
					status={isCritical ? 'error' : run.status === 'running' ? 'running' : 'idle'}
					ariaLabel={`Run #${run.index} logs`}
				/>
				<div className="flex justify-end">
					<Button size="xs" variant="secondary" shape="pill" onClick={onFocusInTerminal}>
						{isLatest ? 'Focus Live Run' : `Open Run #${run.index} in Terminal`}
					</Button>
				</div>
			</div>
		</Card>
	);
}

export function LiveLogViewer({
	wsPath,
	title,
	scope = 'LOG',
	subtitle,
	initialLogs,
	reconnectKey = 0,
	emptyText,
	containerState,
	headerSlot,
	onStreamDone,
	onStreamError,
}: {
	wsPath?: string;
	title: string;
	scope?: string;
	subtitle?: string;
	initialLogs?: LogLineItem[];
	reconnectKey?: number;
	emptyText?: string;
	containerState?: string;
	headerSlot?: React.ReactNode;
	onStreamDone?: (payload?: StreamDonePayload) => void;
	onStreamError?: (error: string) => void;
}) {
	const { toast } = useSafeToast();
	const [lines, setLines] = useState<LogLineItem[]>(initialLogs || []);
	const [connected, setConnected] = useState(false);
	const [streamEnded, setStreamEnded] = useState(false);
	const [doneStatus, setDoneStatus] = useState<string | null>(null);
	const [reconnecting, setReconnecting] = useState(false);
	const [containerMissing, setContainerMissing] = useState(false);
	const [manualReconnect, setManualReconnect] = useState(0);

	// Process runs drawer & run focus state
	const [runsDrawerOpen, setRunsDrawerOpen] = useState(false);
	const [runViewMode, setRunViewMode] = useState<'current' | 'all'>('current');
	const [focusedRunIndex, setFocusedRunIndex] = useState<number | null>(null);

	const onStreamDoneRef = useRef(onStreamDone);
	const onStreamErrorRef = useRef(onStreamError);
	const toastRef = useRef(toast);
	const linesRef = useRef<LogLineItem[]>(lines);
	const wsConnectedAtMsRef = useRef<number>(Date.now());
	const lastCrashToastAtRef = useRef<number>(0);

	useEffect(() => {
		onStreamDoneRef.current = onStreamDone;
	}, [onStreamDone]);

	useEffect(() => {
		onStreamErrorRef.current = onStreamError;
	}, [onStreamError]);

	useEffect(() => {
		toastRef.current = toast;
	}, [toast]);

	useEffect(() => {
		linesRef.current = lines;
	}, [lines]);

	useEffect(() => {
		setLines(initialLogs || []);
		setStreamEnded(false);
		setDoneStatus(null);
		setReconnecting(false);
		setContainerMissing(false);
		setFocusedRunIndex(null);
	}, [wsPath, reconnectKey, manualReconnect]);

	useEffect(() => {
		if (!wsPath) {
			setConnected(false);
			return;
		}
		let closedByEffect = false;
		const ws = new WebSocket(buildWsUrl(wsPath));
		ws.onopen = () => {
			if (!closedByEffect) {
				wsConnectedAtMsRef.current = Date.now();
				setConnected(true);
				setStreamEnded(false);
				setReconnecting(false);
				setContainerMissing(false);
			}
		};
		ws.onclose = (ev) => {
			if (!closedByEffect) {
				setConnected(false);
				setStreamEnded(true);
				if (ev.code === 4004) {
					setContainerMissing(true);
					onStreamErrorRef.current?.('Container not found');
				}
			}
		};
		ws.onmessage = (ev) => {
			try {
				const msg = JSON.parse(String(ev.data)) as {
					type: string;
					chunk?: LogLineItem;
					event?: LogLineItem;
					deployment?: StreamDonePayload['deployment'];
					error?: string;
				};
				if (msg.type === 'log' && (msg.chunk || msg.event)) {
					const item = (msg.chunk || msg.event)!;
					setLines((prev) => {
						const next = [...prev.slice(-2000), item];
						linesRef.current = next;
						return next;
					});

					// Surface a rich toast with stack inspector for live CRITICAL process crashes / OOM kills
					if (item.event && (item.event.kind === 'crash' || item.event.kind === 'oom')) {
						const evTs = parseTimestampMs(item.timestamp);
						const isLive = Number.isNaN(evTs) || evTs >= wsConnectedAtMsRef.current - 3000;
						const now = Date.now();
						if (isLive && now - lastCrashToastAtRef.current >= 6000) {
							lastCrashToastAtRef.current = now;
							const recent = linesRef.current.slice(-60);
							const stderrTail = recent.filter((l) => !l.event && l.stream === 'stderr').slice(-40);
							const stackSource = stderrTail.length > 0 ? stderrTail : recent.filter((l) => !l.event).slice(-15);
							const preview = pickErrorPreview(stderrTail) || item.line.replace(/^CRITICAL\s*[·:-]\s*/i, '');
							const stackText = stackSource
								.map((l) => stripAnsi(l.line))
								.join('\n')
								.trim();
							toastRef.current({
								type: 'error',
								title: item.event.kind === 'oom' ? `${title}: Out of memory (OOM)` : `${title}: Critical process crash`,
								description: preview,
								stack: stackText || undefined,
								duration: 9000,
								action: {
									label: 'Inspect Runs',
									onClick: () => setRunsDrawerOpen(true),
								},
							});
						}
					}
				} else if (msg.type === 'done' || msg.type === 'end') {
					setConnected(false);
					setStreamEnded(true);
					if (msg.deployment?.status) setDoneStatus(msg.deployment.status);
					onStreamDoneRef.current?.({ deployment: msg.deployment, error: msg.error });
				} else if (msg.type === 'error' && msg.error) {
					const isMissing = /404|no such container|not found/i.test(msg.error);
					if (isMissing) {
						setContainerMissing(true);
						setConnected(false);
						setStreamEnded(true);
						onStreamErrorRef.current?.(msg.error);
					} else {
						setLines((prev) => [...prev, { stream: 'stderr', line: msg.error!, timestamp: new Date().toISOString() }]);
						onStreamErrorRef.current?.(msg.error);
					}
				}
			} catch {
				// ignore malformed frame
			}
		};
		return () => {
			closedByEffect = true;
			ws.close();
		};
	}, [wsPath, reconnectKey, manualReconnect]);

	// Auto-reconnect container logs while container is running or restarting (unless container was replaced/404)
	useEffect(() => {
		if (!wsPath || !streamEnded || connected || containerMissing) return;
		const shouldAutoReconnect = containerState === 'running' || containerState === 'restarting';
		if (!shouldAutoReconnect) {
			setReconnecting(false);
			return;
		}
		setReconnecting(true);
		const timer = window.setTimeout(() => {
			setManualReconnect((n) => n + 1);
		}, 2500);
		return () => window.clearTimeout(timer);
	}, [wsPath, streamEnded, connected, containerState, containerMissing]);

	const brandTitle = useMemo(() => title.trim().toUpperCase() || 'XERNERX', [title]);
	const scopeLabel = useMemo(() => scope.trim().toUpperCase(), [scope]);

	const processRuns = useMemo(() => segmentProcessRuns(lines), [lines]);
	const hasRunHistory = processRuns.length > 1;
	const crashCount = useMemo(() => processRuns.filter((r) => r.status === 'crashed' || r.status === 'oom').length, [processRuns]);
	const latestRun = processRuns.length > 0 ? processRuns[processRuns.length - 1]! : null;
	const previousRun = processRuns.length > 1 ? processRuns[processRuns.length - 2]! : null;

	// Choose which lines appear in the main terminal (Current Run, Focused Past Run, or All Runs)
	const visibleRawLines = useMemo(() => {
		if (processRuns.length === 0 || runViewMode === 'all') return lines;
		if (focusedRunIndex !== null) {
			const match = processRuns.find((r) => r.index === focusedRunIndex);
			if (match) return match.lines;
		}
		if (!latestRun) return lines;
		if (previousRun) {
			const prevCount = processRuns.length - 1;
			const archivedNote = `${prevCount} previous run${prevCount === 1 ? '' : 's'} archived in Runs drawer`;
			const prevExit =
				previousRun.status === 'oom'
					? `Run #${previousRun.index} killed by OOM (exit ${previousRun.exitCode ?? 137}) — ${archivedNote}`
					: previousRun.status === 'crashed'
						? `Run #${previousRun.index} crashed (exit code ${previousRun.exitCode ?? 1}) — ${archivedNote}`
						: `Run #${previousRun.index} exited cleanly (exit code ${previousRun.exitCode ?? 0}) — ${archivedNote}`;
			const transitionLine: LogLineItem = {
				stream: previousRun.status === 'crashed' || previousRun.status === 'oom' ? 'stderr' : 'system',
				timestamp: previousRun.endedAt || latestRun.startedAt || new Date().toISOString(),
				line: prevExit,
				event: {
					kind: previousRun.status === 'oom' ? 'oom' : previousRun.status === 'crashed' ? 'crash' : 'exit',
					exitCode: previousRun.exitCode,
					oomKilled: previousRun.oomKilled,
				},
			};
			return [transitionLine, ...latestRun.lines];
		}
		return latestRun.lines;
	}, [lines, processRuns, runViewMode, focusedRunIndex, latestRun, previousRun]);

	const terminalLines: TerminalLine[] = useMemo(() => {
		const out = buildTerminalLines(visibleRawLines, scopeLabel);

		if (out.length > 0 && !connected && focusedRunIndex === null) {
			if (containerMissing) {
				out.push({ id: '__status_missing', type: 'system', prefix: 'DOCKER', text: 'Container replaced — syncing new container...' });
			} else if (reconnecting) {
				out.push({
					id: '__status_reconnecting',
					type: 'system',
					prefix: 'DOCKER',
					text: containerState === 'restarting' ? 'Container restarting — waiting for Docker...' : 'Reconnecting log stream...',
				});
			} else if (doneStatus) {
				out.push({
					id: '__status_done',
					type: doneStatus === 'failed' ? 'stderr' : doneStatus === 'rolled_back' ? 'warning' : 'success',
					text:
						doneStatus === 'failed'
							? 'Deployment failed'
							: doneStatus === 'rolled_back'
								? 'Deployment rolled back — previous process kept running'
								: 'Deployment finished',
				});
			} else if (streamEnded && wsPath) {
				out.push({
					id: '__status_ended',
					type: 'system',
					prefix: 'DOCKER',
					text: containerState && containerState !== 'running' ? `Container ${containerState} — process is not running` : 'Stream ended',
				});
			}
		}

		return out;
	}, [visibleRawLines, scopeLabel, connected, focusedRunIndex, containerMissing, reconnecting, containerState, doneStatus, streamEnded, wsPath]);

	const terminalStatus: TerminalStatus = useMemo(() => {
		if (focusedRunIndex !== null) {
			const focused = processRuns.find((r) => r.index === focusedRunIndex);
			if (focused?.status === 'crashed' || focused?.status === 'oom') return 'error';
			if (focused?.status === 'exited') return 'success';
			return 'idle';
		}
		if (connected || reconnecting || containerMissing) return 'running';
		if (doneStatus === 'failed' || doneStatus === 'rolled_back' || latestRun?.status === 'crashed' || latestRun?.status === 'oom') return 'error';
		if (doneStatus === 'running' || doneStatus === 'succeeded') return 'success';
		return 'idle';
	}, [focusedRunIndex, processRuns, connected, reconnecting, containerMissing, doneStatus, latestRun?.status]);

	const downloadLogs = () => {
		const content = visibleRawLines.map((l) => `[${l.timestamp}] [${l.stream}] ${stripAnsi(l.line)}`).join('\n');
		const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${title.replace(/[^a-z0-9-_]+/gi, '_')}_${scope.toLowerCase()}.log`;
		a.click();
		URL.revokeObjectURL(url);
	};

	const resolvedEmptyMessage = containerMissing
		? 'Container updated — syncing new stream...'
		: emptyText || (streamEnded ? 'No log output emitted.' : 'Waiting for log output...');

	const activeSubtitle = focusedRunIndex !== null ? `Run #${focusedRunIndex} (archived)` : subtitle;

	return (
		<>
			<Terminal
				fill
				ansi
				copyLine
				searchable
				showTimestamps
				copyable
				clearable
				autoScroll
				onClear={() => {
					setLines([]);
					setFocusedRunIndex(null);
				}}
				title={headerSlot ? undefined : `${brandTitle}${scopeLabel ? ` | ${scopeLabel}` : ''}`}
				cwd={activeSubtitle}
				headerSlot={headerSlot}
				headerActions={
					<div className="flex items-center gap-1.5">
						{focusedRunIndex !== null && (
							<Button size="xs" variant="primary" shape="pill" onClick={() => setFocusedRunIndex(null)}>
								Back to Live
							</Button>
						)}
						{processRuns.length > 0 && (
							<Button
								size="xs"
								variant={crashCount > 0 ? 'danger' : 'secondary'}
								shape="pill"
								onClick={() => setRunsDrawerOpen(true)}
								title="Inspect previous process runs, crashes, and Docker restarts"
							>
								<History className="h-3 w-3" />
								<span>
									Runs ({processRuns.length}
									{crashCount > 0 ? ` · ${crashCount} crash${crashCount === 1 ? '' : 'es'}` : ''})
								</span>
							</Button>
						)}
						{wsPath && (
							<Button size="icon-xs" variant="secondary" ghost title="Reconnect log stream" onClick={() => setManualReconnect((n) => n + 1)}>
								<RefreshCw className="h-3.5 w-3.5" />
							</Button>
						)}
						<Button size="icon-xs" variant="secondary" ghost title="Download .log" onClick={downloadLogs}>
							<Download className="h-3.5 w-3.5" />
						</Button>
					</div>
				}
				status={terminalStatus}
				lines={terminalLines}
				emptyMessage={resolvedEmptyMessage}
				ariaLabel={`${title} ${scope} logs`}
				className="min-h-[260px]"
			/>

			<Drawer
				open={runsDrawerOpen}
				onOpenChange={setRunsDrawerOpen}
				side="right"
				size="lg"
				title="Process Runs & Restarts"
				description="Each container start, clean exit, crash, and Docker restart is separated automatically."
				icon={<History className="h-4 w-4 text-(--accent)" />}
				badge={
					<Badge variant={crashCount > 0 ? 'danger' : 'accent'} size="sm">
						{processRuns.length} run{processRuns.length === 1 ? '' : 's'}
						{crashCount > 0 ? ` · ${crashCount} critical` : ''}
					</Badge>
				}
			>
				<div className="space-y-4">
					{hasRunHistory && (
						<div className="space-y-1.5">
							<div className="text-[11px] font-semibold uppercase tracking-wider text-(--text-muted)">Main Terminal View</div>
							<Tabs
								variant="primary"
								size="sm"
								fullWidth
								activeTab={runViewMode}
								onChange={(id) => {
									setRunViewMode(id as 'current' | 'all');
									setFocusedRunIndex(null);
								}}
								tabs={[
									{ id: 'current', label: 'Current Run Only', icon: <RotateCw className="h-3.5 w-3.5" /> },
									{ id: 'all', label: 'All Runs Combined', icon: <Layers className="h-3.5 w-3.5" /> },
								]}
							/>
						</div>
					)}

					{processRuns.length === 0 ? (
						<EmptyState
							ghost
							size="sm"
							icon={<History className="h-6 w-6" />}
							title="No restarts recorded"
							description="Container exit, crash, and Docker restart events will appear here automatically."
						/>
					) : (
						<div className="space-y-3">
							{[...processRuns].reverse().map((run, revIdx) => {
								const isLatest = revIdx === 0;
								const isCritical = run.status === 'crashed' || run.status === 'oom';
								return (
									<RunDrawerCard
										key={run.index}
										run={run}
										isLatest={isLatest}
										defaultOpen={revIdx === 1 && isCritical}
										scopeLabel={scopeLabel}
										onFocusInTerminal={() => {
											setRunViewMode('current');
											setFocusedRunIndex(isLatest ? null : run.index);
											setRunsDrawerOpen(false);
										}}
									/>
								);
							})}
						</div>
					)}
				</div>
			</Drawer>
		</>
	);
}
