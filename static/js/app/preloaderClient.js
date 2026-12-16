/**
 * preloaderClient.js
 * Sorts, tags, and asynchronously preloads procedural math-art geometries,
 * DataTextures, batched materials, and optional .gltf models defined in SchemaRegistry.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export class PreloaderClient {
	constructor(schema) {
		this.schema = schema;
		this.geometries = new Map();
		this.materials = new Map();
		this.textures = new Map();
		this.gltfScenes = new Map();
		this.assetTags = new Map();
		this.gltfLoader = new GLTFLoader();
	}

	async preloadAll(onProgress = null) {
		const manifest = this._buildSortedManifest();
		const total = manifest.length || 1;

		for (let i = 0; i < manifest.length; i++) {
			const item = manifest[i];
			await this._loadManifestItem(item);
			if (onProgress) {
				onProgress((i + 1) / total, item.key);
			}
		}
	}

	_buildSortedManifest() {
		const items = [];

		// Priority 0: Shared procedural surface textures
		items.push({ priority: 0, type: 'texture', key: 'tex_noise_grain', tags: ['procedural', 'surface'] });
		items.push({ priority: 0, type: 'texture', key: 'tex_bark_stripes', tags: ['procedural', 'flora'] });

		// Priority 1: Core shared math-art geometries & materials
		items.push({ priority: 1, type: 'geom', key: 'geom_limb_box', tags: ['procedural', 'anatomy'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_tree_conifer', tags: ['procedural', 'flora', 'instanced'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_boulder_ore', tags: ['procedural', 'mineral', 'instanced'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_sword', tags: ['procedural', 'item', 'weapon'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_cuirass', tags: ['procedural', 'item', 'armor'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_backpack', tags: ['procedural', 'item', 'container'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_chest', tags: ['procedural', 'container'] });

		// Priority 2: Archetype materials & optional external .gltf models
		for (let aid = 1; aid < this.schema.archetypeCount; aid++) {
			const meta = this.schema.idToMeta[aid];
			if (!meta) continue;
			const vis = meta.visual || {};
			items.push({
				priority: 2,
				type: 'archetype_mat',
				key: `mat_arch_${aid}`,
				aid,
				color: vis.color || '#888888',
				accent: vis.accent || '#444444',
				tags: ['material', ...(meta.taxonomy || [])]
			});

			if (vis.gltfUrl) {
				items.push({
					priority: 3,
					type: 'gltf',
					key: `gltf_arch_${aid}`,
					aid,
					url: vis.gltfUrl,
					tags: ['gltf', ...(meta.taxonomy || [])]
				});
			}
		}

		items.sort((a, b) => a.priority - b.priority);
		return items;
	}

	async _loadManifestItem(item) {
		this.assetTags.set(item.key, item.tags);

		if (item.type === 'texture') {
			this.textures.set(item.key, this._buildProceduralTexture(item.key));
		} else if (item.type === 'geom') {
			this.geometries.set(item.key, this._buildProceduralGeometry(item.key));
		} else if (item.type === 'archetype_mat') {
			const grain = this.textures.get('tex_noise_grain');
			const mat = new THREE.MeshStandardMaterial({
				color: new THREE.Color(item.color),
				roughness: 0.85,
				metalness: 0.12,
				map: grain || null,
				flatShading: true
			});
			this.materials.set(item.key, mat);
		} else if (item.type === 'gltf') {
			try {
				const gltf = await this.gltfLoader.loadAsync(item.url);
				this.gltfScenes.set(item.aid, gltf.scene);
			} catch (err) {
				console.warn(`GLTF fallback to math-art for archetype ${item.aid}:`, err);
			}
		}
	}

	_buildProceduralTexture(key) {
		const size = 64;
		const data = new Uint8Array(size * size * 4);
		let state = key === 'tex_bark_stripes' ? 0x9E3779B1 : 0x5A172D4B;

		for (let y = 0; y < size; y++) {
			for (let x = 0; x < size; x++) {
				state = (Math.imul(state ^ (state >>> 15), 0x85EBCA6B) + 0x6D2B79F5) >>> 0;
				const n = (state >>> 24) & 0x3F;
				const stripe = key === 'tex_bark_stripes' ? ((x % 6 === 0) ? -24 : 10) : 0;
				const shade = Math.max(165, Math.min(255, 210 + (n - 32) + stripe));
				const idx = (y * size + x) * 4;
				data[idx] = shade;
				data[idx + 1] = shade;
				data[idx + 2] = shade;
				data[idx + 3] = 255;
			}
		}

		const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
		tex.wrapS = THREE.RepeatWrapping;
		tex.wrapT = THREE.RepeatWrapping;
		tex.magFilter = THREE.NearestFilter;
		tex.minFilter = THREE.LinearMipmapLinearFilter;
		tex.generateMipmaps = true;
		tex.needsUpdate = true;
		return tex;
	}

	_buildProceduralGeometry(key) {
		if (key === 'geom_limb_box') {
			return new THREE.BoxGeometry(1, 1, 1);
		}
		if (key === 'geom_tree_conifer') {
			// Merged trunk + 2 tiered low-poly conifer cones
			const trunk = new THREE.CylinderGeometry(0.16, 0.28, 2.2, 6);
			trunk.translate(0, 1.1, 0);
			const tier1 = new THREE.ConeGeometry(1.55, 3.2, 7);
			tier1.translate(0, 3.2, 0);
			const tier2 = new THREE.ConeGeometry(1.05, 2.6, 7);
			tier2.translate(0, 5.0, 0);
			return this._mergeSimpleGeometries([trunk, tier1, tier2]);
		}
		if (key === 'geom_boulder_ore') {
			const geo = new THREE.DodecahedronGeometry(0.85, 0);
			const pos = geo.attributes.position;
			for (let i = 0; i < pos.count; i++) {
				const vx = pos.getX(i);
				const vy = pos.getY(i);
				const vz = pos.getZ(i);
				const warp = 0.85 + 0.25 * Math.sin(vx * 5.0 + vz * 4.0);
				pos.setXYZ(i, vx * warp, Math.max(0.0, (vy + 0.55) * 0.85), vz * warp);
			}
			geo.computeVertexNormals();
			return geo;
		}
		if (key === 'geom_sword') {
			const hilt = new THREE.BoxGeometry(0.24, 0.05, 0.05);
			hilt.translate(0, 0.14, 0);
			const grip = new THREE.CylinderGeometry(0.025, 0.025, 0.16, 6);
			grip.translate(0, 0.06, 0);
			const blade = new THREE.BoxGeometry(0.06, 0.88, 0.018);
			blade.translate(0, 0.58, 0);
			return this._mergeSimpleGeometries([grip, hilt, blade]);
		}
		if (key === 'geom_cuirass') {
			const chest = new THREE.BoxGeometry(0.38, 0.44, 0.26);
			return chest;
		}
		if (key === 'geom_backpack') {
			const pack = new THREE.BoxGeometry(0.30, 0.38, 0.18);
			return pack;
		}
		if (key === 'geom_chest') {
			const box = new THREE.BoxGeometry(0.95, 0.65, 0.60);
			box.translate(0, 0.325, 0);
			return box;
		}
		return new THREE.BoxGeometry(0.5, 0.5, 0.5);
	}

	_mergeSimpleGeometries(geoms) {
		const nonIndexed = geoms.map((g) => (g.index ? g.toNonIndexed() : g));
		let totalVerts = 0;
		for (const g of nonIndexed) {
			totalVerts += g.attributes.position.count;
		}
		const positions = new Float32Array(totalVerts * 3);
		const normals = new Float32Array(totalVerts * 3);
		let offset = 0;

		for (const g of nonIndexed) {
			g.computeVertexNormals();
			const p = g.attributes.position.array;
			const n = g.attributes.normal.array;
			positions.set(p, offset);
			normals.set(n, offset);
			offset += p.length;
			g.dispose();
		}

		const merged = new THREE.BufferGeometry();
		merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
		merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
		return merged;
	}

	getArchetypeMaterial(aid) {
		return this.materials.get(`mat_arch_${aid}`) || this.materials.get('mat_arch_1');
	}
}