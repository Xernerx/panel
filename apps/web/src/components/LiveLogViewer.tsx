/** @format */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clock, Copy, Download, Pause, Play, RefreshCw, Search, Tag, Trash2 } from 'lucide-react';
import { buildWsUrl } from '../lib/api';
import { classifyLogSeverity, hasAnsiCodes, isNativeXernerxTerminalLine, parseAnsi, stripAnsi, type TerminalLogSeverity } from '../lib/ansi';

export interface LogLineItem {
	stream: 'stdout' | 'stderr' | 'system';
	line: string;
	timestamp: string;
}

export interface StreamDonePayload {
	deployment?: { id: string; status: string };
	error?: string;
}

interface LogGroup {
	id: string;
	stream: 'stdout' | 'stderr' | 'system';
	timestamp: string;
	lastTsMs: number;
	severity: TerminalLogSeverity;
	isNativeTerminal: boolean;
	items: LogLineItem[];
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const SAME_CALL_WINDOW_MS = 40;

const SEVERITY_RANK: Record<TerminalLogSeverity, number> = {
	debug: 0,
	info: 1,
	success: 2,
	warn: 3,
	error: 4,
};

const SEVERITY_META: Record<
	TerminalLogSeverity,
	{ symbol: string; symbolClass: string; fallbackTextClass: string; railClass: string; badgeClass: string }
> = {
	info: {
		symbol: 'ℹ',
		symbolClass: 'text-[#60a5fa]',
		fallbackTextClass: 'text-zinc-200',
		railClass: 'border-[#60a5fa]/45',
		badgeClass: 'text-[#60a5fa]/70',
	},
	success: {
		symbol: '✔',
		symbolClass: 'text-[#4ade80]',
		fallbackTextClass: 'text-emerald-300',
		railClass: 'border-[#4ade80]/50',
		badgeClass: 'text-[#4ade80]/70',
	},
	warn: {
		symbol: '⚠',
		symbolClass: 'text-[#facc15]',
		fallbackTextClass: 'text-amber-200',
		railClass: 'border-[#facc15]/50',
		badgeClass: 'text-[#facc15]/70',
	},
	error: {
		symbol: '✖',
		symbolClass: 'text-[#f87171]',
		fallbackTextClass: 'text-rose-300',
		railClass: 'border-[#f87171]/55',
		badgeClass: 'text-[#f87171]/70',
	},
	debug: {
		symbol: 'ℹ',
		symbolClass: 'text-zinc-500',
		fallbackTextClass: 'text-zinc-400',
		railClass: 'border-zinc-600/60',
		badgeClass: 'text-zinc-500',
	},
};

function formatClockTime(iso: string): string {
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

function groupLogLines(lines: LogLineItem[]): LogGroup[] {
	const groups: LogGroup[] = [];

	for (let i = 0; i < lines.length; i += 1) {
		const item = lines[i]!;
		const tsMs = parseTimestampMs(item.timestamp);
		const nativeTerminal = isNativeXernerxTerminalLine(item.line);
		const plain = stripAnsi(item.line);
		const isBuildKitStep = /^#\d+\s+/.test(plain.trimStart());
		const severity = classifyLogSeverity(item.line, item.stream);

		const prev = groups[groups.length - 1];
		const canJoin =
			prev &&
			prev.stream === item.stream &&
			!prev.isNativeTerminal &&
			!nativeTerminal &&
			!isBuildKitStep &&
			!Number.isNaN(prev.lastTsMs) &&
			!Number.isNaN(tsMs) &&
			tsMs - prev.lastTsMs >= 0 &&
			tsMs - prev.lastTsMs <= SAME_CALL_WINDOW_MS;

		if (canJoin) {
			prev.items.push(item);
			prev.lastTsMs = tsMs;
			if (SEVERITY_RANK[severity] > SEVERITY_RANK[prev.severity]) {
				prev.severity = severity;
			}
		} else {
			groups.push({
				id: `${item.timestamp}-${i}`,
				stream: item.stream,
				timestamp: item.timestamp,
				lastTsMs: tsMs,
				severity,
				isNativeTerminal: nativeTerminal,
				items: [item],
			});
		}
	}

	// Trim empty leading/trailing lines inside each group so stack traces don't start with an empty row
	const cleaned: LogGroup[] = [];
	for (const g of groups) {
		let start = 0;
		let end = g.items.length;
		while (start < end && stripAnsi(g.items[start]!.line).trim() === '') start += 1;
		while (end > start && stripAnsi(g.items[end - 1]!.line).trim() === '') end -= 1;
		if (start < end) {
			cleaned.push({ ...g, items: g.items.slice(start, end) });
		}
	}

	return cleaned;
}

function AnsiMessage({ text, fallbackClass }: { text: string; fallbackClass: string }) {
	const segments = useMemo(() => parseAnsi(text), [text]);
	const styled = useMemo(() => hasAnsiCodes(text), [text]);

	if (segments.length === 0) {
		return <span className={fallbackClass}>&nbsp;</span>;
	}

	return (
		<span className={`${styled ? 'text-zinc-100' : fallbackClass} break-all whitespace-pre-wrap`}>
			{segments.map((seg, i) =>
				seg.style ? (
					<span key={i} style={seg.style}>
						{seg.text}
					</span>
				) : (
					<React.Fragment key={i}>{seg.text}</React.Fragment>
				)
			)}
		</span>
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
	const [lines, setLines] = useState<LogLineItem[]>(initialLogs || []);
	const [connected, setConnected] = useState(false);
	const [streamEnded, setStreamEnded] = useState(false);
	const [doneStatus, setDoneStatus] = useState<string | null>(null);
	const [reconnecting, setReconnecting] = useState(false);
	const [containerMissing, setContainerMissing] = useState(false);
	const [follow, setFollow] = useState(true);
	const [showPrefix, setShowPrefix] = useState(true);
	const [showTimestamps, setShowTimestamps] = useState(true);
	const [filter, setFilter] = useState('');
	const [copied, setCopied] = useState(false);
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const copiedTimerRef = useRef<number | null>(null);
	const [manualReconnect, setManualReconnect] = useState(0);
	const [spinnerFrame, setSpinnerFrame] = useState(0);
	const containerRef = useRef<HTMLDivElement | null>(null);
	const onStreamDoneRef = useRef(onStreamDone);
	const onStreamErrorRef = useRef(onStreamError);

	useEffect(() => {
		onStreamDoneRef.current = onStreamDone;
	}, [onStreamDone]);

	useEffect(() => {
		onStreamErrorRef.current = onStreamError;
	}, [onStreamError]);

	useEffect(() => {
		setLines(initialLogs || []);
		setStreamEnded(false);
		setDoneStatus(null);
		setReconnecting(false);
		setContainerMissing(false);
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
					deployment?: { id: string; status: string };
					error?: string;
				};
				if (msg.type === 'log' && (msg.chunk || msg.event)) {
					const item = (msg.chunk || msg.event)!;
					setLines((prev) => [...prev.slice(-1500), item]);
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

	// @xernerx/terminal Spinner 80ms Braille loop while live, reconnecting, or syncing replaced container
	useEffect(() => {
		if (!connected && !reconnecting && !containerMissing) return;
		const timer = window.setInterval(() => {
			setSpinnerFrame((f) => (f + 1) % SPINNER_FRAMES.length);
		}, 80);
		return () => window.clearInterval(timer);
	}, [connected, reconnecting, containerMissing]);

	const filtered = useMemo(() => {
		if (!filter.trim()) return lines;
		const q = filter.toLowerCase();
		return lines.filter((l) => stripAnsi(l.line).toLowerCase().includes(q));
	}, [lines, filter]);

	const grouped = useMemo(() => groupLogLines(filtered), [filtered]);

	useEffect(() => {
		if (follow && containerRef.current) {
			containerRef.current.scrollTop = containerRef.current.scrollHeight;
		}
	}, [grouped, follow, connected, streamEnded]);

	const brandTitle = useMemo(() => title.trim().toUpperCase() || 'XERNERX', [title]);
	const scopeLabel = useMemo(() => scope.trim().toUpperCase(), [scope]);

	const copySnippet = async (key: string, text: string) => {
		try {
			await navigator.clipboard.writeText(stripAnsi(text));
			setCopiedKey(key);
			if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
			copiedTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1400);
		} catch {
			// clipboard unavailable
		}
	};

	useEffect(() => {
		return () => {
			if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
		};
	}, []);

	const copyLogs = async () => {
		const content = filtered.map((l) => `${formatClockTime(l.timestamp)} | ${stripAnsi(l.line)}`).join('\n');
		try {
			await navigator.clipboard.writeText(content);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1600);
		} catch {
			// clipboard unavailable
		}
	};

	const downloadLogs = () => {
		const content = filtered.map((l) => `[${l.timestamp}] [${l.stream}] ${stripAnsi(l.line)}`).join('\n');
		const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${title.replace(/[^a-z0-9-_]+/gi, '_')}_${scope.toLowerCase()}.log`;
		a.click();
		URL.revokeObjectURL(url);
	};

	return (
		<div className="flex min-h-[260px] flex-1 flex-col rounded-2xl border border-[#e879f9]/20 bg-[#09090f] shadow-[0_12px_36px_rgba(9,9,15,0.22)] overflow-hidden">
			{/* @xernerx/terminal header chrome */}
			<div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-white/10 bg-white/[0.025]">
				<div className="flex flex-wrap items-center gap-2.5 min-w-0 font-mono text-xs">
					{connected ? (
						<span className="text-[#22d3ee] font-bold w-3 text-center select-none">{SPINNER_FRAMES[spinnerFrame]}</span>
					) : (
						<span className={`h-2 w-2 rounded-full shrink-0 ${streamEnded && lines.length > 0 ? 'bg-emerald-400/75' : 'bg-zinc-600'}`} />
					)}
					{headerSlot ? (
						headerSlot
					) : (
						<>
							<span className="font-bold text-[#e879f9] tracking-wide truncate">{brandTitle}</span>
							{scopeLabel && (
								<>
									<span className="text-zinc-600 select-none">|</span>
									<span className="text-[#22d3ee] font-semibold shrink-0">{scopeLabel}</span>
								</>
							)}
						</>
					)}
					{subtitle && (
						<>
							<span className="text-zinc-600 select-none hidden sm:inline">|</span>
							<span className="text-zinc-400 truncate hidden sm:inline">{subtitle}</span>
						</>
					)}
					<span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400 shrink-0">{filtered.length} lines</span>
				</div>

				<div className="flex items-center gap-1.5">
					<div className="relative">
						<Search className="h-3.5 w-3.5 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
						<input
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
							placeholder="Filter logs..."
							className="pl-7 pr-2 py-1 text-xs font-mono rounded-lg bg-white/5 border border-white/10 text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-[#e879f9]/60 w-32 sm:w-44"
						/>
					</div>
					<button
						type="button"
						onClick={() => setShowPrefix((v) => !v)}
						title="Toggle @xernerx/terminal prefix"
						className={`cursor-pointer p-1.5 rounded-lg border text-xs transition ${
							showPrefix ? 'border-[#e879f9]/45 bg-[#e879f9]/15 text-[#f0abfc]' : 'border-white/10 text-zinc-400 hover:text-zinc-200'
						}`}
					>
						<Tag className="h-3.5 w-3.5" />
					</button>
					<button
						type="button"
						onClick={() => setShowTimestamps((v) => !v)}
						title="Toggle timestamps"
						className={`cursor-pointer p-1.5 rounded-lg border text-xs transition ${
							showTimestamps ? 'border-[#22d3ee]/45 bg-[#22d3ee]/15 text-[#67e8f9]' : 'border-white/10 text-zinc-400 hover:text-zinc-200'
						}`}
					>
						<Clock className="h-3.5 w-3.5" />
					</button>
					<button
						type="button"
						onClick={() => setFollow((v) => !v)}
						title={follow ? 'Pause auto-scroll' : 'Follow logs'}
						className={`cursor-pointer p-1.5 rounded-lg border text-xs transition ${
							follow ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' : 'border-white/10 text-zinc-400 hover:text-zinc-200'
						}`}
					>
						{follow ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
					</button>
					{wsPath && (
						<button
							type="button"
							onClick={() => setManualReconnect((n) => n + 1)}
							title="Reconnect log stream"
							className="cursor-pointer p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-zinc-200 transition"
						>
							<RefreshCw className="h-3.5 w-3.5" />
						</button>
					)}
					<button
						type="button"
						onClick={() => void copyLogs()}
						title="Copy logs"
						className="cursor-pointer p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-zinc-200 transition"
					>
						{copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
					</button>
					<button
						type="button"
						onClick={downloadLogs}
						title="Download logs"
						className="cursor-pointer p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-zinc-200 transition"
					>
						<Download className="h-3.5 w-3.5" />
					</button>
					<button
						type="button"
						onClick={() => setLines([])}
						title="Clear view"
						className="cursor-pointer p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-rose-300 transition"
					>
						<Trash2 className="h-3.5 w-3.5" />
					</button>
				</div>
			</div>

			{/* Terminal viewport — dense lines with continuous same-call vertical indicator rail */}
			<div ref={containerRef} className="min-h-0 flex-1 font-mono text-[12px] leading-[1.35] px-3 py-2.5 overflow-auto select-text">
				{grouped.length === 0 ? (
					<div className="h-full flex flex-col items-center justify-center gap-3 text-zinc-500">
						{/* Signature @xernerx/terminal rounded magenta box banner */}
						<div className="rounded-xl border border-[#e879f9]/30 px-6 py-2.5 text-center">
							<div className="font-bold text-[#e879f9] tracking-widest text-xs">{brandTitle}</div>
							{scopeLabel && <div className="text-[10px] text-[#22d3ee]/80 mt-0.5">{scopeLabel}</div>}
						</div>
						<div className="flex items-center gap-2 text-xs text-zinc-400">
							{connected || containerMissing ? (
								<>
									<span className="text-[#22d3ee] font-bold">{SPINNER_FRAMES[spinnerFrame]}</span>
									<span>{containerMissing ? 'Container updated — syncing new stream...' : emptyText || 'Waiting for log output...'}</span>
								</>
							) : (
								<>
									<span className="text-[#60a5fa]">ℹ</span>
									<span>{emptyText || (streamEnded ? 'No log output emitted.' : 'Waiting for log output...')}</span>
								</>
							)}
						</div>
					</div>
				) : (
					<div className="space-y-0.5">
						{grouped.map((group) => {
							const meta = SEVERITY_META[group.severity];
							const isMultiLine = group.items.length > 1;

							if (group.isNativeTerminal) {
								const first = group.items[0]!;
								const rowKey = `${group.id}:0`;
								const isCopied = copiedKey === rowKey;
								return (
									<div key={group.id} className="group/line flex items-start justify-between gap-2 hover:bg-white/[0.03] px-1 rounded">
										<div className="flex items-baseline gap-2 min-w-0 flex-1">
											{showTimestamps && <span className="text-zinc-600 shrink-0 select-none text-[11px]">{formatClockTime(first.timestamp)}</span>}
											<AnsiMessage text={first.line} fallbackClass={meta.fallbackTextClass} />
										</div>
										<button
											type="button"
											onClick={() => void copySnippet(rowKey, first.line)}
											title="Copy line"
											aria-label="Copy line"
											className={`shrink-0 select-none cursor-pointer rounded p-0.5 transition ${
												isCopied
													? 'opacity-100 text-emerald-400'
													: 'opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100 text-zinc-500 hover:bg-white/10 hover:text-zinc-200'
											}`}
										>
											{isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
										</button>
									</div>
								);
							}

							const blockKey = `${group.id}:block`;
							const isBlockCopied = copiedKey === blockKey;
							const singleKey = `${group.id}:0`;
							const isSingleCopied = copiedKey === singleKey;

							return (
								<div
									key={group.id}
									className={`group/block flex items-stretch gap-1.5 px-1 rounded ${isMultiLine ? 'my-1' : 'group/line hover:bg-white/[0.03]'}`}
								>
									{/* Left: @xernerx/terminal symbol + prefix (shown once per call) */}
									<div className="shrink-0 select-none whitespace-nowrap flex flex-col items-start">
										<div className="flex items-start gap-1.5">
											<span className={`${meta.symbolClass} w-3.5 text-center`}>{meta.symbol}</span>
											{showPrefix && (
												<span>
													<span className="font-bold text-[#e879f9]">{brandTitle}</span>
													{scopeLabel && (
														<>
															<span className="text-zinc-600"> | </span>
															<span className="text-[#22d3ee]">{scopeLabel}</span>
														</>
													)}
													{showTimestamps && (
														<>
															<span className="text-zinc-600"> | </span>
															<span className="text-zinc-500">{formatClockTime(group.timestamp)}</span>
														</>
													)}
												</span>
											)}
											{!showPrefix && showTimestamps && <span className="text-zinc-500">{formatClockTime(group.timestamp)}</span>}
										</div>
										{isMultiLine && (
											<button
												type="button"
												onClick={() => void copySnippet(blockKey, group.items.map((it) => stripAnsi(it.line)).join('\n'))}
												title={`Copy all ${group.items.length} lines in block`}
												aria-label={`Copy all ${group.items.length} lines in block`}
												className={`mt-1 ml-5 inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition ${
													isBlockCopied
														? 'opacity-100 bg-emerald-500/15 text-emerald-400'
														: 'opacity-0 group-hover/block:opacity-100 focus-visible:opacity-100 bg-white/[0.05] text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
												}`}
											>
												{isBlockCopied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
												<span>{isBlockCopied ? 'Copied' : `Copy ${group.items.length} lines`}</span>
											</button>
										)}
									</div>

									{/* Right: separator pipe for single-line, or continuous colored vertical rail for same-call multi-line output */}
									{isMultiLine ? (
										<div className={`flex-1 min-w-0 border-l-2 ${meta.railClass} pl-2.5 ml-0.5 space-y-0`}>
											{group.items.map((item, idx) => {
												const empty = stripAnsi(item.line).trim() === '';
												if (empty) {
													return <div key={`${item.timestamp}-${idx}`} className="h-2" />;
												}
												const lineSev = classifyLogSeverity(item.line, item.stream);
												const lineFallback =
													lineSev === 'error' || group.severity === 'error'
														? meta.fallbackTextClass
														: SEVERITY_META[lineSev].fallbackTextClass;
												const lineKey = `${group.id}:${idx}`;
												const isLineCopied = copiedKey === lineKey;
												return (
													<div
														key={`${item.timestamp}-${idx}`}
														className="group/line flex items-start justify-between gap-2 hover:bg-white/[0.04] rounded px-1 -mx-1"
													>
														<div className="min-w-0 flex-1">
															<AnsiMessage text={item.line} fallbackClass={lineFallback} />
														</div>
														<button
															type="button"
															onClick={() => void copySnippet(lineKey, item.line)}
															title="Copy line"
															aria-label="Copy line"
															className={`shrink-0 select-none cursor-pointer rounded p-0.5 transition ${
																isLineCopied
																	? 'opacity-100 text-emerald-400'
																	: 'opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100 text-zinc-500 hover:bg-white/10 hover:text-zinc-200'
															}`}
														>
															{isLineCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
														</button>
													</div>
												);
											})}
										</div>
									) : (
										<div className="flex-1 min-w-0 flex items-start justify-between gap-2">
											<div className="flex-1 min-w-0 flex items-baseline gap-1.5">
												{(showPrefix || showTimestamps) && <span className="text-zinc-600 select-none shrink-0">|</span>}
												<AnsiMessage text={group.items[0]!.line} fallbackClass={meta.fallbackTextClass} />
											</div>
											<button
												type="button"
												onClick={() => void copySnippet(singleKey, group.items[0]!.line)}
												title="Copy line"
												aria-label="Copy line"
												className={`shrink-0 select-none cursor-pointer rounded p-0.5 transition ${
													isSingleCopied
														? 'opacity-100 text-emerald-400'
														: 'opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100 text-zinc-500 hover:bg-white/10 hover:text-zinc-200'
												}`}
											>
												{isSingleCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
											</button>
										</div>
									)}
								</div>
							);
						})}

						{/* Stream-end / reconnecting status only when not actively streaming */}
						{!connected && (containerMissing || reconnecting || (streamEnded && wsPath)) && (
							<div className="pt-2 px-1 flex items-center gap-2 text-[11px] select-none">
								{containerMissing ? (
									<>
										<span className="text-[#22d3ee] font-bold w-3.5 text-center">{SPINNER_FRAMES[spinnerFrame]}</span>
										<span className="text-zinc-400">Container replaced — syncing new container...</span>
									</>
								) : reconnecting ? (
									<>
										<span className="text-[#22d3ee] font-bold w-3.5 text-center">{SPINNER_FRAMES[spinnerFrame]}</span>
										<span className="text-zinc-400">
											{containerState === 'restarting' ? 'Container restarting — reconnecting...' : 'Reconnecting log stream...'}
										</span>
									</>
								) : doneStatus ? (
									<>
										<span className={`w-3.5 text-center ${doneStatus === 'failed' ? 'text-[#f87171]' : 'text-[#4ade80]'}`}>
											{doneStatus === 'failed' ? '✖' : '✔'}
										</span>
										<span className="text-zinc-500">{doneStatus === 'failed' ? 'Deployment failed' : 'Deployment finished'}</span>
									</>
								) : containerState && containerState !== 'running' ? (
									<>
										<span className="text-zinc-500 w-3.5 text-center">ℹ</span>
										<span className="text-zinc-500">Container {containerState} — process is not running</span>
									</>
								) : (
									<>
										<span className="text-zinc-500 w-3.5 text-center">ℹ</span>
										<span className="text-zinc-500">Stream ended</span>
										<button
											type="button"
											onClick={() => setManualReconnect((n) => n + 1)}
											className="cursor-pointer text-[#22d3ee]/80 hover:text-[#22d3ee] underline underline-offset-2"
										>
											reconnect
										</button>
									</>
								)}
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
}
