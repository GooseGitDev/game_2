
/**
 * mainClient.js
 * Frontend entry point & lifecycle orchestrator.
 * Loads SchemaRegistry, runs PreloaderClient (math-art & .gltf cache),
 * reads Supabase auth credentials from window.GAME2_AUTH, and launches GameClient.
 */

import { SchemaRegistry } from './schemaClient.js';
import { PreloaderClient } from './preloaderClient.js';
import { GameClient } from './gameClient.js';

async function bootstrap() {
	const statusEl = document.getElementById('status-banner');
	const canvas = document.getElementById('game-canvas');
	const mobileMount = document.getElementById('mobile-controls-mount');
	const debugMount = document.getElementById('debug-hub-mount');

	try {
		if (statusEl) statusEl.textContent = 'LOADING SCHEMAS...';
		const schema = new SchemaRegistry();
		await schema.load('/data/archetypes.json', '/data/factions.json');

		if (statusEl) statusEl.textContent = 'GENERATING MATH-ART ASSETS...';
		const preloader = new PreloaderClient(schema);
		await preloader.preloadAll((progress) => {
			if (statusEl) {
				statusEl.textContent = `PRELOADING ASSETS ${Math.round(progress * 100)}%`;
			}
		});

		const game = new GameClient({
			canvas,
			schema,
			preloader,
			mobileMount,
			debugMount,
			statusEl
		});

		window.game = game;
		
		const authConfig = window.GAME2_AUTH || {
			jwt: 'dev:local_explorer',
			wsUrl: `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/game_2`
		};

		game.start(authConfig);
	} catch (err) {
		console.error('Failed to bootstrap game_2 client:', err);
		if (statusEl) {
			statusEl.textContent = `BOOT ERROR: ${err.message}`;
		}
	}
}

window.addEventListener('DOMContentLoaded', bootstrap);





















// // static/js/app/mainClient.js
// import { createRegistry } from './ecsRegistryClient.js';
// import { connectSocket } from './networkClient.js';
// import { initControllerSystem } from './controllerClient.js';
// import { startClientLoop } from './gameClient.js';
// import { initDebugControls } from './debugClient.js';

// export async function bootGameEngine(viewportWrap, gameCanvas, debugCanvas, auth = null) {
//     if (!gameCanvas || !debugCanvas) return;

//     const registry = createRegistry();
//     registry.auth = auth;

//     initDebugControls();
//     initControllerSystem(viewportWrap, gameCanvas, registry);
//     connectSocket(registry);
//     startClientLoop(viewportWrap, gameCanvas, debugCanvas, registry);
// }
