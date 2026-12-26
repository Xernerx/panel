/** @format */

const XERNERX_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)*xernerx\.com$/i;
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const ELECTRON_PULSE_ORIGIN = 'app://pulse';

let cachedParentOrigin: string | null = null;

export function isAllowedPulseParentOrigin(origin: string): boolean {
	if (!origin || origin === 'null') return false;
	if (typeof window !== 'undefined' && origin === window.location.origin) return true;
	if (origin === ELECTRON_PULSE_ORIGIN) return true;
	if (XERNERX_ORIGIN_RE.test(origin)) return true;
	if (LOOPBACK_ORIGIN_RE.test(origin)) return true;
	return false;
}

export function resolveVerifiedParentOrigin(): string | null {
	if (cachedParentOrigin) return cachedParentOrigin;
	if (typeof window !== 'undefined') {
		try {
			const paramOrigin = new URLSearchParams(window.location.search).get('parentOrigin')?.trim();
			if (paramOrigin && isAllowedPulseParentOrigin(paramOrigin)) {
				cachedParentOrigin = paramOrigin;
				return paramOrigin;
			}
		} catch {
			// ignore
		}
	}
	if (typeof document === 'undefined' || !document.referrer) return null;
	try {
		const refOrigin = new URL(document.referrer).origin;
		if (isAllowedPulseParentOrigin(refOrigin)) {
			cachedParentOrigin = refOrigin;
			return refOrigin;
		}
	} catch {
		// ignore malformed referrer
	}
	return null;
}

export function isTrustedPulseParentEvent(event: MessageEvent): boolean {
	if (typeof window === 'undefined') return false;
	if (event.source !== window.parent) return false;
	if (!isAllowedPulseParentOrigin(event.origin)) return false;
	const expected = resolveVerifiedParentOrigin();
	if (expected && event.origin !== expected) return false;
	cachedParentOrigin = event.origin;
	return true;
}

export function postMessageToPulseParent(payload: unknown): void {
	if (typeof window === 'undefined' || !window.parent || window.parent === window) return;
	const targetOrigin = resolveVerifiedParentOrigin();
	if (!targetOrigin || !isAllowedPulseParentOrigin(targetOrigin)) return;
	try {
		window.parent.postMessage(payload, targetOrigin);
	} catch {
		// ignore cross-origin failure
	}
}
