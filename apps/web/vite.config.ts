import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiTarget = process.env.PANEL_API_TARGET || 'http://127.0.0.1:4060';
const wsTarget = apiTarget.replace(/^http/i, 'ws');
const isLocalDaemon = /^https?:\/\/(127\.0\.0\.1|localhost):4060\/?$/i.test(apiTarget);
const port = Number(process.env.VITE_PORT || (isLocalDaemon ? 4061 : 4060));

export default defineConfig({
	plugins: [react(), tailwindcss()],
	server: {
		port,
		proxy: {
			'/api': {
				target: apiTarget,
				changeOrigin: true,
				secure: false,
				cookieDomainRewrite: '',
			},
			'/ws': {
				target: wsTarget,
				changeOrigin: true,
				secure: false,
				ws: true,
			},
		},
	},
});
