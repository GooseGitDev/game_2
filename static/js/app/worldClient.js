/**
 * worldClient.js
 * Camera-centric chunk streamer, Floating Origin coordinate rebaser,
 * deterministic Daggerfall-scale settlements + natural road splines,
 * textured & vertex-colored biome terrain builder, DoubleSide water, and InstancedMesh scatter.
 */

import * as THREE from 'three';
import { CONFIG } from './configClient.js';
import * as M from './mathClient.js';

const REGION_SIZE = 1536.0;

const ROAD_COLOR = new THREE.Color(0x8c7a5e);
const COBBLESTONE_COLOR = new THREE.Color(0x74706a);

const BIOME_PALETTE = [
	new THREE.Color(0x1f3a52), // 0: Ocean
	new THREE.Color(0xc2b280), // 1: Coast/Sand
	new THREE.Color(0x4a3c36), // 2: Ashlands
	new THREE.Color(0x567042), // 3: Temperate Plains
	new THREE.Color(0x36522e), // 4: Dense Forest
	new THREE.Color(0x3f4f38), // 5: Swamp
	new THREE.Color(0x6e6a63), // 6: Highland/Tundra
	new THREE.Color(0xdbe2e8)  // 7: Alpine Peaks
];

function hash2dU32(seed, ix, iz) {
	let h = (seed ^ Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263)) >>> 0;
	h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
	return (h ^ (h >>> 16)) >>> 0;
}

const _NAME_ONSETS = ['Al', 'Ar', 'Br', 'Cal', 'Cor', 'Dar', 'Ed', 'El', 'Fen', 'Gar', 'Hal', 'Hel', 'Is', 'Jor', 'Kael', 'Lor', 'Mar', 'Nor', 'Os', 'Per', 'Quin', 'Ror', 'Sel', 'Tor', 'Val', 'Wil'];
const _NAME_MIDS = ['a', 'e', 'i', 'o', 'an', 'ar', 'el', 'en', 'er', 'in', 'or', 'ul', 'yn'];
const _MALE_ENDINGS = ['ic', 'en', 'an', 'or', 'us', 'rik', 'wyn', 'ard', 'mund', 'ton', 'drin', 'mar'];
const _FEMALE_ENDINGS = ['a', 'ia', 'ina', 'elle', 'wen', 'ra', 'lyn', 'ora', 'isa', 'eth', 'yla', 'ara'];
const _SURNAME_PREFIX = ['Ash', 'Briar', 'Brook', 'Copper', 'Dun', 'Ember', 'Fair', 'Frost', 'Grey', 'Hearth', 'High', 'Iron', 'Moss', 'Oak', 'Red', 'River', 'Silver', 'Stone', 'Thorn', 'West', 'White', 'Wood'];
const _SURNAME_SUFFIX = ['bank', 'bridge', 'brook', 'cliff', 'croft', 'dale', 'fell', 'field', 'ford', 'gate', 'glen', 'haven', 'hill', 'holm', 'mead', 'ridge', 'stead', 'vale', 'ward', 'water', 'wick', 'wood'];

export function generateProceduralNpcName(seed, aid, homeX = 0, homeZ = 0) {
	const h = (seed >>> 0);
	const isFemale = (aid === 150 || aid === 10 || aid === 12);

	const onset = _NAME_ONSETS[h % _NAME_ONSETS.length];
	const useMid = ((h >>> 5) & 1) === 1;
	const mid = useMid ? _NAME_MIDS[(h >>> 6) % _NAME_MIDS.length] : '';
	const endings = isFemale ? _FEMALE_ENDINGS : _MALE_ENDINGS;
	const end = endings[(h >>> 11) % endings.length];
	const rawGiven = `${onset}${mid}{end}`.replace('{end}', end);
	const given = rawGiven[0].toUpperCase() + rawGiven.slice(1).toLowerCase();

	const hasHome = Math.abs(homeX) > 0.1 || Math.abs(homeZ) > 0.1;
	const sh = hasHome
		? hash2dU32(Math.round(homeX * 10) | 0, Math.round(homeZ * 10) | 0, 7717)
		: hash2dU32(h, 911, 42069);
	const p = _SURNAME_PREFIX[sh % _SURNAME_PREFIX.length];
	const s = _SURNAME_SUFFIX[(sh >>> 7) % _SURNAME_SUFFIX.length];
	return `${given} ${p}${s}`;
}


export class WorldClient {
	constructor(scene, preloader, worldSeed = CONFIG.DEFAULT_WORLD_SEED) {
		this.scene = scene;
		this.preloader = preloader;
		this.worldSeed = worldSeed >>> 0;

		this.floatingOrigin = new Float64Array([0.0, 0.0, 0.0]);
		this.worldRoot = new THREE.Group();
		this.worldRoot.name = 'WorldRoot';
		this.scene.add(this.worldRoot);

		this.useOffsetInteriors = false;

		this.activeInterior = null;
		this._interiorGroup = null;

		this.chunks = new Map();
		this.hiddenSeedObjects = new Map();
		this._settlementCache = new Map();

		this.streamRadius = 3;
		this._lastCamChunkX = 999999;
		this._lastCamChunkZ = 999999;

		const detailTex = this._buildTerrainDetailTexture();
		this.terrainMaterial = new THREE.MeshStandardMaterial({
			vertexColors: true,
			map: detailTex,
			roughness: 0.90,
			metalness: 0.04,
			flatShading: true
		});

		this.waterPlane = this._buildWaterPlane();
		this.worldRoot.add(this.waterPlane);
	}

	_buildTerrainDetailTexture() {
		const size = 128;
		const data = new Uint8Array(size * size * 4);
		let state = 0x6D2B79F5;
		for (let i = 0; i !== size * size; i++) {
			state = (Math.imul(state ^ (state >>> 15), 0x85EBCA6B) + 0x9E3779B1) >>> 0;
			const v = 185 + ((state >>> 24) & 0x45);
			const p = i * 4;
			data[p] = v;
			data[p + 1] = v;
			data[p + 2] = v;
			data[p + 3] = 255;
		}
		const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
		tex.wrapS = THREE.RepeatWrapping;
		tex.wrapT = THREE.RepeatWrapping;
		tex.repeat.set(16, 16);
		tex.magFilter = THREE.NearestFilter;
		tex.minFilter = THREE.LinearMipmapLinearFilter;
		tex.generateMipmaps = true;
		tex.needsUpdate = true;
		return tex;
	}

	_buildWaterPlane() {
		const geo = new THREE.PlaneGeometry(1024, 1024, 1, 1);
		geo.rotateX(-Math.PI * 0.5);
		const mat = new THREE.MeshStandardMaterial({
			color: 0x1d4b66,
			roughness: 0.22,
			metalness: 0.30,
			transparent: true,
			opacity: 0.80,
			side: THREE.DoubleSide
		});
		const mesh = new THREE.Mesh(geo, mat);
		mesh.position.y = 0.0;
		return mesh;
	}

	setWorldSeed(seed) {
		const s = seed >>> 0;
		if (this.worldSeed === s) return;
		this.worldSeed = s;
		this._settlementCache.clear();
		for (const key of this.chunks.keys()) {
			this._unloadChunk(key);
		}
		this._lastCamChunkX = 999999;
		this._lastCamChunkZ = 999999;
	}








	worldToLocal(wx, wy, wz, outVec3) {
		outVec3.set(
			wx - this.floatingOrigin[0],
			wy - this.floatingOrigin[1],
			wz - this.floatingOrigin[2]
		);
		return outVec3;
	}

	updateFloatingOrigin(camWorldX, camWorldZ) {
		const dx = camWorldX - this.floatingOrigin[0];
		const dz = camWorldZ - this.floatingOrigin[2];
		const thresh = CONFIG.FLOATING_ORIGIN_THRESHOLD;

		if (thresh > Math.abs(dx) && thresh > Math.abs(dz)) {
			return false;
		}

		const shiftX = Math.trunc(dx / CONFIG.CHUNK_SIZE) * CONFIG.CHUNK_SIZE;
		const shiftZ = Math.trunc(dz / CONFIG.CHUNK_SIZE) * CONFIG.CHUNK_SIZE;

		this.floatingOrigin[0] += shiftX;
		this.floatingOrigin[2] += shiftZ;

		for (const chunk of this.chunks.values()) {
			const lx = chunk.cx * CONFIG.CHUNK_SIZE - this.floatingOrigin[0];
			const lz = chunk.cz * CONFIG.CHUNK_SIZE - this.floatingOrigin[2];
			chunk.mesh.position.set(lx, -this.floatingOrigin[1], lz);
			if (chunk.floraInst) chunk.floraInst.position.set(lx, -this.floatingOrigin[1], lz);
			if (chunk.mineralInst) chunk.mineralInst.position.set(lx, -this.floatingOrigin[1], lz);
			if (chunk.seedGroup) chunk.seedGroup.position.set(lx, -this.floatingOrigin[1], lz);
		}

		return true;
	}

	updateAroundCamera(camWorldX, camWorldZ) {
		this.updateFloatingOrigin(camWorldX, camWorldZ);

		if (this._interiorGroup && this.activeInterior) {
			this._interiorGroup.position.set(
				this.activeInterior.anchorX - this.floatingOrigin[0],
				this.activeInterior.anchorY - this.floatingOrigin[1],
				this.activeInterior.anchorZ - this.floatingOrigin[2]
			);
			const hideExterior = Boolean(this.activeInterior.useOffset);
			this.worldRoot.visible = !hideExterior;
			this.waterPlane.visible = !hideExterior;
		} else {
			this.worldRoot.visible = true;
			this.waterPlane.visible = true;
		}

		this.waterPlane.position.set(
			camWorldX - this.floatingOrigin[0],
			-this.floatingOrigin[1],
			camWorldZ - this.floatingOrigin[2]
		);

		const ccx = Math.floor(camWorldX / CONFIG.CHUNK_SIZE);
		const ccz = Math.floor(camWorldZ / CONFIG.CHUNK_SIZE);

		if (ccx === this._lastCamChunkX && ccz === this._lastCamChunkZ) {
			return;
		}

		this._lastCamChunkX = ccx;
		this._lastCamChunkZ = ccz;

		const r = this.streamRadius;
		const wanted = new Set();

		for (let oz = -r; oz <= r; oz++) {
			for (let ox = -r; ox <= r; ox++) {
				const cx = ccx + ox;
				const cz = ccz + oz;
				const key = `${cx},${cz}`;
				wanted.add(key);
				if (!this.chunks.has(key)) {
					this._loadChunk(cx, cz, key);
				}
			}
		}

		for (const key of this.chunks.keys()) {
			if (!wanted.has(key)) {
				this._unloadChunk(key);
			}
		}
	}

	sampleHeightExact(wx, wz) {
		const cx = Math.floor(wx / CONFIG.CHUNK_SIZE);
		const cz = Math.floor(wz / CONFIG.CHUNK_SIZE);
		const chunk = this.chunks.get(`${cx},${cz}`);
		if (!chunk) {
			return this.sampleGradedHeight(wx, wz);
		}

		const stride = CONFIG.CHUNK_VERTEX_STRIDE;
		const res = CONFIG.CHUNK_RESOLUTION;
		const lx = (wx - cx * CONFIG.CHUNK_SIZE) / stride;
		const lz = (wz - cz * CONFIG.CHUNK_SIZE) / stride;

		const gx = Math.max(0, Math.min(res - 1, Math.floor(lx)));
		const gz = Math.max(0, Math.min(res - 1, Math.floor(lz)));
		const fx = Math.max(0, Math.min(1, lx - gx));
		const fz = Math.max(0, Math.min(1, lz - gz));

		const rowStride = res + 1;
		const h00 = chunk.heights[gz * rowStride + gx];
		const h10 = chunk.heights[gz * rowStride + (gx + 1)];


		const h01 = chunk.heights[(gz + 1) * rowStride + gx];
		const h11 = chunk.heights[(gz + 1) * rowStride + (gx + 1)];

		const hx0 = h00 + fx * (h10 - h00);
		const hx1 = h01 + fx * (h11 - h01);
		return hx0 + fz * (hx1 - hx0);
	}

	hideSeedObject(cx, cz, objIdx) {
		const key = `${cx},${cz}`;
		let set = this.hiddenSeedObjects.get(key);
		if (!set) {
			set = new Set();
			this.hiddenSeedObjects.set(key, set);
		}
		set.add(objIdx);

		const chunk = this.chunks.get(key);
		if (!chunk) return;

		if (chunk.seedMeshes && chunk.seedMeshes.has(objIdx)) {
			chunk.seedMeshes.get(objIdx).visible = false;
		}

		const obj = chunk.objects[objIdx];
		if (!obj) return;

		const dummy = new THREE.Matrix4().makeScale(0, 0, 0);
		if (obj.instType === 'flora' && chunk.floraInst) {
			chunk.floraInst.setMatrixAt(obj.instIdx, dummy);
			chunk.floraInst.instanceMatrix.needsUpdate = true;
		} else if (obj.instType === 'mineral' && chunk.mineralInst) {
			chunk.mineralInst.setMatrixAt(obj.instIdx, dummy);
			chunk.mineralInst.instanceMatrix.needsUpdate = true;
		}
	}

	_loadChunk(cx, cz, key) {
		const res = CONFIG.CHUNK_RESOLUTION;
		const stride = CONFIG.CHUNK_VERTEX_STRIDE;
		const vertCount = (res + 1) * (res + 1);

		const heights = new Float32Array(vertCount);
		const positions = new Float32Array(vertCount * 3);
		const colors = new Float32Array(vertCount * 3);
		const uvs = new Float32Array(vertCount * 2);

		const originX = cx * CONFIG.CHUNK_SIZE;
		const originZ = cz * CONFIG.CHUNK_SIZE;

		let ptr = 0;
		for (let gz = 0; gz <= res; gz++) {
			const localZ = gz * stride;
			const wz = originZ + localZ;
			for (let gx = 0; gx <= res; gx++) {
				const localX = gx * stride;
				const wx = originX + localX;

				const sample = M.sampleBiomeValues(wx, wz, this.worldSeed);
				const gradedY = this.sampleGradedHeight(wx, wz);
				const roadF = this.sampleRoadFactor(wx, wz);
				const cityF = this.sampleCityPathFactor(wx, wz);
				heights[ptr] = gradedY;

				const v3 = ptr * 3;
				positions[v3] = localX;
				positions[v3 + 1] = gradedY;
				positions[v3 + 2] = localZ;

				const v2 = ptr * 2;
				uvs[v2] = gx / res;
				uvs[v2 + 1] = gz / res;

				const col = BIOME_PALETTE[sample.biomeId] || BIOME_PALETTE[3];
				const shade = 0.92 + 0.14 * M.hashToFloat(M.hash2D(gx + cx * res, gz + cz * res, this.worldSeed));
				let r = Math.min(1.0, col.r * shade);
				let g = Math.min(1.0, col.g * shade);
				let b = Math.min(1.0, col.b * shade);

				if (roadF > 0.0) {
					r = r * (1.0 - roadF) + ROAD_COLOR.r * shade * roadF;
					g = g * (1.0 - roadF) + ROAD_COLOR.g * shade * roadF;
					b = b * (1.0 - roadF) + ROAD_COLOR.b * shade * roadF;
				}
				if (cityF > 0.0) {
					r = r * (1.0 - cityF) + COBBLESTONE_COLOR.r * shade * cityF;
					g = g * (1.0 - cityF) + COBBLESTONE_COLOR.g * shade * cityF;
					b = b * (1.0 - cityF) + COBBLESTONE_COLOR.b * shade * cityF;
				}

				colors[v3] = r;
				colors[v3 + 1] = g;
				colors[v3 + 2] = b;
				ptr++;

			}
		}

		const indices = new Uint16Array(res * res * 6);
		let iPtr = 0;
		const row = res + 1;
		for (let gz = 0; gz !== res; gz++) {
			for (let gx = 0; gx !== res; gx++) {
				const a = gz * row + gx;
				const b = a + 1;
				const c = a + row;
				const d = c + 1;
				indices[iPtr++] = a;
				indices[iPtr++] = c;
				indices[iPtr++] = b;
				indices[iPtr++] = b;
				indices[iPtr++] = c;
				indices[iPtr++] = d;
			}
		}

		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
		geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
		geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
		geo.setIndex(new THREE.BufferAttribute(indices, 1));
		geo.computeVertexNormals();

		const mesh = new THREE.Mesh(geo, this.terrainMaterial);
		const lx = originX - this.floatingOrigin[0];
		const lz = originZ - this.floatingOrigin[2];
		mesh.position.set(lx, -this.floatingOrigin[1], lz);
		mesh.receiveShadow = true;
		this.worldRoot.add(mesh);

		const { seedGroup, seedMeshes } = this._buildChunkSettlementProps(cx, cz, originX, originZ, lx, lz, key);
		const { floraInst, mineralInst, objects } = this._buildChunkScatter(cx, cz, originX, originZ, lx, lz, key);

		this.chunks.set(key, {
			cx,
			cz,
			heights,
			mesh,
			seedGroup,
			seedMeshes,
			floraInst,
			mineralInst,
			objects
		});
	}



	sampleGradedHeight(wx, wz) {
		let rawY = M.sampleTerrainHeight(wx, wz, this.worldSeed);
		if (0.35 >= rawY) return rawY;

		const rx = Math.floor(wx / REGION_SIZE);
		const rz = Math.floor(wz / REGION_SIZE);

		for (let drx = -1; drx <= 1; drx++) {
			for (let drz = -1; drz <= 1; drz++) {
				const s = this.getSettlementAtRegion(rx + drx, rz + drz);
				if (!s) continue;
				const nd = this._settlementNormDist(wx, wz, s);
				if (1.32 > nd) {
					const shoreFade = Math.min(1.0, Math.max(0.0, (rawY - 0.35) / 1.15));
					if (1.0 >= nd) {
						return rawY * (1.0 - shoreFade) + s.baseY * shoreFade;
					}
					const u = (nd - 1.0) / 0.32;
					const smooth = u * u * (3.0 - 2.0 * u);
					const blend = (1.0 - smooth) * shoreFade;
					rawY = s.baseY * blend + rawY * (1.0 - blend);
				}
			}
		}
		return rawY;
	}


	sampleRoadFactor(wx, wz) {
		if (0.25 > this.sampleGradedHeight(wx, wz)) return 0.0;

		const rx = Math.floor(wx / REGION_SIZE);
		const rz = Math.floor(wz / REGION_SIZE);
		let best = 0.0;

		for (let drx = -1; drx <= 1; drx++) {
			for (let drz = -1; drz <= 1; drz++) {
				const s1 = this.getSettlementAtRegion(rx + drx, rz + drz);
				if (!s1) continue;

				const dPlaza = Math.hypot(wx - s1.cx, wz - s1.cz);
				if (9.5 > dPlaza) {
					const f = 6.5 >= dPlaza ? 1.0 : (1.0 - (dPlaza - 6.5) / 3.0);
					if (f > best) best = f;
				}

				const neighbors = [
					[rx + drx + 1, rz + drz],
					[rx + drx, rz + drz + 1]
				];
				for (let n = 0; n !== 2; n++) {
					const s2 = this.getSettlementAtRegion(neighbors[n][0], neighbors[n][1]);
					if (s2) {
						const rf = this._segmentRoadFactor(wx, wz, s1, s2);
						if (rf > best) best = rf;
					}
				}
			}
		}
		return best;
	}

	sampleGradedHeight(wx, wz) {
		let rawY = M.sampleTerrainHeight(wx, wz, this.worldSeed);
		if (0.35 >= rawY) return rawY;

		const rx = Math.floor(wx / REGION_SIZE);
		const rz = Math.floor(wz / REGION_SIZE);

		for (let drx = -1; drx <= 1; drx++) {
			for (let drz = -1; drz <= 1; drz++) {
				const s = this.getSettlementAtRegion(rx + drx, rz + drz);
				if (!s) continue;
				const nd = this._settlementNormDist(wx, wz, s);
				if (1.32 > nd) {
					const shoreFade = Math.min(1.0, Math.max(0.0, (rawY - 0.35) / 1.15));
					if (1.0 >= nd) {
						return rawY * (1.0 - shoreFade) + s.baseY * shoreFade;
					}
					const u = (nd - 1.0) / 0.32;
					const smooth = u * u * (3.0 - 2.0 * u);
					const blend = (1.0 - smooth) * shoreFade;
					rawY = s.baseY * blend + rawY * (1.0 - blend);
				}
			}
		}
		return rawY;
	}

	sampleCityPathFactor(wx, wz) {
		if (0.25 > this.sampleGradedHeight(wx, wz)) return 0.0;

		const rx = Math.floor(wx / REGION_SIZE);
		const rz = Math.floor(wz / REGION_SIZE);
		let best = 0.0;

		for (let drx = -1; drx <= 1; drx++) {
			for (let drz = -1; drz <= 1; drz++) {
				const s = this.getSettlementAtRegion(rx + drx, rz + drz);
				if (!s) continue;
				if (Math.hypot(wx - s.cx, wz - s.cz) > s.radius * 1.5 + 16.0) continue;
				const layout = this.getSettlementLayout(s);
				for (let i = 0; i !== layout.streets.length; i++) {
					const st = layout.streets[i];
					const abx = st[2] - st[0];
					const abz = st[3] - st[1];
					const lsq = abx * abx + abz * abz;
					if (0.1 >= lsq) continue;
					const t = Math.max(0.0, Math.min(1.0, ((wx - st[0]) * abx + (wz - st[1]) * abz) / lsq));
					const dist = Math.hypot(wx - (st[0] + abx * t), wz - (st[1] + abz * t));
					const hw = st[4];
					if (dist >= hw + 1.1) continue;
					const f = hw >= dist ? 1.0 : (1.0 - (dist - hw) / 1.1);
					if (f > best) best = f;
				}
			}
		}
		return best;
	}

	_evalBuildingRoofY(shape, byBase, lx, lz, hw, hd) {
		if (shape === 'wooden_pier') return [0.68, 0.96];
		if (shape === 'harbor_warehouse') {
			return [0.62, 5.03];
		}
		if (shape === 'cottage') {
			const t = Math.max(0.0, 1.0 - Math.abs(lx) / Math.max(0.1, hw + 0.4));
			return [byBase - 2.4, byBase + 3.10 + 2.05 * t];
		}
		if (shape === 'longhouse') {
			const t = Math.max(0.0, 1.0 - Math.abs(lz) / Math.max(0.1, hd + 0.45));
			return [byBase - 2.4, byBase + 3.36 + 2.45 * t];
		}
		if (shape === 'manor') {
			const t = Math.max(0.0, 1.0 - Math.abs(lz) / Math.max(0.1, hd + 0.7));
			return [byBase - 2.4, byBase + 6.36 + 3.10 * t];
		}
		if (shape === 'smithy') {
			if (lx > 3.1) return [byBase - 2.4, byBase + 5.60];
			const t = Math.max(0.0, 1.0 - Math.abs(lz) / Math.max(0.1, hd + 0.4));
			return [byBase - 2.4, byBase + 3.26 + 2.15 * t];
		}
		if (shape === 'chapel') {
			if (-6.8 >= lz && 2.4 >= Math.abs(lx)) {
				const st = Math.max(0.0, 1.0 - Math.hypot(lx, lz + 9.2) / 3.4);
				return [byBase - 2.4, byBase + 10.2 + 4.8 * st];
			}
			const t = Math.max(0.0, 1.0 - Math.abs(lx) / Math.max(0.1, hw + 0.5));
			return [byBase - 2.4, byBase + 5.56 + 3.65 * t];
		}
		return [byBase - 2.4, byBase + 3.2];
	}


	_pushCircleFromAabb(lx, lz, r, minX, maxX, minZ, maxZ) {
		const cx = Math.max(minX, Math.min(maxX, lx));
		const cz = Math.max(minZ, Math.min(maxZ, lz));
		const dx = lx - cx;
		const dz = lz - cz;
		const distSq = dx * dx + dz * dz;
		if (distSq >= r * r) return [lx, lz];
		if (distSq > 0.000001) {
			const dist = Math.sqrt(distSq);
			const push = (r - dist) / dist;
			return [lx + dx * push, lz + dz * push];
		}
		const penL = Math.abs(lx - minX);
		const penR = Math.abs(maxX - lx);
		const penT = Math.abs(lz - minZ);
		const penB = Math.abs(maxZ - lz);
		const m = Math.min(penL, penR, penT, penB);
		if (m === penL) return [minX - r, lz];
		if (m === penR) return [maxX + r, lz];
		if (m === penT) return [lx, minZ - r];
		return [lx, maxZ + r];
	}





	_buildPerimeterPolygon(s) {
		const { cx: scx, cz: scz, radius: rad, seed } = s;
		const shapeType = (seed >>> 6) % 4;
		if (shapeType === 0) {
			const hx = rad * 1.12;
			const hz = rad * 0.88;
			return [
				[scx - hx, scz - hz],
				[scx + hx, scz - hz],
				[scx + hx, scz + hz],
				[scx - hx, scz + hz]
			];
		}
		if (shapeType === 1) {
			const hx = rad * 1.38;
			const hz = rad * 0.64;
			return [
				[scx - hx, scz - hz],
				[scx + hx, scz - hz],
				[scx + hx, scz + hz],
				[scx - hx, scz + hz]
			];
		}
		if (shapeType === 2) {
			const sides = 24;
			const pts = [];
			for (let i = 0; i !== sides; i++) {
				const ang = (i / sides) * Math.PI * 2.0;
				pts.push([scx + Math.cos(ang) * rad, scz + Math.sin(ang) * rad]);
			}
			return pts;
		}
		const sides = [5, 6, 8][(seed >>> 10) % 3];
		const rotOff = ((seed >>> 12) & 0xFF) / 255.0 * 0.6;
		const pts = [];
		for (let i = 0; i !== sides; i++) {
			const ang = (i / sides) * Math.PI * 2.0 + rotOff;
			pts.push([scx + Math.cos(ang) * rad, scz + Math.sin(ang) * rad]);
		}
		return pts;
	}



	getSettlementAtRegion(rx, rz) {
		const key = `${rx},${rz}`;
		if (this._settlementCache.has(key)) {
			return this._settlementCache.get(key);
		}

		if (rx === 0 && rz === 0) {
			let scx = 140.0;
			let scz = 140.0;
			let bestRy = M.sampleTerrainHeight(scx, scz, this.worldSeed);
			if (2.8 > bestRy || bestRy > 24.0) {
				for (let gx = 128; gx <= 1280; gx += 64) {
					for (let gz = 128; gz <= 1280; gz += 64) {
						const ry = M.sampleTerrainHeight(gx, gz, this.worldSeed);
						if (ry >= 2.8 && 24.0 >= ry) {
							scx = gx;
							scz = gz;
							bestRy = ry;
							break;
						}
					}
					if (bestRy >= 2.8 && 24.0 >= bestRy) break;
				}
			}
			const baseY = Math.max(3.2, bestRy);
			const info = {
				rx: 0, rz: 0,
				cx: scx, cz: scz,
				baseY,
				radius: 86.0,
				tier: 1,
				isTown: true,
				seed: hash2dU32(this.worldSeed, 0, 0)
			};
			this._settlementCache.set(key, info);
			return info;
		}

		const h = hash2dU32(this.worldSeed, rx, rz);
		if ((h % 100) >= 72) {
			this._settlementCache.set(key, null);
			return null;
		}

		let bestCandidate = null;
		let bestScore = -9999.0;
		for (let cIdx = 0; cIdx !== 12; cIdx++) {
			const ch = hash2dU32(h, cIdx + 17, cIdx * 31 + 7);
			const cxCand = rx * REGION_SIZE + 240.0 + ((ch & 0xFF) / 255.0) * (REGION_SIZE - 480.0);
			const czCand = rz * REGION_SIZE + 240.0 + (((ch >>> 8) & 0xFF) / 255.0) * (REGION_SIZE - 480.0);
			const ry = M.sampleTerrainHeight(cxCand, czCand, this.worldSeed);
			if (1.8 > ry || ry > 38.0) continue;

			let waterHits = 0;
			for (let aI = 0; aI !== 8; aI++) {
				const ang = (aI / 8.0) * Math.PI * 2.0;
				if (-0.3 > M.sampleTerrainHeight(cxCand + Math.cos(ang) * 42.0, czCand + Math.sin(ang) * 42.0, this.worldSeed)) {
					waterHits += 2;
				}
				if (-0.5 > M.sampleTerrainHeight(cxCand + Math.cos(ang) * 72.0, czCand + Math.sin(ang) * 72.0, this.worldSeed)) {
					waterHits += 1;
				}
			}

			const portBonus = (waterHits >= 2 && 9 >= waterHits) ? 140.0 : (waterHits > 0 ? 40.0 : 0.0);
			const score = portBonus - Math.abs(ry - 5.5) * 1.5 + ((ch >>> 16) & 0x3F);
			if (score > bestScore) {
				bestScore = score;
				bestCandidate = [cxCand, czCand, ry];
			}
		}

		if (!bestCandidate) {
			this._settlementCache.set(key, null);
			return null;
		}

		const [scx, scz, rawY] = bestCandidate;
		const tierRoll = (h >>> 4) % 10;
		const tier = 1 >= tierRoll ? 2 : (5 >= tierRoll ? 1 : 0);
		const radii = [78.0, 134.0, 210.0];
		const info = {
			rx, rz,
			cx: scx, cz: scz,
			baseY: rawY,
			radius: radii[tier],
			tier,
			isTown: tier >= 1,
			seed: h
		};
		this._settlementCache.set(key, info);
		return info;
	}


	_getRoadPolyline(s1, s2) {
		if (!this._roadCache) this._roadCache = new Map();
		const cacheKey = `${s1.rx},${s1.rz}->${s2.rx},${s2.rz}`;
		if (this._roadCache.has(cacheKey)) {
			return this._roadCache.get(cacheKey);
		}


		const ax = s1.cx;
		const az = s1.cz;
		const bx = s2.cx;
		const bz = s2.cz;
		const abx = bx - ax;
		const abz = bz - az;
		const abLen = Math.max(1.0, Math.hypot(abx, abz));
		const perpX = -abz / abLen;
		const perpZ = abx / abLen;

		const ch = (s1.seed ^ s2.seed) >>> 0;
		const amp1 = (((ch & 0xFF) / 127.5) - 1.0) * 185.0;
		const amp2 = ((((ch >>> 8) & 0xFF) / 127.5) - 1.0) * 85.0;
		const amp3 = ((((ch >>> 16) & 0xFF) / 127.5) - 1.0) * 38.0;
		const phase2 = (((ch >>> 24) & 0xFF) / 255.0) * Math.PI * 2.0;

		const steps = 28;
		const pts = [];
		const dirs = [[14.0, 0.0], [-14.0, 0.0], [0.0, 14.0], [0.0, -14.0]];

		for (let i = 0; i <= steps; i++) {
			const t = i / steps;
			const env = Math.sin(t * Math.PI);
			const lateral = env * (
				amp1 * Math.sin(t * Math.PI)
				+ amp2 * Math.sin(t * Math.PI * 2.3 + phase2)
				+ amp3 * Math.cos(t * Math.PI * 4.7)
			);
			let px = ax + abx * t + perpX * lateral;
			let pz = az + abz * t + perpZ * lateral;

			if (i > 0 && steps > i) {
				for (let iter = 0; iter !== 5; iter++) {
					const hy = M.sampleTerrainHeight(px, pz, this.worldSeed);
					if (hy >= 1.45) break;
					let bestNx = px;
					let bestNz = pz;
					let bestHy = hy;
					for (let d = 0; d !== 4; d++) {
						const nx = px + dirs[d][0];
						const nz = pz + dirs[d][1];
						const ny = M.sampleTerrainHeight(nx, nz, this.worldSeed);
						if (ny > bestHy) {
							bestHy = ny;
							bestNx = nx;
							bestNz = nz;
						}
					}
					if (bestNx === px && bestNz === pz) break;
					px = bestNx;
					pz = bestNz;
				}
			}
			pts.push([px, pz]);
		}

		this._roadCache.set(cacheKey, pts);
		return pts;
	}

	_segmentRoadFactor(wx, wz, s1, s2) {
		const pts = this._getRoadPolyline(s1, s2);
		let best = 0.0;
		const halfW = 3.6;
		const maxR = halfW + 1.8;

		for (let i = 0; i !== pts.length - 1; i++) {
			const ax = pts[i][0];
			const az = pts[i][1];
			const bx = pts[i + 1][0];
			const bz = pts[i + 1][1];
			const abx = bx - ax;
			const abz = bz - az;
			const lsq = abx * abx + abz * abz;
			if (0.1 >= lsq) continue;
			const t = Math.max(0.0, Math.min(1.0, ((wx - ax) * abx + (wz - az) * abz) / lsq));
			const dist = Math.hypot(wx - (ax + abx * t), wz - (az + abz * t));
			if (dist >= maxR) continue;
			if (halfW >= dist) return 1.0;
			const u = 1.0 - (dist - halfW) / 1.8;
			const f = u * u * (3.0 - 2.0 * u);
			if (f > best) best = f;
		}
		return best;
	}

	_getSettlementStamps(s) {
		if (s.stamps) return s.stamps;

		const { cx: scx, cz: scz, radius: rad, seed } = s;
		const combo = (seed >>> 6) % 5;
		const stamps = [];

		if (combo === 0) {
			stamps.push({ cx: scx, cz: scz, hx: rad * 1.05, hz: rad * 0.72, isCircle: false });
			stamps.push({ cx: scx + rad * 0.48, cz: scz + rad * 0.55, hx: rad * 0.58, hz: rad * 0.68, isCircle: false });
		} else if (combo === 1) {
			stamps.push({ cx: scx - rad * 0.35, cz: scz, hx: rad * 0.78, hz: rad * 0.78, isCircle: false });
			stamps.push({ cx: scx + rad * 0.45, cz: scz + rad * 0.15, hx: rad * 0.72, hz: rad * 0.72, isCircle: true });
		} else if (combo === 2) {
			stamps.push({ cx: scx, cz: scz, hx: rad, hz: rad, isCircle: true });
		} else if (combo === 3) {
			stamps.push({ cx: scx, cz: scz, hx: rad * 1.25, hz: rad * 0.58, isCircle: false });
			stamps.push({ cx: scx, cz: scz, hx: rad * 0.58, hz: rad * 1.25, isCircle: false });
		} else {
			stamps.push({ cx: scx, cz: scz, hx: rad * 0.85, hz: rad * 0.85, isCircle: true });
			stamps.push({ cx: scx - rad * 0.55, cz: scz - rad * 0.35, hx: rad * 0.62, hz: rad * 0.55, isCircle: false });
			stamps.push({ cx: scx + rad * 0.52, cz: scz + rad * 0.42, hx: rad * 0.60, hz: rad * 0.60, isCircle: true });
		}

		s.stamps = stamps;
		return stamps;
	}

	_pointNormInStamp(wx, wz, st, pad = 0.0) {
		if (st.isCircle) {
			return Math.hypot(wx - st.cx, wz - st.cz) / (st.hx + pad);
		}
		return Math.max(Math.abs(wx - st.cx) / (st.hx + pad), Math.abs(wz - st.cz) / (st.hz + pad));
	}

	_settlementNormDist(wx, wz, s) {
		let best = 999.0;
		const stamps = this._getSettlementStamps(s);
		for (let i = 0; i !== stamps.length; i++) {
			const d = this._pointNormInStamp(wx, wz, stamps[i], 6.0);
			if (best > d) best = d;
		}
		return best;
	}



	_generateSettlementName(seed) {
		const prefixes = [
			'Oak', 'High', 'Iron', 'Silver', 'Ash', 'Thorn', 'Briar', 'Stone',
			'Raven', 'White', 'Red', 'Frost', 'Alder', 'Barrow', 'Harrow', 'Dun'
		];
		const suffixes = [
			'haven', 'barrow', 'ford', 'mere', 'wick', 'watch', 'vale', 'bridge',
			'keep', 'stead', 'gate', 'hollow', 'crest', 'moor', 'wood', 'shire'
		];
		const h = hash2dU32(seed, 4219, 8837);
		return `${prefixes[h % prefixes.length]}${suffixes[(h >>> 8) % suffixes.length]}`;
	}



	_generateStreetName(seed, rowIdx) {
		const prefixes = [
			'Highgate', 'Alder', 'Anvil', 'Harbor', 'Oakwood', 'Silver', 'Barrow',
			'Lantern', 'Briar', 'Stonebridge', 'Copper', 'Millwright', 'Cinder', 'Thorn'
		];
		const suffixes = ['Way', 'Lane', 'Street', 'Row', 'Avenue', 'Road', 'Walk', 'Cross'];
		const h = hash2dU32(seed, (rowIdx * 41 + 7) | 0, 9013);
		return `${prefixes[h % prefixes.length]} ${suffixes[(h >>> 7) % suffixes.length]}`;
	}

	_pickBuildingSpec(bh, tier, allowLarge, civicCounts, maxSmithies) {
		const roll = bh % 20;
		const wScale = 0.90 + ((bh >>> 5) & 7) * 0.04;
		const dScale = 0.90 + ((bh >>> 8) & 7) * 0.035;

		if (tier >= 2 && allowLarge && roll === 0 && (civicCounts.chapel || 0) < 1) {
			civicCounts.chapel = (civicCounts.chapel || 0) + 1;
			return { aid: 3200, shape: 'chapel', hw: 8.0, hd: 12.0, height: 5.40, plan: 'rect', wing: null, wScale: 1.0, dScale: 1.0 };
		}
		if (tier >= 1 && allowLarge && (roll === 1 || roll === 2)) {
			const hw = Math.round(10.0 * wScale * 100) / 100;
			const hd = Math.round(7.5 * dScale * 100) / 100;
			const planRoll = (bh >>> 11) % 3;
			let wing = null;
			if (planRoll === 1) {
				const side = ((bh >>> 13) & 1) === 0 ? -1.0 : 1.0;
				wing = { cx: side * (hw - 4.4), cz: hd + 5.0, hw: 4.4, hd: 5.2, height: 6.20 };
			} else if (planRoll === 2) {
				wing = { cx: 0.0, cz: hd + 4.8, hw: 4.8, hd: 5.0, height: 6.20 };
			}
			return { aid: 3100, shape: 'manor', hw, hd, height: 6.20, plan: planRoll === 1 ? 'l_shape' : (planRoll === 2 ? 't_shape' : 'rect'), wing, wScale, dScale };
		}
		if ((roll === 3 || roll === 4) && (civicCounts.smithy || 0) < maxSmithies) {
			civicCounts.smithy = (civicCounts.smithy || 0) + 1;
			return { aid: 3150, shape: 'smithy', hw: 7.0, hd: 5.0, height: 3.30, plan: 'rect', wing: null, wScale: 1.0, dScale: 1.0 };
		}
		if (roll >= 5 && 8 >= roll) {
			const hw = Math.round(8.0 * wScale * 100) / 100;
			const hd = Math.round(5.0 * dScale * 100) / 100;
			const planRoll = (bh >>> 11) % 3;
			let wing = null;
			if (planRoll === 1) {
				const side = ((bh >>> 13) & 1) === 0 ? -1.0 : 1.0;
				wing = { cx: side * (hw - 3.6), cz: hd + 4.0, hw: 3.6, hd: 4.2, height: 3.40 };
			} else if (planRoll === 2) {
				wing = { cx: 0.0, cz: hd + 3.8, hw: 3.8, hd: 4.0, height: 3.40 };
			}
			return { aid: 3050, shape: 'longhouse', hw, hd, height: 3.40, plan: planRoll === 1 ? 'l_shape' : (planRoll === 2 ? 't_shape' : 'rect'), wing, wScale, dScale };
		}

		const hw = Math.round(5.5 * wScale * 100) / 100;
		const hd = Math.round(4.5 * dScale * 100) / 100;
		const planRoll = (bh >>> 11) % 3;
		let wing = null;
		if (planRoll === 1) {
			const side = ((bh >>> 13) & 1) === 0 ? -1.0 : 1.0;
			wing = { cx: side * (hw - 3.0), cz: hd + 3.4, hw: 3.0, hd: 3.6, height: 3.10 };
		}
		return { aid: 3000, shape: 'cottage', hw, hd, height: 3.10, plan: planRoll === 1 ? 'l_shape' : 'rect', wing, wScale, dScale };
	}

	_attachBuildingWingMesh(holder, b) {
		const w = b.wing;
		if (!w) return;
		const wallTint = (b.bh & 1) === 0 ? 0xcfc2a9 : 0xc2b091;
		const roofTint = b.shape === 'manor' ? 0x5c2f28 : (b.shape === 'longhouse' ? 0x3f474f : 0x4d3627);
		const plinthMat = new THREE.MeshStandardMaterial({ color: 0x59554f, roughness: 0.90 });
		const wallMat = new THREE.MeshStandardMaterial({ color: wallTint, roughness: 0.88 });
		const roofMat = new THREE.MeshStandardMaterial({ color: roofTint, roughness: 0.84 });

		const wg = new THREE.Group();
		wg.position.set(w.cx, 0, w.cz);

		const plinth = new THREE.Mesh(new THREE.BoxGeometry(w.hw * 2.0 + 0.2, 2.70, w.hd * 2.0 + 0.2), plinthMat);
		plinth.position.y = -1.05;
		wg.add(plinth);

		const wallH = b.shape === 'manor' ? 6.10 : 3.00;
		const body = new THREE.Mesh(new THREE.BoxGeometry(w.hw * 2.0, wallH, w.hd * 2.0), wallMat);
		body.position.y = wallH * 0.5 + 0.28;
		body.castShadow = true;
		body.receiveShadow = true;
		wg.add(body);

		const roofH = b.shape === 'manor' ? 2.40 : 1.75;
		const roofGeo = this.preloader._makeGablePrism(w.hw * 2.0 + 0.6, roofH, w.hd * 2.0 + 0.5);
		const roof = new THREE.Mesh(roofGeo, roofMat);
		roof.position.y = wallH + 0.24;
		roof.castShadow = true;
		wg.add(roof);

		holder.add(wg);
	}


	getSettlementLayout(s) {
		if (s.layout) return s.layout;

		const { cx: scx, cz: scz, baseY, radius: rad, seed, isTown } = s;
		const tier = s.tier !== undefined ? s.tier : (isTown ? 1 : 0);
		s.name = this._generateSettlementName(seed);
		const stamps = this._getSettlementStamps(s);

		const streets = [];
		const buildings = [];
		const walls = [];
		const props = [];
		const signposts = [];

		props.push({ aid: 3600, shape: 'well', x: scx, y: baseY, z: scz, yaw: 0.0, radius: 1.25, height: 1.0 });

		let isPort = false;
		for (let chk = 0; chk !== 16; chk++) {
			const ca = (chk / 16.0) * Math.PI * 2.0;
			if (0.65 > M.sampleTerrainHeight(scx + Math.cos(ca) * (rad * 1.15), scz + Math.sin(ca) * (rad * 1.15), this.worldSeed)) {
				isPort = true;
				break;
			}
		}
		s.isPort = isPort;

		let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
		for (const st of stamps) {
			if (minX > st.cx - st.hx) minX = st.cx - st.hx;
			if (st.cx + st.hx > maxX) maxX = st.cx + st.hx;
			if (minZ > st.cz - st.hz) minZ = st.cz - st.hz;
			if (st.cz + st.hz > maxZ) maxZ = st.cz + st.hz;
		}

		for (let i = 0; i !== stamps.length - 1; i++) {
			streets.push([stamps[i].cx, stamps[i].cz, stamps[i + 1].cx, stamps[i + 1].cz, 2.8]);
		}

		const overlapsExisting = (nx, nz, nhw, nhd) => {
			for (let i = 0; i !== buildings.length; i++) {
				const eb = buildings[i];
				const ebHd = eb.halfD + (eb.wing ? eb.wing.hd : 0.0);
				if ((nhw + eb.halfW + 1.85) > Math.abs(nx - eb.x) && (nhd + ebHd + 1.85) > Math.abs(nz - eb.z)) {
					return true;
				}
			}
			return false;
		};


		const civicCounts = {};
		const maxSmithies = Math.max(1, Math.floor(rad / 55.0));
		const avenueStep = 44.0;
		let zCursor = scz - Math.floor((scz - minZ) / avenueStep) * avenueStep;
		let rowIdx = 0;
		let lotGlobal = 0;

		while (maxZ - 12.0 >= zCursor) {
			const streetName = this._generateStreetName(seed, rowIdx);
			let segStart = null;
			for (let xScan = minX; maxX >= xScan; xScan += 4.0) {
				const inside = 0.94 >= this._settlementNormDist(xScan, zCursor, s) && M.sampleTerrainHeight(xScan, zCursor, this.worldSeed) >= 0.45;
				if (inside && segStart === null) {
					segStart = xScan;
				} else if ((!inside || xScan + 4.0 > maxX) && segStart !== null) {
					if (xScan - segStart >= 18.0) {
						streets.push([segStart, zCursor, xScan, zCursor, 2.5]);
						const signX = Math.min(xScan - 2.0, Math.max(segStart + 2.0, scx + 3.2));
						const signY = this.sampleGradedHeight(signX, zCursor + 2.6);
						props.push({ aid: 3690, shape: 'street_signpost', x: signX, y: signY, z: zCursor + 2.6, yaw: 0.0, radius: 0.25, height: 2.45 });
						signposts.push({ name: streetName, x: signX, y: signY, z: zCursor + 2.6 });
					}
					segStart = null;
				}
			}

			for (const side of [-1.0, 1.0]) {
				const baseRowZ = zCursor + side * 16.5;
				const baseYaw = side > 0.0 ? 0.0 : Math.PI;
				let cursorX = minX + 12.0;
				let houseNum = (rowIdx + 1) * 100 + (side > 0.0 ? 2 : 1);
				while (maxX - 12.0 >= cursorX) {
					if (14.0 > Math.abs(cursorX - scx) && 14.0 > Math.abs(baseRowZ - scz)) {
						cursorX += 15.0;
						continue;
					}
					const bh = hash2dU32(seed, (baseRowZ | 0) + lotGlobal * 17, cursorX | 0);
					const zJitter = (((bh >>> 9) & 15) / 15.0) * 3.8 - 1.4;
					const yawJitter = ((((bh >>> 13) & 15) / 15.0) - 0.5) * 0.24;
					const lotZ = baseRowZ + side * zJitter;
					const byaw = baseYaw + yawJitter;
					const spec = this._pickBuildingSpec(bh, tier, true, civicCounts, maxSmithies);
					const totHd = spec.hd + (spec.wing ? spec.wing.hd : 0.0);
					if (0.88 >= this._settlementNormDist(cursorX, lotZ, s) && !overlapsExisting(cursorX, lotZ, spec.hw + 0.5, totHd + 0.5)) {
						const lotRawY = M.sampleTerrainHeight(cursorX, lotZ, this.worldSeed);
						if (lotRawY >= 0.90 && 0.15 >= this.sampleRoadFactor(cursorX, lotZ)) {
							const gy = this.sampleGradedHeight(cursorX, lotZ);
							const address = `${houseNum} ${streetName}`;
							buildings.push({
								aid: spec.aid, shape: spec.shape, x: cursorX, y: gy, z: lotZ, yaw: byaw,
								halfW: spec.hw, halfD: spec.hd, height: spec.height, address, street: streetName,
								plan: spec.plan, wing: spec.wing, wScale: spec.wScale, dScale: spec.dScale, bh
							});
							houseNum += 2;
						} else if (lotRawY >= -0.55 && 0.85 > lotRawY && (bh % 4) === 0 && !overlapsExisting(cursorX, lotZ, 7.4, 9.4)) {
							const address = `${houseNum} Harbor Row`;
							buildings.push({
								aid: 3350, shape: 'harbor_warehouse', x: cursorX, y: 0.0, z: lotZ, yaw: byaw,
								halfW: 7.0, halfD: 9.0, height: 4.30, address, street: 'Harbor Row',
								plan: 'rect', wing: null, wScale: 1.0, dScale: 1.0, bh
							});
							houseNum += 2;
						}
					}
					cursorX += spec.hw * 2.0 + 1.5 + ((bh >>> 4) & 7) * 0.85;
					lotGlobal++;
				}
			}

			zCursor += avenueStep;
			rowIdx++;
		}


		streets.push([scx, minZ - 2.0, scx, maxZ + 2.0, 2.8]);

		const stallCount = Math.max(2, Math.min(8, Math.floor(rad / 22.0)));
		for (let m = 0; m !== stallCount; m++) {
			const mang = (m / stallCount) * Math.PI * 2.0 + 0.42;
			const mx = scx + Math.cos(mang) * 9.5;
			const mz = scz + Math.sin(mang) * 9.5;
			if (M.sampleTerrainHeight(mx, mz, this.worldSeed) >= 0.65) {
				props.push({ aid: 3640, shape: 'market_stall', x: mx, y: this.sampleGradedHeight(mx, mz), z: mz, yaw: Math.atan2(-(scx - mx), -(scz - mz)), radius: 1.4, height: 2.4 });
			}
		}

		for (let lIdx = 0; lIdx !== 4; lIdx++) {
			const lang = (lIdx / 4.0) * Math.PI * 2.0 + 0.2;
			const lx = scx + Math.cos(lang) * 7.5;
			const lz = scz + Math.sin(lang) * 7.5;
			if (M.sampleTerrainHeight(lx, lz, this.worldSeed) >= 0.65) {
				props.push({ aid: 3620, shape: 'lantern_post', x: lx, y: this.sampleGradedHeight(lx, lz), z: lz, yaw: lang, radius: 0.35, height: 3.1 });
			}
		}

		const segWidth = isTown ? 4.3 : 3.0;
		const wallAid = isTown ? 3500 : 3550;
		const wallShape = isTown ? 'stone_wall' : 'wood_fence';
		const halfLen = isTown ? 2.2 : 1.55;
		const halfThick = isTown ? 0.32 : 0.16;

		for (let sI = 0; sI !== stamps.length; sI++) {
			const st = stamps[sI];
			const poly = [];
			if (st.isCircle) {
				const sides = 24;
				for (let k = 0; k !== sides; k++) {
					const a = (k / sides) * Math.PI * 2.0;
					poly.push([st.cx + Math.cos(a) * st.hx, st.cz + Math.sin(a) * st.hz]);
				}
			} else {
				poly.push(
					[st.cx - st.hx, st.cz - st.hz],
					[st.cx + st.hx, st.cz - st.hz],
					[st.cx + st.hx, st.cz + st.hz],
					[st.cx - st.hx, st.cz + st.hz]
				);
			}

			for (let eIdx = 0; eIdx !== poly.length; eIdx++) {
				const p0 = poly[eIdx];
				const p1 = poly[(eIdx + 1) % poly.length];
				const edx = p1[0] - p0[0];
				const edz = p1[1] - p0[1];
				const elen = Math.hypot(edx, edz);
				const steps = Math.max(1, Math.ceil(elen / segWidth));
				const wyaw = Math.atan2(-edz, edx);

				for (let stepK = 0; stepK !== steps; stepK++) {
					const u = (stepK + 0.5) / steps;
					const wx = p0[0] + edx * u;
					const wz = p0[1] + edz * u;

					let insideOther = false;
					for (let oI = 0; oI !== stamps.length; oI++) {
						if (oI !== sI && 0.96 > this._pointNormInStamp(wx, wz, stamps[oI], 0.0)) {
							insideOther = true;
							break;
						}
					}
					if (insideOther) continue;
					if (0.85 > M.sampleTerrainHeight(wx, wz, this.worldSeed)) continue;

					const rf = this.sampleRoadFactor(wx, wz);
					if (rf > 0.22) {
						const swx = wx + Math.cos(wyaw) * 5.2;
						const swz = wz - Math.sin(wyaw) * 5.2;
						if (M.sampleTerrainHeight(swx, swz, this.worldSeed) >= 0.75) {
							let tooClose = false;
							for (let spI = 0; spI !== signposts.length; spI++) {
								if (24.0 > Math.hypot(swx - signposts[spI].x, swz - signposts[spI].z)) {
									tooClose = true;
									break;
								}
							}
							if (!tooClose) {
								const swy = this.sampleGradedHeight(swx, swz);
								const kindLabel = tier >= 3 ? 'City' : (isTown ? 'Town' : 'Village');
								const label = `Welcome to ${s.name} (${kindLabel})`;
								props.push({ aid: 3690, shape: 'street_signpost', x: swx, y: swy, z: swz, yaw: wyaw + Math.PI * 0.5, radius: 0.25, height: 2.45 });
								signposts.push({ name: label, kind: 'town', x: swx, y: swy, z: swz });
							}
						}
						continue;
					}

					if (!isTown) {
						let onStreet = false;
						for (let stI = 0; stI !== streets.length; stI++) {
							const stSeg = streets[stI];
							const abx = stSeg[2] - stSeg[0];
							const abz = stSeg[3] - stSeg[1];
							const lsq = abx * abx + abz * abz;
							if (lsq > 0.1) {
								const t = Math.max(0.0, Math.min(1.0, ((wx - stSeg[0]) * abx + (wz - stSeg[1]) * abz) / lsq));
								if (stSeg[4] + 1.4 >= Math.hypot(wx - (stSeg[0] + abx * t), wz - (stSeg[1] + abz * t))) {
									onStreet = true;
									break;
								}
							}
						}
						if (onStreet) {
							const whGate = hash2dU32(seed, wx | 0, wz | 0);
							if ((whGate % 3) === 0) continue;
						}
					}
					walls.push({ aid: wallAid, shape: wallShape, x: wx, y: this.sampleGradedHeight(wx, wz), z: wz, yaw: wyaw, halfW: halfLen, halfD: halfThick });
				}

				if (isTown && (!st.isCircle || (eIdx % 4) === 0) && M.sampleTerrainHeight(p0[0], p0[1], this.worldSeed) >= 0.85) {
					let insideOther = false;
					for (let oI = 0; oI !== stamps.length; oI++) {
						if (oI !== sI && 0.94 > this._pointNormInStamp(p0[0], p0[1], stamps[oI], 0.0)) {
							insideOther = true;
							break;
						}
					}
					if (!insideOther && 0.22 >= this.sampleRoadFactor(p0[0], p0[1])) {
						props.push({ aid: 3250, shape: 'watchtower', x: p0[0], y: this.sampleGradedHeight(p0[0], p0[1]), z: p0[1], yaw: wyaw, radius: 2.15, height: 6.4 });
					}
				}
			}
		}

		if (isPort) {
			let pierCount = 0;
			for (let ringIdx = 0; ringIdx !== 32; ringIdx++) {
				if (pierCount >= 4) break;
				const ang = (ringIdx / 32.0) * Math.PI * 2.0;
				const outX = Math.cos(ang);
				const outZ = Math.sin(ang);
				const outYaw = Math.atan2(-outX, -outZ);
				for (let curR = 16.0; rad * 1.25 >= curR; curR += 4.0) {
					const sx = scx + outX * curR;
					const sz = scz + outZ * curR;
					const hVal = M.sampleTerrainHeight(sx, sz, this.worldSeed);

					if (0.25 >= hVal && hVal >= -0.35) {
						const pierX = sx + outX * 5.2;
						const pierZ = sz + outZ * 5.2;
						if (-0.45 >= M.sampleTerrainHeight(pierX, pierZ, this.worldSeed)) {
							const ph = hash2dU32(seed, pierX | 0, pierZ | 0);
							buildings.push({ aid: 3300, shape: 'wooden_pier', x: pierX, y: 0.0, z: pierZ, yaw: outYaw, halfW: 1.8, halfD: 6.0, height: 0.96 });
							if ((ph & 1) === 0) {
								const cxBank = sx + Math.sin(outYaw) * 2.8 + Math.cos(outYaw) * 2.2;
								const czBank = sz + Math.cos(outYaw) * 2.8 - Math.sin(outYaw) * 2.2;
								if (M.sampleTerrainHeight(cxBank, czBank, this.worldSeed) >= 0.15) {
									props.push({ aid: 3660, shape: 'cargo_stack', x: cxBank, y: Math.max(0.05, this.sampleGradedHeight(cxBank, czBank)), z: czBank, yaw: outYaw, radius: 1.1, height: 0.95 });
								}
							}
							if (((ph >>> 2) & 1) === 0) {
								const bxBoat = pierX + Math.cos(outYaw) * 3.8;
								const bzBoat = pierZ - Math.sin(outYaw) * 3.8;
								if (-0.5 >= M.sampleTerrainHeight(bxBoat, bzBoat, this.worldSeed)) {
									props.push({ aid: 3680, shape: 'moored_boat', x: bxBoat, y: 0.0, z: bzBoat, yaw: outYaw, radius: 2.2, height: 0.65 });
								}
							}
							pierCount++;
							break;
						}
					}
				}
			}
		}

		const layout = { streets, buildings, walls, props, signposts };
		s.layout = layout;
		return layout;
	}


	resolveSettlementCollisions(x, y, z, r) {
		const rx = Math.floor(x / REGION_SIZE);
		const rz = Math.floor(z / REGION_SIZE);
		let floorY = -9999.0;

		for (let drx = -1; drx <= 1; drx++) {
			for (let drz = -1; drz <= 1; drz++) {
				const s = this.getSettlementAtRegion(rx + drx, rz + drz);
				if (!s) continue;
				if (Math.hypot(x - s.cx, z - s.cz) > s.radius * 1.6 + 24.0) continue;

				const layout = this.getSettlementLayout(s);

				for (let i = 0; i !== layout.props.length; i++) {
					const p = layout.props[i];
					const pyBase = p.y !== undefined ? p.y : s.baseY;
					const dx = x - p.x;
					const dz = z - p.z;
					const d = Math.hypot(dx, dz);

					if (p.shape === 'watchtower') {
						const coneBaseY = pyBase + 6.4;
						const coneTopY = pyBase + 8.9;
						const maxR = 2.45;
						if (d > maxR + r) continue;
						if (y >= coneBaseY - 0.35) {
							const coneY = coneBaseY + Math.max(0.0, 1.0 - d / maxR) * (coneTopY - coneBaseY);
							if (y >= coneY - 0.35) {
								if (coneY > floorY) floorY = coneY;
							} else if (d > 0.0001) {
								const curConeR = maxR * Math.max(0.05, 1.0 - (y - coneBaseY) / (coneTopY - coneBaseY));
								if (curConeR + r > d) {
									x = p.x + (dx / d) * (curConeR + r);
									z = p.z + (dz / d) * (curConeR + r);
								}
							}
						} else {
							const minD = 2.15 + r;
							if (minD > d && d > 0.0001) {
								x = p.x + (dx / d) * minD;
								z = p.z + (dz / d) * minD;
							}
						}
						continue;
					}

					if (p.shape === 'well') {
						const rimTopY = pyBase + 1.05;
						const roofBotY = pyBase + 2.10;
						const roofPeakY = pyBase + 2.85;
						const roofR = 1.55;
						if (d > roofR + r) continue;
						// Canopy roof (2.10m..2.85m)
						if (y >= roofBotY - 0.35) {
							const roofY = roofBotY + Math.max(0.0, 1.0 - d / roofR) * (roofPeakY - roofBotY);
							if (y >= roofY - 0.35) {
								if (roofY > floorY) floorY = roofY;
							} else if (d > 0.0001) {
								x = p.x + (dx / d) * (roofR + r);
								z = p.z + (dz / d) * (roofR + r);
							}
						} else {
							// Stone well rim (0..1.05m)
							const minD = 1.25 + r;
							if (y >= rimTopY - 0.32) {
								if (minD >= d && rimTopY > floorY) floorY = rimTopY;
							} else if (minD > d && d > 0.0001) {
								x = p.x + (dx / d) * minD;
								z = p.z + (dz / d) * minD;
							}
						}
						continue;
					}

					const pr = p.radius || 0.8;
					const minD = pr + r;
					if (d >= minD) continue;
					const topY = pyBase + (p.height || 1.2);
					if (y >= topY - 0.32) {
						if (topY > floorY) floorY = topY;
					} else if (d > 0.0001) {
						x = p.x + (dx / d) * minD;
						z = p.z + (dz / d) * minD;
					}
				}

				for (let i = 0; i !== layout.buildings.length; i++) {
					const b = layout.buildings[i];
					const hw = b.halfW;
					const hd = b.halfD;
					const maxSpan = Math.max(hw, hd + (b.wing ? b.wing.hd * 2.0 : 0.0));
					if (Math.abs(x - b.x) > maxSpan + 2.5 || Math.abs(z - b.z) > maxSpan + 2.5) continue;
					const cosY = Math.cos(b.yaw);
					const sinY = Math.sin(b.yaw);
					const relX = x - b.x;
					const relZ = z - b.z;
					let lx = relX * cosY - relZ * sinY;
					let lz = relX * sinY + relZ * cosY;
					const byBase = b.y !== undefined ? b.y : s.baseY;

					// 1. Main Building Hall
					const [botY, topY] = this._evalBuildingRoofY(b.shape, byBase, lx, lz, hw, hd);
					if (y + 1.45 >= botY) {
						if (y >= topY - 0.35) {
							if (hw + r * 0.65 >= Math.abs(lx) && hd + r * 0.65 >= Math.abs(lz) && topY > floorY) {
								floorY = topY;
							}
						} else {
							[lx, lz] = this._pushCircleFromAabb(lx, lz, r + 0.14, -hw, hw, -hd, hd);
						}
					}

					// 2. Perpendicular L-Shape or T-Shape Wing (if present)
					if (b.wing) {
						const w = b.wing;
						const wMinX = w.cx - w.hw;
						const wMaxX = w.cx + w.hw;
						const wMinZ = w.cz - w.hd;
						const wMaxZ = w.cz + w.hd;
						const wt = Math.max(0.0, 1.0 - Math.abs(lx - w.cx) / Math.max(0.1, w.hw + 0.3));
						const wRoofH = b.shape === 'manor' ? 2.40 : 1.75;
						const wTopY = byBase + (b.shape === 'manor' ? 6.34 : 3.24) + wRoofH * wt;

						if (y >= wTopY - 0.35) {
							if (lx >= wMinX - r * 0.65 && wMaxX + r * 0.65 >= lx && lz >= wMinZ - r * 0.65 && wMaxZ + r * 0.65 >= lz && wTopY > floorY) {
								floorY = wTopY;
							}
						} else {
							[lx, lz] = this._pushCircleFromAabb(lx, lz, r + 0.14, wMinX, wMaxX, wMinZ, wMaxZ);
						}
					}

					x = b.x + (lx * cosY + lz * sinY);
					z = b.z + (-lx * sinY + lz * cosY);
				}



				for (let i = 0; i !== layout.walls.length; i++) {
					const w = layout.walls[i];
					const hw = w.halfW;
					const hd = w.halfD;
					if (Math.abs(x - w.x) > hw + 2.0 || Math.abs(z - w.z) > hd + 2.0) continue;
					const cosY = Math.cos(w.yaw);
					const sinY = Math.sin(w.yaw);
					const relX = x - w.x;
					const relZ = z - w.z;
					let lx = relX * cosY - relZ * sinY;
					let lz = relX * sinY + relZ * cosY;

					const wyBase = w.y !== undefined ? w.y : s.baseY;
					const topY = wyBase + (w.shape === 'stone_wall' ? 2.95 : 1.05);

					if (y >= topY - 0.32) {
						if (hw + r * 0.5 >= Math.abs(lx) && hd + r * 0.5 >= Math.abs(lz) && topY > floorY) {
							floorY = topY;
						}
					} else {
						[lx, lz] = this._pushCircleFromAabb(lx, lz, r, -hw, hw, -hd, hd);
						x = w.x + (lx * cosY + lz * sinY);
						z = w.z + (-lx * sinY + lz * cosY);
					}
				}
			}
		}
		return [x, z, floorY];
	}



	_buildChunkSettlementProps(cx, cz, originX, originZ, lx, lz, key) {
		const cs = CONFIG.CHUNK_SIZE;
		const x1 = originX + cs;
		const z1 = originZ + cs;
		const hiddenSet = this.hiddenSeedObjects.get(key);

		const rxMin = Math.floor((originX - 280.0) / REGION_SIZE);
		const rxMax = Math.floor((x1 + 280.0) / REGION_SIZE);
		const rzMin = Math.floor((originZ - 280.0) / REGION_SIZE);
		const rzMax = Math.floor((z1 + 280.0) / REGION_SIZE);

		const seedGroup = new THREE.Group();
		seedGroup.position.set(lx, -this.floatingOrigin[1], lz);
		const seedMeshes = new Map();
		let seedIdx = 0;

		const shapeToAid = new Map();
		const idToMeta = this.preloader.schema.idToMeta || [];
		for (let i = 1; i !== idToMeta.length; i++) {
			const m = idToMeta[i];
			if (m && m.visual && m.visual.shape && !shapeToAid.has(m.visual.shape)) {
				shapeToAid.set(m.visual.shape, i);
			}
		}

		const addProp = (aid, shapeKey, wx, wy, wz, yaw, bObj = null) => {
			const curIdx = seedIdx++;
			if (wx < originX || wx >= x1 || wz < originZ || wz >= z1) return;

			const resolvedAid = shapeToAid.get(shapeKey) || aid;
			const geo = this.preloader.geometries.get(`geom_${shapeKey}`) || this.preloader.geometries.get('geom_limb_box');
			const mat = this.preloader.getArchetypeMaterial(resolvedAid);
			const holder = new THREE.Group();
			holder.position.set(wx - originX, wy, wz - originZ);
			holder.rotation.y = yaw;
			if (hiddenSet && hiddenSet.has(curIdx)) holder.visible = false;

			const m = new THREE.Mesh(geo, mat);
			if (bObj && (bObj.wScale || bObj.dScale)) {
				m.scale.set(bObj.wScale || 1.0, 1.0, bObj.dScale || 1.0);
			}
			m.castShadow = true;
			m.receiveShadow = true;
			holder.add(m);

			if (bObj && bObj.wing) {
				this._attachBuildingWingMesh(holder, bObj);
			}

			seedGroup.add(holder);
			seedMeshes.set(curIdx, holder);
		};

		for (let rx = rxMin; rx <= rxMax; rx++) {
			for (let rz = rzMin; rz <= rzMax; rz++) {
				const s = this.getSettlementAtRegion(rx, rz);
				if (!s) continue;
				const layout = this.getSettlementLayout(s);

				for (const p of layout.props) {
					addProp(p.aid, p.shape, p.x, p.y, p.z, p.yaw);
				}
				for (const b of layout.buildings) {
					addProp(b.aid, b.shape, b.x, b.y, b.z, b.yaw, b);
				}
				for (const w of layout.walls) {
					addProp(w.aid, w.shape, w.x, w.y, w.z, w.yaw);
				}
			}
		}

		if (seedGroup.children.length > 0) {
			this.worldRoot.add(seedGroup);
		}
		return { seedGroup, seedMeshes };
	}



	_buildChunkScatter(cx, cz, originX, originZ, lx, lz, key) {
		const chunkHash = M.hash2D(cx, cz, this.worldSeed);
		let rngState = chunkHash !== 0 ? chunkHash : 0x12345678;

		const floraMatrices = [];
		const mineralMatrices = [];
		const objects = [];
		const hiddenSet = this.hiddenSeedObjects.get(key);

		const dummy = new THREE.Object3D();

		for (let slot = 0; slot !== 24; slot++) {
			let rx, rz, rType, rYaw, rScale;
			[rngState, rx] = M.mulberry32Step(rngState);
			[rngState, rz] = M.mulberry32Step(rngState);
			[rngState, rType] = M.mulberry32Step(rngState);
			[rngState, rYaw] = M.mulberry32Step(rngState);
			[rngState, rScale] = M.mulberry32Step(rngState);

			const localX = rx * CONFIG.CHUNK_SIZE;
			const localZ = rz * CONFIG.CHUNK_SIZE;
			const wx = originX + localX;
			const wz = originZ + localZ;
			const sample = M.sampleBiomeValues(wx, wz, this.worldSeed);
			const wy = this.sampleGradedHeight(wx, wz);

			if (0.8 > wy || wy > 56.0) continue;
			if (this.sampleRoadFactor(wx, wz) > 0.08) continue;

			const regX = Math.floor(wx / REGION_SIZE);
			const regZ = Math.floor(wz / REGION_SIZE);
			const sett = this.getSettlementAtRegion(regX, regZ);
			if (sett && (sett.radius + 6.0) > Math.hypot(wx - sett.cx, wz - sett.cz)) continue;

			const hx1 = this.sampleGradedHeight(wx + 1.0, wz);
			const hz1 = this.sampleGradedHeight(wx, wz + 1.0);
			const slope = Math.max(Math.abs(hx1 - wy), Math.abs(hz1 - wy));
			if (slope > 1.35) continue;

			const yaw = rYaw * Math.PI * 2.0;
			const scale = 0.8 + rScale * 0.55;
			const biomeId = sample.biomeId;

			let kind = null;
			const floraThresh = biomeId === 4 ? 0.72 : 0.35;
			if ((biomeId === 3 || biomeId === 4 || biomeId === 5) && floraThresh > rType) {
				kind = 'flora';
			} else if ((biomeId === 2 || biomeId === 6) && 0.28 > rType) {
				kind = 'mineral';
			} else if (0.12 > rType) {
				kind = 'mineral';

			}

			if (!kind) continue;

			const objIdx = objects.length;
			const isHidden = hiddenSet ? hiddenSet.has(objIdx) : false;

			dummy.position.set(localX, wy, localZ);
			dummy.rotation.set(0, yaw, 0);
			dummy.scale.setScalar(isHidden ? 0.0 : scale);
			dummy.updateMatrix();

			if (kind === 'flora') {
				const instIdx = floraMatrices.length;
				floraMatrices.push(dummy.matrix.clone());
				objects.push({ objIdx, instType: 'flora', instIdx, wx, wy, wz, scale });
			} else {
				const instIdx = mineralMatrices.length;
				mineralMatrices.push(dummy.matrix.clone());
				objects.push({ objIdx, instType: 'mineral', instIdx, wx, wy, wz, scale });
			}
		}

		let floraInst = null;
		if (floraMatrices.length > 0) {
			const geo = this.preloader.geometries.get('geom_tree_conifer');
			const floraAid = this.preloader.schema.keyToId.get('flora_ash_pine') || 1000;
			const mat = this.preloader.getArchetypeMaterial(floraAid);
			floraInst = new THREE.InstancedMesh(geo, mat, floraMatrices.length);
			for (let i = 0; i !== floraMatrices.length; i++) {
				floraInst.setMatrixAt(i, floraMatrices[i]);
			}
			floraInst.instanceMatrix.needsUpdate = true;
			floraInst.position.set(lx, -this.floatingOrigin[1], lz);
			this.worldRoot.add(floraInst);
		}

		let mineralInst = null;
		if (mineralMatrices.length > 0) {
			const geo = this.preloader.geometries.get('geom_boulder_ore');
			const mineralAid = this.preloader.schema.keyToId.get('mineral_iron_vein') || 1050;
			const mat = this.preloader.getArchetypeMaterial(mineralAid);
			mineralInst = new THREE.InstancedMesh(geo, mat, mineralMatrices.length);
			for (let i = 0; i !== mineralMatrices.length; i++) {
				mineralInst.setMatrixAt(i, mineralMatrices[i]);
			}
			mineralInst.instanceMatrix.needsUpdate = true;
			mineralInst.position.set(lx, -this.floatingOrigin[1], lz);
			this.worldRoot.add(mineralInst);
		}


		return { floraInst, mineralInst, objects };
	}

	_setExteriorBuildingVisible(b, visible) {
		if (!b) return;
		const cx = Math.floor(b.x / CONFIG.CHUNK_SIZE);
		const cz = Math.floor(b.z / CONFIG.CHUNK_SIZE);
		const chunk = this.chunks.get(`${cx},${cz}`);
		if (!chunk || !chunk.seedMeshes) return;
		for (const holder of chunk.seedMeshes.values()) {
			const wx = holder.position.x + cx * CONFIG.CHUNK_SIZE;
			const wz = holder.position.z + cz * CONFIG.CHUNK_SIZE;
			if (0.5 >= Math.abs(wx - b.x) && 0.5 >= Math.abs(wz - b.z)) {
				holder.visible = visible;
			}
		}
	}

	// enterBuildingInterior(rx, rz, bIdx, b, useOffset = true) {
	// 	this.clearActiveInterior();
	// 	if (!useOffset) {
	// 		this._setExteriorBuildingVisible(b, false);
	// 	}
	// 	const iw = Math.max(2.4, b.halfW - 0.18);
	// 	const id = Math.max(2.4, b.halfD - 0.18);
	// 	const ih = Math.max(2.6, (b.height || 3.2) - 0.12);
	// 	const anchorX = useOffset ? ((rx * 64 + bIdx) * 256.0) : b.x;
	// 	const anchorY = useOffset ? 2000.0 : (b.y + 0.14);
	// 	const anchorZ = useOffset ? ((rz * 64) * 256.0) : b.z;
	// 	const roomYaw = useOffset ? 0.0 : b.yaw;
	// 	const shape = b.shape || 'cottage';
	// 	const isManor = shape === 'manor';

	// 	const partitionWalls = [];
	// 	const upperFloors = [];
	// 	const stairs = [];

	// 	this.activeInterior = {
	// 		rx, rz, bIdx, b, shape, isManor, useOffset,
	// 		anchorX, anchorY, anchorZ, roomYaw, iw, id, ih,
	// 		partitionWalls, upperFloors, stairs
	// 	};

	// 	const group = new THREE.Group();
	// 	group.name = 'ActiveInteriorRoom';
	// 	group.position.set(anchorX - this.floatingOrigin[0], anchorY - this.floatingOrigin[1], anchorZ - this.floatingOrigin[2]);
	// 	group.rotation.y = roomYaw;

	// 	const floorMat = new THREE.MeshStandardMaterial({ color: 0x6b4c32, roughness: 0.85 });
	// 	const wallMat = new THREE.MeshStandardMaterial({ color: 0xc9bca6, roughness: 0.90 });
	// 	const timberMat = new THREE.MeshStandardMaterial({ color: 0x573c26, roughness: 0.82 });
	// 	const trimMat = new THREE.MeshStandardMaterial({ color: 0x4a3321, roughness: 0.80 });

	// 	// Outer Shell Floor, Ceiling & 4 Perimeter Walls
	// 	const floor = new THREE.Mesh(new THREE.BoxGeometry(iw * 2.0, 0.16, id * 2.0), floorMat);
	// 	floor.position.y = -0.08;
	// 	floor.receiveShadow = true;
	// 	group.add(floor);

	// 	const ceil = new THREE.Mesh(new THREE.BoxGeometry(iw * 2.05, 0.16, id * 2.05), timberMat);
	// 	ceil.position.y = ih + 0.08;
	// 	group.add(ceil);

	// 	const addOuterWall = (w, h, d, lx, ly, lz) => {
	// 		const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
	// 		m.position.set(lx, ly, lz);
	// 		m.castShadow = true;
	// 		m.receiveShadow = true;
	// 		group.add(m);
	// 	};
	// 	addOuterWall(iw * 2.0, ih, 0.14, 0, ih * 0.5, id);
	// 	addOuterWall(iw * 2.0, ih, 0.14, 0, ih * 0.5, -id);
	// 	addOuterWall(0.14, ih, id * 2.0, -iw, ih * 0.5, 0);
	// 	addOuterWall(0.14, ih, id * 2.0, iw, ih * 0.5, 0);

	// 	// Exit Doorframe at -id
	// 	const doorPanel = new THREE.Mesh(new THREE.BoxGeometry(1.25, 2.15, 0.18), trimMat);
	// 	doorPanel.position.set(0, 1.075, -id + 0.03);
	// 	group.add(doorPanel);

	// 	// Helper to build a solid partition wall segment (with collision AABB in room-local coords)
	// 	const addPartitionWall = (x0, z0, x1, z1, yBase = 0.0, wallH = 2.95, thick = 0.16) => {
	// 		const cx = (x0 + x1) * 0.5;
	// 		const cz = (z0 + z1) * 0.5;
	// 		const lenX = Math.abs(x1 - x0);
	// 		const lenZ = Math.abs(z1 - z0);
	// 		const w = Math.max(thick, lenX);
	// 		const d = Math.max(thick, lenZ);
	// 		const m = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), timberMat);
	// 		m.position.set(cx, yBase + wallH * 0.5, cz);
	// 		m.castShadow = true;
	// 		m.receiveShadow = true;
	// 		group.add(m);
	// 		partitionWalls.push({ minX: cx - w * 0.5, maxX: cx + w * 0.5, minZ: cz - d * 0.5, maxZ: cz + d * 0.5, minY: yBase, maxY: yBase + wallH });
	// 	};

	// 	// Helper to build a partition wall along Z with an open doorway at doorZ
	// 	const addWallZWithDoor = (wx, zStart, zEnd, doorZ, doorW = 1.35, yBase = 0.0, wallH = 2.95) => {
	// 		const d0 = doorZ - doorW * 0.5;
	// 		const d1 = doorZ + doorW * 0.5;
	// 		if (d0 > zStart + 0.1) addPartitionWall(wx, zStart, wx, d0, yBase, wallH);
	// 		if (zEnd > d1 + 0.1) addPartitionWall(wx, d1, wx, zEnd, yBase, wallH);
	// 		// Door header lintel above 2.15m
	// 		if (wallH > 2.2) {
	// 			const lintelH = wallH - 2.15;
	// 			const lm = new THREE.Mesh(new THREE.BoxGeometry(0.18, lintelH, doorW), trimMat);
	// 			lm.position.set(wx, yBase + 2.15 + lintelH * 0.5, doorZ);
	// 			group.add(lm);
	// 		}
	// 	};

	// 	// Helper to build a partition wall along X with an open doorway at doorX
	// 	const addWallXWithDoor = (wz, xStart, xEnd, doorX, doorW = 1.35, yBase = 0.0, wallH = 2.95) => {
	// 		const d0 = doorX - doorW * 0.5;
	// 		const d1 = doorX + doorW * 0.5;
	// 		if (d0 > xStart + 0.1) addPartitionWall(xStart, wz, d0, wz, yBase, wallH);
	// 		if (xEnd > d1 + 0.1) addPartitionWall(d1, wz, xEnd, wz, yBase, wallH);
	// 		if (wallH > 2.2) {
	// 			const lintelH = wallH - 2.15;
	// 			const lm = new THREE.Mesh(new THREE.BoxGeometry(doorW, lintelH, 0.18), trimMat);
	// 			lm.position.set(doorX, yBase + 2.15 + lintelH * 0.5, wz);
	// 			group.add(lm);
	// 		}
	// 	};

 	// const propBounds = {
 	// 	bed: [0.62, 1.05, 0.55],
 	// 	table: [0.76, 0.50, 0.85],
 	// 	hearth_fireplace: [0.80, 0.42, 2.80],
 	// 	wooden_chair: [0.26, 0.26, 0.90],
 	// 	bookshelf: [0.56, 0.22, 1.85],
 	// 	woven_rug: null
 	// };

 	// const placeProp = (geomKey, aidKey, lx, lz, lyaw = 0, ly = 0.0, scale = 1.0) => {
 	// 	const geo = this.preloader.geometries.get(geomKey);
 	// 	if (!geo) return;
 	// 	const aid = this.preloader.schema.keyToId.get(aidKey) || 4500;
 	// 	const mat = this.preloader.getArchetypeMaterial(aid);
 	// 	const m = new THREE.Mesh(geo, mat);
 	// 	m.position.set(lx, ly, lz);
 	// 	m.rotation.y = lyaw;
 	// 	if (scale !== 1.0) m.scale.setScalar(scale);
 	// 	m.castShadow = true;
 	// 	m.receiveShadow = true;
 	// 	group.add(m);

 	// 	const shapeTag = geomKey.replace('geom_', '');
 	// 	const pb = propBounds[shapeTag];
 	// 	if (pb) {
 	// 		const cosP = Math.abs(Math.cos(lyaw));
 	// 		const sinP = Math.abs(Math.sin(lyaw));
 	// 		const hx = (pb[0] * cosP + pb[1] * sinP) * scale;
 	// 		const hz = (pb[0] * sinP + pb[1] * cosP) * scale;
 	// 		partitionWalls.push({
 	// 			minX: lx - hx, maxX: lx + hx,
 	// 			minZ: lz - hz, maxZ: lz + hz,
 	// 			minY: ly, maxY: ly + pb[2] * scale
 	// 		});
 	// 	}
 	// };


	// 	// Primary Hearth / Ambient Light
	// 	const mainLight = new THREE.PointLight(0xffb469, 2.6, Math.max(iw, id) * 3.2, 1.35);
	// 	mainLight.position.set(-1.0, 2.4, 0.0);
	// 	group.add(mainLight);

	// 	if (isManor) {
	// 		// === 2-STORY MANOR (20m x 15m, Ground y=0, 2nd Floor y=3.05) ===
	// 		const floor2Y = 3.05;

	// 		// 2nd Floor Deck (covers right wing x: -4.2..iw and back mezzanine z: 2.2..id, leaving open stairwell at x: -8.5..-4.2, z: -2.6..3.6)
	// 		const addUpperDeck = (x0, z0, x1, z1) => {
	// 			const w = x1 - x0;
	// 			const d = z1 - z0;
	// 			const cx = (x0 + x1) * 0.5;
	// 			const cz = (z0 + z1) * 0.5;
	// 			const deck = new THREE.Mesh(new THREE.BoxGeometry(w, 0.22, d), floorMat);
	// 			deck.position.set(cx, floor2Y - 0.11, cz);
	// 			deck.receiveShadow = true;
	// 			group.add(deck);
	// 			upperFloors.push({ minX: x0, maxX: x1, minZ: z0, maxZ: z1, topY: floor2Y });
	// 		};
	// 		// Main right-side 2nd floor wing + upstairs landing
	// 		addUpperDeck(-4.4, -id, iw, id);
	// 		// Back-left upstairs landing connecting top of stairs to right wing
	// 		addUpperDeck(-iw, 3.2, -4.4, id);

	// 		// Safety railing along open stairwell edge
	// 		const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.95, 5.8), trimMat);
	// 		rail.position.set(-4.45, floor2Y + 0.475, 0.3);
	// 		group.add(rail);
	// 		partitionWalls.push({ minX: -4.55, maxX: -4.35, minZ: -2.6, maxZ: 3.2, minY: floor2Y, maxY: floor2Y + 1.05 });

	// 		// Working 14-Step Staircase at x = -6.8 (climbs z = -2.4 -> +3.2, y = 0.0 -> 3.05)
	// 		const stairMinX = -7.75;
	// 		const stairMaxX = -5.85;
	// 		const stairZ0 = -2.4;
	// 		const stairZ1 = 3.2;
	// 		const stepCount = 14;
	// 		for (let st = 0; st < stepCount; st++) {
	// 			const frac0 = st / stepCount;
	// 			const frac1 = (st + 1) / stepCount;
	// 			const stepH = frac1 * floor2Y;
	// 			const stepD = (stairZ1 - stairZ0) / stepCount;
	// 			const stepZ = stairZ0 + (st + 0.5) * stepD;
	// 			const stepMesh = new THREE.Mesh(new THREE.BoxGeometry(stairMaxX - stairMinX, stepH, stepD + 0.03), trimMat);
	// 			stepMesh.position.set((stairMinX + stairMaxX) * 0.5, stepH * 0.5, stepZ);
	// 			stepMesh.castShadow = true;
	// 			stepMesh.receiveShadow = true;
	// 			group.add(stepMesh);
	// 		}
	// 		// Solid left & right staircase side walls (prevents climbing onto side corners)
	// 		// addPartitionWall(-7.78, -2.4, -7.78, 3.2, 0.0, floor2Y + 0.85, 0.14);
	// 		// addPartitionWall(-5.82, -2.4, -5.82, 3.2, 0.0, floor2Y + 0.85, 0.14);
	// 		stairs.push({ minX: stairMinX, maxX: stairMaxX, z0: stairZ0, z1: stairZ1, y0: 0.0, y1: floor2Y });


	// 		// Ground Floor Partitions: Kitchen / Study room in back-right
	// 		addWallZWithDoor(1.8, 0.0, id, 3.6, 1.45, 0.0, 2.95);
	// 		addWallXWithDoor(0.0, 1.8, iw, 5.6, 1.45, 0.0, 2.95);

	// 		// Ground Floor Furnishings
	// 		placeProp('geom_woven_rug', 'prop_woven_rug', -0.8, -1.2, 0.0, 0.0, 1.45);
	// 		placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', 0.0, id - 0.42, Math.PI, 0.0);
	// 		placeProp('geom_table', 'prop_oak_table', -0.8, 1.6, 0.0, 0.0);
	// 		placeProp('geom_wooden_chair', 'prop_wooden_chair', -1.8, 1.6, Math.PI * 0.5, 0.0);
	// 		placeProp('geom_wooden_chair', 'prop_wooden_chair', 0.2, 1.6, -Math.PI * 0.5, 0.0);
	// 		placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -3.5, -Math.PI * 0.5, 0.0);
	// 		placeProp('geom_table', 'prop_oak_table', 5.5, 3.8, 0.0, 0.0);

	// 		// 2nd Floor Partitions: Upstairs Hallway + 2 Private Bedrooms
	// 		const upH = ih - floor2Y;
	// 		addWallZWithDoor(1.2, -id, 0.0, -3.6, 1.4, floor2Y, upH);
	// 		addWallZWithDoor(1.2, 0.0, id, 3.6, 1.4, floor2Y, upH);
	// 		addPartitionWall(1.2, 0.0, iw, 0.0, floor2Y, upH);

	// 		// 2nd Floor Lighting & Bedroom Furnishings
	// 		const upLight = new THREE.PointLight(0xffb469, 2.2, 18.0, 1.4);
	// 		upLight.position.set(1.0, floor2Y + 2.1, 0.0);
	// 		group.add(upLight);

	// 		placeProp('geom_bed', 'prop_wooden_bed', iw - 1.1, -id + 1.4, Math.PI, floor2Y);
	// 		placeProp('geom_woven_rug', 'prop_woven_rug', 5.2, -3.6, 0.0, floor2Y);
	// 		placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -1.2, -Math.PI * 0.5, floor2Y);

	// 		placeProp('geom_bed', 'prop_wooden_bed', iw - 1.1, id - 1.4, 0.0, floor2Y);
	// 		placeProp('geom_bed', 'prop_wooden_bed', 3.4, id - 1.4, 0.0, floor2Y);
	// 		placeProp('geom_woven_rug', 'prop_woven_rug', 5.2, 3.6, 0.0, floor2Y);

	// 	} else if (shape === 'longhouse') {
	// 		// === LONGHOUSE (16m x 10m): Central Great Hall + Left & Right Sleeping Chambers ===
	// 		addWallZWithDoor(-3.6, -id, id, -1.2, 1.4, 0.0, ih);
	// 		addWallZWithDoor(3.6, -id, id, -1.2, 1.4, 0.0, ih);

	// 		placeProp('geom_woven_rug', 'prop_woven_rug', 0.0, 0.2, 0.0, 0.0, 1.3);
	// 		placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', 0.0, id - 0.42, Math.PI);
	// 		placeProp('geom_table', 'prop_oak_table', 0.0, 0.2, 0.0);
	// 		placeProp('geom_wooden_chair', 'prop_wooden_chair', -1.0, 0.2, Math.PI * 0.5);
	// 		placeProp('geom_wooden_chair', 'prop_wooden_chair', 1.0, 0.2, -Math.PI * 0.5);

	// 		placeProp('geom_bed', 'prop_wooden_bed', -iw + 0.9, id - 1.3, 0.0);
	// 		placeProp('geom_bed', 'prop_wooden_bed', -iw + 0.9, -id + 1.3, Math.PI);
	// 		placeProp('geom_bed', 'prop_wooden_bed', iw - 0.9, id - 1.3, 0.0);
	// 		placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -id + 1.4, -Math.PI * 0.5);

	// 	} else if (shape === 'smithy') {
	// 		// === SMITHY (14m x 10m): Forge Workshop + Partitioned Living Quarters ===
	// 		addWallZWithDoor(0.8, -id, id, -1.5, 1.4, 0.0, ih);

	// 		placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', -2.8, id - 0.45, Math.PI, 0.0, 1.25);
	// 		placeProp('geom_table', 'prop_oak_table', -2.6, -0.4, 0.0);
	// 		placeProp('geom_bed', 'prop_wooden_bed', iw - 0.9, id - 1.3, 0.0);
	// 		placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -id + 1.4, -Math.PI * 0.5);

	// 	} else if (shape === 'chapel') {
	// 		// === CHAPEL (16m x 24m): Nave, Pews, Sanctuary Altar & Vestry ===
	// 		addWallZWithDoor(3.2, 4.5, id, 6.8, 1.4, 0.0, ih);
	// 		addWallXWithDoor(4.5, 3.2, iw, 5.4, 1.4, 0.0, ih);

	// 		placeProp('geom_table', 'prop_oak_table', 0.0, id - 2.4, 0.0, 0.0, 1.3);
	// 		placeProp('geom_woven_rug', 'prop_woven_rug', 0.0, id - 3.6, 0.0, 0.0, 1.6);
	// 		for (let row = 0; row < 4; row++) {
	// 			const pz = -5.5 + row * 2.6;
	// 			placeProp('geom_wooden_chair', 'prop_wooden_chair', -2.6, pz, 0.0);
	// 			placeProp('geom_wooden_chair', 'prop_wooden_chair', -4.2, pz, 0.0);
	// 			placeProp('geom_wooden_chair', 'prop_wooden_chair', 2.6, pz, 0.0);
	// 			placeProp('geom_wooden_chair', 'prop_wooden_chair', 4.2, pz, 0.0);
	// 		}
	// 		placeProp('geom_bed', 'prop_wooden_bed', iw - 0.9, id - 1.3, 0.0);
	// 		placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, 6.2, -Math.PI * 0.5);

	// 	} else if (shape === 'harbor_warehouse') {
	// 		// === HARBOR WAREHOUSE (14m x 18m): Cargo Floor + Harbormaster Office ===
	// 		addWallZWithDoor(1.8, 2.0, id, 4.4, 1.4, 0.0, ih);
	// 		addWallXWithDoor(2.0, 1.8, iw, 4.2, 1.4, 0.0, ih);

	// 		placeProp('geom_table', 'prop_oak_table', 4.4, 5.6, 0.0);
	// 		placeProp('geom_wooden_chair', 'prop_wooden_chair', 4.4, 4.6, 0.0);
	// 		placeProp('geom_bed', 'prop_wooden_bed', iw - 0.9, id - 1.3, 0.0);

	// 	} else {
	// 		// === COTTAGE (11m x 9m): Living/Hearth Room + Partitioned Bedroom ===
	// 		const partX = Math.min(1.4, iw * 0.25);
	// 		addWallZWithDoor(partX, -id, id, -1.3, 1.35, 0.0, ih);

	// 		placeProp('geom_woven_rug', 'prop_woven_rug', -1.8, -0.4, 0.0);
	// 		placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', -1.8, id - 0.42, Math.PI);
	// 		placeProp('geom_table', 'prop_oak_table', -1.8, -0.2, 0.0);
	// 		placeProp('geom_wooden_chair', 'prop_wooden_chair', -2.7, -0.2, Math.PI * 0.5);
	// 		placeProp('geom_wooden_chair', 'prop_wooden_chair', -0.9, -0.2, -Math.PI * 0.5);

	// 		placeProp('geom_bed', 'prop_wooden_bed', iw - 0.85, id - 1.25, 0.0);
	// 		placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -id + 1.2, -Math.PI * 0.5);
	// 	}

	// 	this._interiorGroup = group;
	// 	this.scene.add(group);
	// }


	enterBuildingInterior(rx, rz, bIdx, b, useOffset = true) {
		this.clearActiveInterior();
		if (!useOffset) {
			this._setExteriorBuildingVisible(b, false);
		}
		const iw = Math.max(2.4, b.halfW - 0.18);
		const id = Math.max(2.4, b.halfD - 0.18);
		const ih = Math.max(2.6, (b.height || 3.2) - 0.12);
		const anchorX = useOffset ? ((rx * 64 + bIdx) * 256.0) : b.x;
		const anchorY = useOffset ? 2000.0 : (b.y + 0.14);
		const anchorZ = useOffset ? ((rz * 64) * 256.0) : b.z;
		const roomYaw = useOffset ? 0.0 : b.yaw;
		const shape = b.shape || 'cottage';
		const isManor = shape === 'manor';
		const roomSeed = hash2dU32(this.worldSeed, (rx * 131 + bIdx) | 0, (rz * 977 + (b.bh || 0)) | 0);
		const flipX = ((roomSeed & 1) === 1 && !isManor) ? -1.0 : 1.0;

		let wingBox = null;
		if (b.wing) {
			const w = b.wing;
			const wMinX = w.cx - (w.hw - 0.18);
			const wMaxX = w.cx + (w.hw - 0.18);
			const wMinZ = id - 0.08;
			const wMaxZ = w.cz + (w.hd - 0.18);
			wingBox = { minX: wMinX, maxX: wMaxX, minZ: wMinZ, maxZ: wMaxZ, cx: w.cx, cz: (wMinZ + wMaxZ) * 0.5, hw: (wMaxX - wMinX) * 0.5, hd: (wMaxZ - wMinZ) * 0.5 };
		}

		const partitionWalls = [];
		const upperFloors = [];
		const stairs = [];

		this.activeInterior = {
			rx, rz, bIdx, b, shape, isManor, useOffset, wingBox, roomSeed,
			anchorX, anchorY, anchorZ, roomYaw, iw, id, ih,
			partitionWalls, upperFloors, stairs
		};

		const group = new THREE.Group();
		group.name = 'ActiveInteriorRoom';
		group.position.set(anchorX - this.floatingOrigin[0], anchorY - this.floatingOrigin[1], anchorZ - this.floatingOrigin[2]);
		group.rotation.y = roomYaw;

		const floorMat = new THREE.MeshStandardMaterial({ color: 0x6b4c32, roughness: 0.85 });
		const wallMat = new THREE.MeshStandardMaterial({ color: 0xc9bca6, roughness: 0.90 });
		const timberMat = new THREE.MeshStandardMaterial({ color: 0x573c26, roughness: 0.82 });
		const trimMat = new THREE.MeshStandardMaterial({ color: 0x4a3321, roughness: 0.80 });

		const addOuterWall = (w, h, d, lx, ly, lz) => {
			const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
			m.position.set(lx, ly, lz);
			m.castShadow = true;
			m.receiveShadow = true;
			group.add(m);
		};

		// Main Hall Floor, Ceiling & Perimeter Walls (with opening at +id if L/T wing connects)
		const floor = new THREE.Mesh(new THREE.BoxGeometry(iw * 2.0, 0.16, id * 2.0), floorMat);
		floor.position.y = -0.08;
		floor.receiveShadow = true;
		group.add(floor);

		const ceil = new THREE.Mesh(new THREE.BoxGeometry(iw * 2.05, 0.16, id * 2.05), timberMat);
		ceil.position.y = ih + 0.08;
		group.add(ceil);

		addOuterWall(iw * 2.0, ih, 0.14, 0, ih * 0.5, -id);
		addOuterWall(0.14, ih, id * 2.0, -iw, ih * 0.5, 0);
		addOuterWall(0.14, ih, id * 2.0, iw, ih * 0.5, 0);

		if (wingBox) {
			// Split back wall (+id) around the open wing throat [wingBox.minX .. wingBox.maxX]
			const leftSpan = wingBox.minX - (-iw);
			if (leftSpan > 0.12) {
				addOuterWall(leftSpan, ih, 0.14, -iw + leftSpan * 0.5, ih * 0.5, id);
			}
			const rightSpan = iw - wingBox.maxX;
			if (rightSpan > 0.12) {
				addOuterWall(rightSpan, ih, 0.14, wingBox.maxX + rightSpan * 0.5, ih * 0.5, id);
			}

			// Wing Floor, Ceiling & 3 Outer Walls (left, right, far back)
			const wLenZ = wingBox.maxZ - id;
			const wMidZ = id + wLenZ * 0.5;
			const wWidthX = wingBox.maxX - wingBox.minX;
			const wFloor = new THREE.Mesh(new THREE.BoxGeometry(wWidthX, 0.16, wLenZ), floorMat);
			wFloor.position.set(wingBox.cx, -0.08, wMidZ);
			wFloor.receiveShadow = true;
			group.add(wFloor);

			const wCeil = new THREE.Mesh(new THREE.BoxGeometry(wWidthX + 0.1, 0.16, wLenZ + 0.1), timberMat);
			wCeil.position.set(wingBox.cx, ih + 0.08, wMidZ);
			group.add(wCeil);

			addOuterWall(wWidthX, ih, 0.14, wingBox.cx, ih * 0.5, wingBox.maxZ);
			addOuterWall(0.14, ih, wLenZ, wingBox.minX, ih * 0.5, wMidZ);
			addOuterWall(0.14, ih, wLenZ, wingBox.maxX, ih * 0.5, wMidZ);

			const wingLight = new THREE.PointLight(0xffb469, 1.9, 14.0, 1.4);
			wingLight.position.set(wingBox.cx, 2.35, wMidZ);
			group.add(wingLight);
		} else {
			addOuterWall(iw * 2.0, ih, 0.14, 0, ih * 0.5, id);
		}

		// Exit Doorframe at -id
		const doorPanel = new THREE.Mesh(new THREE.BoxGeometry(1.25, 2.15, 0.18), trimMat);
		doorPanel.position.set(0, 1.075, -id + 0.03);
		group.add(doorPanel);

		const addPartitionWall = (x0, z0, x1, z1, yBase = 0.0, wallH = 2.95, thick = 0.16) => {
			const cx = (x0 + x1) * 0.5;
			const cz = (z0 + z1) * 0.5;
			const w = Math.max(thick, Math.abs(x1 - x0));
			const d = Math.max(thick, Math.abs(z1 - z0));
			const m = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), timberMat);
			m.position.set(cx, yBase + wallH * 0.5, cz);
			m.castShadow = true;
			m.receiveShadow = true;
			group.add(m);
			partitionWalls.push({ minX: cx - w * 0.5, maxX: cx + w * 0.5, minZ: cz - d * 0.5, maxZ: cz + d * 0.5, minY: yBase, maxY: yBase + wallH });
		};

		const addWallZWithDoor = (wx, zStart, zEnd, doorZ, doorW = 1.35, yBase = 0.0, wallH = 2.95) => {
			const d0 = doorZ - doorW * 0.5;
			const d1 = doorZ + doorW * 0.5;
			if (d0 > zStart + 0.1) addPartitionWall(wx, zStart, wx, d0, yBase, wallH);
			if (zEnd > d1 + 0.1) addPartitionWall(wx, d1, wx, zEnd, yBase, wallH);
			if (wallH > 2.2) {
				const lintelH = wallH - 2.15;
				const lm = new THREE.Mesh(new THREE.BoxGeometry(0.18, lintelH, doorW), trimMat);
				lm.position.set(wx, yBase + 2.15 + lintelH * 0.5, doorZ);
				group.add(lm);
			}
		};

		const addWallXWithDoor = (wz, xStart, xEnd, doorX, doorW = 1.35, yBase = 0.0, wallH = 2.95) => {
			const d0 = doorX - doorW * 0.5;
			const d1 = doorX + doorW * 0.5;
			if (d0 > xStart + 0.1) addPartitionWall(xStart, wz, d0, wz, yBase, wallH);
			if (xEnd > d1 + 0.1) addPartitionWall(d1, wz, xEnd, wz, yBase, wallH);
			if (wallH > 2.2) {
				const lintelH = wallH - 2.15;
				const lm = new THREE.Mesh(new THREE.BoxGeometry(doorW, lintelH, 0.18), trimMat);
				lm.position.set(doorX, yBase + 2.15 + lintelH * 0.5, wz);
				group.add(lm);
			}
		};

		const propBounds = {
			bed: [0.62, 1.05, 0.55],
			table: [0.76, 0.50, 0.85],
			hearth_fireplace: [0.80, 0.42, 2.80],
			wooden_chair: [0.26, 0.26, 0.90],
			bookshelf: [0.56, 0.22, 1.85],
			woven_rug: null
		};
		const rugPalette = [0x8a3324, 0x2b547e, 0x3a6b35, 0x7a5c2e];
		const rugTint = rugPalette[(roomSeed >>> 3) % rugPalette.length];

		const placeProp = (geomKey, aidKey, lx, lz, lyaw = 0, ly = 0.0, scale = 1.0) => {
			const geo = this.preloader.geometries.get(geomKey);
			if (!geo) return;
			const aid = this.preloader.schema.keyToId.get(aidKey) || 4500;
			let mat = this.preloader.getArchetypeMaterial(aid);
			if (geomKey === 'geom_woven_rug') {
				mat = new THREE.MeshStandardMaterial({ color: rugTint, roughness: 0.92 });
			}
			const m = new THREE.Mesh(geo, mat);
			m.position.set(lx, ly, lz);
			m.rotation.y = lyaw;
			if (scale !== 1.0) m.scale.setScalar(scale);
			m.castShadow = true;
			m.receiveShadow = true;
			group.add(m);

			const shapeTag = geomKey.replace('geom_', '');
			const pb = propBounds[shapeTag];
			if (pb) {
				const cosP = Math.abs(Math.cos(lyaw));
				const sinP = Math.abs(Math.sin(lyaw));
				const hx = (pb[0] * cosP + pb[1] * sinP) * scale;
				const hz = (pb[0] * sinP + pb[1] * cosP) * scale;
				partitionWalls.push({
					minX: lx - hx, maxX: lx + hx,
					minZ: lz - hz, maxZ: lz + hz,
					minY: ly, maxY: ly + pb[2] * scale
				});
			}
		};

		const mainLight = new THREE.PointLight(0xffb469, 2.6, Math.max(iw, id) * 3.2, 1.35);
		mainLight.position.set(-1.0 * flipX, 2.4, 0.0);
		group.add(mainLight);

		if (isManor) {
			const floor2Y = 3.05;
			const addUpperDeck = (x0, z0, x1, z1) => {
				const w = x1 - x0;
				const d = z1 - z0;
				const deck = new THREE.Mesh(new THREE.BoxGeometry(w, 0.22, d), floorMat);
				deck.position.set((x0 + x1) * 0.5, floor2Y - 0.11, (z0 + z1) * 0.5);
				deck.receiveShadow = true;
				group.add(deck);
				upperFloors.push({ minX: x0, maxX: x1, minZ: z0, maxZ: z1, topY: floor2Y });
			};
			addUpperDeck(-4.4, -id, iw, id);
			addUpperDeck(-iw, 3.2, -4.4, id);
			if (wingBox) {
				addUpperDeck(wingBox.minX, id, wingBox.maxX, wingBox.maxZ);
			}

			const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.95, 5.8), trimMat);
			rail.position.set(-4.45, floor2Y + 0.475, 0.3);
			group.add(rail);
			partitionWalls.push({ minX: -4.55, maxX: -4.35, minZ: -2.6, maxZ: 3.2, minY: floor2Y, maxY: floor2Y + 1.05 });

			const stairMinX = -7.75;
			const stairMaxX = -5.85;
			const stairZ0 = -2.4;
			const stairZ1 = 3.2;
			const stepCount = 14;
			for (let st = 0; st < stepCount; st++) {
				const stepH = ((st + 1) / stepCount) * floor2Y;
				const stepD = (stairZ1 - stairZ0) / stepCount;
				const stepZ = stairZ0 + (st + 0.5) * stepD;
				const stepMesh = new THREE.Mesh(new THREE.BoxGeometry(stairMaxX - stairMinX, stepH, stepD + 0.03), trimMat);
				stepMesh.position.set((stairMinX + stairMaxX) * 0.5, stepH * 0.5, stepZ);
				stepMesh.castShadow = true;
				stepMesh.receiveShadow = true;
				group.add(stepMesh);
			}
			stairs.push({ minX: stairMinX, maxX: stairMaxX, z0: stairZ0, z1: stairZ1, y0: 0.0, y1: floor2Y });

			addWallZWithDoor(1.8, 0.0, id, 3.6, 1.45, 0.0, 2.95);
			addWallXWithDoor(0.0, 1.8, iw, 5.6, 1.45, 0.0, 2.95);

			placeProp('geom_woven_rug', 'prop_woven_rug', -0.8, -1.2, 0.0, 0.0, 1.45);
			if (!wingBox || Math.abs(wingBox.cx) > 2.2) {
				placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', 0.0, id - 0.42, Math.PI, 0.0);
			}
			placeProp('geom_table', 'prop_oak_table', -0.8, 1.6, 0.0, 0.0);
			placeProp('geom_wooden_chair', 'prop_wooden_chair', -1.8, 1.6, Math.PI * 0.5, 0.0);
			placeProp('geom_wooden_chair', 'prop_wooden_chair', 0.2, 1.6, -Math.PI * 0.5, 0.0);
			placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -3.5, -Math.PI * 0.5, 0.0);
			placeProp('geom_table', 'prop_oak_table', 5.5, 3.8, 0.0, 0.0);

			const upH = ih - floor2Y;
			addWallZWithDoor(1.2, -id, 0.0, -3.6, 1.4, floor2Y, upH);
			addWallZWithDoor(1.2, 0.0, id, 3.6, 1.4, floor2Y, upH);
			addPartitionWall(1.2, 0.0, iw, 0.0, floor2Y, upH);

			const upLight = new THREE.PointLight(0xffb469, 2.2, 18.0, 1.4);
			upLight.position.set(1.0, floor2Y + 2.1, 0.0);
			group.add(upLight);

			placeProp('geom_bed', 'prop_wooden_bed', iw - 1.1, -id + 1.4, Math.PI, floor2Y);
			placeProp('geom_woven_rug', 'prop_woven_rug', 5.2, -3.6, 0.0, floor2Y);
			placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -1.2, -Math.PI * 0.5, floor2Y);
			placeProp('geom_bed', 'prop_wooden_bed', iw - 1.1, id - 1.4, 0.0, floor2Y);
			placeProp('geom_bed', 'prop_wooden_bed', 3.4, id - 1.4, 0.0, floor2Y);
			placeProp('geom_woven_rug', 'prop_woven_rug', 5.2, 3.6, 0.0, floor2Y);

		} else if (shape === 'longhouse') {
			const doorOff = ((roomSeed >>> 5) % 3) - 1;
			addWallZWithDoor(-3.4, -id, id, -1.0 + doorOff * 0.6, 1.4, 0.0, ih);
			addWallZWithDoor(3.4, -id, id, -1.0 - doorOff * 0.6, 1.4, 0.0, ih);

			placeProp('geom_woven_rug', 'prop_woven_rug', 0.0, 0.2, 0.0, 0.0, 1.3);
			if (!wingBox || Math.abs(wingBox.cx) > 2.0) {
				placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', 0.0, id - 0.42, Math.PI);
			}
			placeProp('geom_table', 'prop_oak_table', 0.0, 0.2, 0.0);
			placeProp('geom_wooden_chair', 'prop_wooden_chair', -1.0, 0.2, Math.PI * 0.5);
			placeProp('geom_wooden_chair', 'prop_wooden_chair', 1.0, 0.2, -Math.PI * 0.5);

			placeProp('geom_bed', 'prop_wooden_bed', -iw + 0.9, id - 1.3, 0.0);
			placeProp('geom_bed', 'prop_wooden_bed', -iw + 0.9, -id + 1.3, Math.PI);
			placeProp('geom_bed', 'prop_wooden_bed', iw - 0.9, id - 1.3, 0.0);
			placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -id + 1.4, -Math.PI * 0.5);

		} else if (shape === 'smithy') {
			addWallZWithDoor(0.8, -id, id, -1.5, 1.4, 0.0, ih);
			placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', -2.8, id - 0.45, Math.PI, 0.0, 1.25);
			placeProp('geom_table', 'prop_oak_table', -2.6, -0.4, 0.0);
			placeProp('geom_bed', 'prop_wooden_bed', iw - 0.9, id - 1.3, 0.0);
			placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, -id + 1.4, -Math.PI * 0.5);

		} else if (shape === 'chapel') {
			addWallZWithDoor(3.2, 4.5, id, 6.8, 1.4, 0.0, ih);
			addWallXWithDoor(4.5, 3.2, iw, 5.4, 1.4, 0.0, ih);
			placeProp('geom_table', 'prop_oak_table', 0.0, id - 2.4, 0.0, 0.0, 1.3);
			placeProp('geom_woven_rug', 'prop_woven_rug', 0.0, id - 3.6, 0.0, 0.0, 1.6);
			for (let row = 0; row < 4; row++) {
				const pz = -5.5 + row * 2.6;
				placeProp('geom_wooden_chair', 'prop_wooden_chair', -2.6, pz, 0.0);
				placeProp('geom_wooden_chair', 'prop_wooden_chair', -4.2, pz, 0.0);
				placeProp('geom_wooden_chair', 'prop_wooden_chair', 2.6, pz, 0.0);
				placeProp('geom_wooden_chair', 'prop_wooden_chair', 4.2, pz, 0.0);
			}
			placeProp('geom_bed', 'prop_wooden_bed', iw - 0.9, id - 1.3, 0.0);
			placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.32, 6.2, -Math.PI * 0.5);

		} else if (shape === 'harbor_warehouse') {
			addWallZWithDoor(1.8, 2.0, id, 4.4, 1.4, 0.0, ih);
			addWallXWithDoor(2.0, 1.8, iw, 4.2, 1.4, 0.0, ih);
			placeProp('geom_table', 'prop_oak_table', 4.4, 5.6, 0.0);
			placeProp('geom_wooden_chair', 'prop_wooden_chair', 4.4, 4.6, 0.0);
			placeProp('geom_bed', 'prop_wooden_bed', iw - 0.9, id - 1.3, 0.0);

		} else {
			// === COTTAGE (mirrored by flipX & seeded doorway offset) ===
			const partX = Math.min(1.4, iw * 0.25) * flipX;
			const doorOff = ((roomSeed >>> 5) % 3) - 1;
			addWallZWithDoor(partX, -id, id, -1.2 + doorOff * 0.5, 1.35, 0.0, ih);

			placeProp('geom_woven_rug', 'prop_woven_rug', -1.8 * flipX, -0.4, 0.0);
			if (!wingBox || Math.abs(wingBox.cx - (-1.8 * flipX)) > 2.2) {
				placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', -1.8 * flipX, id - 0.42, Math.PI);
			}
			placeProp('geom_table', 'prop_oak_table', -1.8 * flipX, -0.2, 0.0);
			placeProp('geom_wooden_chair', 'prop_wooden_chair', -2.7 * flipX, -0.2, Math.PI * 0.5 * flipX);
			placeProp('geom_wooden_chair', 'prop_wooden_chair', -0.9 * flipX, -0.2, -Math.PI * 0.5 * flipX);

			placeProp('geom_bed', 'prop_wooden_bed', (iw - 0.85) * flipX, id - 1.25, 0.0);
			placeProp('geom_bookshelf', 'prop_bookshelf', (iw - 0.32) * flipX, -id + 1.2, -Math.PI * 0.5 * flipX);
		}

		// Furnish the L-Shape or T-Shape rear wing with its own cozy bedroom/study!
		if (wingBox) {
			const wMidZ = (id + wingBox.maxZ) * 0.5;
			addWallXWithDoor(id + 0.1, wingBox.minX, wingBox.maxX, wingBox.cx, 1.45, 0.0, ih);
			placeProp('geom_woven_rug', 'prop_woven_rug', wingBox.cx, wMidZ, 0.0, 0.0, 1.15);
			placeProp('geom_bed', 'prop_wooden_bed', wingBox.maxX - 0.9, wingBox.maxZ - 1.25, 0.0);
			placeProp('geom_bookshelf', 'prop_bookshelf', wingBox.minX + 0.32, wMidZ, Math.PI * 0.5);
			if (isManor) {
				placeProp('geom_bed', 'prop_wooden_bed', wingBox.maxX - 0.9, wingBox.maxZ - 1.25, 0.0, 3.05);
				placeProp('geom_woven_rug', 'prop_woven_rug', wingBox.cx, wMidZ, 0.0, 3.05, 1.15);
			}
		}

		this._interiorGroup = group;
		this.scene.add(group);
	}


	clearActiveInterior() {
		if (this.activeInterior && !this.activeInterior.useOffset) {
			this._setExteriorBuildingVisible(this.activeInterior.b, true);
		}
		if (this._interiorGroup) {
			this.scene.remove(this._interiorGroup);
			this._interiorGroup = null;
		}
		this.activeInterior = null;
	}


	_unloadChunk(key) {
		const chunk = this.chunks.get(key);
		if (!chunk) return;
		this.worldRoot.remove(chunk.mesh);
		chunk.mesh.geometry.dispose();
		if (chunk.seedGroup) {
			this.worldRoot.remove(chunk.seedGroup);
		}
		if (chunk.floraInst) {
			this.worldRoot.remove(chunk.floraInst);
			chunk.floraInst.dispose();
		}
		if (chunk.mineralInst) {
			this.worldRoot.remove(chunk.mineralInst);
			chunk.mineralInst.dispose();
		}
		this.chunks.delete(key);
	}
}




