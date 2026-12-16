/**
 * worldClient.js
 * Camera-centric chunk streamer, Floating Origin coordinate rebaser,
 * textured & vertex-colored biome terrain builder, DoubleSide water, and InstancedMesh scatter.
 */

import * as THREE from 'three';
import { CONFIG } from './configClient.js';
import * as M from './mathClient.js';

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

export class WorldClient {
	constructor(scene, preloader, worldSeed = CONFIG.DEFAULT_WORLD_SEED) {
		this.scene = scene;
		this.preloader = preloader;
		this.worldSeed = worldSeed >>> 0;

		this.floatingOrigin = new Float64Array([0.0, 0.0, 0.0]);
		this.worldRoot = new THREE.Group();
		this.worldRoot.name = 'WorldRoot';
		this.scene.add(this.worldRoot);

		this.chunks = new Map();
		this.hiddenSeedObjects = new Map();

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
		}

		return true;
	}

	updateAroundCamera(camWorldX, camWorldZ) {
		this.updateFloatingOrigin(camWorldX, camWorldZ);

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
			return M.sampleTerrainHeight(wx, wz, this.worldSeed);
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
				heights[ptr] = sample.height;

				const v3 = ptr * 3;
				positions[v3] = localX;
				positions[v3 + 1] = sample.height;
				positions[v3 + 2] = localZ;

				const v2 = ptr * 2;
				uvs[v2] = gx / res;
				uvs[v2 + 1] = gz / res;

				const col = BIOME_PALETTE[sample.biomeId] || BIOME_PALETTE[3];
				const shade = 0.92 + 0.14 * M.hashToFloat(M.hash2D(gx + cx * res, gz + cz * res, this.worldSeed));
				colors[v3] = Math.min(1.0, col.r * shade);
				colors[v3 + 1] = Math.min(1.0, col.g * shade);
				colors[v3 + 2] = Math.min(1.0, col.b * shade);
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

		const { floraInst, mineralInst, objects } = this._buildChunkScatter(cx, cz, originX, originZ, lx, lz, key);

		this.chunks.set(key, {
			cx,
			cz,
			heights,
			mesh,
			floraInst,
			mineralInst,
			objects
		});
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
			const wy = sample.height;

			if (0.8 > wy || wy > 56.0) continue;

			const hx1 = M.sampleTerrainHeight(wx + 1.0, wz, this.worldSeed);
			const hz1 = M.sampleTerrainHeight(wx, wz + 1.0, this.worldSeed);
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
			const mat = this.preloader.getArchetypeMaterial(4);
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
			const mat = this.preloader.getArchetypeMaterial(5);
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

	_unloadChunk(key) {
		const chunk = this.chunks.get(key);
		if (!chunk) return;
		this.worldRoot.remove(chunk.mesh);
		chunk.mesh.geometry.dispose();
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
