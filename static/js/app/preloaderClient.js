/**
 * preloaderClient.js
 * Sorts, tags, and asynchronously preloads procedural math-art geometries,
 * tapered anatomical meshes with joint caps, DataTextures, and optional .gltf models.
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

		for (let i = 0; i !== manifest.length; i++) {
			const item = manifest[i];
			await this._loadManifestItem(item);
			if (onProgress) {
				onProgress((i + 1) / total, item.key);
			}
		}
	}

	_buildSortedManifest() {
		const items = [];

		items.push({ priority: 0, type: 'texture', key: 'tex_noise_grain', tags: ['procedural', 'surface'] });
		items.push({ priority: 0, type: 'texture', key: 'tex_bark_stripes', tags: ['procedural', 'flora'] });

		// Tapered anatomical & joint-capped geometries
		items.push({ priority: 1, type: 'geom', key: 'geom_limb_box', tags: ['procedural', 'anatomy'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_taper_limb', tags: ['procedural', 'anatomy'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_torso_chest', tags: ['procedural', 'anatomy'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_torso_chest_f', tags: ['procedural', 'anatomy'] });

		items.push({ priority: 1, type: 'geom', key: 'geom_torso_pelvis', tags: ['procedural', 'anatomy'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_cranium', tags: ['procedural', 'anatomy'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_foot_wedge', tags: ['procedural', 'anatomy'] });

        // Bow, arrow, quiver geometries
		items.push({ priority: 1, type: 'geom', key: 'geom_bow', tags: ['procedural', 'item', 'weapon'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_arrow', tags: ['procedural', 'item', 'ammo'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_quiver', tags: ['procedural', 'item', 'container'] });

		// Building geometries
		items.push({ priority: 1, type: 'geom', key: 'geom_cottage', tags: ['procedural', 'structure'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_door_panel', tags: ['procedural', 'structure'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_watchtower', tags: ['procedural', 'structure'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_stone_wall', tags: ['procedural', 'structure'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_wood_fence', tags: ['procedural', 'structure'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_well', tags: ['procedural', 'prop'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_lantern_post', tags: ['procedural', 'prop'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_street_signpost', tags: ['procedural', 'prop'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_market_stall', tags: ['procedural', 'prop'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_bed', tags: ['procedural', 'prop'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_table', tags: ['procedural', 'prop'] });

		items.push({ priority: 1, type: 'geom', key: 'geom_hearth_fireplace', tags: ['procedural', 'prop'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_wooden_chair', tags: ['procedural', 'prop'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_bookshelf', tags: ['procedural', 'prop'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_woven_rug', tags: ['procedural', 'prop'] });

		items.push({ priority: 1, type: 'geom', key: 'geom_longhouse', tags: ['procedural', 'structure'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_manor', tags: ['procedural', 'structure'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_smithy', tags: ['procedural', 'structure'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_chapel', tags: ['procedural', 'structure'] });

		items.push({ priority: 1, type: 'geom', key: 'geom_wooden_pier', tags: ['procedural', 'structure', 'port'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_harbor_warehouse', tags: ['procedural', 'structure', 'port'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_cargo_stack', tags: ['procedural', 'prop', 'port'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_moored_boat', tags: ['procedural', 'prop', 'port'] });


		// Flora, mineral & equipment geometries
		items.push({ priority: 1, type: 'geom', key: 'geom_tree_conifer', tags: ['procedural', 'flora', 'instanced'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_boulder_ore', tags: ['procedural', 'mineral', 'instanced'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_sword', tags: ['procedural', 'item', 'weapon'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_cuirass', tags: ['procedural', 'item', 'armor'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_backpack', tags: ['procedural', 'item', 'container'] });
		items.push({ priority: 1, type: 'geom', key: 'geom_chest', tags: ['procedural', 'container'] });

		for (let aid = 1; aid !== this.schema.archetypeCount; aid++) {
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
				roughness: 0.78,
				metalness: 0.10,
				map: grain || null,
				flatShading: false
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

		for (let y = 0; y !== size; y++) {
			for (let x = 0; x !== size; x++) {
				state = (Math.imul(state ^ (state >>> 15), 0x85EBCA6B) + 0x6D2B79F5) >>> 0;
				const n = (state >>> 24) & 0x2F;
				const stripe = key === 'tex_bark_stripes' ? ((x % 6 === 0) ? -24 : 10) : 0;
				const shade = Math.max(175, Math.min(255, 218 + (n - 24) + stripe));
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
		tex.magFilter = THREE.LinearFilter;
		tex.minFilter = THREE.LinearMipmapLinearFilter;
		tex.generateMipmaps = true;
		tex.needsUpdate = true;
		return tex;
	}

	_buildProceduralGeometry(key) {
		if (key === 'geom_limb_box') {
			return new THREE.BoxGeometry(1, 1, 1);
		}
		if (key === 'geom_taper_limb') {
			// Unit-length (0 down to -1.0) tapered limb with low-profile rounded joint cap (no knee/hip spikes)
			const shaft = new THREE.CylinderGeometry(0.48, 0.36, 0.96, 12);
			shaft.translate(0, -0.50, 0);
			const topCap = new THREE.SphereGeometry(0.48, 12, 8);
			topCap.scale(1.0, 0.26, 1.0);
			topCap.translate(0, -0.02, 0);
			const botCap = new THREE.SphereGeometry(0.36, 12, 8);
			botCap.scale(1.0, 0.26, 1.0);
			botCap.translate(0, -0.98, 0);
			return this._mergeSimpleGeometries([shaft, topCap, botCap]);
		}
		if (key === 'geom_torso_chest') {
			const geo = new THREE.CylinderGeometry(0.52, 0.40, 1.0, 12);
			geo.rotateY(Math.PI * 0.25);
			return geo;
		}
		if (key === 'geom_torso_chest_f') {
			const ribcage = new THREE.CylinderGeometry(0.49, 0.37, 1.0, 12);
			ribcage.rotateY(Math.PI * 0.25);
			const bustL = new THREE.SphereGeometry(0.24, 12, 10);
			bustL.scale(0.95, 0.92, 1.05);
			bustL.translate(-0.20, 0.08, -0.32);
			const bustR = new THREE.SphereGeometry(0.24, 12, 10);
			bustR.scale(0.95, 0.92, 1.05);
			bustR.translate(0.20, 0.08, -0.32);
			return this._mergeSimpleGeometries([ribcage, bustL, bustR]);
		}



		if (key === 'geom_torso_pelvis') {
			const geo = new THREE.CylinderGeometry(0.44, 0.46, 1.0, 10);
			geo.rotateY(Math.PI * 0.25);
			return geo;
		}
		if (key === 'geom_cranium') {
			const skull = new THREE.SphereGeometry(0.50, 12, 10);
			skull.scale(0.92, 1.08, 1.0);
			return skull;
		}

		if (key === 'geom_foot_wedge') {
			const heel = new THREE.BoxGeometry(0.95, 0.90, 0.55);
			heel.translate(0, 0, 0.20);
			const forefoot = new THREE.BoxGeometry(0.90, 0.62, 0.55);
			forefoot.translate(0, -0.14, -0.24);
			return this._mergeSimpleGeometries([heel, forefoot]);
		}
		if (key === 'geom_tree_conifer') {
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
			for (let i = 0; i !== pos.count; i++) {
				const vx = pos.getX(i);
				const vy = pos.getY(i);
				const vz = pos.getZ(i);
				const warp = 0.85 + 0.25 * Math.sin(vx * 5.0 + vz * 4.0);
				pos.setXYZ(i, vx * warp, Math.max(0.0, (vy + 0.55) * 0.85), vz * warp);
			}
			geo.computeVertexNormals();
			return geo;
		}

		if (key === 'geom_bow') {
			const grip = new THREE.CylinderGeometry(0.018, 0.018, 0.18, 6);
			grip.translate(0, -0.06, -0.04);
			const upperLimb = new THREE.CylinderGeometry(0.011, 0.018, 0.56, 6);
			upperLimb.rotateX(0.34);
			upperLimb.translate(0, 0.28, 0.05);
			const lowerLimb = new THREE.CylinderGeometry(0.018, 0.011, 0.56, 6);
			lowerLimb.rotateX(-0.34);
			lowerLimb.translate(0, -0.40, 0.05);
			return this._mergeSimpleGeometries([grip, upperLimb, lowerLimb]);
		}


		if (key === 'geom_arrow') {
			const shaft = new THREE.CylinderGeometry(0.007, 0.007, 0.78, 6);
			shaft.rotateX(Math.PI * 0.5);
			const head = new THREE.ConeGeometry(0.018, 0.08, 4);
			head.rotateX(-Math.PI * 0.5);
			head.translate(0, 0, -0.42);
			const fletch = new THREE.BoxGeometry(0.045, 0.004, 0.11);
			fletch.translate(0, 0, 0.33);
			return this._mergeSimpleGeometries([shaft, head, fletch]);
		}
		if (key === 'geom_quiver') {
			const tube = new THREE.CylinderGeometry(0.065, 0.05, 0.52, 8);
			tube.rotateZ(0.38);
			tube.translate(0.02, 0.04, 0.08);
			const fletchTop = new THREE.ConeGeometry(0.055, 0.12, 6);
			fletchTop.rotateZ(0.38);
			fletchTop.translate(-0.09, 0.31, 0.08);
			return this._mergeSimpleGeometries([tube, fletchTop]);
		}



		if (key === 'geom_sword') {
			const hilt = new THREE.BoxGeometry(0.22, 0.035, 0.035);
			hilt.translate(0, -0.09, -0.12);
			const grip = new THREE.CylinderGeometry(0.02, 0.02, 0.15, 6);
			grip.rotateX(Math.PI * 0.5);
			grip.translate(0, -0.09, -0.04);
			const blade = new THREE.BoxGeometry(0.05, 0.014, 0.85);
			blade.translate(0, -0.09, -0.55);
			return this._mergeSimpleGeometries([grip, hilt, blade]);
		}
		if (key === 'geom_cuirass') {
			const armor = new THREE.CylinderGeometry(0.205, 0.16, 0.28, 12);
			armor.rotateY(Math.PI * 0.25);
			return armor;
		}
		if (key === 'geom_backpack') {
			const pack = new THREE.BoxGeometry(0.28, 0.34, 0.16);
			pack.translate(0, 0.0, 0.08);
			return pack;
		}


		if (key === 'geom_door_panel') {
			// Pivot at left hinge (x = 0, y = 0 bottom); extends +1.0 along +X and +1.0 along +Y
			const leaf = new THREE.BoxGeometry(1.0, 1.0, 1.0);
			leaf.translate(0.50, 0.50, 0.0);
			return leaf;
		}
		if (key === 'geom_watchtower') {
			const shaft = new THREE.CylinderGeometry(1.9, 2.2, 6.2, 8);
			shaft.translate(0, 3.1, 0);
			const deck = new THREE.CylinderGeometry(2.45, 2.25, 0.45, 8);
			deck.translate(0, 6.3, 0);
			const roof = new THREE.ConeGeometry(2.65, 2.1, 8);
			roof.translate(0, 7.55, 0);
			return this._mergeSimpleGeometries([shaft, deck, roof]);
		}
		if (key === 'geom_stone_wall') {
			const wall = new THREE.BoxGeometry(4.4, 2.8, 0.55);
			wall.translate(0, 1.4, 0);
			const coping = new THREE.BoxGeometry(4.5, 0.22, 0.72);
			coping.translate(0, 2.88, 0);
			return this._mergeSimpleGeometries([wall, coping]);
		}
		if (key === 'geom_wood_fence') {
			const postL = new THREE.BoxGeometry(0.14, 1.15, 0.14);
			postL.translate(-1.45, 0.55, 0);
			const postR = new THREE.BoxGeometry(0.14, 1.15, 0.14);
			postR.translate(1.45, 0.55, 0);
			const railTop = new THREE.BoxGeometry(3.1, 0.10, 0.08);
			railTop.translate(0, 0.92, 0);
			const railBot = new THREE.BoxGeometry(3.1, 0.10, 0.08);
			railBot.translate(0, 0.48, 0);
			return this._mergeSimpleGeometries([postL, postR, railTop, railBot]);
		}
		if (key === 'geom_well') {
			const rim = new THREE.CylinderGeometry(1.15, 1.25, 0.95, 12);
			rim.translate(0, 0.47, 0);
			const postL = new THREE.BoxGeometry(0.14, 1.85, 0.14);
			postL.translate(-0.98, 1.35, 0);
			const postR = new THREE.BoxGeometry(0.14, 1.85, 0.14);
			postR.translate(0.98, 1.35, 0);
			const canopy = new THREE.ConeGeometry(1.45, 0.95, 4);
			canopy.rotateY(Math.PI * 0.25);
			canopy.translate(0, 2.55, 0);
			return this._mergeSimpleGeometries([rim, postL, postR, canopy]);
		}
		if (key === 'geom_lantern_post') {
			const pole = new THREE.CylinderGeometry(0.06, 0.09, 3.1, 6);
			pole.translate(0, 1.55, 0);
			const arm = new THREE.BoxGeometry(0.08, 0.08, 0.55);
			arm.translate(0, 3.02, -0.22);
			const lamp = new THREE.BoxGeometry(0.24, 0.30, 0.24);
			lamp.translate(0, 2.80, -0.44);
			return this._mergeSimpleGeometries([pole, arm, lamp]);
		}
		if (key === 'geom_street_signpost') {
			const post = this._paintGeoColor(new THREE.CylinderGeometry(0.07, 0.09, 2.45, 6), 0x4d341e);
			post.translate(0, 1.225, 0);
			const boardA = this._paintGeoColor(new THREE.BoxGeometry(0.85, 0.22, 0.06), 0x8f6b47);
			boardA.translate(0.28, 2.18, 0);
			const boardB = this._paintGeoColor(new THREE.BoxGeometry(0.06, 0.22, 0.85), 0x8f6b47);
			boardB.translate(0, 1.96, 0.28);
			return this._mergeSimpleGeometries([post, boardA, boardB]);
		}

		if (key === 'geom_market_stall') {
			const counter = new THREE.BoxGeometry(3.2, 0.85, 1.2);
			counter.translate(0, 0.42, 0);
			const postFL = new THREE.BoxGeometry(0.12, 2.3, 0.12);
			postFL.translate(-1.5, 1.15, -0.5);
			const postFR = new THREE.BoxGeometry(0.12, 2.3, 0.12);
			postFR.translate(1.5, 1.15, -0.5);
			const postBL = new THREE.BoxGeometry(0.12, 2.6, 0.12);
			postBL.translate(-1.5, 1.30, 0.5);
			const postBR = new THREE.BoxGeometry(0.12, 2.6, 0.12);
			postBR.translate(1.5, 1.30, 0.5);
			const awning = new THREE.BoxGeometry(3.5, 0.10, 1.75);
			awning.rotateX(-0.22);
			awning.translate(0, 2.45, 0);
			return this._mergeSimpleGeometries([counter, postFL, postFR, postBL, postBR, awning]);
		}
		if (key === 'geom_bed') {
			const frame = new THREE.BoxGeometry(1.15, 0.36, 2.05);
			frame.translate(0, 0.18, 0);
			const pillow = new THREE.BoxGeometry(0.85, 0.14, 0.42);
			pillow.translate(0, 0.41, 0.72);
			return this._mergeSimpleGeometries([frame, pillow]);
		}
		if (key === 'geom_table') {
			const top = new THREE.BoxGeometry(1.45, 0.10, 0.95);
			top.translate(0, 0.78, 0);
			const leg1 = new THREE.BoxGeometry(0.10, 0.78, 0.10);
			leg1.translate(-0.62, 0.39, -0.38);
			const leg2 = new THREE.BoxGeometry(0.10, 0.78, 0.10);
			leg2.translate(0.62, 0.39, -0.38);
			const leg3 = new THREE.BoxGeometry(0.10, 0.78, 0.10);
			leg3.translate(-0.62, 0.39, 0.38);
			const leg4 = new THREE.BoxGeometry(0.10, 0.78, 0.10);
			leg4.translate(0.62, 0.39, 0.38);
			return this._mergeSimpleGeometries([top, leg1, leg2, leg3, leg4]);
		}

		if (key === 'geom_hearth_fireplace') {
			const base = this._paintGeoColor(new THREE.BoxGeometry(1.5, 1.35, 0.72), 0x5c6066);
			base.translate(0, 0.675, 0);
			const chimney = this._paintGeoColor(new THREE.BoxGeometry(0.85, 1.85, 0.55), 0x4f5359);
			chimney.translate(0, 2.15, -0.05);
			const embers = this._paintGeoColor(new THREE.BoxGeometry(0.75, 0.25, 0.35), 0xd95b26);
			embers.translate(0, 0.22, 0.16);
			return this._mergeSimpleGeometries([base, chimney, embers]);
		}
		if (key === 'geom_wooden_chair') {
			const seat = new THREE.BoxGeometry(0.46, 0.06, 0.46);
			seat.translate(0, 0.45, 0);
			const back = new THREE.BoxGeometry(0.46, 0.52, 0.06);
			back.translate(0, 0.72, -0.20);
			const legs = [
				[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]
			].map(([lx, lz]) => {
				const l = new THREE.BoxGeometry(0.06, 0.45, 0.06);
				l.translate(lx, 0.225, lz);
				return l;
			});
			return this._mergeSimpleGeometries([seat, back, ...legs]);
		}
		if (key === 'geom_bookshelf') {
			const frame = new THREE.BoxGeometry(1.05, 1.85, 0.36);
			frame.translate(0, 0.925, 0);
			return frame;
		}
		if (key === 'geom_woven_rug') {
			const rug = new THREE.CylinderGeometry(1.25, 1.25, 0.025, 16);
			rug.scale(1.25, 1.0, 0.85);
			rug.translate(0, 0.0125, 0);
			return rug;
		}

		if (key === 'geom_cottage') {
			const plinth = this._paintGeoColor(new THREE.BoxGeometry(11.2, 2.70, 9.2), 0x5c5852);
			plinth.translate(0, -1.05, 0);
			const body = this._paintGeoColor(new THREE.BoxGeometry(11.0, 2.85, 9.0), 0xd4c7ae);
			body.translate(0, 1.72, 0);
			const gableWall = this._paintGeoColor(this._makeGablePrism(11.0, 1.85, 9.0), 0xc7b89c);
			gableWall.translate(0, 3.14, 0);
			const roof = this._paintGeoColor(this._makeGablePrism(11.8, 2.05, 9.6), 0x4d3627);
			roof.translate(0, 3.10, 0);
			const chimney = this._paintGeoColor(new THREE.BoxGeometry(1.1, 4.6, 1.1), 0x6b6760);
			chimney.translate(-3.8, 2.3, 3.2);
			const door = this._paintGeoColor(new THREE.BoxGeometry(1.15, 2.15, 0.16), 0x3b2718);
			door.translate(0, 1.38, -4.52);
			const plaque = this._paintGeoColor(new THREE.BoxGeometry(0.42, 0.26, 0.05), 0xb88b4a);
			plaque.translate(0.92, 1.68, -4.52);
			return this._mergeSimpleGeometries([plinth, body, gableWall, roof, chimney, door, plaque]);

		}
		if (key === 'geom_longhouse') {
			const plinth = this._paintGeoColor(new THREE.BoxGeometry(16.2, 2.70, 10.2), 0x59554f);
			plinth.translate(0, -1.05, 0);
			const body = this._paintGeoColor(new THREE.BoxGeometry(16.0, 3.10, 10.0), 0xc2b091);
			body.translate(0, 1.85, 0);
			const gableWall = this._paintGeoColor(this._makeGablePrism(10.0, 2.25, 16.0), 0xb39f7e);
			gableWall.rotateY(Math.PI * 0.5);
			gableWall.translate(0, 3.40, 0);
			const roof = this._paintGeoColor(this._makeGablePrism(10.9, 2.45, 16.8), 0x3f474f);
			roof.rotateY(Math.PI * 0.5);
			roof.translate(0, 3.36, 0);
			const chimney = this._paintGeoColor(new THREE.BoxGeometry(1.3, 5.8, 1.3), 0x6b6760);
			chimney.translate(6.2, 2.9, 3.4);
			const door = this._paintGeoColor(new THREE.BoxGeometry(1.25, 2.25, 0.16), 0x382416);
			door.translate(0, 1.42, -5.02);
			const plaque = this._paintGeoColor(new THREE.BoxGeometry(0.42, 0.26, 0.05), 0xb88b4a);
			plaque.translate(0.96, 1.72, -5.02);
			return this._mergeSimpleGeometries([plinth, body, gableWall, roof, chimney, door, plaque]);

		}
		if (key === 'geom_manor') {
			const plinth = this._paintGeoColor(new THREE.BoxGeometry(20.2, 2.75, 15.2), 0x524f4a);
			plinth.translate(0, -1.03, 0);
			const lowerStone = this._paintGeoColor(new THREE.BoxGeometry(19.8, 3.10, 14.8), 0x878279);
			lowerStone.translate(0, 1.85, 0);
			const upperTimber = this._paintGeoColor(new THREE.BoxGeometry(20.4, 3.00, 15.4), 0xcfc2a9);
			upperTimber.translate(0, 4.90, 0);
			const gableWall = this._paintGeoColor(this._makeGablePrism(15.4, 2.85, 20.4), 0xc2b398);
			gableWall.rotateY(Math.PI * 0.5);
			gableWall.translate(0, 6.40, 0);
			const roof = this._paintGeoColor(this._makeGablePrism(16.4, 3.10, 21.2), 0x5c2f28);
			roof.rotateY(Math.PI * 0.5);
			roof.translate(0, 6.36, 0);
			const door = this._paintGeoColor(new THREE.BoxGeometry(1.45, 2.40, 0.18), 0x362214);
			door.translate(0, 1.50, -7.44);
			const plaque = this._paintGeoColor(new THREE.BoxGeometry(0.46, 0.28, 0.05), 0xc99a52);
			plaque.translate(1.08, 1.80, -7.44);
			return this._mergeSimpleGeometries([plinth, lowerStone, upperTimber, gableWall, roof, door, plaque]);

		}
		if (key === 'geom_smithy') {
			const plinth = this._paintGeoColor(new THREE.BoxGeometry(14.2, 2.70, 10.2), 0x4f4c47);
			plinth.translate(0, -1.05, 0);
			const stoneHall = this._paintGeoColor(new THREE.BoxGeometry(10.4, 3.00, 9.8), 0x78736b);
			stoneHall.translate(-1.6, 1.80, 0);
			const gableWall = this._paintGeoColor(this._makeGablePrism(9.8, 1.95, 10.4), 0x6e6961);
			gableWall.rotateY(Math.PI * 0.5);
			gableWall.translate(-1.6, 3.30, 0);
			const roof = this._paintGeoColor(this._makeGablePrism(10.6, 2.15, 11.0), 0x3b3530);
			roof.rotateY(Math.PI * 0.5);
			roof.translate(-1.6, 3.26, 0);
			const forgeStack = this._paintGeoColor(new THREE.BoxGeometry(3.2, 5.6, 3.6), 0x59554e);
			forgeStack.translate(4.8, 2.80, 1.2);
			const door = this._paintGeoColor(new THREE.BoxGeometry(1.20, 2.15, 0.16), 0x362316);
			door.translate(-1.6, 1.38, -4.92);
			const plaque = this._paintGeoColor(new THREE.BoxGeometry(0.42, 0.26, 0.05), 0xb88b4a);
			plaque.translate(-0.68, 1.68, -4.92);
			return this._mergeSimpleGeometries([plinth, stoneHall, gableWall, roof, forgeStack, door, plaque]);

		}
		if (key === 'geom_chapel') {
			const plinth = this._paintGeoColor(new THREE.BoxGeometry(16.4, 2.80, 24.4), 0x54504b);
			plinth.translate(0, -1.00, 0);
			const nave = this._paintGeoColor(new THREE.BoxGeometry(16.0, 5.2, 24.0), 0x999287);
			nave.translate(0, 3.00, 0);
			const gableWall = this._paintGeoColor(this._makeGablePrism(16.0, 3.4, 24.0), 0x8c857a);
			gableWall.translate(0, 5.60, 0);
			const roof = this._paintGeoColor(this._makeGablePrism(17.0, 3.65, 24.8), 0x374552);
			roof.translate(0, 5.56, 0);
			const steepleBase = this._paintGeoColor(new THREE.BoxGeometry(4.6, 10.2, 4.6), 0x857e73);
			steepleBase.translate(0, 5.1, -9.2);
			const spire = this._paintGeoColor(new THREE.ConeGeometry(3.4, 4.8, 4), 0x374552);
			spire.rotateY(Math.PI * 0.25);
			spire.translate(0, 12.6, -9.2);
			const door = this._paintGeoColor(new THREE.BoxGeometry(1.65, 2.75, 0.18), 0x382315);
			door.translate(0, 1.75, -12.02);
			const plaque = this._paintGeoColor(new THREE.BoxGeometry(0.48, 0.30, 0.05), 0xc99a52);
			plaque.translate(1.22, 1.95, -12.02);
			return this._mergeSimpleGeometries([plinth, nave, gableWall, roof, steepleBase, spire, door, plaque]);

		}


		if (key === 'geom_wooden_pier') {
			// 3.6m wide x 12.0m long timber pier deck at y = 0.85 with pilings down to seafloor (-3.8m)
			const parts = [];
			const deck = this._paintGeoColor(new THREE.BoxGeometry(3.6, 0.22, 12.0), 0x78583a);
			deck.translate(0, 0.85, 0);
			parts.push(deck);
			for (const px of [-1.55, 1.55]) {
				for (const pz of [-5.2, -1.8, 1.8, 5.2]) {
					const piling = this._paintGeoColor(new THREE.CylinderGeometry(0.16, 0.18, 5.2, 6), 0x45311f);
					piling.translate(px, -1.35, pz);
					parts.push(piling);
				}
			}
			const bollardL = this._paintGeoColor(new THREE.CylinderGeometry(0.14, 0.16, 0.55, 6), 0x362719);
			bollardL.translate(-1.45, 1.18, -5.4);
			const bollardR = this._paintGeoColor(new THREE.CylinderGeometry(0.14, 0.16, 0.55, 6), 0x362719);
			bollardR.translate(1.45, 1.18, -5.4);
			parts.push(bollardL, bollardR);
			return this._mergeSimpleGeometries(parts);
		}
		if (key === 'geom_harbor_warehouse') {
			const deck = this._paintGeoColor(new THREE.BoxGeometry(14.4, 0.35, 18.4), 0x5c432d);
			deck.translate(0, 0.85, 0);
			const body = this._paintGeoColor(new THREE.BoxGeometry(14.0, 3.6, 18.0), 0x7d654d);
			body.translate(0, 2.80, 0);
			const roof = this._paintGeoColor(new THREE.BoxGeometry(14.8, 0.45, 18.8), 0x3b3530);
			roof.translate(0, 4.80, 0);
			const door = this._paintGeoColor(new THREE.BoxGeometry(2.4, 2.6, 0.18), 0x362214);
			door.translate(0, 2.30, -9.02);
			const posts = [];
			for (const px of [-6.6, 0.0, 6.6]) {
				for (const pz of [-8.6, 0.0, 8.6]) {
					const post = this._paintGeoColor(new THREE.CylinderGeometry(0.24, 0.26, 4.8, 6), 0x3d2b1c);
					post.translate(px, -1.5, pz);
					posts.push(post);
				}
			}
			const plaque = this._paintGeoColor(new THREE.BoxGeometry(0.46, 0.28, 0.05), 0xb88b4a);
			plaque.translate(1.58, 2.45, -9.02);
			return this._mergeSimpleGeometries([deck, body, roof, door, plaque, ...posts]);

		}

		if (key === 'geom_cargo_stack') {
			const c1 = this._paintGeoColor(new THREE.BoxGeometry(0.95, 0.95, 0.95), 0x8c6843);
			c1.translate(-0.35, 0.475, 0.1);
			const c2 = this._paintGeoColor(new THREE.BoxGeometry(0.75, 0.75, 0.75), 0x785636);
			c2.translate(0.45, 0.375, -0.2);
			const barrel = this._paintGeoColor(new THREE.CylinderGeometry(0.32, 0.34, 0.88, 8), 0x5c3f26);
			barrel.translate(0.15, 0.44, 0.55);
			return this._mergeSimpleGeometries([c1, c2, barrel]);
		}
		if (key === 'geom_moored_boat') {
			// Wooden hull + deck + mast & furled sail (ready for future controllable watercraft!)
			const hull = this._paintGeoColor(new THREE.BoxGeometry(1.85, 0.72, 4.6), 0x6b492b);
			hull.translate(0, 0.18, 0);
			const bow = this._paintGeoColor(new THREE.ConeGeometry(1.05, 1.45, 4), 0x5e3f24);
			bow.rotateY(Math.PI * 0.25);
			bow.rotateX(-Math.PI * 0.5);
			bow.translate(0, 0.22, -2.95);
			const mast = this._paintGeoColor(new THREE.CylinderGeometry(0.07, 0.09, 4.2, 6), 0x47311d);
			mast.translate(0, 2.3, -0.3);
			const sail = this._paintGeoColor(new THREE.BoxGeometry(1.9, 0.32, 0.32), 0xd9cfb8);
			sail.translate(0, 3.6, -0.3);
			return this._mergeSimpleGeometries([hull, bow, mast, sail]);
		}


		if (key === 'geom_chest') {
			const box = new THREE.BoxGeometry(0.95, 0.65, 0.60);
			box.translate(0, 0.325, 0);
			return box;
		}
		return new THREE.BoxGeometry(0.5, 0.5, 0.5);
	}

	_makeGablePrism(width, height, length) {
		const shape = new THREE.Shape();
		shape.moveTo(-width * 0.5, 0);
		shape.lineTo(width * 0.5, 0);
		shape.lineTo(0, height);
		shape.closePath();
		const geo = new THREE.ExtrudeGeometry(shape, { depth: length, bevelEnabled: false });
		geo.translate(0, 0, -length * 0.5);
		return geo;
	}

	_paintGeoColor(geo, hexColor) {
		const c = new THREE.Color(hexColor);
		const pos = geo.attributes.position;
		const colors = new Float32Array(pos.count * 3);
		for (let i = 0; i !== pos.count; i++) {
			colors[i * 3] = c.r;
			colors[i * 3 + 1] = c.g;
			colors[i * 3 + 2] = c.b;
		}
		geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
		return geo;
	}

	_mergeSimpleGeometries(geoms) {
		const nonIndexed = geoms.map((g) => (g.index ? g.toNonIndexed() : g));
		let totalVerts = 0;
		let hasColors = false;
		for (const g of nonIndexed) {
			totalVerts += g.attributes.position.count;
			if (g.attributes.color) hasColors = true;
		}
		const positions = new Float32Array(totalVerts * 3);
		const normals = new Float32Array(totalVerts * 3);
		const colors = hasColors ? new Float32Array(totalVerts * 3) : null;
		let offset = 0;

		for (const g of nonIndexed) {
			g.computeVertexNormals();
			const p = g.attributes.position.array;
			const n = g.attributes.normal.array;
			positions.set(p, offset);
			normals.set(n, offset);
			if (colors) {
				if (g.attributes.color) {
					colors.set(g.attributes.color.array, offset);
				} else {
					colors.fill(1.0, offset, offset + p.length);
				}
			}
			offset += p.length;
			g.dispose();
		}

		const merged = new THREE.BufferGeometry();
		merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
		merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
		if (colors) {
			merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
		}
		return merged;
	}

	getArchetypeMaterial(aid) {
		const mat = this.materials.get(`mat_arch_${aid}`);
		const meta = this.schema.idToMeta[aid];
		if (mat && meta && Array.isArray(meta.taxonomy) && meta.taxonomy.includes('structure') && !mat.vertexColors) {
			const cloned = mat.clone();
			cloned.color.setHex(0xffffff);
			cloned.vertexColors = true;
			cloned.needsUpdate = true;
			this.materials.set(`mat_arch_${aid}`, cloned);
			return cloned;
		}
		return mat || this.materials.get('mat_default');
	}


}
