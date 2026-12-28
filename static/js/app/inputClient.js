/**
 * inputClient.js
 * Unified PC (PointerLock + Keyboard + Mouse) and Mobile/Mouse Virtual Gamepad input module.
 * Implements clean DayZ-style single-key bindings with short/long press stance control.
 */

import { CONFIG } from './configClient.js';

const KEY_TO_BTN = Object.freeze({
	Space: CONFIG.BTN_JUMP,
	KeyE: CONFIG.BTN_INTERACT,
	Tab: CONFIG.BTN_INVENTORY,
	ShiftLeft: CONFIG.BTN_SPRINT,
	ArrowUp: CONFIG.BTN_DPAD_UP,
	ArrowDown: CONFIG.BTN_DPAD_DOWN,
	ArrowLeft: CONFIG.BTN_DPAD_LEFT,
	ArrowRight: CONFIG.BTN_DPAD_RIGHT,
	Escape: CONFIG.BTN_START,
	KeyM: CONFIG.BTN_SELECT
});

export class InputClient {
	constructor(canvas, mountEl) {
		this.canvas = canvas;
		this.mountEl = mountEl;

		this.seq = 0;
		this.bodyYaw = 0.0;
		this.lookYaw = 0.0;
		this.pitch = 0.0;
		this.isFreeLooking = false;

		// DayZ Stance State: 'stand' | 'crouch' | 'prone'
		this.stance = 'stand';
		this._cPressTime = 0;
		this._cHandledLong = false;

		this.mouseSensitivity = 0.0022;
		this.stickLookSensitivity = 2.4;

		this._keysDown = new Set();
		this._mouseButtons = 0;
		this._touchButtons = 0;

		this._leftStick = { active: false, id: null, cx: 0, cy: 0, dx: 0, dy: 0 };
		this._rightStick = { active: false, id: null, cx: 0, cy: 0, dx: 0, dy: 0 };

		this.isMobileMode = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
		this.overlayRoot = null;

		this._bindBrowserLockdown();
		this._bindDesktopEvents();
		this._buildMobileOverlay();
		this.setMobileOverlayVisible(this.isMobileMode);
	}

	_bindBrowserLockdown() {
		window.addEventListener('contextmenu', (e) => e.preventDefault(), { passive: false });
		window.addEventListener('wheel', (e) => {
			if (e.ctrlKey) e.preventDefault();
		}, { passive: false });
		document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
		document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });
	}

	_bindDesktopEvents() {
		this.canvas.addEventListener('click', () => {
			if (!this.isMobileMode && document.pointerLockElement !== this.canvas) {
				this.canvas.requestPointerLock?.();
			}
		});

		document.addEventListener('mousemove', (e) => {
			if (document.pointerLockElement === this.canvas) {
				const dYaw = e.movementX * this.mouseSensitivity;
				this.lookYaw -= dYaw;
				if (!this.isFreeLooking) {
					this.bodyYaw = this.lookYaw;
				} else {
					const diff = this.lookYaw - this.bodyYaw;
					const maxTurn = 2.35;
					if (diff > maxTurn) this.lookYaw = this.bodyYaw + maxTurn;
					if (-maxTurn > diff) this.lookYaw = this.bodyYaw - maxTurn;
				}
				this.pitch -= e.movementY * this.mouseSensitivity;
				this.pitch = Math.max(-1.52, Math.min(1.52, this.pitch));
			}
		});

		window.addEventListener('mousedown', (e) => {
			if (e.target !== this.canvas && document.pointerLockElement !== this.canvas) return;
			if (e.button === 0) this._mouseButtons |= CONFIG.BTN_PRIMARY;
			if (e.button === 2) this._mouseButtons |= CONFIG.BTN_BLOCK;
		});


		window.addEventListener('mouseup', (e) => {
			if (e.button === 0) this._mouseButtons &= ~CONFIG.BTN_PRIMARY;
			if (e.button === 2) this._mouseButtons &= ~CONFIG.BTN_BLOCK;
		});

		window.addEventListener('keydown', (e) => {
			if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'AltLeft'].includes(e.code)) {
				e.preventDefault();
			}
			if (e.repeat) return;

			this._keysDown.add(e.code);

			// DayZ Free-Look: Left Alt
			if (e.code === 'AltLeft') {
				this.isFreeLooking = true;
			}

			// DayZ Stance: C (short tap = crouch toggle, long hold >= 300ms = prone)
			if (e.code === 'KeyC') {
				this._cPressTime = performance.now();
				this._cHandledLong = false;
			}

			// Direct Prone toggle: Z
			if (e.code === 'KeyZ') {
				this.stance = this.stance === 'prone' ? 'stand' : 'prone';
			}

			// Jump / Stand up: Space
			if (e.code === 'Space') {
				if (this.stance !== 'stand') {
					this.stance = 'stand';
				}
			}

			// Sprint automatically stands you up from crouch/prone
			if (e.code === 'ShiftLeft' && this.stance !== 'stand') {
				this.stance = 'stand';
			}
		}, { passive: false });

		window.addEventListener('keyup', (e) => {
			this._keysDown.delete(e.code);

			if (e.code === 'AltLeft') {
				this.isFreeLooking = false;
				this.lookYaw = this.bodyYaw;
			}

			if (e.code === 'KeyC') {
				if (!this._cHandledLong && this._cPressTime > 0) {
					this.stance = this.stance === 'crouch' ? 'stand' : 'crouch';
				}
				this._cPressTime = 0;
				this._cHandledLong = false;
			}
		});

		window.addEventListener('blur', () => {
			this._keysDown.clear();
			this._mouseButtons = 0;
			this._touchButtons = 0;
			this.isFreeLooking = false;
			this.lookYaw = this.bodyYaw;
			this._cPressTime = 0;
		});
	}

	setMobileOverlayVisible(visible) {
		this.isMobileMode = Boolean(visible);
		if (this.overlayRoot) {
			this.overlayRoot.style.display = this.isMobileMode ? 'block' : 'none';
		}
	}

	_buildMobileOverlay() {
		if (!this.mountEl) return;

		const root = document.createElement('div');
		root.style.cssText = 'position:fixed;inset:0;pointer-events:none;font-family:monospace;';

		const makeBtn = (label, btnMask, cssText, onTap = null) => {
			const el = document.createElement('div');
			el.textContent = label;
			el.style.cssText = `
				position:absolute;pointer-events:auto;display:flex;align-items:center;justify-content:center;
				background:rgba(20,25,34,0.52);border:1px solid rgba(255,255,255,0.28);color:#e5e9f0;
				font-size:11px;font-weight:bold;border-radius:8px;touch-action:none;cursor:pointer;${cssText}
			`;
			const press = (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (onTap) onTap();
				else this._touchButtons |= btnMask;
				el.style.background = 'rgba(94,129,172,0.75)';
			};
			const release = (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (!onTap) this._touchButtons &= ~btnMask;
				el.style.background = 'rgba(20,25,34,0.52)';
			};
			el.addEventListener('touchstart', press, { passive: false });
			el.addEventListener('touchend', release, { passive: false });
			el.addEventListener('touchcancel', release, { passive: false });
			el.addEventListener('mousedown', press);
			el.addEventListener('mouseup', release);
			el.addEventListener('mouseleave', release);
			return el;
		};

		root.appendChild(makeBtn('L2', CONFIG.BTN_SECONDARY, 'top:14px;left:14px;width:54px;height:34px;'));
		root.appendChild(makeBtn('L1', CONFIG.BTN_SPRINT, 'top:54px;left:14px;width:54px;height:34px;'));
		root.appendChild(makeBtn('R2', CONFIG.BTN_PRIMARY, 'top:14px;right:14px;width:54px;height:34px;'));
		root.appendChild(makeBtn('R1', CONFIG.BTN_BLOCK, 'top:54px;right:14px;width:54px;height:34px;'));

		root.appendChild(makeBtn('SEL', CONFIG.BTN_SELECT, 'top:14px;left:calc(50% - 62px);width:54px;height:28px;'));
		root.appendChild(makeBtn('STR', CONFIG.BTN_START, 'top:14px;left:calc(50% + 8px);width:54px;height:28px;'));

		root.appendChild(makeBtn('▲', CONFIG.BTN_DPAD_UP, 'bottom:164px;left:52px;width:36px;height:36px;'));
		root.appendChild(makeBtn('▼', CONFIG.BTN_DPAD_DOWN, 'bottom:108px;left:52px;width:36px;height:36px;'));
		root.appendChild(makeBtn('◀', CONFIG.BTN_DPAD_LEFT, 'bottom:136px;left:16px;width:36px;height:36px;'));
		root.appendChild(makeBtn('▶', CONFIG.BTN_DPAD_RIGHT, 'bottom:136px;left:88px;width:36px;height:36px;'));

		root.appendChild(makeBtn('N', CONFIG.BTN_INVENTORY, 'bottom:164px;right:52px;width:38px;height:38px;border-radius:50%;'));
		root.appendChild(makeBtn('S', CONFIG.BTN_JUMP, 'bottom:108px;right:52px;width:38px;height:38px;border-radius:50%;'));
		root.appendChild(makeBtn('W', CONFIG.BTN_INTERACT, 'bottom:136px;right:88px;width:38px;height:38px;border-radius:50%;'));
		root.appendChild(makeBtn('E', 0, 'bottom:136px;right:16px;width:38px;height:38px;border-radius:50%;', () => {
			this.stance = this.stance === 'stand' ? 'crouch' : (this.stance === 'crouch' ? 'prone' : 'stand');
		}));

		root.appendChild(this._createAnalogStick(this._leftStick, 'bottom:16px;left:22px;'));
		root.appendChild(this._createAnalogStick(this._rightStick, 'bottom:16px;right:22px;'));

		this.mountEl.appendChild(root);
		this.overlayRoot = root;
	}

	_createAnalogStick(stickState, posCss) {
		const base = document.createElement('div');
		base.style.cssText = `
			position:absolute;width:88px;height:88px;border-radius:50%;pointer-events:auto;
			background:rgba(20,25,34,0.42);border:1px solid rgba(255,255,255,0.26);touch-action:none;cursor:grab;${posCss}
		`;
		const knob = document.createElement('div');
		knob.style.cssText = `
			position:absolute;top:24px;left:24px;width:40px;height:40px;border-radius:50%;
			background:rgba(136,192,208,0.65);pointer-events:none;
		`;
		base.appendChild(knob);

		const maxRad = 34;
		const startDrag = (id, clientX, clientY) => {
			const rect = base.getBoundingClientRect();
			stickState.active = true;
			stickState.id = id;
			stickState.cx = rect.left + rect.width * 0.5;
			stickState.cy = rect.top + rect.height * 0.5;
			updateDrag(clientX, clientY);
		};

		const updateDrag = (clientX, clientY) => {
			let ox = clientX - stickState.cx;
			let oy = clientY - stickState.cy;
			const dist = Math.hypot(ox, oy);
			if (dist > maxRad) {
				ox = (ox / dist) * maxRad;
				oy = (oy / dist) * maxRad;
			}
			stickState.dx = ox / maxRad;
			stickState.dy = -oy / maxRad;
			knob.style.transform = `translate(${ox}px, ${oy}px)`;
		};

		const endDrag = () => {
			stickState.active = false;
			stickState.id = null;
			stickState.dx = 0;
			stickState.dy = 0;
			knob.style.transform = 'translate(0px, 0px)';
		};

		base.addEventListener('touchstart', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const t = e.changedTouches[0];
			startDrag(t.identifier, t.clientX, t.clientY);
		}, { passive: false });

		base.addEventListener('touchmove', (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (!stickState.active) return;
			for (let i = 0; i !== e.changedTouches.length; i++) {
				const t = e.changedTouches[i];
				if (t.identifier === stickState.id) {
					updateDrag(t.clientX, t.clientY);
				}
			}
		}, { passive: false });

		const onTouchEnd = (e) => {
			e.preventDefault();
			e.stopPropagation();
			endDrag();
		};
		base.addEventListener('touchend', onTouchEnd, { passive: false });
		base.addEventListener('touchcancel', onTouchEnd, { passive: false });

		base.addEventListener('mousedown', (e) => {
			e.preventDefault();
			e.stopPropagation();
			startDrag('mouse', e.clientX, e.clientY);
		});
		window.addEventListener('mousemove', (e) => {
			if (stickState.active && stickState.id === 'mouse') {
				updateDrag(e.clientX, e.clientY);
			}
		});
		window.addEventListener('mouseup', () => {
			if (stickState.active && stickState.id === 'mouse') {
				endDrag();
			}
		});

		return base;
	}

	pollInputFrame(dt) {
		this.seq = (this.seq + 1) >>> 0;

		// Check if C has been held >= 300ms for DayZ Prone transition
		if (this._cPressTime > 0 && !this._cHandledLong) {
			if (performance.now() - this._cPressTime >= 300) {
				this.stance = this.stance === 'prone' ? 'stand' : 'prone';
				this._cHandledLong = true;
			}
		}

		if (this._rightStick.active) {
			this.lookYaw -= this._rightStick.dx * this.stickLookSensitivity * dt;
			if (!this.isFreeLooking) {
				this.bodyYaw = this.lookYaw;
			}
			this.pitch += this._rightStick.dy * this.stickLookSensitivity * dt;
			this.pitch = Math.max(-1.52, Math.min(1.52, this.pitch));
		}

		let moveX = this._leftStick.dx;
		let moveY = this._leftStick.dy;
		if (this._keysDown.has('KeyA')) moveX -= 1.0;
		if (this._keysDown.has('KeyD')) moveX += 1.0;
		if (this._keysDown.has('KeyW')) moveY += 1.0;
		if (this._keysDown.has('KeyS')) moveY -= 1.0;

		moveX = Math.max(-1.0, Math.min(1.0, moveX));
		moveY = Math.max(-1.0, Math.min(1.0, moveY));

		let buttons = this._mouseButtons | this._touchButtons;
		for (const code of this._keysDown) {
			const mask = KEY_TO_BTN[code];
			if (mask) buttons |= mask;
		}

		if (this.stance === 'crouch') {
			buttons |= CONFIG.BTN_CROUCH;
		} else if (this.stance === 'prone') {
			buttons |= CONFIG.BTN_PRONE;
		}

		return {
			seq: this.seq,
			dt,
			moveX,
			moveY,
			yaw: this.bodyYaw,
			lookYaw: this.lookYaw,
			pitch: this.pitch,
			buttons: buttons & 0xFFFF
		};
	}
}
