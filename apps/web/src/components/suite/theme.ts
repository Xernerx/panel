/** @format */

export type ThemeMode = 'dark' | 'light';

export const XERNERX_DEFAULT_ACCENT = '#8b7cf6';

export function getSystemThemeMode(): ThemeMode {
	if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark';
	return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applySystemTheme(): ThemeMode {
	const mode = getSystemThemeMode();
	if (typeof document === 'undefined') return mode;
	const root = document.documentElement;
	if (mode === 'dark') {
		root.classList.add('dark');
	} else {
		root.classList.remove('dark');
	}
	root.style.setProperty('--accent', XERNERX_DEFAULT_ACCENT);
	root.style.setProperty('--accent-readable', XERNERX_DEFAULT_ACCENT);
	root.style.setProperty('--accent-contrast', '#fafafa');
	return mode;
}
