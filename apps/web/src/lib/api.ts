const TOKEN_KEY = 'xernerx_panel_token';

export function getStoredToken(): string | null {
	try {
		return localStorage.getItem(TOKEN_KEY);
	} catch {
		return null;
	}
}

export function setStoredToken(token: string | null): void {
	try {
		if (token) localStorage.setItem(TOKEN_KEY, token);
		else localStorage.removeItem(TOKEN_KEY);
	} catch {
		// ignore
	}
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
	const token = getStoredToken();
	const headers = new Headers(init?.headers || {});
	if (token && !headers.has('Authorization')) {
		headers.set('Authorization', `Bearer ${token}`);
	}
	if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
		headers.set('Content-Type', 'application/json');
	}

	const res = await fetch(url, {
		...init,
		headers,
		credentials: 'include',
	});

	const data = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) {
		throw new Error(data.error || `Request failed (${res.status})`);
	}
	return data;
}

export function buildWsUrl(path: string): string {
	const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
	const token = getStoredToken();
	const sep = path.includes('?') ? '&' : '?';
	const qs = token ? `${sep}token=${encodeURIComponent(token)}` : '';
	return `${proto}//${window.location.host}${path}${qs}`;
}

export function formatBytes(bytes?: number): string {
	if (!bytes || bytes <= 0) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let idx = 0;
	let val = bytes;
	while (val >= 1024 && idx < units.length - 1) {
		val /= 1024;
		idx += 1;
	}
	return `${val.toFixed(val >= 100 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}
