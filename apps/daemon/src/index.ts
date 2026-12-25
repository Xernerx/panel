import { createPanelServer } from './server.js';

const panel = await createPanelServer();

const address = await panel.start();
console.log(`[xernerx-panel] Local UI & API listening on ${address} (data: ${panel.config.dataDir})`);
if (!panel.auth.isSetupCompleted()) {
	if (panel.auth.canUseSshBootstrap()) {
		console.log("[xernerx-panel] First-run setup active — verify with this server's SSH password in the web UI.");
	} else {
		console.log(`[xernerx-panel] First-run setup active — Bootstrap Setup Token: ${panel.auth.fallbackBootstrapSecret}`);
	}
}
if (panel.config.autoPulseHeadless) {
	console.log(`[xernerx-panel] Auto-managing Xernerx Pulse Headless companion on port :${panel.config.pulseHeadlessPort}`);
}

const shutdown = async () => {
	console.log('\n[xernerx-panel] Shutting down...');
	await panel.stop();
	process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
