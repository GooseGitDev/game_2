/**
 * schemaClient.js
 * Fetches and compiles data/archetypes.json and data/factions.json into flat
 * TypedArray lookup tables symmetrical with services/app/schema_server.py.
 */

import { CONFIG } from './configClient.js';

const FLAG_NAME_MAP = Object.freeze({
	FLAG_ACTIVE: CONFIG.FLAG_ACTIVE,
	FLAG_TRANSFORM: CONFIG.FLAG_TRANSFORM,
	FLAG_PHYSICS: CONFIG.FLAG_PHYSICS,
	FLAG_RENDERABLE: CONFIG.FLAG_RENDERABLE,
	FLAG_ANATOMY: CONFIG.FLAG_ANATOMY,
	FLAG_CONTAINER: CONFIG.FLAG_CONTAINER,
	FLAG_ITEM: CONFIG.FLAG_ITEM,
	FLAG_PLAYER_OWNED: CONFIG.FLAG_PLAYER_OWNED,
	FLAG_SLEEPER: CONFIG.FLAG_SLEEPER,
	FLAG_AI_AGENT: CONFIG.FLAG_AI_AGENT,
	FLAG_PROMOTED: CONFIG.FLAG_PROMOTED
});

const LIMB_FLAG_NAME_MAP = Object.freeze({
	LIMB_FLAG_BLEEDING: CONFIG.LIMB_FLAG_BLEEDING,
	LIMB_FLAG_FRACTURED: CONFIG.LIMB_FLAG_FRACTURED,
	LIMB_FLAG_SEVERED: CONFIG.LIMB_FLAG_SEVERED,
	LIMB_FLAG_VITAL: CONFIG.LIMB_FLAG_VITAL,
	LIMB_FLAG_LOCOMOTION: CONFIG.LIMB_FLAG_LOCOMOTION,
	LIMB_FLAG_MANIPULATOR: CONFIG.LIMB_FLAG_MANIPULATOR
});

export const EQUIP_SLOT_IDS = Object.freeze({
	none: 0,
	helmet: 1,
	cuirass: 2,
	greaves: 3,
	pauldron_l: 4,
	pauldron_r: 5,
	boots_l: 6,
	boots_r: 7,
	mainhand: 8,
	offhand: 9,
	backpack: 10
});

export class SchemaRegistry {
	constructor() {
		this.archetypeCount = 0;
		this.keyToId = new Map();
		this.idToMeta = [];

		this.defaultFlags = new Uint32Array(1);
		this.radius = new Float32Array(1);
		this.halfHeight = new Float32Array(1);
		this.moveSpeed = new Float32Array(1);
		this.mass = new Float32Array(1);
		this.containerSlots = new Uint16Array(1);
		this.equipSlotId = new Uint8Array(1);
		this.damage = new Float32Array(1);
		this.armor = new Float32Array(1);
		this.socketCount = new Uint8Array(1);

		this.socketShapes = [];



		const stride = CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		this.socketParent = new Int8Array(stride).fill(-1);
		this.socketOffset = new Float32Array(stride * 3);
		this.socketSize = new Float32Array(stride * 3);
		this.socketMaxHp = new Float32Array(stride).fill(-1.0);
		this.socketFlags = new Uint8Array(stride);
		this.socketEquipSlot = new Uint8Array(stride);

		this.factionCount = 0;
		this.factionRelations = new Int8Array(1);
	}

	async load(archUrl = '/data/archetypes.json', facUrl = '/data/factions.json') {
		const [archRes, facRes] = await Promise.all([
			fetch(archUrl, { cache: 'no-store' }),
			fetch(facUrl, { cache: 'no-store' })
		]);
		const archData = await archRes.json();
		const facData = await facRes.json();
		this.compile(archData, facData);
	}

	// compile(archData, facData) {
	// 	const archetypes = archData.archetypes || [];
	// 	let maxId = 0;
	// 	for (let i = 0; i < archetypes.length; i++) {
	// 		if (archetypes[i].id > maxId) maxId = archetypes[i].id;
	// 	}
	// 	const count = maxId + 1;
	// 	const stride = CONFIG.MAX_LIMBS_PER_ARCHETYPE;

	// 	this.archetypeCount = count;
	// 	this.keyToId.clear();
	// 	this.idToMeta = new Array(count).fill(null);

	// 	this.defaultFlags = new Uint32Array(count);
	// 	this.radius = new Float32Array(count);
	// 	this.halfHeight = new Float32Array(count);
	// 	this.moveSpeed = new Float32Array(count);
	// 	this.mass = new Float32Array(count).fill(1.0);
	// 	this.containerSlots = new Uint16Array(count);
	// 	this.equipSlotId = new Uint8Array(count);
	// 	this.damage = new Float32Array(count);
	// 	this.armor = new Float32Array(count);
	// 	this.socketCount = new Uint8Array(count);

	// 	this.socketParent = new Int8Array(count * stride).fill(-1);
	// 	this.socketOffset = new Float32Array(count * stride * 3);
	// 	this.socketSize = new Float32Array(count * stride * 3);
	// 	this.socketMaxHp = new Float32Array(count * stride).fill(-1.0);
	// 	this.socketFlags = new Uint8Array(count * stride);
	// 	this.socketEquipSlot = new Uint8Array(count * stride);

	// 	for (let i = 0; i < archetypes.length; i++) {
	// 		const arch = archetypes[i];
	// 		const aid = arch.id | 0;
	// 		this.keyToId.set(arch.key, aid);
	// 		this.idToMeta[aid] = arch;

	// 		if (Array.isArray(arch.flags)) {
	// 			let bitmask = 0;
	// 			for (let f = 0; f < arch.flags.length; f++) {
	// 				bitmask |= (FLAG_NAME_MAP[arch.flags[f]] || 0);
	// 			}
	// 			this.defaultFlags[aid] = bitmask >>> 0;
	// 		} else {
	// 			this.defaultFlags[aid] = (arch.flags || 0) >>> 0;
	// 		}

	// 		this.radius[aid] = arch.radius ?? 0.25;
	// 		this.halfHeight[aid] = arch.halfHeight ?? 0.5;
	// 		this.moveSpeed[aid] = arch.moveSpeed ?? 0.0;
	// 		this.mass[aid] = arch.mass ?? 1.0;
	// 		this.containerSlots[aid] = arch.containerSlots ?? 0;
	// 		this.equipSlotId[aid] = EQUIP_SLOT_IDS[arch.equipSlot || 'none'] || 0;
	// 		this.damage[aid] = arch.damage ?? 0.0;
	// 		this.armor[aid] = arch.armor ?? 0.0;

	// 		const sockets = arch.sockets || [];
	// 		this.socketCount[aid] = sockets.length;
	// 		for (let s = 0; s < sockets.length; s++) {
	// 			const sock = sockets[s];
	// 			const sidx = sock.idx | 0;
	// 			if (sidx >= 0 && sidx < stride) {

	// 				const flatIdx = aid * stride + sidx;
	// 				const vecIdx = flatIdx * 3;
	// 				this.socketParent[flatIdx] = sock.parent ?? -1;
    //                 this.socketShapes[flatIdx] = sock.shape || 'limb_box';

	// 				const off = sock.offset || [0.0, 0.0, 0.0];
	// 				const sz = sock.size || [0.1, 0.1, 0.1];
	// 				this.socketOffset[vecIdx] = off[0];
	// 				this.socketOffset[vecIdx + 1] = off[1];
	// 				this.socketOffset[vecIdx + 2] = off[2];
	// 				this.socketSize[vecIdx] = sz[0];
	// 				this.socketSize[vecIdx + 1] = sz[1];
	// 				this.socketSize[vecIdx + 2] = sz[2];


	// 				this.socketMaxHp[flatIdx] = sock.hp ?? 50.0;

	// 				let lflags = 0;
	// 				const lfArr = sock.flags || [];
	// 				for (let l = 0; l < lfArr.length; l++) {
	// 					lflags |= (LIMB_FLAG_NAME_MAP[lfArr[l]] || 0);
	// 				}
	// 				this.socketFlags[flatIdx] = lflags;
	// 				this.socketEquipSlot[flatIdx] = EQUIP_SLOT_IDS[sock.equipSlot || 'none'] || 0;
	// 			}
	// 		}
	// 	}

	// 	const rel = facData.relations || [[0]];
	// 	this.factionCount = rel.length;
	// 	this.factionRelations = new Int8Array(this.factionCount * this.factionCount);
	// 	for (let r = 0; r < this.factionCount; r++) {
	// 		for (let c = 0; c < this.factionCount; c++) {
	// 			this.factionRelations[r * this.factionCount + c] = rel[r][c] | 0;
	// 		}
	// 	}
	// }

	compile(archData, facData) {
		const archetypes = archData.archetypes || [];
		let maxId = 0;
		for (let i = 0; i !== archetypes.length; i++) {
			if (archetypes[i].id > maxId) maxId = archetypes[i].id;
		}
		const count = maxId + 1;
		const stride = CONFIG.MAX_LIMBS_PER_ARCHETYPE;

		this.archetypeCount = count;
		this.keyToId.clear();
		this.idToMeta = new Array(count).fill(null);

		this.defaultFlags = new Uint32Array(count);
		this.radius = new Float32Array(count);
		this.halfHeight = new Float32Array(count);
		this.moveSpeed = new Float32Array(count);
		this.mass = new Float32Array(count).fill(1.0);
		this.containerSlots = new Uint16Array(count);
		this.equipSlotId = new Uint8Array(count);
		this.damage = new Float32Array(count);
		this.armor = new Float32Array(count);
		this.socketCount = new Uint8Array(count);

		this.socketParent = new Int8Array(count * stride).fill(-1);
		this.socketShapes = new Array(count * stride).fill('limb_box');
		this.socketOffset = new Float32Array(count * stride * 3);
		this.socketSize = new Float32Array(count * stride * 3);
		this.socketMaxHp = new Float32Array(count * stride).fill(-1.0);
		this.socketFlags = new Uint8Array(count * stride);
		this.socketEquipSlot = new Uint8Array(count * stride);

		for (let i = 0; i !== archetypes.length; i++) {
			const arch = archetypes[i];
			const aid = arch.id | 0;
			this.keyToId.set(arch.key, aid);
			this.idToMeta[aid] = arch;

			if (Array.isArray(arch.flags)) {
				let bitmask = 0;
				for (let f = 0; f !== arch.flags.length; f++) {
					bitmask |= (FLAG_NAME_MAP[arch.flags[f]] || 0);
				}
				this.defaultFlags[aid] = bitmask >>> 0;
			} else {
				this.defaultFlags[aid] = (arch.flags || 0) >>> 0;
			}

			this.radius[aid] = arch.radius ?? 0.25;
			this.halfHeight[aid] = arch.halfHeight ?? 0.5;
			this.moveSpeed[aid] = arch.moveSpeed ?? 0.0;
			this.mass[aid] = arch.mass ?? 1.0;
			this.containerSlots[aid] = arch.containerSlots ?? 0;
			this.equipSlotId[aid] = typeof arch.equipSlotId === 'number'
				? arch.equipSlotId
				: (EQUIP_SLOT_IDS[arch.equipSlot || 'none'] || 0);
			this.damage[aid] = arch.damage ?? 0.0;
			this.armor[aid] = arch.armor ?? 0.0;

			const sockets = arch.sockets || [];
			this.socketCount[aid] = sockets.length;
			for (let s = 0; s !== sockets.length; s++) {
				const sock = sockets[s];
				const sidx = (sock.idx !== undefined ? sock.idx : s) | 0;
				if (sidx >= 0 && stride > sidx) {
					const flatIdx = aid * stride + sidx;
					const vecIdx = flatIdx * 3;
					this.socketParent[flatIdx] = sock.parent ?? -1;
					this.socketShapes[flatIdx] = sock.shape || 'limb_box';

					const off = sock.offset || [0.0, 0.0, 0.0];
					const sz = sock.size || [0.1, 0.1, 0.1];
					this.socketOffset[vecIdx] = off[0];
					this.socketOffset[vecIdx + 1] = off[1];
					this.socketOffset[vecIdx + 2] = off[2];
					this.socketSize[vecIdx] = sz[0];
					this.socketSize[vecIdx + 1] = sz[1];
					this.socketSize[vecIdx + 2] = sz[2];

					this.socketMaxHp[flatIdx] = sock.maxHp ?? sock.hp ?? 50.0;

					let lflags = 0;
					if (typeof sock.flags === 'number') {
						lflags = sock.flags;
					} else {
						const lfArr = sock.flags || [];
						for (let l = 0; l !== lfArr.length; l++) {
							lflags |= (LIMB_FLAG_NAME_MAP[lfArr[l]] || 0);
						}
					}
					this.socketFlags[flatIdx] = lflags;
					this.socketEquipSlot[flatIdx] = typeof sock.equipSlot === 'number'
						? sock.equipSlot
						: (EQUIP_SLOT_IDS[sock.equipSlot || 'none'] || 0);
				}
			}
		}

		const rel = facData.relations || [[0]];
		this.factionCount = rel.length;
		this.factionRelations = new Int8Array(this.factionCount * this.factionCount);
		for (let r = 0; r !== this.factionCount; r++) {
			for (let c = 0; c !== this.factionCount; c++) {
				this.factionRelations[r * this.factionCount + c] = rel[r][c] | 0;
			}
		}
	}



	findSocketForEquipSlot(archetypeId, equipSlot) {
		if (equipSlot === 0 || archetypeId >= this.archetypeCount) {
			return CONFIG.INVALID_LIMB_INDEX;
		}
		const count = this.socketCount[archetypeId];
		const base = archetypeId * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		for (let idx = 0; idx < count; idx++) {
			if (this.socketEquipSlot[base + idx] === equipSlot) {
				return idx;
			}
		}
		return CONFIG.INVALID_LIMB_INDEX;
	}
}
