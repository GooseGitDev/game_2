/**
 * inventoryClient.js
 * DayZ-inspired anatomical equipment & inventory UI overlay.
 * Displays Vicinity (ground), Body Equipment Slots + Limb Health, and Carried Inventory.
 * Controls: Tab / I toggles UI; Click/DblClick equips or unequips; G or [DROP] drops to ground.
 */

import { CONFIG } from './configClient.js';

const EQUIP_SLOT_NAMES = Object.freeze({
	1: 'HEAD',
	2: 'TORSO / ARMOR',
	3: 'BACKPACK',
	4: 'MAIN HAND',
	5: 'OFF HAND',
	6: 'FEET'
});

export class InventoryClient {
	constructor(mountEl, game) {
		this.mountEl = mountEl;
		this.game = game;
		this.isOpen = false;
		this._hoveredItemHandle = CONFIG.NULL_ENTITY;
		this._lastRefreshMs = 0;

		this._buildDom();
		this._bindEvents();
	}

	_buildDom() {
		this.root = document.createElement('div');
		this.root.style.cssText = `
			position:fixed;inset:0;z-index:25;display:none;
			background:rgba(8,10,14,0.76);backdrop-filter:blur(3px);
			color:#d8dee9;font-family:monospace;padding:24px;
			grid-template-columns:1fr 1.15fr 1fr;gap:18px;
			pointer-events:auto;
		`;

		const makeCol = (titleText) => {
			const col = document.createElement('div');
			col.style.cssText = `
				background:rgba(16,20,27,0.92);border:1px solid rgba(255,255,255,0.16);
				border-radius:6px;display:flex;flex-direction:column;overflow:hidden;
			`;
			const hdr = document.createElement('div');
			hdr.textContent = titleText;
			hdr.style.cssText = `
				padding:10px 14px;background:rgba(255,255,255,0.06);
				border-bottom:1px solid rgba(255,255,255,0.12);
				font-size:13px;font-weight:bold;letter-spacing:0.8px;color:#88c0d0;
			`;
			const body = document.createElement('div');
			body.style.cssText = 'padding:12px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:8px;';
			col.appendChild(hdr);
			col.appendChild(body);
			return { col, hdr, body };
		};

		this.vicinityCol = makeCol('VICINITY (GROUND < 3.5m)');
		this.bodyCol = makeCol('EQUIPMENT & ANATOMY');
		this.invCol = makeCol('INVENTORY (POCKETS & PACK)');

		this.root.appendChild(this.vicinityCol.col);
		this.root.appendChild(this.bodyCol.col);
		this.root.appendChild(this.invCol.col);

		const footer = document.createElement('div');
		footer.textContent = '[TAB / I] Close   |   [DBL-CLICK / EQUIP] Wear or Wield   |   [G / DROP] Drop to Ground';
		footer.style.cssText = `
			position:fixed;bottom:10px;left:50%;transform:translateX(-50%);
			background:rgba(10,12,16,0.88);border:1px solid rgba(255,255,255,0.16);
			padding:6px 14px;border-radius:4px;font-size:11px;color:#a3be8c;
		`;
		this.root.appendChild(footer);

		if (this.mountEl) {
			this.mountEl.appendChild(this.root);
		}
	}

	_bindEvents() {
		window.addEventListener('keydown', (e) => {
			if (e.code === 'Tab' || e.code === 'KeyI') {
				e.preventDefault();
				this.toggle();
			} else if (this.isOpen && e.code === 'Escape') {
				e.preventDefault();
				this.setOpen(false);
			} else if (this.isOpen && e.code === 'KeyG' && this._hoveredItemHandle !== CONFIG.NULL_ENTITY) {
				e.preventDefault();
				this.game.network.sendInventoryAction(3, this._hoveredItemHandle, 0);
				this._hoveredItemHandle = CONFIG.NULL_ENTITY;
			}
		}, { passive: false });
	}

	toggle() {
		this.setOpen(!this.isOpen);
	}

	setOpen(open) {
		this.isOpen = Boolean(open);
		this.root.style.display = this.isOpen ? 'grid' : 'none';
		if (this.isOpen) {
			if (document.pointerLockElement === this.game.canvas) {
				document.exitPointerLock?.();
			}
			this.refresh(true);
		} else if (!this.game.input.isMobileMode) {
			this.game.canvas.requestPointerLock?.();
		}
	}

	update() {
		if (!this.isOpen) return;
		const now = performance.now();
		if (now - this._lastRefreshMs >= 150) {
			this.refresh(false);
		}
	}

	refresh(force) {
		this._lastRefreshMs = performance.now();
		const ent = this.game.entities;
		const schema = this.game.schema;
		const localIdx = ent.resolveIndex(this.game.network.localEntityHandle);
		if (localIdx === 0) return;

		const localHandle = ent.getHandle(localIdx);
		const aid = ent.archetypeId[localIdx];
		const meta = schema.idToMeta[aid] || {};
		const scount = schema.socketCount[aid];
		const stride = CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		const lBase = localIdx * stride;
		const sBase = aid * stride;

		// 1. Render Equipment Slots & Limb Health
		this.bodyCol.hdr.textContent = `EQUIPMENT — ${(meta.name || 'CHARACTER').toUpperCase()}`;
		this.bodyCol.body.innerHTML = '';

		for (let s = 0; s !== scount; s++) {
			const eqSlot = schema.socketEquipSlot[sBase + s];
			const hp = ent.limbHp[lBase + s];
			const maxHp = ent.limbMaxHp[lBase + s];
			const eqHandle = ent.equippedEntity[lBase + s];

			if (eqSlot === 0 && hp >= maxHp) continue;

			const row = document.createElement('div');
			row.style.cssText = `
				display:flex;align-items:center;justify-content:space-between;gap:8px;
				padding:7px 10px;background:rgba(255,255,255,0.04);
				border:1px solid rgba(255,255,255,0.10);border-radius:4px;font-size:12px;
			`;

			const slotLabel = EQUIP_SLOT_NAMES[eqSlot] || ((meta.sockets && meta.sockets[s] && meta.sockets[s].name) || `LIMB ${s}`).toUpperCase();
			let eqName = 'Empty';
			if (eqHandle !== CONFIG.NULL_ENTITY) {
				const eqIdx = ent.resolveIndex(eqHandle);
				if (eqIdx !== 0) {
					const eqMeta = schema.idToMeta[ent.archetypeId[eqIdx]] || {};
					eqName = eqMeta.name || `Item #${eqHandle}`;
				}
			}

			const left = document.createElement('div');
			left.innerHTML = `<div style="color:#81a1c1;font-size:10px;">${slotLabel} (${Math.max(0, Math.round(hp))}/${Math.round(maxHp)} HP)</div><div style="color:${eqHandle !== CONFIG.NULL_ENTITY ? '#ebcb8b' : '#616e88'};font-weight:bold;">${eqName}</div>`;
			row.appendChild(left);

			if (eqHandle !== CONFIG.NULL_ENTITY) {
				row.onmouseenter = () => { this._hoveredItemHandle = eqHandle; };
				row.onmouseleave = () => { if (this._hoveredItemHandle === eqHandle) this._hoveredItemHandle = CONFIG.NULL_ENTITY; };

				const btnWrap = document.createElement('div');
				btnWrap.style.cssText = 'display:flex;gap:4px;';

				const unequipBtn = this._makeActionBtn('UNEQUIP', '#5e81ac', () => {
					this.game.network.sendInventoryAction(2, eqHandle, s);
				});
				const dropBtn = this._makeActionBtn('DROP', '#bf616a', () => {
					this.game.network.sendInventoryAction(3, eqHandle, s);
				});
				btnWrap.appendChild(unequipBtn);
				btnWrap.appendChild(dropBtn);
				row.appendChild(btnWrap);
			}

			this.bodyCol.body.appendChild(row);
		}

		// 2. Render Carried Inventory Items (parentContainer === localHandle)
		const carried = [];
		for (let idx = 1; idx !== ent.highWaterMark; idx++) {
			if ((ent.flags[idx] & CONFIG.FLAG_ACTIVE) === 0) continue;
			if (ent.parentContainer[idx] === localHandle) {
				carried.push(idx);
			}
		}

		const cap = schema.containerSlots[aid] || 16;
		this.invCol.hdr.textContent = `INVENTORY (${carried.length} / ${cap} SLOTS)`;
		this.invCol.body.innerHTML = '';

		if (carried.length === 0) {
			const empty = document.createElement('div');
			empty.textContent = 'Pockets empty. Unequip gear or pick up items from Vicinity.';
			empty.style.cssText = 'color:#616e88;font-size:12px;padding:8px;';
			this.invCol.body.appendChild(empty);
		} else {
			for (const idx of carried) {
				const itemH = ent.getHandle(idx);
				const iAid = ent.archetypeId[idx];
				const iMeta = schema.idToMeta[iAid] || {};
				const canEquip = (schema.equipSlotId[iAid] || 0) !== 0;

				const row = this._makeItemRow(itemH, iMeta, iAid, [
					canEquip ? this._makeActionBtn('EQUIP', '#a3be8c', () => {
						this.game.network.sendInventoryAction(1, itemH, 0);
					}) : null,
					this._makeActionBtn('DROP', '#bf616a', () => {
						this.game.network.sendInventoryAction(3, itemH, 0);
					})
				], () => {
					if (canEquip) this.game.network.sendInventoryAction(1, itemH, 0);
				});
				this.invCol.body.appendChild(row);
			}
		}

		// 3. Render Vicinity Ground Items (< 3.5m)
		const px = ent.pos[localIdx * 3];
		const pz = ent.pos[localIdx * 3 + 2];
		this.vicinityCol.body.innerHTML = '';
		let vicCount = 0;

		for (let idx = 1; idx !== ent.highWaterMark; idx++) {
			const f = ent.flags[idx];
			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_ITEM) === 0) continue;
			if (ent.parentContainer[idx] !== CONFIG.NULL_ENTITY) continue;

			const dist = Math.hypot(ent.pos[idx * 3] - px, ent.pos[idx * 3 + 2] - pz);
			if (dist > 3.5) continue;

			vicCount++;
			const itemH = ent.getHandle(idx);
			const iAid = ent.archetypeId[idx];
			const iMeta = schema.idToMeta[iAid] || {};

			const row = this._makeItemRow(itemH, iMeta, iAid, [
				this._makeActionBtn('TAKE', '#88c0d0', () => {
					this.game.network.sendInteract(0, itemH);
				})
			], () => {
				this.game.network.sendInteract(0, itemH);
			});
			this.vicinityCol.body.appendChild(row);
		}

		if (vicCount === 0) {
			const none = document.createElement('div');
			none.textContent = 'No loose items nearby.';
			none.style.cssText = 'color:#616e88;font-size:12px;padding:8px;';
			this.vicinityCol.body.appendChild(none);
		}
	}

	_makeItemRow(itemH, iMeta, iAid, buttons, onDblClick) {
		const schema = this.game.schema;
		const row = document.createElement('div');
		row.style.cssText = `
			display:flex;align-items:center;justify-content:space-between;gap:8px;
			padding:7px 10px;background:rgba(255,255,255,0.05);
			border:1px solid rgba(255,255,255,0.12);border-radius:4px;font-size:12px;cursor:pointer;
		`;
		row.onmouseenter = () => {
			this._hoveredItemHandle = itemH;
			row.style.borderColor = '#88c0d0';
		};
		row.onmouseleave = () => {
			if (this._hoveredItemHandle === itemH) this._hoveredItemHandle = CONFIG.NULL_ENTITY;
			row.style.borderColor = 'rgba(255,255,255,0.12)';
		};
		row.ondblclick = onDblClick;

		const dmg = schema.damage[iAid] || 0;
		const arm = schema.armor[iAid] || 0;
		const statText = dmg > 0 ? `DMG ${dmg}` : (arm > 0 ? `ARMOR ${arm}` : 'GEAR');

		const info = document.createElement('div');
		info.innerHTML = `<div style="font-weight:bold;color:#eceff4;">${iMeta.name || 'Item'}</div><div style="font-size:10px;color:#8fbcbb;">${statText}</div>`;
		row.appendChild(info);

		const btnWrap = document.createElement('div');
		btnWrap.style.cssText = 'display:flex;gap:4px;';
		for (const b of buttons) {
			if (b) btnWrap.appendChild(b);
		}
		row.appendChild(btnWrap);
		return row;
	}

	_makeActionBtn(label, bgHex, onClick) {
		const btn = document.createElement('button');
		btn.textContent = label;
		btn.style.cssText = `
			background:${bgHex};color:#0b0d10;border:none;border-radius:3px;
			padding:4px 7px;font-family:monospace;font-size:10px;font-weight:bold;cursor:pointer;
		`;
		btn.onclick = (e) => {
			e.stopPropagation();
			onClick();
		};
		return btn;
	}
}
