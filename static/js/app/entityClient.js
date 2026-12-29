/**
 * entityClient.js
 * Pure Data-Oriented Design (DOD) Struct-of-Arrays (SoA) entity registry,
 * uint32 generation-packed handle allocator, interpolation state buffers,
 * and intrusive container/equipment pointers.
 * Must remain 100% symmetrical with services/app/entity_server.py.
 */

import { CONFIG } from './configClient.js';

export class EntityStore {
	constructor(schema) {
		this.schema = schema;
		const n = CONFIG.MAX_ENTITIES;
		const limbs = CONFIG.MAX_LIMBS_PER_ARCHETYPE;

		// Handle & Identity Arrays
		this.generation = new Uint16Array(n).fill(1);
		this.flags = new Uint32Array(n);
		this.archetypeId = new Uint16Array(n);
		this.factionId = new Uint16Array(n);

		// Authoritative / Simulated Spatial & Kinematic Arrays
		this.pos = new Float64Array(n * 3);
		this.vel = new Float32Array(n * 3);
		this.rot = new Float32Array(n * 4);
		this.yawPitch = new Float32Array(n * 2);
		this.bounds = new Float32Array(n * 2);

		this.age = new Float32Array(n).fill(26.0);

		this.homeX = new Float32Array(n);
		this.homeZ = new Float32Array(n);

		// Interpolation Ring-State (Previous & Target network snapshots for smooth 60+ FPS rendering)
		this.prevPos = new Float64Array(n * 3);
		this.targetPos = new Float64Array(n * 3);
		this.prevRot = new Float32Array(n * 4);
		this.targetRot = new Float32Array(n * 4);
		this.interpAlpha = new Float32Array(n);

		for (let i = 0; i < n; i++) {
			const q = i * 4 + 3;
			this.rot[q] = 1.0;
			this.prevRot[q] = 1.0;
			this.targetRot[q] = 1.0;
		}

		// Anatomical Socket / Limb Arrays (stride = 16)
		this.limbHp = new Float32Array(n * limbs).fill(-1.0);
		this.limbMaxHp = new Float32Array(n * limbs).fill(-1.0);
		this.limbFlags = new Uint8Array(n * limbs);
		this.equippedEntity = new Uint32Array(n * limbs);

		this.headRelYaw = new Float32Array(CONFIG.MAX_ENTITIES);




		// Intrusive Entity-to-Entity Container Graph
		this.parentContainer = new Uint32Array(n);
		this.containerHead = new Uint32Array(n);
		this.containerNext = new Uint32Array(n);
		this.containerPrev = new Uint32Array(n);
		this.containerCount = new Uint16Array(n);

		// Seed Promotion & Netcode Sequencing
		this.seedChunkX = new Int32Array(n);
		this.seedChunkZ = new Int32Array(n);
		this.seedObjIdx = new Uint16Array(n);
		this.lastInputSeq = new Uint32Array(n);

		// Map Server Handle -> Local Slot Index
		this.handleToIndex = new Map();

		// O(1) Free-List Stack (Index 0 is NULL_ENTITY)
		this._freeStack = new Uint16Array(n);
		for (let i = 1; i < n; i++) {
			this._freeStack[n - 1 - i] = i;
		}
		this._freeTop = n - 1;
		this.activeCount = 0;
		this.highWaterMark = 1;
	}

	resolveIndex(handle) {
		if (handle === CONFIG.NULL_ENTITY) return 0;
		const idx = this.handleToIndex.get(handle >>> 0);
		if (idx === undefined || idx === 0) return 0;
		if ((this.flags[idx] & CONFIG.FLAG_ACTIVE) === 0) return 0;
		return idx;
	}

	getHandle(idx) {
		if (idx <= 0 || idx >= CONFIG.MAX_ENTITIES) return CONFIG.NULL_ENTITY;
		return (((this.generation[idx] & 0xFFFF) << CONFIG.ENTITY_GEN_SHIFT) | (idx & CONFIG.ENTITY_INDEX_MASK)) >>> 0;
	}

	spawnWithHandle(serverHandle, archetypeId, x = 0, y = 0, z = 0, yaw = 0, factionId = 0, extraFlags = 0) {
		const h = serverHandle >>> 0;
		const aid = (archetypeId >= 0 && this.schema.archetypeCount > archetypeId) ? archetypeId : 0;
		const existingIdx = this.resolveIndex(h);
		if (existingIdx !== 0) {
			this.archetypeId[existingIdx] = aid;
			return existingIdx;
		}

		const idx = h & CONFIG.ENTITY_INDEX_MASK;
		if (0 >= idx || idx >= CONFIG.MAX_ENTITIES) {
			return 0;
		}

		if ((this.flags[idx] & CONFIG.FLAG_ACTIVE) === 0) {
			this.activeCount += 1;
		}
		if (idx >= this.highWaterMark) {
			this.highWaterMark = idx + 1;
		}

		this.generation[idx] = (h >>> CONFIG.ENTITY_GEN_SHIFT) & 0xFFFF;
		this.handleToIndex.set(h, idx);

		this.flags[idx] = (this.schema.defaultFlags[aid] | CONFIG.FLAG_ACTIVE | extraFlags) >>> 0;
		this.archetypeId[idx] = aid;
		this.factionId[idx] = factionId;


		const p3 = idx * 3;
		this.pos[p3] = x;
		this.pos[p3 + 1] = y;
		this.pos[p3 + 2] = z;
		this.prevPos[p3] = x;
		this.prevPos[p3 + 1] = y;
		this.prevPos[p3 + 2] = z;
		this.targetPos[p3] = x;
		this.targetPos[p3 + 1] = y;
		this.targetPos[p3 + 2] = z;
		this.interpAlpha[idx] = 1.0;

		this.vel[p3] = 0.0;
		this.vel[p3 + 1] = 0.0;
		this.vel[p3 + 2] = 0.0;

		const p2 = idx * 2;
		this.yawPitch[p2] = yaw;
		this.yawPitch[p2 + 1] = 0.0;
		this.headRelYaw[idx] = 0.0;

		this.setYawQuaternion(idx, yaw, true);

		this.bounds[p2] = this.schema.radius[aid];
		this.bounds[p2 + 1] = this.schema.halfHeight[aid];

		this.age[idx] = 26.0;

		this.homeX[idx] = 0.0;
		this.homeZ[idx] = 0.0;

		const stride = CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		const lBase = idx * stride;
		const sBase = aid * stride;
		const scount = this.schema.socketCount[aid];

		for (let s = 0; s < stride; s++) {
			if (s < scount) {
				this.limbHp[lBase + s] = this.schema.socketMaxHp[sBase + s];
				this.limbMaxHp[lBase + s] = this.schema.socketMaxHp[sBase + s];
				this.limbFlags[lBase + s] = this.schema.socketFlags[sBase + s];
			} else {
				this.limbHp[lBase + s] = -1.0;
				this.limbMaxHp[lBase + s] = -1.0;
				this.limbFlags[lBase + s] = CONFIG.LIMB_FLAG_NONE;
			}
			this.equippedEntity[lBase + s] = CONFIG.NULL_ENTITY;
		}

		this.parentContainer[idx] = CONFIG.NULL_ENTITY;
		this.containerHead[idx] = CONFIG.NULL_ENTITY;
		this.containerNext[idx] = CONFIG.NULL_ENTITY;
		this.containerPrev[idx] = CONFIG.NULL_ENTITY;
		this.containerCount[idx] = 0;

		return idx;
	}

	destroyByHandle(serverHandle) {
		const h = serverHandle >>> 0;
		const idx = this.resolveIndex(h);
		if (idx === 0) return false;

		this.handleToIndex.delete(h);
		this.flags[idx] = CONFIG.FLAG_NONE;
		this.parentContainer[idx] = CONFIG.NULL_ENTITY;
		this.containerHead[idx] = CONFIG.NULL_ENTITY;
		this.containerNext[idx] = CONFIG.NULL_ENTITY;
		this.containerPrev[idx] = CONFIG.NULL_ENTITY;
		this.containerCount[idx] = 0;

		this._freeStack[this._freeTop] = idx;
		this._freeTop += 1;
		this.activeCount -= 1;
		return true;
	}

	setYawQuaternion(idx, yaw, syncAll = false) {
		const half = yaw * 0.5;
		const sy = Math.sin(half);
		const cy = Math.cos(half);
		const q4 = idx * 4;
		this.rot[q4] = 0.0;
		this.rot[q4 + 1] = sy;
		this.rot[q4 + 2] = 0.0;
		this.rot[q4 + 3] = cy;

		if (syncAll) {
			this.prevRot[q4] = 0.0;
			this.prevRot[q4 + 1] = sy;
			this.prevRot[q4 + 2] = 0.0;
			this.prevRot[q4 + 3] = cy;
			this.targetRot[q4] = 0.0;
			this.targetRot[q4 + 1] = sy;
			this.targetRot[q4 + 2] = 0.0;
			this.targetRot[q4 + 3] = cy;
		}
	}

	pushNetworkTransform(idx, x, y, z, qx, qy, qz, qw) {
		const p3 = idx * 3;
		const q4 = idx * 4;

		this.prevPos[p3] = this.pos[p3];
		this.prevPos[p3 + 1] = this.pos[p3 + 1];
		this.prevPos[p3 + 2] = this.pos[p3 + 2];

		this.targetPos[p3] = x;
		this.targetPos[p3 + 1] = y;
		this.targetPos[p3 + 2] = z;

		this.prevRot[q4] = this.rot[q4];
		this.prevRot[q4 + 1] = this.rot[q4 + 1];
		this.prevRot[q4 + 2] = this.rot[q4 + 2];
		this.prevRot[q4 + 3] = this.rot[q4 + 3];

		this.targetRot[q4] = qx;
		this.targetRot[q4 + 1] = qy;
		this.targetRot[q4 + 2] = qz;
		this.targetRot[q4 + 3] = qw;

		this.interpAlpha[idx] = 0.0;
	}

	stepInterpolation(dt, localIdx) {
		const rate = CONFIG.SERVER_TICK_RATE;
		const maxIdx = this.highWaterMark;
		for (let idx = 1; idx !== maxIdx; idx++) {
			if (idx === localIdx) continue;
			const f = this.flags[idx];
			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_TRANSFORM) === 0) continue;

			let alpha = this.interpAlpha[idx] + dt * rate;
			if (alpha > 1.0) alpha = 1.0;
			this.interpAlpha[idx] = alpha;

			const p3 = idx * 3;
			const dx = this.targetPos[p3] - this.prevPos[p3];
			const dy = this.targetPos[p3 + 1] - this.prevPos[p3 + 1];
			const dz = this.targetPos[p3 + 2] - this.prevPos[p3 + 2];

			this.pos[p3] = this.prevPos[p3] + dx * alpha;
			this.pos[p3 + 1] = this.prevPos[p3 + 1] + dy * alpha;
			this.pos[p3 + 2] = this.prevPos[p3 + 2] + dz * alpha;

			const q4 = idx * 4;
			let rx = this.prevRot[q4] + (this.targetRot[q4] - this.prevRot[q4]) * alpha;
			let ry = this.prevRot[q4 + 1] + (this.targetRot[q4 + 1] - this.prevRot[q4 + 1]) * alpha;
			let rz = this.prevRot[q4 + 2] + (this.targetRot[q4 + 2] - this.prevRot[q4 + 2]) * alpha;
			let rw = this.prevRot[q4 + 3] + (this.targetRot[q4 + 3] - this.prevRot[q4 + 3]) * alpha;
			const qLen = Math.hypot(rx, ry, rz, rw) || 1.0;
			rx /= qLen;
			ry /= qLen;
			rz /= qLen;
			rw /= qLen;
			this.rot[q4] = rx;
			this.rot[q4 + 1] = ry;
			this.rot[q4 + 2] = rz;
			this.rot[q4 + 3] = rw;

			// Keep yawPitch[idx * 2] in sync so renderClient computes forward vs strafe leg animations accurately
			this.yawPitch[idx * 2] = Math.atan2(2.0 * (rw * ry + rx * rz), 1.0 - 2.0 * (ry * ry + rz * rz));
		}
	}



	computeLocomotionFactor(idx) {
		if ((this.flags[idx] & CONFIG.FLAG_DEAD) !== 0) return 0.0;
		const aid = this.archetypeId[idx];
		const scount = this.schema.socketCount[aid];
		if (scount === 0) return 1.0;

		const lBase = idx * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		let locoTotal = 0.0;
		let locoCur = 0.0;

		for (let s = 0; s < scount; s++) {
			const lflags = this.limbFlags[lBase + s];
			if ((lflags & CONFIG.LIMB_FLAG_LOCOMOTION) !== 0) {
				const mhp = this.limbMaxHp[lBase + s];
				const chp = Math.max(0.0, this.limbHp[lBase + s]);
				locoTotal += mhp;
				if ((lflags & CONFIG.LIMB_FLAG_SEVERED) === 0) {
					locoCur += chp * ((lflags & CONFIG.LIMB_FLAG_FRACTURED) ? 0.6 : 1.0);
				}
			}
		}

		if (locoTotal <= 0.0) return 1.0;
		const ratio = locoCur / locoTotal;
		return ratio < 0.15 ? 0.15 : (ratio > 1.0 ? 1.0 : ratio);
	}

	getContainerItems(containerHandle) {
		const cIdx = this.resolveIndex(containerHandle);
		if (cIdx === 0) return [];
		const items = [];
		let cur = this.containerHead[cIdx];
		let guard = 0;
		while (cur !== CONFIG.NULL_ENTITY && guard < 256) {
			items.push(cur);
			const iIdx = this.resolveIndex(cur);
			if (iIdx === 0) break;
			cur = this.containerNext[iIdx];
			guard++;
		}
		return items;
	}
}