/** @format */

import type { CSSProperties } from 'react';

export interface AnsiSegment {
	text: string;
	style?: CSSProperties;
}

const STANDARD_COLORS: Record<number, string> = {
	0: '#27272a', // black
	1: '#f87171', // red
	2: '#4ade80', // green
	3: '#facc15', // yellow
	4: '#60a5fa', // blue
	5: '#e879f9', // magenta (@xernerx/terminal signature)
	6: '#22d3ee', // cyan (@xernerx/terminal scope)
	7: '#e4e4e7', // white
};

const BRIGHT_COLORS: Record<number, string> = {
	0: '#71717a', // brightBlack / gray
	1: '#fca5a5', // brightRed
	2: '#86efac', // brightGreen
	3: '#fde047', // brightYellow
	4: '#93c5fd', // brightBlue
	5: '#f0abfc', // brightMagenta
	6: '#67e8f9', // brightCyan
	7: '#fafafa', // brightWhite
};

function ansi256ToHex(n: number): string | undefined {
	if (n < 0 || n > 255) return undefined;
	if (n < 8) return STANDARD_COLORS[n];
	if (n < 16) return BRIGHT_COLORS[n - 8];
	if (n >= 232) {
		const gray = 8 + (n - 232) * 10;
		return `rgb(${gray}, ${gray}, ${gray})`;
	}
	const idx = n - 16;
	const r = Math.floor(idx / 36);
	const g = Math.floor((idx % 36) / 6);
	const b = idx % 6;
	const levels = [0, 95, 135, 175, 215, 255];
	return `rgb(${levels[r]}, ${levels[g]}, ${levels[b]})`;
}

// Strips OSC sequences (window title, hyperlinks) and non-SGR CSI cursor/clear sequences
const NON_SGR_ANSI_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-HJ-Za-ln-z]/g;
const ANY_ANSI_RE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-9;?]*[ -/]*[@-~])/g;
const SGR_TOKEN_RE = /\x1b\[([0-9;]*)m/g;

export function hasAnsiCodes(input: string): boolean {
	return /\x1b\[[0-9;]*m/.test(input);
}

export function stripAnsi(input: string): string {
	return input.replace(ANY_ANSI_RE, '');
}

/**
 * Normalizes carriage returns (`\r` progress overwrites) and strips cursor control sequences
 * while preserving SGR color/style codes.
 */
function sanitizeControlSequences(input: string): string {
	let cleaned = input.replace(NON_SGR_ANSI_RE, '');
	if (cleaned.includes('\r')) {
		const parts = cleaned.split('\r');
		const nonEmpty = parts.filter((p) => p.length > 0);
		cleaned = parts[parts.length - 1] || nonEmpty[nonEmpty.length - 1] || '';
	}
	return cleaned;
}

export function parseAnsi(input: string): AnsiSegment[] {
	const cleaned = sanitizeControlSequences(input);
	if (!cleaned) return [];

	const segments: AnsiSegment[] = [];
	let fg: string | undefined;
	let bg: string | undefined;
	let bold = false;
	let dim = false;
	let italic = false;
	let underline = false;
	let strikethrough = false;
	let inverse = false;

	const currentStyle = (): CSSProperties | undefined => {
		const style: CSSProperties = {};
		const effectiveFg = inverse ? bg || '#09090f' : fg;
		const effectiveBg = inverse ? fg || '#e4e4e7' : bg;

		if (effectiveFg) style.color = effectiveFg;
		if (effectiveBg) style.backgroundColor = effectiveBg;
		if (bold) style.fontWeight = 700;
		if (dim) style.opacity = 0.6;
		if (italic) style.fontStyle = 'italic';
		if (underline || strikethrough) {
			style.textDecoration = [underline ? 'underline' : '', strikethrough ? 'line-through' : ''].filter(Boolean).join(' ');
		}
		return Object.keys(style).length > 0 ? style : undefined;
	};

	SGR_TOKEN_RE.lastIndex = 0;
	let lastIndex = 0;
	let match: RegExpExecArray | null;

	while ((match = SGR_TOKEN_RE.exec(cleaned)) !== null) {
		if (match.index > lastIndex) {
			segments.push({
				text: cleaned.slice(lastIndex, match.index),
				style: currentStyle(),
			});
		}

		const rawCodes = match[1];
		const codes = rawCodes ? rawCodes.split(';').map((c) => (c === '' ? 0 : Number.parseInt(c, 10))) : [0];

		for (let i = 0; i < codes.length; i += 1) {
			const code = codes[i] ?? 0;
			if (code === 0) {
				fg = undefined;
				bg = undefined;
				bold = false;
				dim = false;
				italic = false;
				underline = false;
				strikethrough = false;
				inverse = false;
			} else if (code === 1) {
				bold = true;
			} else if (code === 2) {
				dim = true;
			} else if (code === 3) {
				italic = true;
			} else if (code === 4) {
				underline = true;
			} else if (code === 7) {
				inverse = true;
			} else if (code === 9) {
				strikethrough = true;
			} else if (code === 22) {
				bold = false;
				dim = false;
			} else if (code === 23) {
				italic = false;
			} else if (code === 24) {
				underline = false;
			} else if (code === 27) {
				inverse = false;
			} else if (code === 29) {
				strikethrough = false;
			} else if (code >= 30 && code <= 37) {
				fg = STANDARD_COLORS[code - 30];
			} else if (code === 39) {
				fg = undefined;
			} else if (code >= 40 && code <= 47) {
				bg = STANDARD_COLORS[code - 40];
			} else if (code === 49) {
				bg = undefined;
			} else if (code >= 90 && code <= 97) {
				fg = BRIGHT_COLORS[code - 90];
			} else if (code >= 100 && code <= 107) {
				bg = BRIGHT_COLORS[code - 100];
			} else if (code === 38 || code === 48) {
				const isFg = code === 38;
				const mode = codes[i + 1];
				if (mode === 5 && codes[i + 2] !== undefined) {
					const hex = ansi256ToHex(codes[i + 2]!);
					if (isFg) fg = hex;
					else bg = hex;
					i += 2;
				} else if (mode === 2 && codes[i + 4] !== undefined) {
					const rgb = `rgb(${codes[i + 2]}, ${codes[i + 3]}, ${codes[i + 4]})`;
					if (isFg) fg = rgb;
					else bg = rgb;
					i += 4;
				}
			}
		}

		lastIndex = SGR_TOKEN_RE.lastIndex;
	}

	if (lastIndex < cleaned.length) {
		segments.push({
			text: cleaned.slice(lastIndex),
			style: currentStyle(),
		});
	}

	return segments;
}

export type TerminalLogSeverity = 'info' | 'success' | 'warn' | 'error' | 'debug';

/**
 * Detects whether a line was already formatted by `@xernerx/terminal`
 * (e.g. `ℹ XERNERX | WS | 12:34:56 | ...` or `╭───...`).
 */
export function isNativeXernerxTerminalLine(rawLine: string): boolean {
	const plain = stripAnsi(rawLine).trimStart();
	if (/^[ℹ✔⚠✖]\s+\S+.*\|/.test(plain)) return true;
	if (/^[╭╰│─]/.test(plain)) return true;
	return false;
}

/**
 * Classifies a raw log line into a `@xernerx/terminal` severity level so symbols and colors
 * match `@xernerx/terminal` (`ℹ` info, `✔` success, `⚠` warn, `✖` error).
 */
export function classifyLogSeverity(rawLine: string, stream: 'stdout' | 'stderr' | 'system'): TerminalLogSeverity {
	const plain = stripAnsi(rawLine).trim();

	// Docker BuildKit writes normal build progress steps (`#1 [internal] ...`, `#5 DONE 0.3s`) to stderr.
	if (/^#\d+\s+/.test(plain)) {
		if (/\bERROR\b|\bFAIL(?:ED)?\b/i.test(plain)) return 'error';
		if (/\bDONE\b/.test(plain)) return 'success';
		if (/\bWARN(?:ING)?\b/i.test(plain)) return 'warn';
		return 'debug';
	}

	if (/\b(deployment succeeded|started \(|listening on|server ready|connected to|ready in)\b/i.test(plain) || /^✔/.test(plain)) {
		return 'success';
	}

	if (/\b(critical|deployment failed|fatal|unhandled|exception|syntaxerror|typeerror|referenceerror|enoent|eaddrinuse|err!)\b/i.test(plain) || /^✖/.test(plain)) {
		return 'error';
	}

	if (/\b(warn|warning|deprecated)\b/i.test(plain) || /^⚠/.test(plain)) {
		return 'warn';
	}

	if (/\b(debug|trace)\b/i.test(plain)) {
		return 'debug';
	}

	if (stream === 'stderr') {
		return 'error';
	}

	return 'info';
}
