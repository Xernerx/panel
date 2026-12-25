import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Clock, Download, Pause, Play, Search, Trash2 } from 'lucide-react';
import { buildWsUrl } from '../lib/api';

export interface LogLineItem {
	stream: 'stdout' | 'stderr' | 'system';
	line: string;
	timestamp: string;
}

export function LiveLogViewer({ wsPath, title, initialLogs, onStreamDone }: { wsPath?: string; title: string; initialLogs?: LogLineItem[]; onStreamDone?: () => void }) {
	const [lines, setLines] = useState<LogLineItem[]>(initialLogs || []);
	const [connected, setConnected] = useState(false);
	const [follow, setFollow] = useState(true);
	const [showTimestamps, setShowTimestamps] = useState(true);
	const [filter, setFilter] = useState('');
	const containerRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		setLines(initialLogs || []);
	}, [wsPath]);

	useEffect(() => {
		if (!wsPath) return;
		const ws = new WebSocket(buildWsUrl(wsPath));
		ws.onopen = () => setConnected(true);
		ws.onclose = () => setConnected(false);
		ws.onmessage = (ev) => {
			try {
				const msg = JSON.parse(String(ev.data)) as {
					type: string;
					chunk?: LogLineItem;
					event?: LogLineItem;
					error?: string;
				};
				if (msg.type === 'log' && (msg.chunk || msg.event)) {
					const item = (msg.chunk || msg.event)!;
					setLines((prev) => [...prev.slice(-1500), item]);
				} else if (msg.type === 'done' || msg.type === 'end') {
					onStreamDone?.();
				} else if (msg.type === 'error' && msg.error) {
					setLines((prev) => [...prev, { stream: 'stderr', line: msg.error!, timestamp: new Date().toISOString() }]);
				}
			} catch {
				// ignore malformed frame
			}
		};
		return () => ws.close();
	}, [wsPath]);

	const filtered = useMemo(() => {
		if (!filter.trim()) return lines;
		const q = filter.toLowerCase();
		return lines.filter((l) => l.line.toLowerCase().includes(q));
	}, [lines, filter]);

	useEffect(() => {
		if (follow && containerRef.current) {
			containerRef.current.scrollTop = containerRef.current.scrollHeight;
		}
	}, [filtered, follow]);

	const downloadLogs = () => {
		const content = filtered.map((l) => `[${l.timestamp}] [${l.stream}] ${l.line}`).join('\n');
		const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${title.replace(/[^a-z0-9-_]+/gi, '_')}.log`;
		a.click();
		URL.revokeObjectURL(url);
	};

	return (
		<div className="flex flex-col rounded-2xl border border-white/10 bg-[#0b0b10] overflow-hidden">
			<div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-white/10 bg-white/[0.03]">
				<div className="flex items-center gap-2 min-w-0">
					<span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-500'}`} />
					<span className="text-xs font-semibold text-zinc-200 truncate">{title}</span>
					<span className="text-[11px] text-zinc-500 font-mono">{filtered.length} lines</span>
				</div>
				<div className="flex items-center gap-1.5">
					<div className="relative">
						<Search className="h-3.5 w-3.5 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
						<input
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
							placeholder="Filter logs..."
							className="pl-7 pr-2 py-1 text-xs rounded-lg bg-white/5 border border-white/10 text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-[#8b7cf6] w-36 sm:w-44"
						/>
					</div>
					<button
						type="button"
						onClick={() => setShowTimestamps((v) => !v)}
						title="Toggle timestamps"
						className={`p-1.5 rounded-lg border text-xs ${showTimestamps ? 'border-[#8b7cf6]/50 bg-[#8b7cf6]/15 text-[#c4b5fd]' : 'border-white/10 text-zinc-400 hover:text-zinc-200'}`}
					>
						<Clock className="h-3.5 w-3.5" />
					</button>
					<button
						type="button"
						onClick={() => setFollow((v) => !v)}
						title={follow ? 'Pause auto-scroll' : 'Follow logs'}
						className={`p-1.5 rounded-lg border text-xs ${follow ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' : 'border-white/10 text-zinc-400 hover:text-zinc-200'}`}
					>
						{follow ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
					</button>
					<button type="button" onClick={downloadLogs} title="Download logs" className="p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-zinc-200">
						<Download className="h-3.5 w-3.5" />
					</button>
					<button type="button" onClick={() => setLines([])} title="Clear view" className="p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-rose-300">
						<Trash2 className="h-3.5 w-3.5" />
					</button>
				</div>
			</div>

			<div ref={containerRef} className="font-mono text-xs leading-relaxed p-3 h-80 sm:h-96 overflow-auto space-y-0.5 select-text">
				{filtered.length === 0 ? (
					<div className="h-full flex flex-col items-center justify-center text-zinc-500 gap-2">
						<ArrowDownToLine className="h-5 w-5 opacity-60" />
						<span>Waiting for log output...</span>
					</div>
				) : (
					filtered.map((item, idx) => (
						<div key={`${item.timestamp}-${idx}`} className="flex gap-2 hover:bg-white/[0.03] px-1 rounded">
							{showTimestamps && <span className="text-zinc-600 shrink-0 select-none">{item.timestamp.slice(11, 23)}</span>}
							<span
								className={
									item.stream === 'stderr'
										? 'text-rose-400 break-all whitespace-pre-wrap'
										: item.stream === 'system'
											? 'text-[#a78bfa] break-all whitespace-pre-wrap'
											: 'text-zinc-200 break-all whitespace-pre-wrap'
								}
							>
								{item.line}
							</span>
						</div>
					))
				)}
			</div>
		</div>
	);
}
