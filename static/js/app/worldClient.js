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

		this.useOffsetInteriors = true;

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

	// getSettlementLayout(s) {
	// 	if (s.layout) return s.layout;

	// 	const { cx: scx, cz: scz, baseY, radius: rad, seed, isTown } = s;
	// 	const tier = s.tier !== undefined ? s.tier : (isTown ? 1 : 0);
	// 	const shapeType = (seed >>> 6) % 4;
	// 	const poly = this._buildPerimeterPolygon(s);

	// 	const streets = [];
	// 	const buildings = [];
	// 	const walls = [];
	// 	const props = [];

	// 	props.push({ aid: 20, shape: 'well', x: scx, y: baseY, z: scz, yaw: 0.0, radius: 1.25 });

	// 	let isPort = false;
	// 	for (let chk = 0; chk !== 12; chk++) {
	// 		const ca = (chk / 12.0) * Math.PI * 2.0;
	// 		if (0.45 > M.sampleTerrainHeight(scx + Math.cos(ca) * rad, scz + Math.sin(ca) * rad, this.worldSeed)) {
	// 			isPort = true;
	// 			break;
	// 		}
	// 	}
	// 	s.isPort = isPort;

	// 	if (shapeType === 0 || shapeType === 1) {
	// 		const hx = rad * (shapeType === 1 ? 1.38 : 1.12);
	// 		const hz = rad * (shapeType === 1 ? 0.64 : 0.88);
	// 		streets.push([scx - hx - 4.0, scz, scx + hx + 4.0, scz, 2.8]);
	// 		streets.push([scx, scz - hz - 4.0, scx, scz + hz + 4.0, 2.8]);

	// 		const stepZ = 24.0;
	// 		const zLanes = [0.0];
	// 		for (let k = 1; hz - 12.0 >= k * stepZ; k++) {
	// 			zLanes.push(-k * stepZ, k * stepZ);
	// 		}

	// 		for (const zl of zLanes) {
	// 			if (Math.abs(zl) > 1.0) {
	// 				streets.push([scx - hx + 6.0, scz + zl, scx + hx - 6.0, scz + zl, 2.1]);
	// 			}
	// 			for (const side of [-1.0, 1.0]) {
	// 				const rowZ = scz + zl + side * 9.5;
	// 				if (Math.abs(rowZ - scz) > hz - 8.5) continue;
	// 				const byaw = side > 0.0 ? 0.0 : Math.PI;
	// 				let cursorX = scx - hx + 11.0;
	// 				let lotIdx = 0;
	// 				while (scx + hx - 11.0 >= cursorX) {
	// 					if (11.0 > Math.abs(cursorX - scx)) {
	// 						cursorX += 12.0;
	// 						continue;
	// 					}
	// 					const bh = hash2dU32(seed, (rowZ | 0) + lotIdx * 17, cursorX | 0);
	// 					const spec = this._pickBuildingSpec(bh, tier, true);
	// 					if (cursorX + spec.hw > scx + hx - 8.0 || Math.abs(rowZ - scz) + spec.hd > hz - 4.5) {
	// 						cursorX += 8.0;
	// 						lotIdx++;
	// 						continue;
	// 					}

	// 					const lotRawY = M.sampleTerrainHeight(cursorX, rowZ, this.worldSeed);
	// 					if (lotRawY >= 0.90 && 0.15 >= this.sampleRoadFactor(cursorX, rowZ)) {
	// 						const gy = this.sampleGradedHeight(cursorX, rowZ);
	// 						buildings.push({ aid: spec.aid, shape: spec.shape, x: cursorX, y: gy, z: rowZ, yaw: byaw, halfW: spec.hw, halfD: spec.hd });
	// 					} else if (lotRawY >= -1.4 && 0.90 > lotRawY) {
	// 						buildings.push({ aid: 30, shape: 'harbor_warehouse', x: cursorX, y: 0.0, z: rowZ, yaw: byaw, halfW: 4.3, halfD: 5.3 });
	// 					}
	// 					cursorX += spec.hw * 2.0 + 4.5 + (bh & 3) * 1.2;
	// 					lotIdx++;
	// 				}
	// 			}
	// 		}
	// 	} else {
	// 		const spokes = shapeType === 2 ? 8 : poly.length;
	// 		for (let sp = 0; sp !== spokes; sp++) {
	// 			const ang = (sp / spokes) * Math.PI * 2.0;
	// 			streets.push([scx, scz, scx + Math.cos(ang) * (rad + 2.0), scz + Math.sin(ang) * (rad + 2.0), 2.5]);
	// 		}

	// 		let ringR = 22.0;
	// 		let rIdx = 0;
	// 		while (rad - 13.0 >= ringR) {
	// 			const ringSegs = shapeType === 2 ? 16 : spokes;
	// 			for (let sp = 0; sp !== ringSegs; sp++) {
	// 				const a0 = (sp / ringSegs) * Math.PI * 2.0;
	// 				const a1 = ((sp + 1) / ringSegs) * Math.PI * 2.0;
	// 				streets.push([
	// 					scx + Math.cos(a0) * ringR, scz + Math.sin(a0) * ringR,
	// 					scx + Math.cos(a1) * ringR, scz + Math.sin(a1) * ringR,
	// 					2.0
	// 				]);
	// 			}
	// 			const slotCount = Math.max(6, Math.floor((2.0 * Math.PI * ringR) / 15.5));
	// 			for (let i = 0; i !== slotCount; i++) {
	// 				const ang = (i / slotCount) * Math.PI * 2.0 + 0.25 + rIdx * 0.31;
	// 				const hx = scx + Math.cos(ang) * ringR;
	// 				const hz = scz + Math.sin(ang) * ringR;
	// 				const lotRawY = M.sampleTerrainHeight(hx, hz, this.worldSeed);
	// 				const hyaw = Math.atan2(-(scx - hx), -(scz - hz));
	// 				if (lotRawY >= 0.90 && 0.20 >= this.sampleRoadFactor(hx, hz)) {
	// 					const gy = this.sampleGradedHeight(hx, hz);
	// 					const bh = hash2dU32(seed, rIdx * 53 + i, i * 19);
	// 					const spec = this._pickBuildingSpec(bh, tier, ringR >= 38.0);
	// 					buildings.push({ aid: spec.aid, shape: spec.shape, x: hx, y: gy, z: hz, yaw: hyaw, halfW: spec.hw, halfD: spec.hd });
	// 				} else if (lotRawY >= -1.4 && 0.90 > lotRawY) {
	// 					buildings.push({ aid: 30, shape: 'harbor_warehouse', x: hx, y: 0.0, z: hz, yaw: hyaw, halfW: 4.3, halfD: 5.3 });
	// 				}
	// 			}
	// 			ringR += 24.0;
	// 			rIdx++;
	// 		}
	// 	}

	// 	for (let m = 0; m !== 2; m++) {
	// 		const mang = m * Math.PI + 0.85;
	// 		const mx = scx + Math.cos(mang) * 8.5;
	// 		const mz = scz + Math.sin(mang) * 8.5;
	// 		if (M.sampleTerrainHeight(mx, mz, this.worldSeed) >= 0.65) {
	// 			props.push({ aid: 22, shape: 'market_stall', x: mx, y: this.sampleGradedHeight(mx, mz), z: mz, yaw: Math.atan2(-(scx - mx), -(scz - mz)), radius: 1.4 });
	// 		}
	// 	}

	// 	for (let lIdx = 0; lIdx !== 4; lIdx++) {
	// 		const lang = (lIdx / 4.0) * Math.PI * 2.0 + 0.2;
	// 		const lx = scx + Math.cos(lang) * 7.2;
	// 		const lz = scz + Math.sin(lang) * 7.2;
	// 		if (M.sampleTerrainHeight(lx, lz, this.worldSeed) >= 0.65) {
	// 			props.push({ aid: 21, shape: 'lantern_post', x: lx, y: this.sampleGradedHeight(lx, lz), z: lz, yaw: lang, radius: 0.35 });
	// 		}
	// 	}

	// 	const segWidth = isTown ? 4.3 : 3.0;
	// 	const wallAid = isTown ? 18 : 19;
	// 	const wallShape = isTown ? 'stone_wall' : 'wood_fence';
	// 	const halfLen = isTown ? 2.2 : 1.55;
	// 	const halfThick = isTown ? 0.32 : 0.16;
	// 	const towerStep = shapeType === 2 ? 4 : 1;

	// 	for (let eIdx = 0; eIdx !== poly.length; eIdx++) {
	// 		const p0 = poly[eIdx];
	// 		const p1 = poly[(eIdx + 1) % poly.length];
	// 		const edx = p1[0] - p0[0];
	// 		const edz = p1[1] - p0[1];
	// 		const elen = Math.hypot(edx, edz);
	// 		const steps = Math.max(1, Math.ceil(elen / segWidth));
	// 		const wyaw = Math.atan2(-edz, edx);

	// 		for (let st = 0; st !== steps; st++) {
	// 			const u = (st + 0.5) / steps;
	// 			const wx = p0[0] + edx * u;
	// 			const wz = p0[1] + edz * u;
	// 			const wRawY = M.sampleTerrainHeight(wx, wz, this.worldSeed);

	// 			if (0.55 > wRawY) {
	// 				if (isPort && (st % 5) === 2 && wRawY >= -1.8 && 0.45 >= wRawY) {
	// 					const outYaw = Math.atan2(-(wx - scx), -(wz - scz));
	// 					const sinO = Math.sin(outYaw);
	// 					const cosO = Math.cos(outYaw);
	// 					const px = wx - sinO * 4.5;
	// 					const pz = wz - cosO * 4.5;
	// 					buildings.push({ aid: 29, shape: 'wooden_pier', x: px, y: 0.0, z: pz, yaw: outYaw, halfW: 1.8, halfD: 6.0 });
	// 					props.push({ aid: 31, shape: 'cargo_stack', x: wx + cosO * 2.4, y: Math.max(0.05, this.sampleGradedHeight(wx + cosO * 2.4, wz - sinO * 2.4)), z: wz - sinO * 2.4, yaw: outYaw, radius: 1.1 });
	// 					const bx = px - sinO * 5.5 + cosO * 3.4;
	// 					const bz = pz - cosO * 5.5 - sinO * 3.4;
	// 					if (0.0 > M.sampleTerrainHeight(bx, bz, this.worldSeed)) {
	// 						props.push({ aid: 32, shape: 'moored_boat', x: bx, y: 0.0, z: bz, yaw: outYaw + Math.PI * 0.5, radius: 2.2 });
	// 					}
	// 				}
	// 				continue;
	// 			}

	// 			if (this.sampleRoadFactor(wx, wz) > 0.22) continue;

	// 			let onStreet = false;
	// 			for (let sIdx = 0; sIdx !== streets.length; sIdx++) {
	// 				const stSeg = streets[sIdx];
	// 				const abx = stSeg[2] - stSeg[0];
	// 				const abz = stSeg[3] - stSeg[1];
	// 				const lsq = abx * abx + abz * abz;
	// 				if (lsq > 0.1) {
	// 					const t = Math.max(0.0, Math.min(1.0, ((wx - stSeg[0]) * abx + (wz - stSeg[1]) * abz) / lsq));

	// 					if (stSeg[4] + 1.4 >= Math.hypot(wx - (stSeg[0] + abx * t), wz - (stSeg[1] + abz * t))) {
	// 						onStreet = true;
	// 						break;
	// 					}
	// 				}
	// 			}
	// 			if (onStreet) continue;
	// 			walls.push({ aid: wallAid, shape: wallShape, x: wx, y: this.sampleGradedHeight(wx, wz), z: wz, yaw: wyaw, halfW: halfLen, halfD: halfThick });
	// 		}

	// 		if (isTown && (eIdx % towerStep) === 0 && M.sampleTerrainHeight(p0[0], p0[1], this.worldSeed) >= 0.55) {
	// 			props.push({ aid: 17, shape: 'watchtower', x: p0[0], y: this.sampleGradedHeight(p0[0], p0[1]), z: p0[1], yaw: wyaw, radius: 2.15 });
	// 		}
	// 	}

	// 	s.layout = { streets, buildings, walls, props };
	// 	return s.layout;
	// }

	_evalBuildingRoofY(shape, byBase, lx, lz, hw, hd) {
		if (shape === 'wooden_pier') return [0.68, 0.96];
		if (shape === 'harbor_warehouse') {
			const t = Math.max(0.0, 1.0 - Math.abs(lx) / Math.max(0.1, hw));
			return [0.62, 4.07 + 2.05 * t];
		}
		if (shape === 'cottage') {
			const t = Math.max(0.0, 1.0 - Math.abs(lx) / Math.max(0.1, hw));
			return [byBase - 2.4, byBase + 2.82 + 1.65 * t];
		}
		if (shape === 'longhouse') {
			const t = Math.max(0.0, 1.0 - Math.abs(lz) / Math.max(0.1, hd));
			return [byBase - 2.4, byBase + 3.14 + 1.95 * t];
		}
		if (shape === 'manor') {
			const t = Math.max(0.0, 1.0 - Math.abs(lz) / Math.max(0.1, hd));
			return [byBase - 2.4, byBase + 5.52 + 2.50 * t];
		}
		if (shape === 'smithy') {
			if (lx > 1.9) return [byBase - 2.4, byBase + 4.90];
			const t = Math.max(0.0, 1.0 - Math.abs(lz) / Math.max(0.1, hd));
			return [byBase - 2.4, byBase + 3.02 + 1.75 * t];
		}
		if (shape === 'chapel') {
			if (-3.4 >= lz && 1.8 >= Math.abs(lx)) return [byBase - 2.4, byBase + 7.80];
			const t = Math.max(0.0, 1.0 - Math.abs(lx) / Math.max(0.1, hw));
			return [byBase - 2.4, byBase + 4.80 + 2.85 * t];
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





	// getSettlementLayout(s) {
	// 	if (s.layout) return s.layout;

	// 	const { cx: scx, cz: scz, baseY, radius: rad, seed, isTown } = s;
	// 	const tier = s.tier !== undefined ? s.tier : (isTown ? 1 : 0);
	// 	const stamps = this._getSettlementStamps(s);

	// 	const streets = [];
	// 	const buildings = [];
	// 	const walls = [];
	// 	const props = [];
	// 	const signposts = [];


	// 	props.push({ aid: 20, shape: 'well', x: scx, y: baseY, z: scz, yaw: 0.0, radius: 1.25, height: 1.0 });

	// 	let isPort = false;
	// 	for (let chk = 0; chk !== 16; chk++) {
	// 		const ca = (chk / 16.0) * Math.PI * 2.0;
	// 		if (0.65 > M.sampleTerrainHeight(scx + Math.cos(ca) * (rad * 1.15), scz + Math.sin(ca) * (rad * 1.15), this.worldSeed)) {
	// 			isPort = true;
	// 			break;
	// 		}
	// 	}
	// 	s.isPort = isPort;

	// 	let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
	// 	for (const st of stamps) {
	// 		if (minX > st.cx - st.hx) minX = st.cx - st.hx;
	// 		if (st.cx + st.hx > maxX) maxX = st.cx + st.hx;
	// 		if (minZ > st.cz - st.hz) minZ = st.cz - st.hz;
	// 		if (st.cz + st.hz > maxZ) maxZ = st.cz + st.hz;
	// 	}

	// 	for (let i = 0; i !== stamps.length - 1; i++) {
	// 		streets.push([stamps[i].cx, stamps[i].cz, stamps[i + 1].cx, stamps[i + 1].cz, 2.6]);
	// 	}

	// 	let zCursor = scz - Math.floor((scz - minZ) / 24.0) * 24.0;
	// 	while (maxZ - 8.0 >= zCursor) {
	// 		let segStart = null;
	// 		for (let xScan = minX; maxX >= xScan; xScan += 4.0) {
	// 			const inside = 0.94 >= this._settlementNormDist(xScan, zCursor, s) && M.sampleTerrainHeight(xScan, zCursor, this.worldSeed) >= 0.45;
	// 			if (inside && segStart === null) {
	// 				segStart = xScan;
	// 			} else if ((!inside || xScan + 4.0 > maxX) && segStart !== null) {
	// 				if (xScan - segStart >= 16.0) {
	// 					streets.push([segStart, zCursor, xScan, zCursor, 2.2]);
	// 				}
	// 				segStart = null;
	// 			}
	// 		}

	// 		for (const side of [-1.0, 1.0]) {
	// 			const rowZ = zCursor + side * 9.5;
	// 			const byaw = side > 0.0 ? 0.0 : Math.PI;
	// 			let cursorX = minX + 8.0;
	// 			let lotIdx = 0;
	// 			while (maxX - 8.0 >= cursorX) {
	// 				if (10.5 > Math.abs(cursorX - scx) && 10.5 > Math.abs(rowZ - scz)) {
	// 					cursorX += 12.0;
	// 					continue;
	// 				}
	// 				const bh = hash2dU32(seed, (rowZ | 0) + lotIdx * 17, cursorX | 0);
	// 				const spec = this._pickBuildingSpec(bh, tier, true);
	// 				if (0.88 >= this._settlementNormDist(cursorX, rowZ, s)) {
	// 					const lotRawY = M.sampleTerrainHeight(cursorX, rowZ, this.worldSeed);
	// 					if (lotRawY >= 0.90 && 0.15 >= this.sampleRoadFactor(cursorX, rowZ)) {
	// 						const gy = this.sampleGradedHeight(cursorX, rowZ);
	// 						buildings.push({ aid: spec.aid, shape: spec.shape, x: cursorX, y: gy, z: rowZ, yaw: byaw, halfW: spec.hw, halfD: spec.hd, height: spec.height });
	// 					} else if (lotRawY >= -0.55 && 0.85 > lotRawY && (bh % 4) === 0) {
	// 						buildings.push({ aid: 30, shape: 'harbor_warehouse', x: cursorX, y: 0.0, z: rowZ, yaw: byaw, halfW: 4.3, halfD: 5.3, height: 4.05 });
	// 					}
	// 				}
	// 				cursorX += spec.hw * 2.0 + 4.5 + (bh & 3) * 1.2;
	// 				lotIdx++;
	// 			}
	// 		}
	// 		zCursor += 24.0;
	// 	}

	// 	streets.push([scx, minZ - 2.0, scx, maxZ + 2.0, 2.6]);

	// 	for (let m = 0; m !== 2; m++) {
	// 		const mang = m * Math.PI + 0.85;
	// 		const mx = scx + Math.cos(mang) * 8.5;
	// 		const mz = scz + Math.sin(mang) * 8.5;
	// 		if (M.sampleTerrainHeight(mx, mz, this.worldSeed) >= 0.65) {
	// 			props.push({ aid: 22, shape: 'market_stall', x: mx, y: this.sampleGradedHeight(mx, mz), z: mz, yaw: Math.atan2(-(scx - mx), -(scz - mz)), radius: 1.4, height: 2.4 });
	// 		}
	// 	}

	// 	for (let lIdx = 0; lIdx !== 4; lIdx++) {
	// 		const lang = (lIdx / 4.0) * Math.PI * 2.0 + 0.2;
	// 		const lx = scx + Math.cos(lang) * 7.2;
	// 		const lz = scz + Math.sin(lang) * 7.2;
	// 		if (M.sampleTerrainHeight(lx, lz, this.worldSeed) >= 0.65) {
	// 			props.push({ aid: 21, shape: 'lantern_post', x: lx, y: this.sampleGradedHeight(lx, lz), z: lz, yaw: lang, radius: 0.35, height: 3.1 });
	// 		}
	// 	}

	// 	const segWidth = isTown ? 4.3 : 3.0;
	// 	const wallAid = isTown ? 18 : 19;
	// 	const wallShape = isTown ? 'stone_wall' : 'wood_fence';
	// 	const halfLen = isTown ? 2.2 : 1.55;
	// 	const halfThick = isTown ? 0.32 : 0.16;

	// 	for (let sI = 0; sI !== stamps.length; sI++) {
	// 		const st = stamps[sI];
	// 		const poly = [];
	// 		if (st.isCircle) {
	// 			const sides = 24;
	// 			for (let k = 0; k !== sides; k++) {
	// 				const a = (k / sides) * Math.PI * 2.0;
	// 				poly.push([st.cx + Math.cos(a) * st.hx, st.cz + Math.sin(a) * st.hz]);
	// 			}
	// 		} else {
	// 			poly.push(
	// 				[st.cx - st.hx, st.cz - st.hz],
	// 				[st.cx + st.hx, st.cz - st.hz],
	// 				[st.cx + st.hx, st.cz + st.hz],
	// 				[st.cx - st.hx, st.cz + st.hz]
	// 			);
	// 		}

	// 		for (let eIdx = 0; eIdx !== poly.length; eIdx++) {
	// 			const p0 = poly[eIdx];
	// 			const p1 = poly[(eIdx + 1) % poly.length];
	// 			const edx = p1[0] - p0[0];
	// 			const edz = p1[1] - p0[1];
	// 			const elen = Math.hypot(edx, edz);
	// 			const steps = Math.max(1, Math.ceil(elen / segWidth));
	// 			const wyaw = Math.atan2(-edz, edx);

	// 			for (let stepK = 0; stepK !== steps; stepK++) {
	// 				const u = (stepK + 0.5) / steps;
	// 				const wx = p0[0] + edx * u;
	// 				const wz = p0[1] + edz * u;

	// 				let insideOther = false;
	// 				for (let oI = 0; oI !== stamps.length; oI++) {
	// 					if (oI !== sI && 0.96 > this._pointNormInStamp(wx, wz, stamps[oI], 0.0)) {
	// 						insideOther = true;
	// 						break;
	// 					}
	// 				}
	// 				if (insideOther) continue;
	// 				if (0.85 > M.sampleTerrainHeight(wx, wz, this.worldSeed)) continue;
	// 				if (this.sampleRoadFactor(wx, wz) > 0.22) continue;

	// 				if (!isTown) {
	// 					let onStreet = false;
	// 					for (let stI = 0; stI !== streets.length; stI++) {
	// 						const stSeg = streets[stI];
	// 						const abx = stSeg[2] - stSeg[0];
	// 						const abz = stSeg[3] - stSeg[1];
	// 						const lsq = abx * abx + abz * abz;
	// 						if (lsq > 0.1) {
	// 							const t = Math.max(0.0, Math.min(1.0, ((wx - stSeg[0]) * abx + (wz - stSeg[1]) * abz) / lsq));
	// 							if (stSeg[4] + 1.4 >= Math.hypot(wx - (stSeg[0] + abx * t), wz - (stSeg[1] + abz * t))) {
	// 								onStreet = true;
	// 								break;
	// 							}
	// 						}
	// 					}
	// 					if (onStreet) {
	// 						const whGate = hash2dU32(seed, wx | 0, wz | 0);
	// 						if ((whGate % 3) === 0) continue;
	// 					}
	// 				}
	// 				walls.push({ aid: wallAid, shape: wallShape, x: wx, y: this.sampleGradedHeight(wx, wz), z: wz, yaw: wyaw, halfW: halfLen, halfD: halfThick });
	// 			}

	// 			if (isTown && (!st.isCircle || (eIdx % 4) === 0) && M.sampleTerrainHeight(p0[0], p0[1], this.worldSeed) >= 0.85) {
	// 				let insideOther = false;
	// 				for (let oI = 0; oI !== stamps.length; oI++) {
	// 					if (oI !== sI && 0.96 > this._pointNormInStamp(p0[0], p0[1], stamps[oI], 0.0)) {
	// 						insideOther = true;
	// 						break;
	// 					}
	// 				}
	// 				if (!insideOther) {
	// 					props.push({ aid: 17, shape: 'watchtower', x: p0[0], y: this.sampleGradedHeight(p0[0], p0[1]), z: p0[1], yaw: wyaw, radius: 2.15, height: 6.4 });
	// 				}
	// 			}
	// 		}
	// 	}

	// 	// True Shoreline-Contour Harbor Docks (sporadic piers perpendicular to the actual 0.0m beach contour)
	// 	if (isPort) {
	// 		const rayCount = 36;
	// 		const placedPiers = [];
	// 		for (let rI = 0; rI !== rayCount; rI++) {
	// 			const ph = hash2dU32(seed, rI + 701, rI * 43);
	// 			if ((ph % 100) >= 42) continue;
	// 			const ang = (rI / rayCount) * Math.PI * 2.0 + (((ph >>> 8) & 0xFF) / 255.0) * 0.08;
	// 			const cosA = Math.cos(ang);
	// 			const sinA = Math.sin(ang);
	// 			let prevR = 12.0;
	// 			let prevY = M.sampleTerrainHeight(scx + cosA * prevR, scz + sinA * prevR, this.worldSeed);
	// 			for (let curR = 16.0; rad * 1.25 >= curR; curR += 4.0) {
	// 				const sx = scx + cosA * curR;
	// 				const sz = scz + sinA * curR;
	// 				const curY = M.sampleTerrainHeight(sx, sz, this.worldSeed);
	// 				if (prevY >= 0.35 && 0.15 >= curY) {
	// 					const gx = M.sampleTerrainHeight(sx + 3.0, sz, this.worldSeed) - M.sampleTerrainHeight(sx - 3.0, sz, this.worldSeed);
	// 					const gz = M.sampleTerrainHeight(sx, sz + 3.0, this.worldSeed) - M.sampleTerrainHeight(sx, sz - 3.0, this.worldSeed);
	// 					const glen = Math.hypot(gx, gz);
	// 					const nx = glen > 0.001 ? -gx / glen : cosA;
	// 					const nz = glen > 0.001 ? -gz / glen : sinA;

	// 					let tooClose = false;
	// 					for (let pI = 0; pI !== placedPiers.length; pI++) {
	// 						if (14.0 > Math.hypot(sx - placedPiers[pI][0], sz - placedPiers[pI][1])) {
	// 							tooClose = true;
	// 							break;
	// 						}
	// 					}
	// 					if (!tooClose) {
	// 						placedPiers.push([sx, sz]);
	// 						const outYaw = Math.atan2(-nx, -nz);
	// 						const sinO = Math.sin(outYaw);
	// 						const cosO = Math.cos(outYaw);
	// 						const pierX = sx - sinO * 4.2;
	// 						const pierZ = sz - cosO * 4.2;
	// 						buildings.push({ aid: 29, shape: 'wooden_pier', x: pierX, y: 0.0, z: pierZ, yaw: outYaw, halfW: 1.8, halfD: 6.0, height: 0.96 });
	// 						if ((ph & 1) === 0) {
	// 							const cxBank = sx + sinO * 2.8 + cosO * 2.2;
	// 							const czBank = sz + cosO * 2.8 - sinO * 2.2;
	// 							if (M.sampleTerrainHeight(cxBank, czBank, this.worldSeed) >= 0.15) {
	// 								props.push({ aid: 31, shape: 'cargo_stack', x: cxBank, y: Math.max(0.05, this.sampleGradedHeight(cxBank, czBank)), z: czBank, yaw: outYaw, radius: 1.1, height: 0.95 });
	// 							}
	// 						}
	// 						if (((ph >>> 2) & 1) === 0) {
	// 							const bx = pierX + cosO * 3.2 - sinO * 1.5;
	// 							const bz = pierZ - sinO * 3.2 - cosO * 1.5;
	// 							if (-0.2 > M.sampleTerrainHeight(bx, bz, this.worldSeed)) {
	// 								props.push({ aid: 32, shape: 'moored_boat', x: bx, y: 0.0, z: bz, yaw: outYaw, radius: 2.2, height: 0.65 });
	// 							}
	// 						}
	// 					}
	// 					break;
	// 				}
	// 				prevR = curR;
	// 				prevY = curY;
	// 			}
	// 		}
	// 	}

	// 	s.layout = { streets, buildings, walls, props };
	// 	return s.layout;
	// }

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
		if (tier >= 2 && allowLarge && roll === 0 && (civicCounts.chapel || 0) < 1) {
			civicCounts.chapel = (civicCounts.chapel || 0) + 1;
			return { aid: 3200, shape: 'chapel', hw: 8.0, hd: 12.0, height: 5.40 };
		}
		if (tier >= 1 && allowLarge && (roll === 1 || roll === 2)) {
			return { aid: 3100, shape: 'manor', hw: 10.0, hd: 7.5, height: 6.20 };
		}
		if ((roll === 3 || roll === 4) && (civicCounts.smithy || 0) < maxSmithies) {
			civicCounts.smithy = (civicCounts.smithy || 0) + 1;
			return { aid: 3150, shape: 'smithy', hw: 7.0, hd: 5.0, height: 3.30 };
		}
		if (roll >= 5 && 8 >= roll) {
			return { aid: 3050, shape: 'longhouse', hw: 8.0, hd: 5.0, height: 3.40 };
		}
		return { aid: 3000, shape: 'cottage', hw: 5.5, hd: 4.5, height: 3.10 };
	}

	getSettlementLayout(s) {
		if (s.layout) return s.layout;

		const { cx: scx, cz: scz, baseY, radius: rad, seed, isTown } = s;
		const tier = s.tier !== undefined ? s.tier : (isTown ? 1 : 0);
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
				if ((nhw + eb.halfW + 1.75) > Math.abs(nx - eb.x) && (nhd + eb.halfD + 1.75) > Math.abs(nz - eb.z)) {
					return true;
				}
			}
			return false;
		};



		const civicCounts = {};
		const maxSmithies = Math.max(1, Math.floor(rad / 55.0));
		const avenueStep = 38.0;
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
				const baseRowZ = zCursor + side * 14.8;
				const baseYaw = side > 0.0 ? 0.0 : Math.PI;
				let cursorX = minX + 12.0;
				let houseNum = (rowIdx + 1) * 100 + (side > 0.0 ? 2 : 1);
				while (maxX - 12.0 >= cursorX) {
					if (14.0 > Math.abs(cursorX - scx) && 14.0 > Math.abs(baseRowZ - scz)) {
						cursorX += 15.0;
						continue;
					}
					const bh = hash2dU32(seed, (baseRowZ | 0) + lotGlobal * 17, cursorX | 0);
					const zJitter = (((bh >>> 9) & 15) / 15.0) * 4.2 - 1.6;
					const yawJitter = ((((bh >>> 13) & 15) / 15.0) - 0.5) * 0.26;
					const lotZ = baseRowZ + side * zJitter;
					const byaw = baseYaw + yawJitter;
					const spec = this._pickBuildingSpec(bh, tier, true, civicCounts, maxSmithies);
					if (0.88 >= this._settlementNormDist(cursorX, lotZ, s) && !overlapsExisting(cursorX, lotZ, spec.hw + 0.5, spec.hd + 0.5)) {
						const lotRawY = M.sampleTerrainHeight(cursorX, lotZ, this.worldSeed);
						if (lotRawY >= 0.90 && 0.15 >= this.sampleRoadFactor(cursorX, lotZ)) {
							const gy = this.sampleGradedHeight(cursorX, lotZ);
							const address = `${houseNum} ${streetName}`;
							buildings.push({ aid: spec.aid, shape: spec.shape, x: cursorX, y: gy, z: lotZ, yaw: byaw, halfW: spec.hw, halfD: spec.hd, height: spec.height, address, street: streetName });
							houseNum += 2;
						} else if (lotRawY >= -0.55 && 0.85 > lotRawY && (bh % 4) === 0 && !overlapsExisting(cursorX, lotZ, 7.4, 9.4)) {
							const address = `${houseNum} Harbor Row`;
							buildings.push({ aid: 3350, shape: 'harbor_warehouse', x: cursorX, y: 0.0, z: lotZ, yaw: byaw, halfW: 7.0, halfD: 9.0, height: 4.30, address, street: 'Harbor Row' });
							houseNum += 2;
						}
					}
					cursorX += spec.hw * 2.0 + 1.4 + ((bh >>> 4) & 7) * 0.85;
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
					if (this.sampleRoadFactor(wx, wz) > 0.22) continue;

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
					if (!p.radius) continue;
					const pyBase = p.y !== undefined ? p.y : s.baseY;
					const topY = pyBase + (p.height || 2.8);
					const dx = x - p.x;
					const dz = z - p.z;
					const minD = r + p.radius;
					if (Math.abs(dx) >= minD || Math.abs(dz) >= minD) continue;
					const d = Math.hypot(dx, dz);
					if (minD > d) {
						if (y >= topY - 0.38) {
							if (topY > floorY) floorY = topY;
						} else if (d > 0.0001) {
							x = p.x + (dx / d) * minD;
							z = p.z + (dz / d) * minD;
						}
					}
				}

				for (let i = 0; i !== layout.buildings.length; i++) {
					const b = layout.buildings[i];
					const hw = b.halfW;
					const hd = b.halfD;
					if (Math.abs(x - b.x) > hw + 2.5 || Math.abs(z - b.z) > hd + 2.5) continue;
					const cosY = Math.cos(b.yaw);
					const sinY = Math.sin(b.yaw);
					const relX = x - b.x;
					const relZ = z - b.z;
					let lx = relX * cosY - relZ * sinY;
					let lz = relX * sinY + relZ * cosY;

					const byBase = b.y !== undefined ? b.y : s.baseY;
					const [botY, topY] = this._evalBuildingRoofY(b.shape, byBase, lx, lz, hw, hd);

					if (botY > y + 1.45) continue;

					if (y >= topY - 0.55) {
						if (hw + r * 0.65 >= Math.abs(lx) && hd + r * 0.65 >= Math.abs(lz) && topY > floorY) {
							floorY = topY;
						}
					} else {
						[lx, lz] = this._pushCircleFromAabb(lx, lz, r + 0.14, -hw, hw, -hd, hd);
						x = b.x + (lx * cosY + lz * sinY);
						z = b.z + (-lx * sinY + lz * cosY);
					}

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

		const addProp = (aid, shapeKey, wx, wy, wz, yaw) => {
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
			m.castShadow = true;
			m.receiveShadow = true;
			holder.add(m);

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
					addProp(b.aid, b.shape, b.x, b.y, b.z, b.yaw);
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

					

	// _buildChunkSettlementProps(cx, cz, originX, originZ, lx, lz, key) {
	// 	const cs = CONFIG.CHUNK_SIZE;
	// 	const x1 = originX + cs;
	// 	const z1 = originZ + cs;
	// 	const hiddenSet = this.hiddenSeedObjects.get(key);

	// 	const rxMin = Math.floor((originX - 140.0) / REGION_SIZE);
	// 	const rxMax = Math.floor((x1 + 140.0) / REGION_SIZE);
	// 	const rzMin = Math.floor((originZ - 140.0) / REGION_SIZE);
	// 	const rzMax = Math.floor((z1 + 140.0) / REGION_SIZE);

	// 	const seedGroup = new THREE.Group();
	// 	seedGroup.position.set(lx, -this.floatingOrigin[1], lz);
	// 	const seedMeshes = new Map();
	// 	let seedIdx = 0;

	// 	const addProp = (aid, shapeKey, wx, wy, wz, yaw, withDoor = false) => {
	// 		const curIdx = seedIdx++;
	// 		if (wx < originX || wx >= x1 || wz < originZ || wz >= z1) return;

	// 		const geo = this.preloader.geometries.get(`geom_${shapeKey}`) || this.preloader.geometries.get('geom_limb_box');
	// 		const mat = this.preloader.getArchetypeMaterial(aid);
	// 		const holder = new THREE.Group();
	// 		holder.position.set(wx - originX, wy, wz - originZ);
	// 		holder.rotation.y = yaw;
	// 		if (hiddenSet && hiddenSet.has(curIdx)) holder.visible = false;

	// 		const m = new THREE.Mesh(geo, mat);
	// 		m.castShadow = true;
	// 		m.receiveShadow = true;
	// 		holder.add(m);

	// 		if (withDoor) {
	// 			const doorGeo = this.preloader.geometries.get('geom_door_panel');
	// 			const doorMat = new THREE.MeshStandardMaterial({ color: 0x4a3525, roughness: 0.85 });
	// 			const doorMesh = new THREE.Mesh(doorGeo, doorMat);
	// 			doorMesh.position.set(-0.52, 0.15, -2.52);
	// 			doorMesh.scale.set(1.04, 2.05, 0.10);
	// 			holder.add(doorMesh);
	// 		}

	// 		seedGroup.add(holder);
	// 		seedMeshes.set(curIdx, holder);
	// 	};

	// 	for (let rx = rxMin; rx <= rxMax; rx++) {
	// 		for (let rz = rzMin; rz <= rzMax; rz++) {
	// 			const s = this.getSettlementAtRegion(rx, rz);
	// 			if (!s) continue;
	// 			const { cx: scx, cz: scz, baseY, radius: rad, isTown } = s;
	// 			const tier = s.tier !== undefined ? s.tier : (isTown ? 1 : 0);

	// 			addProp(20, 'well', scx, baseY, scz, 0.0);

	// 			const ringSpecs = tier === 0
	// 				? [[18.0, 5]]
	// 				: (tier === 1 ? [[20.0, 6], [45.0, 10]] : [[22.0, 6], [50.0, 12], [82.0, 16]]);

	// 			for (let rIdx = 0; rIdx !== ringSpecs.length; rIdx++) {
	// 				const ringR = ringSpecs[rIdx][0];
	// 				const houseCount = ringSpecs[rIdx][1];
	// 				for (let i = 0; i !== houseCount; i++) {
	// 					const ang = (i / houseCount) * Math.PI * 2.0 + 0.35 + rIdx * 0.42;
	// 					const hx = scx + Math.cos(ang) * ringR;
	// 					const hz = scz + Math.sin(ang) * ringR;
	// 					if (this.sampleRoadFactor(hx, hz) > 0.25) continue;
	// 					const hyaw = Math.atan2(-(scx - hx), -(scz - hz));
	// 					addProp(16, 'cottage', hx, baseY, hz, hyaw, true);

	// 					const sinH = Math.sin(hyaw);
	// 					const cosH = Math.cos(hyaw);
	// 					addProp(23, 'bed', hx + cosH * 1.7 + sinH * 1.1, baseY + 0.15, hz - sinH * 1.7 + cosH * 1.1, hyaw);
	// 					addProp(24, 'table', hx - cosH * 1.5 + sinH * 0.9, baseY + 0.15, hz + sinH * 1.5 + cosH * 0.9, hyaw);

	// 					// Advance seedIdx for the matching citizen slot so indices stay aligned with server
	// 					seedIdx++;
	// 				}
	// 			}

	// 			for (let m = 0; m !== 2; m++) {
	// 				const mang = m * Math.PI + 0.85;
	// 				const mx = scx + Math.cos(mang) * 8.2;
	// 				const mz = scz + Math.sin(mang) * 8.2;
	// 				const myaw = Math.atan2(-(scx - mx), -(scz - mz));
	// 				addProp(22, 'market_stall', mx, baseY, mz, myaw);
	// 			}

	// 			for (let lIdx = 0; lIdx !== 4; lIdx++) {
	// 				const lang = (lIdx / 4.0) * Math.PI * 2.0 + 0.2;
	// 				const px = scx + Math.cos(lang) * 7.2;
	// 				const pz = scz + Math.sin(lang) * 7.2;
	// 				addProp(21, 'lantern_post', px, baseY, pz, lang);
	// 			}

	// 			const perimR = rad - 2.0;
	// 			const segWidth = isTown ? 4.3 : 3.0;
	// 			const segCount = Math.max(16, Math.ceil((2.0 * Math.PI * perimR) / segWidth));
	// 			const wallAid = isTown ? 18 : 19;
	// 			const wallShape = isTown ? 'stone_wall' : 'wood_fence';
	// 			for (let pIdx = 0; pIdx !== segCount; pIdx++) {
	// 				const pang = (pIdx / segCount) * Math.PI * 2.0;
	// 				const wx = scx + Math.cos(pang) * perimR;
	// 				const wz = scz + Math.sin(pang) * perimR;
	// 				if (this.sampleRoadFactor(wx, wz) > 0.25) continue;
	// 				const wyaw = Math.atan2(-(scx - wx), -(scz - wz));
	// 				addProp(wallAid, wallShape, wx, baseY, wz, wyaw);
	// 			}

	// 			if (isTown) {
	// 				const towerCount = tier === 2 ? 8 : 4;
	// 				for (let tIdx = 0; tIdx !== towerCount; tIdx++) {
	// 					const tang = (tIdx / towerCount) * Math.PI * 2.0 + 0.785;
	// 					const tx = scx + Math.cos(tang) * (perimR + 0.8);
	// 					const tz = scz + Math.sin(tang) * (perimR + 0.8);
	// 					addProp(17, 'watchtower', tx, baseY, tz, tang);
	// 				}
	// 			}
	// 		}
	// 	}

	// 	if (seedGroup.children.length > 0) {
	// 		this.worldRoot.add(seedGroup);
	// 	}
	// 	return { seedGroup, seedMeshes };
	// }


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

	enterBuildingInterior(rx, rz, bIdx, b, useOffset = true) {
		this.clearActiveInterior();
		if (!useOffset) {
			this._setExteriorBuildingVisible(b, false);
		}
		const iw = Math.max(1.4, b.halfW - 0.16);
		const id = Math.max(1.4, b.halfD - 0.16);
		const ih = Math.max(2.2, (b.height || 3.2) - 0.12);
		const anchorX = useOffset ? ((rx * 64 + bIdx) * 256.0) : b.x;
		const anchorY = useOffset ? 2000.0 : (b.y + 0.14);
		const anchorZ = useOffset ? ((rz * 64) * 256.0) : b.z;
		const roomYaw = useOffset ? 0.0 : b.yaw;

		this.activeInterior = { rx, rz, bIdx, b, useOffset, anchorX, anchorY, anchorZ, roomYaw, iw, id, ih };

		const group = new THREE.Group();
		group.name = 'ActiveInteriorRoom';
		group.position.set(anchorX - this.floatingOrigin[0], anchorY - this.floatingOrigin[1], anchorZ - this.floatingOrigin[2]);
		group.rotation.y = roomYaw;

		const floorMat = new THREE.MeshStandardMaterial({ color: 0x6b4c32, roughness: 0.85 });
		const wallMat = new THREE.MeshStandardMaterial({ color: 0xc9bca6, roughness: 0.90 });
		const trimMat = new THREE.MeshStandardMaterial({ color: 0x4a3321, roughness: 0.80 });
		const ceilMat = new THREE.MeshStandardMaterial({ color: 0x573c26, roughness: 0.88 });

		// Floor & Ceiling
		const floor = new THREE.Mesh(new THREE.BoxGeometry(iw * 2.0, 0.16, id * 2.0), floorMat);
		floor.position.y = -0.08;
		floor.receiveShadow = true;
		group.add(floor);

		const ceil = new THREE.Mesh(new THREE.BoxGeometry(iw * 2.05, 0.16, id * 2.05), ceilMat);
		ceil.position.y = ih + 0.08;
		group.add(ceil);

		// 4 Interior Walls
		const wallBack = new THREE.Mesh(new THREE.BoxGeometry(iw * 2.0, ih, 0.14), wallMat);
		wallBack.position.set(0, ih * 0.5, id);
		group.add(wallBack);

		const wallFront = new THREE.Mesh(new THREE.BoxGeometry(iw * 2.0, ih, 0.14), wallMat);
		wallFront.position.set(0, ih * 0.5, -id);
		group.add(wallFront);

		const wallLeft = new THREE.Mesh(new THREE.BoxGeometry(0.14, ih, id * 2.0), wallMat);
		wallLeft.position.set(-iw, ih * 0.5, 0);
		group.add(wallLeft);

		const wallRight = new THREE.Mesh(new THREE.BoxGeometry(0.14, ih, id * 2.0), wallMat);
		wallRight.position.set(iw, ih * 0.5, 0);
		group.add(wallRight);

		// Exit Doorframe & Threshold Mat at -id
		const doorPanel = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.05, 0.18), trimMat);
		doorPanel.position.set(0, 1.025, -id + 0.03);
		group.add(doorPanel);

		// Warm Candle / Hearth Light
		const hearthLight = new THREE.PointLight(0xffb469, 2.4, Math.max(iw, id) * 3.2, 1.4);
		hearthLight.position.set(0, ih * 0.72, 0);
		group.add(hearthLight);

		// Helper to place furniture inside room bounds
		const placeProp = (geomKey, aidKey, lx, lz, lyaw = 0) => {
			if (Math.abs(lx) > iw - 0.45 || Math.abs(lz) > id - 0.45) return;
			const geo = this.preloader.geometries.get(geomKey);
			if (!geo) return;
			const aid = this.preloader.schema.keyToId.get(aidKey) || 4500;
			const mat = this.preloader.getArchetypeMaterial(aid);
			const m = new THREE.Mesh(geo, mat);
			m.position.set(lx, 0.0, lz);
			m.rotation.y = lyaw;
			m.castShadow = true;
			m.receiveShadow = true;
			group.add(m);
		};

		// Furnishings sized to fit realistically inside the room
		placeProp('geom_woven_rug', 'prop_woven_rug', 0.0, 0.0, 0.0);
		placeProp('geom_hearth_fireplace', 'prop_hearth_fireplace', 0.0, id - 0.42, Math.PI);
		placeProp('geom_bed', 'prop_wooden_bed', -iw + 0.72, id - 1.15, 0.0);
		if (iw >= 3.6) {
			placeProp('geom_bed', 'prop_wooden_bed', iw - 0.72, id - 1.15, 0.0);
		}
		placeProp('geom_table', 'prop_oak_table', 0.35, -0.15, 0.0);
		placeProp('geom_wooden_chair', 'prop_wooden_chair', -0.45, -0.15, Math.PI * 0.5);
		placeProp('geom_wooden_chair', 'prop_wooden_chair', 1.15, -0.15, -Math.PI * 0.5);
		placeProp('geom_bookshelf', 'prop_bookshelf', iw - 0.30, -0.45, -Math.PI * 0.5);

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







// import * as THREE from 'three';
// import { DEBUG_CONFIG } from './debugClient.js';

// export const CHUNK_SIZE = 32;
// export const VIEW_RADIUS = 2; // 5x5 = 25 active chunks
// const CHUNK_SEGMENTS = 16;

// // //Edit per-chunk prop population right here
// // export const CHUNK_PROP_POPULATION = {
// //     trees:  { min: 8,  max: 16, minScale: 0.75, maxScale: 1.40, clearRadius: 6.0, heightPad: 7.2, radiusPad: 1.8 },
// //     rocks:  { min: 5,  max: 10, minScale: 0.55, maxScale: 1.45, clearRadius: 4.0, heightPad: 1.2, radiusPad: 1.0 },
// //     bushes: { min: 8,  max: 14, minScale: 0.65, maxScale: 1.25, clearRadius: 4.0, heightPad: 1.2, radiusPad: 0.9 }
// // };

// export const CHUNK_PROP_POPULATION = {
//     trees:  { min: 0,  max: 50, minScale: 0.75, maxScale: 1.40, clearRadius: 6.0, heightPad: 7.2, radiusPad: 1.8 },
//     rocks:  { min: 0,  max: 50, minScale: 0.55, maxScale: 1.45, clearRadius: 4.0, heightPad: 1.2, radiusPad: 1.0 },
//     bushes: { min: 0,  max: 50, minScale: 0.65, maxScale: 1.25, clearRadius: 4.0, heightPad: 1.2, radiusPad: 0.9 }
// };

// export function getMaxActiveProps(propKey) {
//     const activeChunks = (VIEW_RADIUS * 2 + 1) ** 2;
//     return activeChunks * (CHUNK_PROP_POPULATION[propKey]?.max || 16);
// }

// const loadedChunks = new Map();
// const chunkPropData = new Map();
// let originAxesGroup = null;

// function seededHash(seed, a, b, c = 0) {
//     let h = Math.imul(seed ^ a, 0x27d4eb2d) ^ Math.imul(b, 0x165667b1) ^ Math.imul(c, 0x9e3779b9);
//     h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
//     return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
// }

// export function getActiveChunkProps() {
//     return chunkPropData;
// }

// export function getTerrainHeight(seed, x, z, layer = 0) {
//     if (layer !== 0) return 0.0;
//     const s = seed * 0.013;
//     const ridge = Math.sin(x * 0.025 + s) * Math.cos(z * 0.025 - s) * 14.0;
//     const hills = Math.sin(x * 0.09 - s * 2.0) * 2.2 + Math.cos(z * 0.08 + s) * 2.2;
//     const detail = Math.sin((x + z) * 0.22) * 0.45;
//     return ridge + hills + detail;
// }

// export function initWorldScene(scene) {
//     scene.background = new THREE.Color(0x0b0e14);
//     scene.fog = new THREE.FogExp2(0x0b0e14, 0.012);

//     scene.add(new THREE.HemisphereLight(0xddeeff, 0x223322, 1.1));
//     const sun = new THREE.DirectionalLight(0xfff5e4, 1.4);
//     sun.position.set(40, 80, 30);
//     scene.add(sun);

//     originAxesGroup = new THREE.Group();
//     originAxesGroup.add(makeAxisLine(0, 0.2, 0, 10, 0.2, 0, 0xff4d6d));
//     originAxesGroup.add(makeAxisLine(0, 0.2, 0, 0, 10.2, 0, 0x80ed99));
//     originAxesGroup.add(makeAxisLine(0, 0.2, 0, 0, 0.2, -10, 0x00ffcc));
//     originAxesGroup.visible = DEBUG_CONFIG.enabled;
//     scene.add(originAxesGroup);
// }

// function makeAxisLine(x1, y1, z1, x2, y2, z2, colorHex) {
//     const geom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x1, y1, z1), new THREE.Vector3(x2, y2, z2)]);
//     return new THREE.Line(geom, new THREE.LineBasicMaterial({ color: colorHex }));
// }

// function generateChunkProps(seed, cx, cz, layer) {
//     if (layer !== 0) {
//         return {
//             trees:  { items: [], sphere: null },
//             rocks:  { items: [], sphere: null },
//             bushes: { items: [], sphere: null }
//         };
//     }
//     return {
//         trees:  scatterPropGroup(seed, cx, cz, layer, 10,  CHUNK_PROP_POPULATION.trees),
//         rocks:  scatterPropGroup(seed, cx, cz, layer, 200, CHUNK_PROP_POPULATION.rocks),
//         bushes: scatterPropGroup(seed, cx, cz, layer, 400, CHUNK_PROP_POPULATION.bushes)
//     };
// }

// function scatterPropGroup(seed, cx, cz, layer, salt, cfg) {
//     const items = [];
//     const startX = cx * CHUNK_SIZE;
//     const startZ = cz * CHUNK_SIZE;
//     const span = Math.max(0, cfg.max - cfg.min + 1);
//     const count = cfg.min + Math.floor(seededHash(seed, cx, cz, salt) * span);

//     const bounds = new THREE.Box3();
//     const ptMin = new THREE.Vector3();
//     const ptMax = new THREE.Vector3();

//     for (let i = 0; i < count; i++) {
//         const base = salt + i * 4;
//         const wx = startX + seededHash(seed, cx, cz, base + 1) * CHUNK_SIZE;
//         const wz = startZ + seededHash(seed, cx, cz, base + 2) * CHUNK_SIZE;
//         if (Math.hypot(wx, wz) < cfg.clearRadius) continue;

//         const wy = getTerrainHeight(seed, wx, wz, layer);
//         const yaw = seededHash(seed, cx, cz, base + 3) * Math.PI * 2;
//         const scale = cfg.minScale + seededHash(seed, cx, cz, base + 4) * (cfg.maxScale - cfg.minScale);

//         items.push({ x: wx, y: wy, z: wz, yaw, scale });

//         const r = cfg.radiusPad * scale;
//         ptMin.set(wx - r, wy - 0.5, wz - r);
//         ptMax.set(wx + r, wy + cfg.heightPad * scale, wz + r);
//         bounds.expandByPoint(ptMin);
//         bounds.expandByPoint(ptMax);
//     }

//     const sphere = items.length > 0 ? bounds.getBoundingSphere(new THREE.Sphere()) : null;
//     return { items, sphere };
// }

// export function updateWorldChunks(scene, camera, registry) {
//     if (originAxesGroup) originAxesGroup.visible = DEBUG_CONFIG.enabled;

//     const centerCx = Math.floor(camera.position.x / CHUNK_SIZE);
//     const centerCz = Math.floor(camera.position.z / CHUNK_SIZE);
//     const layer = registry.activeLayer;
//     const needed = new Set();

//     for (let dx = -VIEW_RADIUS; dx <= VIEW_RADIUS; dx++) {
//         for (let dz = -VIEW_RADIUS; dz <= VIEW_RADIUS; dz++) {
//             const cx = centerCx + dx;
//             const cz = centerCz + dz;
//             const key = `${layer}:${cx}:${cz}`;
//             needed.add(key);

//             if (!loadedChunks.has(key)) {
//                 const chunkGroup = buildTerrainChunk(registry.seed, cx, cz, layer);
//                 scene.add(chunkGroup);
//                 loadedChunks.set(key, chunkGroup);
//                 chunkPropData.set(key, generateChunkProps(registry.seed, cx, cz, layer));
//             }
//         }
//     }

//     for (const [key, group] of loadedChunks.entries()) {
//         if (!needed.has(key)) {
//             scene.remove(group);
//             group.traverse((obj) => { if (obj.geometry) obj.geometry.dispose(); });
//             loadedChunks.delete(key);
//             chunkPropData.delete(key);
//         } else {
//             const dbg = group.getObjectByName('debugChunkVisuals');
//             if (dbg) dbg.visible = DEBUG_CONFIG.enabled;
//         }
//     }
// }

// function buildTerrainChunk(seed, cx, cz, layer) {
//     const group = new THREE.Group();
//     const geom = new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, CHUNK_SEGMENTS, CHUNK_SEGMENTS);
//     geom.rotateX(-Math.PI / 2);

//     const startX = cx * CHUNK_SIZE;
//     const startZ = cz * CHUNK_SIZE;
//     const worldOffsetX = startX + CHUNK_SIZE * 0.5;
//     const worldOffsetZ = startZ + CHUNK_SIZE * 0.5;
//     const pos = geom.attributes.position;

//     for (let i = 0; i < pos.count; i++) {
//         const wx = pos.getX(i) + worldOffsetX;
//         const wz = pos.getZ(i) + worldOffsetZ;
//         pos.setY(i, getTerrainHeight(seed, wx, wz, layer));
//     }
//     geom.computeVertexNormals();

//     const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({
//         color: layer === 0 ? 0x3b5238 : 0x383b42, flatShading: true, roughness: 0.9
//     }));
//     mesh.position.set(worldOffsetX, 0, worldOffsetZ);
//     group.add(mesh);

//     const debugGroup = new THREE.Group();
//     debugGroup.name = 'debugChunkVisuals';
//     debugGroup.visible = DEBUG_CONFIG.enabled;

//     const wire = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({
//         color: 0x00ffcc, wireframe: true, transparent: true, opacity: 0.08
//     }));
//     wire.position.set(worldOffsetX, 0.02, worldOffsetZ);
//     debugGroup.add(wire);

//     const borderPts = [];
//     const step = CHUNK_SIZE / CHUNK_SEGMENTS;
//     for (let i = 0; i <= CHUNK_SEGMENTS; i++) borderPts.push(new THREE.Vector3(startX + i * step, getTerrainHeight(seed, startX + i * step, startZ, layer) + 0.08, startZ));
//     for (let i = 1; i <= CHUNK_SEGMENTS; i++) borderPts.push(new THREE.Vector3(startX + CHUNK_SIZE, getTerrainHeight(seed, startX + CHUNK_SIZE, startZ + i * step, layer) + 0.08, startZ + i * step));
//     for (let i = CHUNK_SEGMENTS - 1; i >= 0; i--) borderPts.push(new THREE.Vector3(startX + i * step, getTerrainHeight(seed, startX + i * step, startZ + CHUNK_SIZE, layer) + 0.08, startZ + CHUNK_SIZE));
//     for (let i = CHUNK_SEGMENTS - 1; i >= 0; i--) borderPts.push(new THREE.Vector3(startX, getTerrainHeight(seed, startX, startZ + i * step, layer) + 0.08, startZ + i * step));

//     debugGroup.add(new THREE.Line(
//         new THREE.BufferGeometry().setFromPoints(borderPts),
//         new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.6 })
//     ));

//     group.add(debugGroup);
//     return group;
// }
