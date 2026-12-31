/**
 * gameClient.js
 * Central frontend engine hub & orchestrator.
 * Owns all major client DOD systems, runs the fixed-timestep prediction/render loop,
 * handles DayZ 1st/3rd person perspective + detached Free Cam, and mounts DebugClient.
 */

import * as THREE from 'three';
import { CONFIG } from './configClient.js';
import { EntityStore } from './entityClient.js';
import { WorldClient } from './worldClient.js';
import { PhysicsClient } from './physicsClient.js';
import { RenderClient } from './renderClient.js';
import { InputClient } from './inputClient.js';
import { InventoryClient } from './inventoryClient.js';
import { NetworkClient } from './networkClient.js';
import { DebugClient } from './debugClient.js';

export class GameClient {
	constructor({ canvas, schema, preloader, mobileMount, debugMount, statusEl }) {
		this.canvas = canvas;
		this.schema = schema;
		this.preloader = preloader;
		this.statusEl = statusEl;

		this.isFirstPerson = true;
		this.freeCamActive = false;
		this.freeCamPos = new Float64Array([0.0, 25.0, 0.0]);
		this.moveSpeedMult = 1.0;

		this._running = false;
		this._lastTime = 0;
		this._accum = 0;
		this._pingTimer = 0;
		this._prevButtons = 0;

		// Core DOD & Subsystem Factories
		this.entities = new EntityStore(this.schema);
		this.render = new RenderClient(this.canvas, this.schema, this.entities, this.preloader, null);
		this.world = new WorldClient(this.render.scene, this.preloader, CONFIG.DEFAULT_WORLD_SEED);
		this.render.world = this.world;

		this.physics = new PhysicsClient(this.schema, this.entities, this.world);
        this.inventory = new InventoryClient(document.getElementById('hud-layer'), this);
		this.input = new InputClient(this.canvas, mobileMount);
		this.network = new NetworkClient(this.entities, this.world, this.physics);

		this.network.onStatusChange = (text) => {
			if (this.statusEl) {
				this.statusEl.textContent = text;
				this.statusEl.style.display = text === 'ONLINE' ? 'none' : 'block';
			}
		};

		this.network.onWelcome = ({ localHandle, spawnX, spawnY, spawnZ }) => {
			this.entities.spawnWithHandle(localHandle, 1, spawnX, spawnY, spawnZ, 0, 1, CONFIG.FLAG_PLAYER_OWNED);
			this.freeCamPos[0] = spawnX;
			this.freeCamPos[1] = spawnY + 6.0;
			this.freeCamPos[2] = spawnZ;
			this.world.updateAroundCamera(spawnX, spawnZ);
		};

		window.addEventListener('keydown', (e) => {
			if (e.code === 'F5') {
				e.preventDefault();
				this.isFirstPerson = !this.isFirstPerson;
			}
		}, { passive: false });

		// Detachable Debug Hub
		this.debug = debugMount ? new DebugClient(debugMount, this) : null;
	}

	setFreeCam(enabled) {
		this.freeCamActive = Boolean(enabled);
		if (this.freeCamActive) {
			const localIdx = this.entities.resolveIndex(this.network.localEntityHandle);
			if (localIdx !== 0) {
				this.freeCamPos[0] = this.entities.pos[localIdx * 3];
				this.freeCamPos[1] = this.entities.pos[localIdx * 3 + 1] + 4.0;
				this.freeCamPos[2] = this.entities.pos[localIdx * 3 + 2];
			}
		}
	}

	start(authConfig) {
		if (this._running) return;
		this._running = true;
		this._lastTime = performance.now();

		this.network.connect(authConfig.wsUrl, authConfig.jwt);
		requestAnimationFrame((t) => this._frameLoop(t));
	}

	_frameLoop(now) {
		if (!this._running) return;
		requestAnimationFrame((t) => this._frameLoop(t));

		const rawDt = Math.min(0.05, Math.max(0.0, (now - this._lastTime) * 0.001));
		this._lastTime = now;
		this._accum = Math.min(0.05, this._accum + rawDt);

		const fixedDt = CONFIG.CLIENT_FIXED_DT;
		const localIdx = this.entities.resolveIndex(this.network.localEntityHandle);

		while (this._accum >= fixedDt) {
			this._accum -= fixedDt;
			this._fixedStep(fixedDt, localIdx);
		}

		// Smoothly interpolate remote entities at full display refresh rate
		this.entities.stepInterpolation(rawDt, localIdx);

		// Chunk streaming & floating origin follow Free Cam when detached, else local player
		if (this.freeCamActive) {
			this.world.updateAroundCamera(this.freeCamPos[0], this.freeCamPos[2]);
			this.render.camera.position.set(
				this.freeCamPos[0] - this.world.floatingOrigin[0],
				this.freeCamPos[1] - this.world.floatingOrigin[1],
				this.freeCamPos[2] - this.world.floatingOrigin[2]
			);
			this.render.camera.rotation.y = this.input.lookYaw;
			this.render.camera.rotation.x = this.input.pitch;
		} else if (localIdx !== 0) {
			const px = this.entities.pos[localIdx * 3];
			const pz = this.entities.pos[localIdx * 3 + 2];
			this.world.updateAroundCamera(px, pz);
		}

		this.render.syncEntities(rawDt, localIdx, this.network.worldTick, {
			isFirstPerson: this.isFirstPerson,
			freeCamActive: this.freeCamActive,
			lookYaw: this.input.lookYaw,
			lookPitch: this.input.pitch
		});

		if (this.debug) {
			this.debug.update(rawDt);
		}

		if (this.inventory) {
			this.inventory.update();
		}

		this.render.render();
	}


	_fixedStep(dt, localIdx) {
		const frame = this.input.pollInputFrame(dt);

		if (this.freeCamActive) {
			this._stepFreeCamera(frame, dt);
			if (localIdx !== 0) {
				const idleFrame = {
					seq: frame.seq,
					dt,
					moveX: 0,
					moveY: 0,
					yaw: this.entities.yawPitch[localIdx * 2],
					pitch: 0,
					buttons: 0,
					speedMult: 1.0
				};
				this.network.lastSentSeq = idleFrame.seq;
				this.network.sendInput(idleFrame);
			}
		} else if (localIdx !== 0) {
			const playerFrame = {
				...frame,
				speedMult: this.moveSpeedMult
			};
			this.physics.recordAndPredict(localIdx, playerFrame);
			this.network.lastSentSeq = playerFrame.seq;
			this.network.sendInput(playerFrame);

			const interactPressed = (frame.buttons & CONFIG.BTN_INTERACT) !== 0 && (this._prevButtons & CONFIG.BTN_INTERACT) === 0;
			if (interactPressed) {
				this._triggerForwardInteract(localIdx, frame.lookYaw, frame.pitch);
			}
		}

		this._prevButtons = frame.buttons;

		this._pingTimer += dt;
		if (this._pingTimer >= 2.0) {
			this._pingTimer = 0.0;
			this.network.sendPing();
		}
	}

	_stepFreeCamera(frame, dt) {
		const speed = ((frame.buttons & CONFIG.BTN_SPRINT) ? 45.0 : 18.0) * Math.min(3.0, this.moveSpeedMult);
		const sinY = Math.sin(frame.lookYaw);
		const cosY = Math.cos(frame.lookYaw);
		const cosP = Math.cos(frame.pitch);
		const sinP = Math.sin(frame.pitch);

		const fwdX = -sinY * cosP;
		const fwdY = sinP;
		const fwdZ = -cosY * cosP;
		const rightX = cosY;
		const rightZ = -sinY;

		let vert = 0.0;
		if ((frame.buttons & CONFIG.BTN_JUMP) !== 0) vert += 1.0;
		if ((frame.buttons & CONFIG.BTN_CROUCH) !== 0) vert -= 1.0;

		this.freeCamPos[0] += (fwdX * frame.moveY + rightX * frame.moveX) * speed * dt;
		this.freeCamPos[1] += (fwdY * frame.moveY + vert) * speed * dt;
		this.freeCamPos[2] += (fwdZ * frame.moveY + rightZ * frame.moveX) * speed * dt;
	}
	_flashDoorCurtain() {
		let curtain = document.getElementById('doorTransitionCurtain');
		if (!curtain) {
			curtain = document.createElement('div');
			curtain.id = 'doorTransitionCurtain';
			curtain.style.cssText = 'position:fixed;inset:0;background:#08090c;pointer-events:none;z-index:90;opacity:1;transition:opacity 0.24s ease-out;';
			document.body.appendChild(curtain);
		}
		curtain.style.transition = 'none';
		curtain.style.opacity = '1';
		void curtain.offsetWidth;
		curtain.style.transition = 'opacity 0.24s ease-out';
		curtain.style.opacity = '0';
	}

	_triggerForwardInteract(localIdx, yaw, pitch) {
		const p3 = localIdx * 3;
		const ox = this.entities.pos[p3];
		const oy = this.entities.pos[p3 + 1] + this.entities.bounds[localIdx * 2 + 1] * 1.5;
		const oz = this.entities.pos[p3 + 2];

		const cosP = Math.cos(pitch);
		const dx = -Math.sin(yaw) * cosP;
		const dy = Math.sin(pitch);
		const dz = -Math.cos(yaw) * cosP;

		const isLookingAtDoor = (doorX, doorY, doorZ) => {
			const vx = doorX - ox;
			const vy = (doorY + 1.15) - oy;
			const vz = doorZ - oz;
			const t = vx * dx + vy * dy + vz * dz;
			if (0.1 >= t || t > 3.6) return false;
			const perpSq = (vx * vx + vy * vy + vz * vz) - t * t;
			return 0.75 >= perpSq;
		};

		// 1. Check active interior exit door
		if (this.world.activeInterior) {
			const room = this.world.activeInterior;
			const rSin = Math.sin(room.roomYaw);
			const rCos = Math.cos(room.roomYaw);
			const exitX = room.anchorX - rSin * room.id;
			const exitZ = room.anchorZ - rCos * room.id;
			if (isLookingAtDoor(exitX, room.anchorY, exitZ)) {
				this._flashDoorCurtain();
				const sinB = Math.sin(room.b.yaw);
				const cosB = Math.cos(room.b.yaw);
				this.entities.pos[p3] = room.b.x - sinB * (room.b.halfD + 1.15);
				this.entities.pos[p3 + 1] = room.b.y + 0.05;
				this.entities.pos[p3 + 2] = room.b.z - cosB * (room.b.halfD + 1.15);
				this.world.clearActiveInterior();
				this.network.sendInteract(4, CONFIG.NULL_ENTITY, room.rx, room.rz, 0x7FFF);
				return;
			}
		}

		// 2. Check exterior building front doors
		const rx = Math.floor(ox / 1536.0);
		const rz = Math.floor(oz / 1536.0);
		const s = this.world.getSettlementAtRegion(rx, rz);
		if (s && !this.world.activeInterior) {
			const layout = this.world.getSettlementLayout(s);
			for (let bIdx = 0; bIdx < layout.buildings.length; bIdx++) {
				const b = layout.buildings[bIdx];
				const sinB = Math.sin(b.yaw);
				const cosB = Math.cos(b.yaw);
				const doorX = b.x - sinB * b.halfD;
				const doorZ = b.z - cosB * b.halfD;
				if (isLookingAtDoor(doorX, b.y, doorZ)) {
					this._flashDoorCurtain();
					// const useOffset = this.world.useOffsetInteriors !== false;
					const useOffset = Boolean(this.world.useOffsetInteriors);
					this.world.enterBuildingInterior(rx, rz, bIdx, b, useOffset);
					const room = this.world.activeInterior;
					this.entities.pos[p3] = room.anchorX - Math.sin(room.roomYaw) * (room.id - 0.85);
					this.entities.pos[p3 + 1] = room.anchorY + 0.02;
					this.entities.pos[p3 + 2] = room.anchorZ - Math.cos(room.roomYaw) * (room.id - 0.85);
					const packedIdx = (bIdx & 0x7FFF) | (useOffset ? 0x8000 : 0);
					this.network.sendInteract(4, CONFIG.NULL_ENTITY, rx, rz, packedIdx);
					return;
				}
			}
		}

		let bestHandle = CONFIG.NULL_ENTITY;
		let bestDist = 4.2;

		for (let idx = 1; idx !== this.entities.highWaterMark; idx++) {
			if (idx === localIdx) continue;
			const f = this.entities.flags[idx];
			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_TRANSFORM) === 0) continue;
			if (this.entities.parentContainer[idx] !== CONFIG.NULL_ENTITY) continue;

			const ex = this.entities.pos[idx * 3] - ox;
			const ey = (this.entities.pos[idx * 3 + 1] + this.entities.bounds[idx * 2 + 1]) - oy;
			const ez = this.entities.pos[idx * 3 + 2] - oz;
			const proj = ex * dx + ey * dy + ez * dz;
			if (0.0 > proj || proj > bestDist) continue;

			const perpSq = (ex * ex + ey * ey + ez * ez) - proj * proj;
			const rad = this.entities.bounds[idx * 2] + 0.45;
			if (rad * rad >= perpSq) {
				bestDist = proj;
				bestHandle = this.entities.getHandle(idx);
			}
		}

		if (bestHandle !== CONFIG.NULL_ENTITY) {
			this.network.sendInteract(0, bestHandle);
			return;
		}

		const cx = Math.floor(ox / CONFIG.CHUNK_SIZE);
		const cz = Math.floor(oz / CONFIG.CHUNK_SIZE);
		const chunk = this.world.chunks.get(`${cx},${cz}`);
		if (!chunk) return;

		let bestObjIdx = 0xFFFF;
		let bestObjDist = 4.2;
		for (let i = 0; i !== chunk.objects.length; i++) {
			const obj = chunk.objects[i];
			const ex = obj.wx - ox;
			const ez = obj.wz - oz;
			const proj = ex * dx + ez * dz;
			if (0.0 > proj || proj > bestObjDist) continue;
			const perpSq = (ex * ex + ez * ez) - proj * proj;
			if (1.2 >= perpSq) {
				bestObjDist = proj;
				bestObjIdx = obj.objIdx;
			}
		}

		if (bestObjIdx !== 0xFFFF) {
			this.world.hideSeedObject(cx, cz, bestObjIdx);
			this.network.sendInteract(1, CONFIG.NULL_ENTITY, cx, cz, bestObjIdx);
		}
	}


}
















// // static/js/app/gameClient.js
// import * as THREE from 'three';
// import { sendNetworkActions } from './networkClient.js';
// import { pollControllerSystem } from './controllerClient.js';
// import { initWorldScene, updateWorldChunks } from './worldClient.js';
// import { createCamera, updateCameraSystem } from './cameraClient.js';
// import { createRenderer, resizeViewport, entityMeshes, syncAndRenderEntities } from './renderClient.js';
// import { updateAimRaycast, getCameraAimRay } from './raycastClient.js';
// import { renderDebugOverlay } from './debugClient.js';

// export function startClientLoop(viewportWrap, gameCanvas, debugCanvas, registry) {
//     const scene = new THREE.Scene();
//     const camera = createCamera(gameCanvas);
//     const renderer = createRenderer(gameCanvas);
//     const debugCtx = debugCanvas.getContext('2d');

//     initWorldScene(scene);

//     let lastTime = performance.now();
//     function frame(now) {
//         const dt = Math.min(0.1, (now - lastTime) / 1000);
//         lastTime = now;
//         registry.fps = dt > 0 ? Math.round(1 / dt) : 0;

//         resizeViewport(viewportWrap, gameCanvas, debugCanvas, renderer, camera);
//         pollControllerSystem(registry, dt);
//         updateCameraSystem(camera, registry);
//         updateWorldChunks(scene, camera, registry);
//         syncAndRenderEntities(renderer, scene, camera, registry, now / 1000);
//         updateAimRaycast(camera, entityMeshes, registry);

//         const aimRay = registry.input.events.fireTrigger ? getCameraAimRay(camera) : null;
//         sendNetworkActions(registry, aimRay);
//         renderDebugOverlay(debugCtx, debugCanvas, camera, registry);

//         requestAnimationFrame(frame);
//     }

//     requestAnimationFrame(frame);
// }
