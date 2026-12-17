/**
 * inventoryClient.js
 * Morrowind-inspired draggable & resizable floating window panes:
 * - Primary Inventory Pane (largest)
 * - Equipment & Anatomy Pane
 * - Vicinity Ground Pane (< 3.5m)
 * Eliminates DOM rebuild thrashing so clicks/double-clicks respond on the first press.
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
		this._lastStateSig = '';
		this._zCounter = 30;

		this._buildDom();
		this._bindEvents();
	}

	_buildDom() {
		this.root = document.createElement('div');
		this.root.style.cssText = `
			position:fixed;inset:0;z-index:25;display:none;
			color:#d8dee9;font-family:monospace;pointer-events:none;
		`;

		const makeWindow = (titleText, rectCss) => {
			const win = document.createElement('div');
			win.style.cssText = `
				position:fixed;${rectCss};pointer-events:auto;
				background:rgba(13,17,24,0.88);backdrop-filter:blur(4px);
				border:1px solid rgba(196,174,128,0.45);border-radius:4px;
				box-shadow:0 8px 24px rgba(0,0,0,0.55);
				display:flex;flex-direction:column;overflow:hidden;
				resize:both;min-width:220px;min-height:160px;
			`;

			const hdr = document.createElement('div');
			hdr.textContent = titleText;
			hdr.style.cssText = `
				padding:7px 11px;background:rgba(196,174,128,0.14);
				border-bottom:1px solid rgba(196,174,128,0.32);
				font-size:12px;font-weight:bold;letter-spacing:0.6px;color:#ebcb8b;
				cursor:move;user-select:none;
			`;

			const body = document.createElement('div');
			body.style.cssText = 'padding:10px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:6px;';

			win.addEventListener('mousedown', () => {
				this._zCounter += 1;
				win.style.zIndex = String(this._zCounter);
			});

			this._makeDraggable(win, hdr);
			win.appendChild(hdr);
			win.appendChild(body);
			return { win, hdr, body };
		};

		// Morrowind-style customizable floating panes: Inventory largest, center open
		this.vicinityCol = makeWindow('VICINITY (< 3.5m)', 'top:64px;left:18px;width:270px;height:340px;');
		this.bodyCol = makeWindow('EQUIPMENT & ANATOMY', 'top:64px;right:472px;width:310px;height:380px;');
		this.invCol = makeWindow('INVENTORY', 'top:64px;right:18px;width:440px;height:480px;');

		this.root.appendChild(this.vicinityCol.win);
		this.root.appendChild(this.bodyCol.win);
		this.root.appendChild(this.invCol.win);

		const footer = document.createElement('div');
		footer.textContent = '[TAB / I] Close   |   Drag Title Bars to Move / Corner to Resize   |   [DBL-CLICK / EQUIP] Wear   |   [G / DROP] Drop';
		footer.style.cssText = `
			position:fixed;bottom:10px;left:50%;transform:translateX(-50%);pointer-events:auto;
			background:rgba(10,12,16,0.90);border:1px solid rgba(196,174,128,0.35);
			padding:5px 12px;border-radius:4px;font-size:11px;color:#d8dee9;
		`;
		this.root.appendChild(footer);

		if (this.mountEl) {
			this.mountEl.appendChild(this.root);
		}
	}

	_makeDraggable(winEl, handleEl) {
		let dragging = false;
		let offX = 0;
		let offY = 0;

		handleEl.addEventListener('mousedown', (e) => {
			if (e.button !== 0) return;
			const rect = winEl.getBoundingClientRect();
			winEl.style.left = `${rect.left}px`;
			winEl.style.top = `${rect.top}px`;
			winEl.style.right = 'auto';
			winEl.style.bottom = 'auto';
			dragging = true;
			offX = e.clientX - rect.left;
			offY = e.clientY - rect.top;
			e.preventDefault();
		});

		window.addEventListener('mousemove', (e) => {
			if (!dragging) return;
			const maxX = Math.max(0, window.innerWidth - 80);
			const maxY = Math.max(0, window.innerHeight - 40);
			winEl.style.left = `${Math.max(0, Math.min(maxX, e.clientX - offX))}px`;
			winEl.style.top = `${Math.max(0, Math.min(maxY, e.clientY - offY))}px`;
		});

		window.addEventListener('mouseup', () => {
			dragging = false;
		});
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
				const targetH = this._hoveredItemHandle;
				this._hoveredItemHandle = CONFIG.NULL_ENTITY;
				this._lastStateSig = '';
				this.game.network.sendInventoryAction(3, targetH, 0);
			}
		}, { passive: false });
	}

	toggle() {
		this.setOpen(!this.isOpen);
	}

	setOpen(open) {
		this.isOpen = Boolean(open);
		this.root.style.display = this.isOpen ? 'block' : 'none';
		if (this.isOpen) {
			if (document.pointerLockElement === this.game.canvas) {
				document.exitPointerLock?.();
			}
			this._lastStateSig = '';
			this.refresh(true);
		} else if (!this.game.input.isMobileMode) {
			this.game.canvas.requestPointerLock?.();
		}
	}

	update() {
		if (!this.isOpen) return;
		this.refresh(false);
	}

	refresh(force) {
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

		// Build signature of equipped + carried + vicinity handles so DOM only rebuilds when state changes
		const equippedSet = new Set();
		let sig = `${localHandle}:${aid}:`;
		for (let s = 0; s !== scount; s++) {
			const eqH = ent.equippedEntity[lBase + s];
			if (eqH !== CONFIG.NULL_ENTITY) equippedSet.add(eqH);
			sig += `${eqH},`;
		}
		sig += '|';

		const carried = [];
		const vicinity = [];
		const px = ent.pos[localIdx * 3];
		const pz = ent.pos[localIdx * 3 + 2];

		for (let idx = 1; idx !== ent.highWaterMark; idx++) {
			const f = ent.flags[idx];
			if ((f & CONFIG.FLAG_ACTIVE) === 0) continue;
			const h = ent.getHandle(idx);
			if (ent.parentContainer[idx] === localHandle) {
				if (!equippedSet.has(h)) {
					carried.push(idx);
					sig += `c${h},`;
				}
			} else if ((f & CONFIG.FLAG_ITEM) !== 0 && (f & CONFIG.FLAG_ANATOMY) === 0 && ent.parentContainer[idx] === CONFIG.NULL_ENTITY) {
				const dist = Math.hypot(ent.pos[idx * 3] - px, ent.pos[idx * 3 + 2] - pz);
				if (3.5 >= dist) {
					vicinity.push(idx);
					sig += `v${h},`;
				}
			}
		}

		if (!force && sig === this._lastStateSig) return;
		this._lastStateSig = sig;

		// 1. Render Equipment Slots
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
				padding:6px 9px;background:rgba(255,255,255,0.04);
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

				btnWrap.appendChild(this._makeActionBtn('UNEQUIP', '#5e81ac', () => {
					this._lastStateSig = '';
					this.game.network.sendInventoryAction(2, eqHandle, s);
				}));
				btnWrap.appendChild(this._makeActionBtn('DROP', '#bf616a', () => {
					this._lastStateSig = '';
					this.game.network.sendInventoryAction(3, eqHandle, s);
				}));
				row.appendChild(btnWrap);
			}

			this.bodyCol.body.appendChild(row);
		}

		// 2. Render Carried Inventory Items (excluding currently equipped items)
		const cap = schema.containerSlots[aid] || 16;
		this.invCol.hdr.textContent = `INVENTORY (${carried.length} / ${cap} SLOTS)`;
		this.invCol.body.innerHTML = '';

		if (carried.length === 0) {
			const empty = document.createElement('div');
			empty.textContent = 'Pockets empty. Unequip gear or take items from Vicinity.';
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
						this._lastStateSig = '';
						this.game.network.sendInventoryAction(1, itemH, 0);
					}) : null,
					this._makeActionBtn('DROP', '#bf616a', () => {
						this._lastStateSig = '';
						this.game.network.sendInventoryAction(3, itemH, 0);
					})
				], () => {
					if (canEquip) {
						this._lastStateSig = '';
						this.game.network.sendInventoryAction(1, itemH, 0);
					}
				});
				this.invCol.body.appendChild(row);
			}
		}

		// 3. Render Vicinity Ground Items (< 3.5m)
		this.vicinityCol.body.innerHTML = '';
		if (vicinity.length === 0) {
			const none = document.createElement('div');
			none.textContent = 'No loose items nearby.';
			none.style.cssText = 'color:#616e88;font-size:12px;padding:8px;';
			this.vicinityCol.body.appendChild(none);
		} else {
			for (const idx of vicinity) {
				const itemH = ent.getHandle(idx);
				const iAid = ent.archetypeId[idx];
				const iMeta = schema.idToMeta[iAid] || {};

				const row = this._makeItemRow(itemH, iMeta, iAid, [
					this._makeActionBtn('TAKE', '#88c0d0', () => {
						this._lastStateSig = '';
						this.game.network.sendInteract(0, itemH);
					})
				], () => {
					this._lastStateSig = '';
					this.game.network.sendInteract(0, itemH);
				});
				this.vicinityCol.body.appendChild(row);
			}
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
		btn.onmousedown = (e) => {
			e.stopPropagation();
		};
		btn.onclick = (e) => {
			e.stopPropagation();
			onClick();
		};
		return btn;
	}
}
