/**
 * debugClient.js
 * Modular, completely detachable debug hub.
 * Provides live telemetry, 3D wireframe collision gizmos for entities AND world structures/props,
 * working Fog slider, complete 1..N archetype spawner, Look-At Target Inspector popup,
 * and quick-teleport helpers for nearest Sea Port / City.
 */

import * as THREE from 'three';
import { CONFIG } from './configClient.js';
import { generateProceduralNpcName } from './worldClient.js';


export class DebugClient {
	constructor(mountEl, game) {
		this.mountEl = mountEl;
		this.game = game;

		this.enabled = true;
		this.showChunkBorders = false;
		this.showCapsules = false;
		this.showSocketAxes = false;
		this.showInspector = true;

		this._frameCounter = 0;
		this._fpsAccum = 0;
		this.fps = 60;

		this.gizmoGroup = new THREE.Group();
		this.gizmoGroup.name = 'DebugGizmos';
		this.game.render.scene.add(this.gizmoGroup);

		this._chunkWireframe = this._buildChunkBorderGizmo();
		this.gizmoGroup.add(this._chunkWireframe);

		this._capsulePool = [];
		this._boxWirePool = [];
		this._axesPool = [];
		this._raycaster = new THREE.Raycaster();

		this.showFamilyWires = false;
		this._familyLines = null;


		this.panelEl = null;
		this.telemetryEl = null;
		this.inspectorEl = null;
		this._camBtn = null;
		this._buildPanelUI();
		this._buildInspectorUI();
	}

	_buildChunkBorderGizmo() {
		const size = CONFIG.CHUNK_SIZE;
		const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(size, 64, size));
		const mat = new THREE.LineBasicMaterial({ color: 0x88c0d0 });
		const lines = new THREE.LineSegments(geo, mat);
		lines.visible = false;
		return lines;
	}

	_buildInspectorUI() {
		if (!this.mountEl) return;
		const box = document.createElement('div');
		box.style.cssText = `
			position: fixed;
			left: 50%;
			top: 56%;
			transform: translateX(-50%);
			background: rgba(12, 16, 24, 0.86);
			border: 1px solid rgba(136, 192, 208, 0.45);
			color: #eceff4;
			font-family: monospace;
			font-size: 11px;
			padding: 6px 10px;
			border-radius: 4px;
			pointer-events: none;
			white-space: pre;
			line-height: 1.35;
			display: none;
			z-index: 40;
		`;
		document.body.appendChild(box);
		this.inspectorEl = box;
	}

	_buildPanelUI() {
		if (!this.mountEl) return;

		const container = document.createElement('div');
		container.style.cssText = `
			background: rgba(12, 15, 22, 0.86);
			border: 1px solid rgba(255, 255, 255, 0.18);
			color: #d8dee9;
			font-family: monospace;
			font-size: 11px;
			padding: 8px;
			width: 268px;
			border-radius: 4px;
		`;

		const header = document.createElement('div');
		header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-weight:bold;';
		header.innerHTML = '<span>DEBUG HUB [F3]</span>';

		const toggleBtn = document.createElement('button');
		toggleBtn.textContent = 'HIDE';
		toggleBtn.style.cssText = 'background:#2e3440;color:#eceff4;border:1px solid #4c566a;font-size:10px;cursor:pointer;padding:2px 5px;';
		header.appendChild(toggleBtn);
		container.appendChild(header);

		const body = document.createElement('div');
		container.appendChild(body);

		toggleBtn.addEventListener('click', () => {
			const hidden = body.style.display === 'none';
			body.style.display = hidden ? 'block' : 'none';
			toggleBtn.textContent = hidden ? 'HIDE' : 'SHOW';
		});

		this.telemetryEl = document.createElement('pre');
		this.telemetryEl.style.cssText = 'margin:0 0 8px 0;white-space:pre-wrap;line-height:1.35;color:#a3be8c;';
		body.appendChild(this.telemetryEl);

		const btnRow = document.createElement('div');
		btnRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:8px;';

		const makeToggle = (label, getter, setter) => {
			const b = document.createElement('button');
			b.textContent = label;
			b.style.cssText = 'background:#2e3440;color:#d8dee9;border:1px solid #4c566a;font-size:10px;padding:4px;cursor:pointer;';
			if (getter()) b.style.background = '#5e81ac';
			b.addEventListener('click', () => {
				const next = !getter();
				setter(next);
				b.style.background = next ? '#5e81ac' : '#2e3440';
			});
			return b;
		};

		btnRow.appendChild(makeToggle('Chunks', () => this.showChunkBorders, (v) => { this.showChunkBorders = v; }));
		btnRow.appendChild(makeToggle('Wireframes', () => this.showCapsules, (v) => { this.showCapsules = v; }));
		btnRow.appendChild(makeToggle('Sockets', () => this.showSocketAxes, (v) => { this.showSocketAxes = v; }));
		btnRow.appendChild(makeToggle('Inspector', () => this.showInspector, (v) => {
			this.showInspector = v;
			if (!v && this.inspectorEl) this.inspectorEl.style.display = 'none';
		}));

		btnRow.appendChild(makeToggle('Family Wires', () => this.showFamilyWires, (v) => {
			this.showFamilyWires = v;
			if (this._familyLines) this._familyLines.visible = v;
		}));

		const intBtn = makeToggle('Interior: In-Place', () => Boolean(this.game.world.useOffsetInteriors), (v) => {
			this.game.world.useOffsetInteriors = v;
			intBtn.textContent = v ? 'Interior: Sky Cell' : 'Interior: In-Place';
			const cur = this.game.world.activeInterior;
			if (cur) {
				this.game.world.enterBuildingInterior(cur.rx, cur.rz, cur.bIdx, cur.b, v);
				const packedIdx = (cur.bIdx & 0x7FFF) | (v ? 0x8000 : 0);
				this.game.network.sendInteract(4, CONFIG.NULL_ENTITY, cur.rx, cur.rz, packedIdx);
			}
		});

		intBtn.style.gridColumn = 'span 2';
		btnRow.appendChild(intBtn);


		this._camBtn = makeToggle('Cam: 1st [F5]', () => !this.game.isFirstPerson, (v) => {
			this.game.isFirstPerson = !v;
		});
		btnRow.appendChild(this._camBtn);

		btnRow.appendChild(makeToggle('Free Cam', () => this.game.freeCamActive, (v) => {
			this.game.setFreeCam(v);
		}));

		body.appendChild(btnRow);

		// Quick Explorer Teleport Buttons (Nearest Port / Nearest City)
		const navRow = document.createElement('div');
		navRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:8px;';

		const makeActionBtn = (label, onClick) => {
			const b = document.createElement('button');
			b.textContent = label;
			b.style.cssText = 'background:#3b4252;color:#88c0d0;border:1px solid #4c566a;font-size:10px;padding:4px;cursor:pointer;';
			b.addEventListener('click', onClick);
			return b;
		};

		navRow.appendChild(makeActionBtn('Jump: Port', () => this._jumpToSettlement(true)));
		navRow.appendChild(makeActionBtn('Jump: City', () => this._jumpToSettlement(false)));
		body.appendChild(navRow);

		this.npcPaused = false;
		const freezeBtn = makeToggle('Freeze NPCs', () => this.npcPaused, (v) => {
			this.npcPaused = v;
			this.game.network.sendDebugSpawn(0xFFFF);
		});
		freezeBtn.style.gridColumn = 'span 2';
		navRow.appendChild(freezeBtn);


		// Runtime Float Sliders
		body.appendChild(this._makeSlider('Move Speed', 0.5, 50.0, 0.5, this.game.moveSpeedMult, (val) => {
			this.game.moveSpeedMult = val;
		}));

		body.appendChild(this._makeSlider('Jump Mult', 0.2, 10.0, 0.2, 1.0, (val) => {
			this.game.physics.jumpMult = val;
			if (this.game.network.sendDebugSetJumpMult) {
				this.game.network.sendDebugSetJumpMult(val);
			}
		}));

		body.appendChild(this._makeSlider('FOV', 45, 110, 1, this.game.render.camera.fov, (val) => {
			this.game.render.camera.fov = val;
			this.game.render.camera.updateProjectionMatrix();
		}));

		const initFog = this.game.render._baseFogDensity !== undefined ? this.game.render._baseFogDensity : this.game.render.scene.fog.density;
		body.appendChild(this._makeSlider('Fog', 0.0, 0.025, 0.0005, initFog, (val) => {
			this.game.render._baseFogDensity = val;
			this.game.render.scene.fog.density = val;
		}));

		body.appendChild(this._makeSlider('Look Sens', 0.0005, 0.008, 0.0002, this.game.input.mouseSensitivity, (val) => {
			this.game.input.mouseSensitivity = val;
		}));

		body.appendChild(this._makeSlider('Age (Years)', 0.5, 90.0, 0.5, 26.0, (val) => {
			const ent = this.game.entities;
			if (!ent.age) return;
			const targetIdx = (this._lastInspectedIdx && this._lastInspectedIdx !== 0)
				? this._lastInspectedIdx
				: ent.resolveIndex(this.game.network.localEntityHandle);
			if (targetIdx !== 0) {
				ent.age[targetIdx] = val;
				const targetHandle = ent.getHandle(targetIdx);
				if (targetHandle && this.game.network.sendDebugSetAge) {
					this.game.network.sendDebugSetAge(targetHandle, val);
				}
			}
		}));

		body.appendChild(this._makeSlider('Time of Day (Hr)', 0.0, 24.0, 0.25, 6.0, (val) => {
			const sub = CONFIG.WORLD_SUBTICKS_PER_DAY;
			const curTick = this.game.network.worldTick || 0;
			const targetSub = Math.round((val / 24.0) * sub);
			const baseSub = (curTick + 18000) % sub;
			const offsetTicks = targetSub - baseSub;
			this.game.render.timeOffsetTicks = offsetTicks;
			if (this.game.network.sendDebugSetTimeOffset) {
				this.game.network.sendDebugSetTimeOffset(offsetTicks);
			}
		}));




		// Complete Archetype Spawner (All 1..N entities, items, buildings & port structures)
		const spawnRow = document.createElement('div');
		spawnRow.style.cssText = 'display:flex;gap:4px;margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.14);align-items:center;';

		const archSelect = document.createElement('select');
		archSelect.style.cssText = 'flex:1;min-width:0;background:#1b222c;color:#eceff4;border:1px solid #4c566a;border-radius:3px;padding:3px;font-family:monospace;font-size:10px;';
		const allIds = Object.keys(this.game.schema.idToMeta || {}).map(Number).sort((a, b) => a - b);
		for (const aid of allIds) {
			if (aid <= 0) continue;
			const meta = this.game.schema.idToMeta[aid];
			if (!meta) continue;
			const opt = document.createElement('option');
			opt.value = String(aid);
			opt.textContent = `${aid}: ${meta.name}`;
			archSelect.appendChild(opt);
		}

		const spawnBtn = document.createElement('button');
		spawnBtn.textContent = 'SPAWN';
		spawnBtn.style.cssText = 'background:#a3be8c;color:#0b0d10;border:none;border-radius:3px;padding:4px 7px;font-family:monospace;font-size:10px;font-weight:bold;cursor:pointer;';
		spawnBtn.addEventListener('click', () => {
			this.game.network.sendDebugSpawn(Number(archSelect.value));
		});

		spawnRow.appendChild(archSelect);
		spawnRow.appendChild(spawnBtn);
		body.appendChild(spawnRow);

		window.addEventListener('keydown', (e) => {
			if (e.code === 'F3') {
				e.preventDefault();
				const vis = container.style.display !== 'none';
				container.style.display = vis ? 'none' : 'block';
				if (vis && this.inspectorEl) this.inspectorEl.style.display = 'none';
			}
		});

		this.mountEl.appendChild(container);
		this.panelEl = container;
	}

	_jumpToSettlement(wantPort) {
		const world = this.game.world;
		const ent = this.game.entities;
		const localIdx = ent.resolveIndex(this.game.network.localEntityHandle);
		const curX = this.game.freeCamActive ? this.game.freeCamPos[0] : (localIdx ? ent.pos[localIdx * 3] : 0);
		const curZ = this.game.freeCamActive ? this.game.freeCamPos[2] : (localIdx ? ent.pos[localIdx * 3 + 2] : 0);
		const baseRx = Math.floor(curX / 1536.0);
		const baseRz = Math.floor(curZ / 1536.0);

		let found = null;
		let bestD = Infinity;
		for (let drx = -5; drx <= 5; drx++) {
			for (let drz = -5; drz <= 5; drz++) {
				const s = world.getSettlementAtRegion(baseRx + drx, baseRz + drz);
				if (!s) continue;
				world.getSettlementLayout(s);
				if (wantPort && !s.isPort) continue;
				if (!wantPort && s.tier < 1) continue;
				const d = Math.hypot(s.cx - curX, s.cz - curZ);
				if (d > 40.0 && bestD > d) {
					bestD = d;
					found = s;
				}
			}
		}
		if (!found) return;
		const ty = world.sampleHeightExact(found.cx, found.cz - 4.0) + 1.5;
		if (!this.game.freeCamActive) {
			this.game.setFreeCam(true);
		}
		this.game.freeCamPos[0] = found.cx;
		this.game.freeCamPos[1] = ty + 8.0;
		this.game.freeCamPos[2] = found.cz - 4.0;
	}

	_makeSlider(label, min, max, step, initial, onChange) {
		const wrap = document.createElement('div');
		wrap.style.cssText = 'margin-bottom:5px;';

		const lbl = document.createElement('div');
		lbl.style.cssText = 'display:flex;justify-content:space-between;font-size:10px;margin-bottom:2px;';
		const valSpan = document.createElement('span');
		valSpan.textContent = Number(initial).toFixed(step >= 0.01 ? 1 : 4);
		lbl.innerHTML = `<span>${label}</span>`;
		lbl.appendChild(valSpan);

		const input = document.createElement('input');
		input.type = 'range';
		input.min = String(min);
		input.max = String(max);
		input.step = String(step);
		input.value = String(initial);
		input.style.cssText = 'width:100%;margin:0;cursor:pointer;';
		input.addEventListener('input', () => {
			const v = parseFloat(input.value);
			valSpan.textContent = v.toFixed(step >= 0.01 ? 1 : 4);
			onChange(v);
		});

		wrap.appendChild(lbl);
		wrap.appendChild(input);
		return wrap;
	}

	update(dt) {
		if (!this.enabled) return;

		if (this._camBtn) {
			this._camBtn.textContent = this.game.isFirstPerson ? 'Cam: 1st [F5]' : 'Cam: 3rd [F5]';
			this._camBtn.style.background = this.game.isFirstPerson ? '#2e3440' : '#5e81ac';
		}

		this._frameCounter++;
		this._fpsAccum += dt;
		if (this._fpsAccum >= 0.25) {
			this.fps = Math.round(this._frameCounter / this._fpsAccum);
			this._frameCounter = 0;
			this._fpsAccum = 0;
			this._refreshTelemetryText();
			if (this.showInspector) {
				this._refreshInspector();
			}
		}

		this._updateGizmos();
	}

	_refreshTelemetryText() {
		if (!this.telemetryEl) return;
		const net = this.game.network;
		const ent = this.game.entities;
		const world = this.game.world;
		const localIdx = ent.resolveIndex(net.localEntityHandle);

		let px = 0, py = 0, pz = 0;
		if (this.game.freeCamActive) {
			px = this.game.freeCamPos[0];
			py = this.game.freeCamPos[1];
			pz = this.game.freeCamPos[2];
		} else if (localIdx !== 0) {
			px = ent.pos[localIdx * 3];
			py = ent.pos[localIdx * 3 + 1];
			pz = ent.pos[localIdx * 3 + 2];
		}

		const cx = Math.floor(px / CONFIG.CHUNK_SIZE);
		const cz = Math.floor(pz / CONFIG.CHUNK_SIZE);
		const rx = Math.floor(px / 1536.0);
		const rz = Math.floor(pz / 1536.0);
		const s = world.getSettlementAtRegion(rx, rz);
		// const settTag = s ? `T${s.tier}${s.isPort ? ' PORT' : ''} (${Math.round(Math.hypot(px - s.cx, pz - s.cz))}m)` : 'Wilderness';
		if (s && !s.name) world.getSettlementLayout(s);
		const settTag = s ? `${s.name || 'Town'} • T${s.tier}${s.isPort ? ' PORT' : ''} (${Math.round(Math.hypot(px - s.cx, pz - s.cz))}m)` : 'Wilderness';


		this.telemetryEl.textContent = [
			`FPS: ${this.fps} | RTT: ${net.rttMs.toFixed(1)}ms`,
			`Tick: ${net.worldTick} | Ents: ${ent.activeCount}`,
			`Pos: ${px.toFixed(1)}, ${py.toFixed(1)}, ${pz.toFixed(1)}`,
			`Time: ${this.game.render.getFormattedClock(net.worldTick || 0)}`,
			`Chunk: ${cx}, ${cz} | Region: ${settTag}`,
			`Chunks: ${world.chunks.size} | Rigs: ${this.game.render.rigs.size}`,
			`Net RX/TX: ${(net.bytesRx / 1024).toFixed(1)}K / ${(net.bytesTx / 1024).toFixed(1)}K`
		].join('\n');

	}

	_refreshInspector() {
		if (!this.inspectorEl || this.panelEl?.style.display === 'none') return;
		const cam = this.game.render.camera;
		const world = this.game.world;
		const ent = this.game.entities;
		const localIdx = ent.resolveIndex(this.game.network.localEntityHandle);

		const origin = new THREE.Vector3();
		const dir = new THREE.Vector3();
		cam.getWorldPosition(origin);
		cam.getWorldDirection(dir);

		const wx0 = origin.x + world.floatingOrigin[0];
		const wy0 = origin.y + world.floatingOrigin[1];
		const wz0 = origin.z + world.floatingOrigin[2];

		const isLookingAtDoor = (doorX, doorY, doorZ) => {
			const vx = doorX - wx0;
			const vy = (doorY + 1.15) - wy0;
			const vz = doorZ - wz0;
			const t = vx * dir.x + vy * dir.y + vz * dir.z;
			if (0.1 >= t || t > 3.6) return false;
			const perpSq = (vx * vx + vy * vy + vz * vz) - t * t;
			return 0.75 >= perpSq;
		};

		if (world.activeInterior) {
			const room = world.activeInterior;
			const exitX = room.anchorX - Math.sin(room.roomYaw) * room.id;
			const exitZ = room.anchorZ - Math.cos(room.roomYaw) * room.id;
			if (isLookingAtDoor(exitX, room.anchorY, exitZ)) {
				this.inspectorEl.textContent = `[EXIT DOOR] ${room.useOffset ? 'Sky Cell' : 'In-Place'} Interior\nPress [E] to Step Outside`;
				this.inspectorEl.style.display = 'block';
				return;
			}
		}

		let bestEntity = null;
		let bestEntDist = 35.0;
		for (let idx = 1; idx !== ent.highWaterMark; idx++) {
			if (idx === localIdx) continue;
			const f = ent.flags[idx];
			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_RENDERABLE) === 0) continue;
			if (ent.parentContainer[idx] !== CONFIG.NULL_ENTITY) continue;

			const ex = ent.pos[idx * 3];
			const ey = ent.pos[idx * 3 + 1] + (ent.bounds[idx * 2 + 1] || 0.9);
			const ez = ent.pos[idx * 3 + 2];
			const rad = Math.max(0.45, ent.bounds[idx * 2] || 0.45);

			const vx = ex - wx0;
			const vy = ey - wy0;
			const vz = ez - wz0;
			const t = vx * dir.x + vy * dir.y + vz * dir.z;
			if (0.2 >= t || t >= bestEntDist) continue;
			const perpSq = (vx * vx + vy * vy + vz * vz) - t * t;
			if ((rad + 0.25) * (rad + 0.25) >= perpSq) {
				bestEntDist = t;
				bestEntity = idx;
			}
		}

		if (bestEntity !== null) {
			this._lastInspectedIdx = bestEntity;
			const aid = ent.archetypeId[bestEntity];
			const meta = this.game.schema.idToMeta[aid];
			const h = ent.getHandle(bestEntity);
			const f = ent.flags[bestEntity];
			const isPlayer = (f & CONFIG.FLAG_PLAYER_OWNED) !== 0;
			const isHumanoid = Boolean(meta && Array.isArray(meta.taxonomy) && meta.taxonomy.includes('humanoid'));
			const facId = ent.factionId[bestEntity];
			const facNames = { 0: 'Neutral', 1: 'Imperial', 2: 'Outlaw', 3: 'Wild Fauna', 4: 'Xeno' };
			const facLabel = facNames[facId] || `Faction #${facId}`;
			const nameSeed = ent.seedObjIdx[bestEntity] || h;
			const hx = ent.homeX ? ent.homeX[bestEntity] : 0;
			const hz = ent.homeZ ? ent.homeZ[bestEntity] : 0;
			const displayName = isPlayer
				? `Player (${meta ? meta.name : 'Hero'})`
				: (isHumanoid ? generateProceduralNpcName(nameSeed, aid, hx, hz) : (meta ? meta.name : 'Creature'));
			const ageVal = ent.age ? ent.age[bestEntity] : 26.0;
			const stage = 3.0 > ageVal ? 'Infant' : (13.0 > ageVal ? 'Child' : (19.0 > ageVal ? 'Teen' : (ageVal > 55.0 ? 'Elder' : 'Adult')));
			const roleTag = isPlayer ? '[PLAYER]' : (isHumanoid ? `[${stage}]` : '[CREATURE]');
			const ex = ent.pos[bestEntity * 3];
			const ey = ent.pos[bestEntity * 3 + 1];
			const ez = ent.pos[bestEntity * 3 + 2];
			const hasHome = isHumanoid && !isPlayer && (Math.abs(hx) > 0.1 || Math.abs(hz) > 0.1);
			const homeDist = hasHome ? Math.hypot(ex - hx, ez - hz) : 0;
			const surname = displayName.split(' ')[1] || '';
			this.inspectorEl.textContent = [
				`${displayName} ${roleTag}${isHumanoid ? ` | Age: ${ageVal.toFixed(1)}y` : ''}`,
				hasHome ? `Family: ${surname} Household | Home: ${homeDist.toFixed(1)}m away` : `Faction: ${facLabel} | Archetype: #${aid} | Dist: ${bestEntDist.toFixed(1)}m`,
				`Pos: (${ex.toFixed(1)}, ${ey.toFixed(1)}, ${ez.toFixed(1)}) | NetID: ${h}`
			].join('\n');
			this.inspectorEl.style.display = 'block';
			return;
		}
		this._lastInspectedIdx = 0;

		const rx = Math.floor(wx0 / 1536.0);
		const rz = Math.floor(wz0 / 1536.0);
		const s = world.getSettlementAtRegion(rx, rz);
		if (s) {
			const layout = world.getSettlementLayout(s);
			for (const sp of (layout.signposts || [])) {
				const vx = sp.x - wx0;
				const vy = (sp.y + 1.6) - wy0;
				const vz = sp.z - wz0;
				const t = vx * dir.x + vy * dir.y + vz * dir.z;
				if (0.3 >= t || t > 9.0) continue;
				const perpSq = (vx * vx + vy * vy + vz * vz) - t * t;
				if (0.45 >= perpSq) {
					const header = sp.kind === 'town' ? '[TOWN ENTRANCE]' : '[STREET SIGNPOST]';
					this.inspectorEl.textContent = `${header}\n${sp.name}`;
					this.inspectorEl.style.display = 'block';
					return;
				}
			}



			for (let bIdx = 0; bIdx < layout.buildings.length; bIdx++) {
				const b = layout.buildings[bIdx];
				const sinB = Math.sin(b.yaw);
				const cosB = Math.cos(b.yaw);
				const latOff = b.shape === 'smithy' ? -0.68 : (b.shape === 'harbor_warehouse' ? 1.58 : (b.shape === 'chapel' ? 1.22 : (b.shape === 'manor' ? 1.08 : 0.94)));
				const fwdOff = b.halfD + 0.04;
				const px = b.x + cosB * latOff - sinB * fwdOff;
				const py = b.y + (b.shape === 'harbor_warehouse' ? 2.45 : (b.shape === 'chapel' ? 1.95 : 1.72));
				const pz = b.z - sinB * latOff - cosB * fwdOff;

				const vx = px - wx0;
				const vy = py - wy0;
				const vz = pz - wz0;
				const t = vx * dir.x + vy * dir.y + vz * dir.z;
				if (t > 0.2 && 6.5 >= t) {
					const perpSq = (vx * vx + vy * vy + vz * vz) - t * t;
					if (0.14 >= perpSq) {
						const meta = this.game.schema.idToMeta[b.aid];
						this.inspectorEl.textContent = `[ADDRESS PLAQUE]\n${b.address || 'Unnumbered Lot'}\n(${meta ? meta.name : b.shape})`;
						this.inspectorEl.style.display = 'block';
						return;
					}
				}

				const doorX = b.x - sinB * b.halfD;
				const doorZ = b.z - cosB * b.halfD;
				if (isLookingAtDoor(doorX, b.y, doorZ)) {
					const meta = this.game.schema.idToMeta[b.aid];
					this.inspectorEl.textContent = `[DOOR] ${meta ? meta.name : b.shape}\nPress [E] to Enter Interior`;
					this.inspectorEl.style.display = 'block';
					return;
				}
			}

			let bestObj = null;
			let bestObjDist = 45.0;

			const checkBox = (label, aid, ox, oy, oz, hw, hd, hh) => {
				const vx = ox - wx0;
				const vy = (oy + hh * 0.5) - wy0;
				const vz = oz - wz0;
				const t = vx * dir.x + vy * dir.y + vz * dir.z;
				if (0.5 >= t || t >= bestObjDist) return;
				const boundR = Math.hypot(hw, hd) + 0.5;
				const perpSq = (vx * vx + vy * vy + vz * vz) - t * t;
				if (boundR * boundR >= perpSq) {
					bestObjDist = t;
					bestObj = { label, aid, ox, oy, oz, hw, hd, hh };
				}
			};

			for (const b of layout.buildings) {
				const meta = this.game.schema.idToMeta[b.aid];
				checkBox(meta ? meta.name : b.shape, b.aid, b.x, b.y, b.z, b.halfW, b.halfD, b.height || 3.0);
			}
			for (const p of layout.props) {
				const meta = this.game.schema.idToMeta[p.aid];
				checkBox(meta ? meta.name : p.shape, p.aid, p.x, p.y, p.z, p.radius || 1.0, p.radius || 1.0, p.height || 2.0);
			}
			for (const w of layout.walls) {
				const meta = this.game.schema.idToMeta[w.aid];
				checkBox(meta ? meta.name : w.shape, w.aid, w.x, w.y, w.z, w.halfW, w.halfD, 2.5);
			}

			if (bestObj) {
				this.inspectorEl.textContent = [
					`[OBJECT] ${bestObj.label} (#${bestObj.aid})`,
					`Size: ${(bestObj.hw * 2).toFixed(1)}m x ${(bestObj.hd * 2).toFixed(1)}m x ${bestObj.hh.toFixed(1)}m | Dist: ${bestObjDist.toFixed(1)}m`,
					`Pos: (${bestObj.ox.toFixed(1)}, ${bestObj.oy.toFixed(1)}, ${bestObj.oz.toFixed(1)})`
				].join('\n');
				this.inspectorEl.style.display = 'block';
				return;
			}
		}

		this.inspectorEl.style.display = 'none';
	}

	_updateFamilyWires() {
		if (!this.showFamilyWires) {
			if (this._familyLines) this._familyLines.visible = false;
			return;
		}
		const ent = this.game.entities;
		const world = this.game.world;
		const positions = [];
		const colors = [];
		const households = new Map();
		const tmpA = new THREE.Vector3();
		const tmpB = new THREE.Vector3();
		const tmpColor = new THREE.Color();

		for (let idx = 1; idx !== ent.highWaterMark; idx++) {
			const f = ent.flags[idx];
			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_AI_AGENT) === 0) continue;
			const aid = ent.archetypeId[idx];
			const meta = this.game.schema.idToMeta[aid];
			if (!meta || !Array.isArray(meta.taxonomy) || !meta.taxonomy.includes('humanoid')) continue;
			const hx = ent.homeX ? ent.homeX[idx] : 0;
			const hz = ent.homeZ ? ent.homeZ[idx] : 0;
			if (0.1 >= Math.abs(hx) && 0.1 >= Math.abs(hz)) continue;

			const key = `${Math.round(hx * 10)}_${Math.round(hz * 10)}`;
			if (!households.has(key)) households.set(key, []);
			households.get(key).push(idx);
		}

		for (const [key, members] of households.entries()) {
			let hash = 2166136261;
			for (let c = 0; c < key.length; c++) {
				hash ^= key.charCodeAt(c);
				hash = Math.imul(hash, 16777619) >>> 0;
			}
			const hue = ((hash % 360) / 360.0);
			tmpColor.setHSL(hue, 0.88, 0.58);

			const firstIdx = members[0];
			const hx = ent.homeX[firstIdx];
			const hz = ent.homeZ[firstIdx];
			const hy = world.sampleHeightExact(hx, hz) + 1.25;
			world.worldToLocal(hx, hy, hz, tmpB);

			// Vertical beacon line at household front door
			positions.push(tmpB.x, tmpB.y - 1.25, tmpB.z, tmpB.x, tmpB.y + 1.4, tmpB.z);
			colors.push(tmpColor.r, tmpColor.g, tmpColor.b, tmpColor.r, tmpColor.g, tmpColor.b);

			for (let m = 0; m < members.length; m++) {
				const idx = members[m];
				const p3 = idx * 3;
				const halfH = ent.bounds[idx * 2 + 1] || 0.9;
				world.worldToLocal(ent.pos[p3], ent.pos[p3 + 1] + halfH * 1.15, ent.pos[p3 + 2], tmpA);

				// Wire from resident chest -> household front door
				positions.push(tmpA.x, tmpA.y, tmpA.z, tmpB.x, tmpB.y, tmpB.z);
				colors.push(tmpColor.r, tmpColor.g, tmpColor.b, tmpColor.r, tmpColor.g, tmpColor.b);

				// Wires linking relatives of the same family directly to each other
				for (let n = m + 1; n < members.length; n++) {
					const relIdx = members[n];
					const rp3 = relIdx * 3;
					const rHalfH = ent.bounds[relIdx * 2 + 1] || 0.9;
					const relPt = new THREE.Vector3();
					world.worldToLocal(ent.pos[rp3], ent.pos[rp3 + 1] + rHalfH * 1.15, ent.pos[rp3 + 2], relPt);
					positions.push(tmpA.x, tmpA.y, tmpA.z, relPt.x, relPt.y, relPt.z);
					colors.push(1.0, 1.0, 1.0, tmpColor.r, tmpColor.g, tmpColor.b);
				}
			}
		}

		if (!this._familyLines) {
			const geo = new THREE.BufferGeometry();
			const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 });
			this._familyLines = new THREE.LineSegments(geo, mat);
			this._familyLines.frustumCulled = false;
			this.gizmoGroup.add(this._familyLines);
		}
		this._familyLines.visible = true;
		this._familyLines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
		this._familyLines.geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
		this._familyLines.geometry.computeBoundingSphere();
	}

	_updateGizmos() {
		const world = this.game.world;
		const ent = this.game.entities;
		const localIdx = ent.resolveIndex(this.game.network.localEntityHandle);

		this._chunkWireframe.visible = this.showChunkBorders && (localIdx !== 0 || this.game.freeCamActive);
		if (this._chunkWireframe.visible) {
			const wx = this.game.freeCamActive ? this.game.freeCamPos[0] : ent.pos[localIdx * 3];
			const wz = this.game.freeCamActive ? this.game.freeCamPos[2] : ent.pos[localIdx * 3 + 2];
			const cx = Math.floor(wx / CONFIG.CHUNK_SIZE);
			const cz = Math.floor(wz / CONFIG.CHUNK_SIZE);
			const centerX = (cx + 0.5) * CONFIG.CHUNK_SIZE - world.floatingOrigin[0];
			const centerZ = (cz + 0.5) * CONFIG.CHUNK_SIZE - world.floatingOrigin[2];
			this._chunkWireframe.position.set(centerX, 16.0 - world.floatingOrigin[1], centerZ);
		}

		let capUsed = 0;
		let boxUsed = 0;
		let axesUsed = 0;

		if (this.showCapsules || this.showSocketAxes) {
			const hwm = ent.highWaterMark;
			for (let idx = 1; idx !== hwm; idx++) {
				const f = ent.flags[idx];
				if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_TRANSFORM) === 0) continue;
				if (ent.parentContainer[idx] !== CONFIG.NULL_ENTITY) continue;

				const lx = ent.pos[idx * 3] - world.floatingOrigin[0];
				const ly = ent.pos[idx * 3 + 1] - world.floatingOrigin[1];
				const lz = ent.pos[idx * 3 + 2] - world.floatingOrigin[2];

				if (this.showCapsules) {
					const mesh = this._acquireCapsuleMesh(capUsed++);
					const rad = ent.bounds[idx * 2];
					const hh = ent.bounds[idx * 2 + 1];
					const isHorizontal = (f & (CONFIG.FLAG_DEAD | CONFIG.FLAG_SLEEPER | CONFIG.FLAG_PRONE)) !== 0;
					const yaw = ent.yawPitch[idx * 2];
					mesh.visible = true;
					mesh.rotation.set(0, 0, 0);
					if (isHorizontal) {
						mesh.rotation.y = yaw;
						mesh.rotateX(-Math.PI * 0.5);
						mesh.position.set(lx, ly + rad, lz);
						mesh.scale.set(rad * 2.0, 1.75, rad * 2.0);
					} else {
						mesh.rotation.y = yaw;
						mesh.position.set(lx, ly + hh, lz);
						mesh.scale.set(rad * 2.0, hh * 2.0, rad * 2.0);
					}
				}

				if (this.showSocketAxes) {
					const rig = this.game.render.rigs.get(idx);
					if (rig) {
						for (let s = 0; s !== rig.sockets.length; s++) {
							const ax = this._acquireAxesHelper(axesUsed++);
							ax.visible = rig.sockets[s].visible;
							rig.sockets[s].getWorldPosition(ax.position);
							rig.sockets[s].getWorldQuaternion(ax.quaternion);
						}
					}
				}
			}
		}

		if (this.showCapsules) {
			const px = this.game.freeCamActive ? this.game.freeCamPos[0] : (localIdx ? ent.pos[localIdx * 3] : 0);
			const pz = this.game.freeCamActive ? this.game.freeCamPos[2] : (localIdx ? ent.pos[localIdx * 3 + 2] : 0);
			const rx = Math.floor(px / 1536.0);
			const rz = Math.floor(pz / 1536.0);
			const s = world.getSettlementAtRegion(rx, rz);
			if (s && 260.0 >= Math.hypot(px - s.cx, pz - s.cz)) {
				const layout = world.getSettlementLayout(s);
				for (const b of layout.buildings) {
					if (Math.abs(b.x - px) > 75.0 || Math.abs(b.z - pz) > 75.0) continue;
					const wm = this._acquireBoxWire(boxUsed++, 0xa3be8c);
					const bh = b.height || 3.2;
					wm.visible = true;
					wm.position.set(b.x - world.floatingOrigin[0], b.y + bh * 0.5 - world.floatingOrigin[1], b.z - world.floatingOrigin[2]);
					wm.rotation.set(0, b.yaw, 0);
					wm.scale.set(b.halfW * 2.0, bh, b.halfD * 2.0);
				}
				for (const w of layout.walls) {
					if (Math.abs(w.x - px) > 65.0 || Math.abs(w.z - pz) > 65.0) continue;
					const wm = this._acquireBoxWire(boxUsed++, 0x88c0d0);
					const wh = w.shape === 'stone_wall' ? 2.95 : 1.05;
					wm.visible = true;
					wm.position.set(w.x - world.floatingOrigin[0], w.y + wh * 0.5 - world.floatingOrigin[1], w.z - world.floatingOrigin[2]);
					wm.rotation.set(0, w.yaw, 0);
					wm.scale.set(w.halfW * 2.0, wh, w.halfD * 2.0);
				}
				for (const p of layout.props) {
					if (!p.radius || Math.abs(p.x - px) > 65.0 || Math.abs(p.z - pz) > 65.0) continue;
					const wm = this._acquireBoxWire(boxUsed++, 0xd08770);
					const ph = p.height || 2.4;
					wm.visible = true;
					wm.position.set(p.x - world.floatingOrigin[0], p.y + ph * 0.5 - world.floatingOrigin[1], p.z - world.floatingOrigin[2]);
					wm.rotation.set(0, p.yaw, 0);
					wm.scale.set(p.radius * 2.0, ph, p.radius * 2.0);
				}
			}
		}

		for (let i = capUsed; i !== this._capsulePool.length; i++) this._capsulePool[i].visible = false;
		for (let i = boxUsed; i !== this._boxWirePool.length; i++) this._boxWirePool[i].visible = false;
		for (let i = axesUsed; i !== this._axesPool.length; i++) this._axesPool[i].visible = false;

		this._updateFamilyWires();
	}


	_acquireCapsuleMesh(slot) {
		while (slot >= this._capsulePool.length) {
			const geo = new THREE.CylinderGeometry(0.5, 0.5, 1.0, 10, 1, true);
			const mat = new THREE.MeshBasicMaterial({ color: 0xebcb8b, wireframe: true });
			const m = new THREE.Mesh(geo, mat);
			this.gizmoGroup.add(m);
			this._capsulePool.push(m);
		}
		return this._capsulePool[slot];
	}

	_acquireBoxWire(slot, hexColor) {
		while (slot >= this._boxWirePool.length) {
			const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.0, 1.0, 1.0));
			const mat = new THREE.LineBasicMaterial({ color: hexColor });
			const lines = new THREE.LineSegments(geo, mat);
			this.gizmoGroup.add(lines);
			this._boxWirePool.push(lines);
		}
		const item = this._boxWirePool[slot];
		item.material.color.setHex(hexColor);
		return item;
	}

	_acquireAxesHelper(slot) {
		while (slot >= this._axesPool.length) {
			const h = new THREE.AxesHelper(0.35);
			this.gizmoGroup.add(h);
			this._axesPool.push(h);
		}
		return this._axesPool[slot];
	}

	detach() {
		this.enabled = false;
		this.game.render.scene.remove(this.gizmoGroup);
		if (this.panelEl && this.panelEl.parentNode) this.panelEl.parentNode.removeChild(this.panelEl);
		if (this.inspectorEl && this.inspectorEl.parentNode) this.inspectorEl.parentNode.removeChild(this.inspectorEl);
	}
}




// // static/js/app/debugClient.js (Crosshair, Aim ID, Shot Hit/Miss Telemetry & 3D Bolt Tracers)
// import * as THREE from 'three';
// import { CHUNK_SIZE, VIEW_RADIUS } from './worldClient.js';

// export const DEBUG_CONFIG = {
//     enabled: true,
//     toggleKey: 'F3'
// };

// const projVec = new THREE.Vector3();

// export function initDebugControls() {
//     window.addEventListener('keydown', (e) => {
//         if (e.key === DEBUG_CONFIG.toggleKey) {
//             e.preventDefault();
//             DEBUG_CONFIG.enabled = !DEBUG_CONFIG.enabled;
//         }
//     });
// }

// function projectToScreen(x, y, z, camera, canvas) {
//     projVec.set(x, y, z).project(camera);
//     if (projVec.z > 1) return null;
//     return {
//         x: (projVec.x * 0.5 + 0.5) * canvas.width,
//         y: (-projVec.y * 0.5 + 0.5) * canvas.height
//     };
// }

// export function renderDebugOverlay(debugCtx, debugCanvas, camera, registry) {
//     debugCtx.clearRect(0, 0, debugCanvas.width, debugCanvas.height);

//     // Always draw subtle center aim reticle so player can aim even when F3 HUD is hidden
//     const cxMid = debugCanvas.width * 0.5;
//     const cyMid = debugCanvas.height * 0.5;
//     debugCtx.strokeStyle = registry.aimTarget ? '#ffd166' : 'rgba(255,255,255,0.45)';
//     debugCtx.lineWidth = 1.5;
//     debugCtx.beginPath();
//     debugCtx.arc(cxMid, cyMid, 4, 0, Math.PI * 2);
//     debugCtx.stroke();

//     if (!DEBUG_CONFIG.enabled) return;

//     debugCtx.save();
//     debugCtx.font = '11px monospace';

//     // 1. Aim Raycast Target ID readout right beside reticle
//     if (registry.aimTarget) {
//         const t = registry.aimTarget;
//         const label = t.itemType ? `ITEM #${t.id}: ${t.itemType} (${t.dist.toFixed(1)}m) [Tap E: Stow | Hold E: Equip]` : `ENTITY #${t.id} (${t.dist.toFixed(1)}m)`;
//         debugCtx.fillStyle = '#ffd166';
//         debugCtx.fillText(label, cxMid + 12, cyMid + 4);
//     }

//     // 2. Shot Bolt Tracers (1.5s lifetime)
//     const now = performance.now();
//     registry.shotTracers = registry.shotTracers.filter(tr => tr.expires > now);
//     for (const tr of registry.shotTracers) {
//         const s = projectToScreen(tr.start[0], tr.start[1], tr.start[2], camera, debugCanvas);
//         const e = projectToScreen(tr.end[0], tr.end[1], tr.end[2], camera, debugCanvas);
//         if (s && e) {
//             debugCtx.strokeStyle = tr.hit ? '#ff4d6d' : '#00ffcc';
//             debugCtx.lineWidth = 2;
//             debugCtx.beginPath();
//             debugCtx.moveTo(s.x, s.y);
//             debugCtx.lineTo(e.x, e.y);
//             debugCtx.stroke();
//         }
//     }

//     // 3. Entity floating labels (indicating [CULLED] if outside camera chunk radius)
//     const camCx = Math.floor(camera.position.x / CHUNK_SIZE);
//     const camCz = Math.floor(camera.position.z / CHUNK_SIZE);

//     for (const id of Object.keys(registry.posX)) {
//         if (registry.kind[id] === 'item' && registry.itemState[id] !== 'world') continue;
//         const x = registry.posX[id];
//         const y = registry.posY[id];
//         const z = registry.posZ[id];
//         const inRange = Math.abs(Math.floor(x / CHUNK_SIZE) - camCx) <= VIEW_RADIUS && Math.abs(Math.floor(z / CHUNK_SIZE) - camCz) <= VIEW_RADIUS;

//         const scr = projectToScreen(x, y + (registry.kind[id] === 'item' ? 0.45 : 2.0), z, camera, debugCanvas);
//         if (scr) {
//             const name = registry.kind[id] === 'item' ? registry.itemType[id] : `#${id}`;
//             debugCtx.fillStyle = inRange ? '#ffffff' : 'rgba(255,255,255,0.4)';
//             debugCtx.fillText(`${name}${inRange ? '' : ' [CULLED]'}`, scr.x - 24, scr.y);
//         }
//     }

//     // 4. Top-left telemetry HUD
//     const lid = registry.localId;
//     const heldId = lid ? registry.heldItem[lid] : null;
//     const invCount = lid && registry.inventory[lid] ? registry.inventory[lid].length : 0;
//     const shotInfo = registry.lastShot
//         ? (registry.lastShot.hitId ? `HIT #${registry.lastShot.hitId} @ ${registry.lastShot.dist}m` : `MISS (${registry.lastShot.dist}m)`)
//         : 'None';

//     const rs = registry.renderStats || { drawCalls: 0, triangles: 0, instancedTrees: 0, culledObjects: 0 };
//     const lines = [
//         `[3D DEBUG ${DEBUG_CONFIG.toggleKey}: ON | VPAD F4] FPS: ${registry.fps} | Ping: ${registry.pingMs}ms`,
//         `GPU: ${rs.drawCalls} DrawCalls | ${rs.triangles} Tris | ${rs.instancedProps} InstTrees | ${rs.culledObjects} Culled`,
//         `Cam Chunk: [${camCx}, ${camCz}] | Held: ${heldId ? `#${heldId} (${registry.itemType[heldId]})` : 'Empty'} | Inv: ${invCount}`,
//         `Last Shot: ${shotInfo} | Tap E/△=Stow | Hold E/△=Equip | Hold F/□=Drop`
//     ];

//     // const lines = [
//     //     `[3D DEBUG ${DEBUG_CONFIG.toggleKey}: ON | VPAD F4] FPS: ${registry.fps} | Ping: ${registry.pingMs}ms`,
//     //     `Cam Chunk: [${camCx}, ${camCz}] | Held: ${heldId ? `#${heldId} (${registry.itemType[heldId]})` : 'Empty'} | Inv: ${invCount}`,
//     //     `Last Shot: ${shotInfo}`,
//     //     `Controls: Tap E/△=Stow | Hold E/△=Equip | Hold F/□=Drop | Click/R2=Fire`
//     // ];

//     debugCtx.fillStyle = 'rgba(0, 0, 0, 0.72)';
//     debugCtx.fillRect(8, 8, 435, lines.length * 16 + 8);
//     debugCtx.fillStyle = '#00ffcc';
//     lines.forEach((line, i) => debugCtx.fillText(line, 14, 22 + i * 16));

//     debugCtx.restore();
// }
