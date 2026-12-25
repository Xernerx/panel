import type { FastifyRequest } from 'fastify';

export interface RateLimitResult {
	allowed: boolean;
	retryAfterSec: number;
	remaining: number;
}

export class SlidingWindowRateLimiter {
	private readonly maxAttempts: number;
	private readonly windowMs: number;
	private readonly hits = new Map<string, number[]>();

	constructor(maxAttempts: number, windowMs: number) {
		this.maxAttempts = maxAttempts;
		this.windowMs = windowMs;
	}

	public consume(key: string): RateLimitResult {
		const now = Date.now();
		const cutoff = now - this.windowMs;
		const existing = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);

		if (existing.length >= this.maxAttempts) {
			const oldest = existing[0] ?? now;
			const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
			this.hits.set(key, existing);
			return { allowed: false, retryAfterSec, remaining: 0 };
		}

		existing.push(now);
		this.hits.set(key, existing);

		if (this.hits.size > 2000) {
			for (const [k, list] of this.hits.entries()) {
				if (list.every((ts) => ts <= cutoff)) {
					this.hits.delete(k);
				}
			}
		}

		return {
			allowed: true,
			retryAfterSec: 0,
			remaining: Math.max(0, this.maxAttempts - existing.length),
		};
	}

	public reset(key: string): void {
		this.hits.delete(key);
	}
}

export function getClientIp(req: FastifyRequest): string {
	const cfIp = req.headers['cf-connecting-ip'];
	if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
	const xff = req.headers['x-forwarded-for'];
	if (typeof xff === 'string' && xff.trim()) {
		const first = xff.split(',')[0]?.trim();
		if (first) return first;
	}
	return req.ip || 'unknown';
}

export function isHttpsRequest(req: FastifyRequest): boolean {
	if (req.protocol === 'https') return true;
	const xfProto = req.headers['x-forwarded-proto'];
	if (typeof xfProto === 'string') {
		const first = xfProto.split(',')[0]?.trim().toLowerCase();
		if (first === 'https') return true;
	}
	const cfVisitor = req.headers['cf-visitor'];
	if (typeof cfVisitor === 'string' && cfVisitor.toLowerCase().includes('"https"')) {
		return true;
	}
	return false;
}

export function getSessionCookieOptions(req: FastifyRequest) {
	return {
		path: '/',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure: isHttpsRequest(req),
		maxAge: 7 * 24 * 60 * 60,
	};
}
