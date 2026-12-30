/** @format */

import { useCallback, useEffect, useState } from 'react';

export type ServiceDetailTab = 'overview' | 'source' | 'deployments' | 'env' | 'domains' | 'files' | 'settings';

const VALID_SERVICE_TABS = new Set<ServiceDetailTab>(['overview', 'source', 'deployments', 'env', 'domains', 'files', 'settings']);

export type PanelRoute =
	| { kind: 'projects' }
	| { kind: 'settings' }
	| { kind: 'project-files'; projectSlug: string }
	| { kind: 'service'; projectSlug: string; serviceSlug: string; tab: ServiceDetailTab };

const ROUTE_CHANGE_EVENT = 'xernerx-panel:route-change';

function decodeSegment(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

export function parsePanelRoute(pathname: string): PanelRoute {
	const segments = pathname.split('/').filter(Boolean).map(decodeSegment);
	if (segments.length === 0) {
		return { kind: 'projects' };
	}

	if (segments.length === 1 && segments[0] === 'settings') {
		return { kind: 'settings' };
	}

	// `/projects/<projectSlug>/files` -> project-level file browser
	if (segments[0] === 'projects') {
		if (segments.length === 1) return { kind: 'projects' };
		if (segments.length === 3 && segments[2] === 'files') {
			return { kind: 'project-files', projectSlug: segments[1]! };
		}
		// Also support `/projects/<projectSlug>/<serviceSlug>[/<tab>]`
		const rest = segments.slice(1);
		if (rest.length >= 2) {
			const rawTab = rest[2] as ServiceDetailTab | undefined;
			const tab: ServiceDetailTab = rawTab && VALID_SERVICE_TABS.has(rawTab) ? rawTab : 'overview';
			return { kind: 'service', projectSlug: rest[0]!, serviceSlug: rest[1]!, tab };
		}
		return { kind: 'projects' };
	}

	// `/<projectSlug>/<serviceSlug>[/<tab>]` -> dedicated page per service
	if (segments.length >= 2) {
		const rawTab = segments[2] as ServiceDetailTab | undefined;
		const tab: ServiceDetailTab = rawTab && VALID_SERVICE_TABS.has(rawTab) ? rawTab : 'overview';
		return { kind: 'service', projectSlug: segments[0]!, serviceSlug: segments[1]!, tab };
	}

	return { kind: 'projects' };
}

export function formatPanelRoute(route: PanelRoute): string {
	switch (route.kind) {
		case 'projects':
			return '/';
		case 'settings':
			return '/settings';
		case 'project-files':
			return `/projects/${encodeURIComponent(route.projectSlug)}/files`;
		case 'service': {
			const base = `/${encodeURIComponent(route.projectSlug)}/${encodeURIComponent(route.serviceSlug)}`;
			return route.tab === 'overview' ? base : `${base}/${route.tab}`;
		}
	}
}

export function navigatePanelRoute(route: PanelRoute, options?: { replace?: boolean }): void {
	if (typeof window === 'undefined') return;
	const nextPath = formatPanelRoute(route);
	const search = window.location.search || '';
	const nextUrl = `${nextPath}${search}`;
	if (window.location.pathname === nextPath) return;

	if (options?.replace) {
		window.history.replaceState(null, '', nextUrl);
	} else {
		window.history.pushState(null, '', nextUrl);
	}
	window.dispatchEvent(new Event(ROUTE_CHANGE_EVENT));
}

export function usePanelRoute(): [PanelRoute, (route: PanelRoute, options?: { replace?: boolean }) => void] {
	const [route, setRoute] = useState<PanelRoute>(() =>
		typeof window !== 'undefined' ? parsePanelRoute(window.location.pathname) : { kind: 'projects' }
	);

	useEffect(() => {
		const sync = () => setRoute(parsePanelRoute(window.location.pathname));
		window.addEventListener('popstate', sync);
		window.addEventListener(ROUTE_CHANGE_EVENT, sync);
		return () => {
			window.removeEventListener('popstate', sync);
			window.removeEventListener(ROUTE_CHANGE_EVENT, sync);
		};
	}, []);

	const navigate = useCallback((next: PanelRoute, options?: { replace?: boolean }) => {
		navigatePanelRoute(next, options);
	}, []);

	return [route, navigate];
}
