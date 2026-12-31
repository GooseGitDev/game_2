
/**
 * networkClient.js
 * Zero-JSON binary WebSocket client using ArrayBuffer & little-endian DataView.
 * Matches services/app/network_server.py byte-for-byte.
 */

import { CONFIG } from './configClient.js';

export class NetworkClient {
	constructor(entities, world, physics) {
		this.entities = entities;
		this.world = world;
		this.physics = physics;

		this.ws = null;
		this.connected = false;
		this.worldTick = 0;
		this.localEntityHandle = CONFIG.NULL_ENTITY;
		this.rttMs = 0;
		this.bytesRx = 0;
		this.bytesTx = 0;

		this.onWelcome = null;
		this.onStatusChange = null;

		// Pre-allocated outbound buffers for zero-GC hot paths
		this._inputBuf = new ArrayBuffer(27);
		this._inputView = new DataView(this._inputBuf);


		this._interactBuf = new ArrayBuffer(20);
		this._interactView = new DataView(this._interactBuf);

		this._invBuf = new ArrayBuffer(13);
		this._invView = new DataView(this._invBuf);


		this._containerBuf = new ArrayBuffer(15);
		this._containerView = new DataView(this._containerBuf);

		this._pingBuf = new ArrayBuffer(13);
		this._pingView = new DataView(this._pingBuf);
	}

	connect(wsUrl, jwtToken) {
		if (this.ws) {
			this.ws.close();
		}

		this._setStatus('CONNECTING...');
		const ws = new WebSocket(wsUrl);
		ws.binaryType = 'arraybuffer';
		this.ws = ws;

		ws.onopen = () => {
			this.connected = true;
			this._setStatus('AUTHENTICATING...');
			this._sendAuth(jwtToken);
		};

		ws.onmessage = (event) => {
			if (event.data instanceof ArrayBuffer) {
				this.bytesRx += event.data.byteLength;
				this._handleBinaryFrame(event.data);
			}
		};

		ws.onclose = () => {
			this.connected = false;
			this._setStatus('DISCONNECTED');
		};

		ws.onerror = () => {
			this._setStatus('CONNECTION ERROR');
		};
	}

	_setStatus(text) {
		if (this.onStatusChange) {
			this.onStatusChange(text);
		}
	}

	_sendBytes(arrayBuffer) {
		if (this.ws && this.ws.readyState === WebSocket.OPEN) {
			this.ws.send(arrayBuffer);
			this.bytesTx += arrayBuffer.byteLength;
		}
	}

	_sendAuth(jwtToken) {
		const encoder = new TextEncoder();
		const jwtBytes = encoder.encode(jwtToken || '');
		const buf = new ArrayBuffer(7 + jwtBytes.length);
		const view = new DataView(buf);

		view.setUint8(0, CONFIG.OP_C_AUTH);
		view.setUint32(1, this.worldTick >>> 0, true);
		view.setUint16(5, jwtBytes.length, true);
		new Uint8Array(buf, 7).set(jwtBytes);

		this._sendBytes(buf);
	}

	sendInput(frame) {
		const v = this._inputView;
		const mx = Math.max(-127, Math.min(127, Math.round(frame.moveX * 127)));
		const my = Math.max(-127, Math.min(127, Math.round(frame.moveY * 127)));
		const speedDeci = Math.max(5, Math.min(250, Math.round((frame.speedMult || 1.0) * 10)));
		const relYaw = (frame.lookYaw !== undefined) ? (frame.lookYaw - frame.yaw) : 0.0;
		const headI8 = Math.max(-127, Math.min(127, Math.round((relYaw / 2.4) * 127)));

		v.setUint8(0, CONFIG.OP_C_INPUT);
		v.setUint32(1, this.worldTick >>> 0, true);
		v.setUint32(5, frame.seq >>> 0, true);
		v.setFloat32(9, frame.dt, true);
		v.setUint16(13, frame.buttons & 0xFFFF, true);
		v.setInt8(15, mx);
		v.setInt8(16, my);
		v.setFloat32(17, frame.yaw, true);
		v.setFloat32(21, frame.pitch, true);
		v.setUint8(25, speedDeci);
		v.setInt8(26, headI8);

		this._sendBytes(this._inputBuf);
	}



	sendInteract(actionType, targetHandle, chunkX = 0, chunkZ = 0, seedObjIdx = 0xFFFF) {
		const v = this._interactView;
		v.setUint8(0, CONFIG.OP_C_INTERACT);
		v.setUint32(1, this.worldTick >>> 0, true);
		v.setUint8(5, actionType & 0xFF);
		v.setUint32(6, targetHandle >>> 0, true);
		v.setInt32(10, chunkX | 0, true);
		v.setInt32(14, chunkZ | 0, true);
		v.setUint16(18, seedObjIdx & 0xFFFF, true);

		this._sendBytes(this._interactBuf);
	}

	sendInventoryAction(actionType, itemHandle, socketIdx = 0) {
		const v = this._invView;
		v.setUint8(0, CONFIG.OP_C_INVENTORY_ACTION);
		v.setUint32(1, this.worldTick >>> 0, true);
		v.setUint8(5, actionType & 0xFF);
		v.setUint32(6, itemHandle >>> 0, true);
		v.setUint8(10, socketIdx & 0xFF);
		v.setUint16(11, 0, true);
		this._sendBytes(this._invBuf);
	}

	sendDebugSpawn(archetypeId) {
		const buf = new ArrayBuffer(7);
		const v = new DataView(buf);
		v.setUint8(0, CONFIG.OP_C_DEBUG_SPAWN);
		v.setUint32(1, this.worldTick >>> 0, true);
		v.setUint16(5, archetypeId & 0xFFFF, true);
		this._sendBytes(buf);
	}

	sendDebugSetAge(targetHandle, ageYears) {
		const buf = new ArrayBuffer(15);
		const view = new DataView(buf);
		view.setUint8(0, CONFIG.OP_C_DEBUG_SPAWN);
		view.setUint32(1, this.worldTick >>> 0, true);
		view.setUint16(5, 0xFFFE, true);
		view.setUint32(7, targetHandle >>> 0, true);
		view.setFloat32(11, ageYears, true);
		this._sendBytes(buf);
	}

	sendDebugSetTimeOffset(offsetTicks) {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		const buf = new ArrayBuffer(11);
		const view = new DataView(buf);
		view.setUint8(0, CONFIG.OP_C_DEBUG_SPAWN);
		view.setUint32(1, this.worldTick >>> 0, true);
		view.setUint16(5, 0xFFFD, true);
		view.setInt32(7, offsetTicks | 0, true);
		this.ws.send(buf);
	}

	sendDebugSetJumpMult(jumpMult) {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		const buf = new ArrayBuffer(11);
		const view = new DataView(buf);
		view.setUint8(0, CONFIG.OP_C_DEBUG_SPAWN);
		view.setUint32(1, this.worldTick >>> 0, true);
		view.setUint16(5, 0xFFFC, true);
		view.setFloat32(7, jumpMult, true);
		this.ws.send(buf);
	}

	sendContainerOp(subOp, itemHandle, targetContainer, targetSocket = CONFIG.INVALID_LIMB_INDEX) {
		const v = this._containerView;
		v.setUint8(0, CONFIG.OP_C_CONTAINER_OP);
		v.setUint32(1, this.worldTick >>> 0, true);
		v.setUint8(5, subOp & 0xFF);
		v.setUint32(6, itemHandle >>> 0, true);
		v.setUint32(10, targetContainer >>> 0, true);
		v.setUint8(14, targetSocket & 0xFF);

		this._sendBytes(this._containerBuf);
	}

	sendPing() {
		const v = this._pingView;
		v.setUint8(0, CONFIG.OP_C_PING);
		v.setUint32(1, this.worldTick >>> 0, true);
		v.setFloat64(5, performance.now(), true);

		this._sendBytes(this._pingBuf);
	}

	_handleBinaryFrame(buf) {
		if (buf.byteLength < 5) return;
		const view = new DataView(buf);
		const op = view.getUint8(0);
		this.worldTick = view.getUint32(1, true);

		if (op === CONFIG.OP_S_WELCOME) {
			this._parseWelcome(view);
		} else if (op === CONFIG.OP_S_ENTITY_SPAWN) {
			this._parseEntitySpawn(view);
		} else if (op === CONFIG.OP_S_ENTITY_DESPAWN) {
			this._parseEntityDespawn(view);
		} else if (op === CONFIG.OP_S_SNAPSHOT_DELTA) {
			this._parseSnapshotDelta(view);
		} else if (op === CONFIG.OP_S_PONG) {
			const sentMs = view.getFloat64(5, true);
			this.rttMs = Math.max(0, performance.now() - sentMs);
		}
	}

	_parseWelcome(view) {
		if (view.byteLength < 37) return;
		const worldSeed = view.getUint32(5, true);
		const localHandle = view.getUint32(9, true);
		const spawnX = view.getFloat64(13, true);
		const spawnY = view.getFloat64(21, true);
		const spawnZ = view.getFloat64(29, true);

		this.localEntityHandle = localHandle;
		this.world.setWorldSeed(worldSeed);
		this._setStatus('ONLINE');

		if (this.onWelcome) {
			this.onWelcome({ worldSeed, localHandle, spawnX, spawnY, spawnZ });
		}
	}

	_parseEntitySpawn(view) {
		if (view.byteLength < 7) return;
		const count = view.getUint16(5, true);
		let off = 7;
		for (let i = 0; i < count; i++) {
			if (off + 70 > view.byteLength) break;

			const handle = view.getUint32(off, true);
			const aid = view.getUint16(off + 4, true);
			const fac = view.getUint16(off + 6, true);
			const flags = view.getUint32(off + 8, true);
			const px = view.getFloat64(off + 12, true);
			const py = view.getFloat64(off + 20, true);
			const pz = view.getFloat64(off + 28, true);
			const qx = view.getFloat32(off + 36, true);
			const qy = view.getFloat32(off + 40, true);
			const qz = view.getFloat32(off + 44, true);
			const qw = view.getFloat32(off + 48, true);
			const parent = view.getUint32(off + 52, true);
			const ageVal = view.getFloat32(off + 56, true);
			const nameSeed = view.getUint16(off + 60, true);
			const homeX = view.getFloat32(off + 62, true);
			const homeZ = view.getFloat32(off + 66, true);
			off += 70;

			const idx = this.entities.spawnWithHandle(handle, aid, px, py, pz, 0, fac, flags);
			if (idx !== 0) {
				this.entities.flags[idx] = flags;
				this.entities.parentContainer[idx] = parent;
				if (this.entities.age) {
					this.entities.age[idx] = ageVal > 0 ? ageVal : 26.0;
				}
				if (this.entities.homeX) {
					this.entities.homeX[idx] = homeX;
					this.entities.homeZ[idx] = homeZ;
				}
				if (nameSeed !== 0) {
					this.entities.seedObjIdx[idx] = nameSeed;
				} else if (this.entities.seedObjIdx[idx] === 0) {
					const sx = Math.round(px) | 0;
					const sz = Math.round(pz) | 0;
					let h = (Math.imul(sx, 374761393) + Math.imul(sz, 668265263) + Math.imul(aid, 1442695041)) >>> 0;
					h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
					this.entities.seedObjIdx[idx] = ((h ^ (h >>> 16)) & 0xFFFF) || 1;
				}
				const q4 = idx * 4;
				this.entities.rot[q4] = qx;
				this.entities.rot[q4 + 1] = qy;
				this.entities.rot[q4 + 2] = qz;
				this.entities.rot[q4 + 3] = qw;
			}


			const scount = view.getUint8(off);
			off += 1;
			const lBase = idx * CONFIG.MAX_LIMBS_PER_ARCHETYPE;

			for (let s = 0; s < scount; s++) {
				if (off + 13 > view.byteLength) break;
				const hp = view.getFloat32(off, true);
				const maxHp = view.getFloat32(off + 4, true);
				const lflags = view.getUint8(off + 8);
				const eqH = view.getUint32(off + 9, true);
				off += 13;

				if (idx !== 0 && s < CONFIG.MAX_LIMBS_PER_ARCHETYPE) {
					this.entities.limbHp[lBase + s] = hp;
					this.entities.limbMaxHp[lBase + s] = maxHp;
					this.entities.limbFlags[lBase + s] = lflags;
					this.entities.equippedEntity[lBase + s] = eqH;
				}
			}
		}
	}

	_parseEntityDespawn(view) {
		if (view.byteLength < 7) return;
		const count = view.getUint16(5, true);
		let off = 7;
		for (let i = 0; i < count; i++) {
			if (off + 4 > view.byteLength) break;
			const handle = view.getUint32(off, true);
			off += 4;
			this.entities.destroyByHandle(handle);
		}
	}

	_parseSnapshotDelta(view) {
		if (view.byteLength < 11) return;
		const ackSeq = view.getUint32(5, true);
		const count = view.getUint16(9, true);
		let off = 11;

		const localIdx = this.entities.resolveIndex(this.localEntityHandle);

		for (let i = 0; i < count; i++) {
			if (off + 6 > view.byteLength) break;
			const handle = view.getUint32(off, true);
			const mask = view.getUint16(off + 4, true);
			off += 6;

			const idx = this.entities.resolveIndex(handle);

			let px = 0, py = 0, pz = 0;
			let qx = 0, qy = 0, qz = 0, qw = 1;
			let vx = 0, vy = 0, vz = 0;

			if ((mask & CONFIG.DELTA_POS) !== 0) {
				px = view.getFloat64(off, true);
				py = view.getFloat64(off + 8, true);
				pz = view.getFloat64(off + 16, true);
				off += 24;
			}
			if ((mask & CONFIG.DELTA_ROT) !== 0) {
				qx = view.getFloat32(off, true);
				qy = view.getFloat32(off + 4, true);
				qz = view.getFloat32(off + 8, true);
				qw = view.getFloat32(off + 12, true);
				const headI8 = view.getInt8(off + 16);
				off += 17;
				if (idx !== 0 && idx !== localIdx) {
					this.entities.headRelYaw[idx] = (headI8 / 127.0) * 2.4;
				}
			}

			if ((mask & CONFIG.DELTA_VEL) !== 0) {
				vx = view.getFloat32(off, true);
				vy = view.getFloat32(off + 4, true);
				vz = view.getFloat32(off + 8, true);
				off += 12;
				if (idx !== 0 && idx !== localIdx) {
					const vp3 = idx * 3;
					this.entities.vel[vp3] = vx;
					this.entities.vel[vp3 + 1] = vy;
					this.entities.vel[vp3 + 2] = vz;
				}
			}

			if ((mask & CONFIG.DELTA_FLAGS) !== 0) {
				const flags = view.getUint32(off, true);
				const ageVal = view.getFloat32(off + 4, true);
				off += 8;
				if (idx !== 0) {
					if (this.entities.age && ageVal > 0) {
						this.entities.age[idx] = ageVal;
					}
					if (idx === localIdx) {
						const localMask = CONFIG.FLAG_CROUCHING | CONFIG.FLAG_PRONE | CONFIG.FLAG_GROUNDED;
						const localBits = this.entities.flags[idx] & localMask;
						this.entities.flags[idx] = ((flags & ~localMask) | localBits) >>> 0;
					} else {
						this.entities.flags[idx] = flags;
					}
				}
			}



			if ((mask & CONFIG.DELTA_LIMBS) !== 0) {
				const scount = view.getUint8(off);
				off += 1;
				const lBase = idx * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
				for (let s = 0; s < scount; s++) {
					const hp = view.getFloat32(off, true);
					const lf = view.getUint8(off + 4);
					off += 5;
					if (idx !== 0 && s < CONFIG.MAX_LIMBS_PER_ARCHETYPE) {
						this.entities.limbHp[lBase + s] = hp;
						this.entities.limbFlags[lBase + s] = lf;
					}
				}
			}
			if ((mask & CONFIG.DELTA_EQUIP) !== 0) {
				const scount = view.getUint8(off);
				off += 1;
				const lBase = idx * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
				for (let s = 0; s < scount; s++) {
					const eqH = view.getUint32(off, true);
					off += 4;
					if (idx !== 0 && s < CONFIG.MAX_LIMBS_PER_ARCHETYPE) {
						this.entities.equippedEntity[lBase + s] = eqH;
					}
				}
			}
			if ((mask & CONFIG.DELTA_CONTAINER) !== 0) {
				const parent = view.getUint32(off, true);
				const head = view.getUint32(off + 4, true);
				const cnt = view.getUint16(off + 8, true);
				off += 10;
				if (idx !== 0) {
					this.entities.parentContainer[idx] = parent;
					this.entities.containerHead[idx] = head;
					this.entities.containerCount[idx] = cnt;
				}
			}

			if (idx === 0) continue;

			if (idx === localIdx && (mask & CONFIG.DELTA_POS) !== 0) {
				const lp3 = localIdx * 3;
				const hasVel = (mask & CONFIG.DELTA_VEL) !== 0;
				this.physics.reconcile(
					localIdx,
					ackSeq,
					px, py, pz,
					hasVel ? vx : this.entities.vel[lp3],
					hasVel ? vy : this.entities.vel[lp3 + 1],
					hasVel ? vz : this.entities.vel[lp3 + 2],
					this.lastSentSeq || ackSeq
				);

			} else if ((mask & CONFIG.DELTA_POS) !== 0) {
				this.entities.pushNetworkTransform(
					idx,
					px, py, pz,
					(mask & CONFIG.DELTA_ROT) ? qx : this.entities.rot[idx * 4],
					(mask & CONFIG.DELTA_ROT) ? qy : this.entities.rot[idx * 4 + 1],
					(mask & CONFIG.DELTA_ROT) ? qz : this.entities.rot[idx * 4 + 2],
					(mask & CONFIG.DELTA_ROT) ? qw : this.entities.rot[idx * 4 + 3]
				);
			}
		}
	}
}


















// // static/js/app/networkClient.js (Sends Interact, Drop, Fire & Logs Shot Results)
// import { applyServerSnapshot } from './ecsRegistryClient.js';

// let socket = null;
// let pingInterval = null;

// export function connectSocket(registry) {
//     const protocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
//     const wsUrl = `${protocol}${window.location.host}/ws`;
//     const statusEl = document.getElementById('status');

//     socket = new WebSocket(wsUrl);

//     socket.onopen = () => {
//         registry.connected = true;
//         if (statusEl) {
//             statusEl.innerText = "Network Engine Status: Secured 3D WebSocket Connected!";
//             statusEl.style.color = "#00ffcc";
//         }
//         socket.send(JSON.stringify({
//             type: "AUTH",
//             userId: registry.auth?.userId || null,
//             token: registry.auth?.token || null
//         }));

//         pingInterval = setInterval(() => {
//             if (socket && socket.readyState === WebSocket.OPEN) {
//                 socket.send(JSON.stringify({ type: "PING", t: performance.now() }));
//             }
//         }, 2000);
//     };

//     socket.onmessage = (event) => {
//         const data = JSON.parse(event.data);
//         if (data.type === "WELCOME") {
//             registry.localId = String(data.id);
//             if (data.seed !== undefined) registry.seed = data.seed;
//         } else if (data.type === "STATE") {
//             applyServerSnapshot(registry, data.entities);
//         } else if (data.type === "SHOT") {
//             registry.lastShot = data;
//             registry.shotTracers.push({ start: data.start, end: data.end, hit: data.hitId !== null, expires: performance.now() + 1500 });
//         } else if (data.type === "PONG") {
//             registry.pingMs = Math.round(performance.now() - data.t);
//         }
//     };

//     socket.onclose = () => {
//         registry.connected = false;
//         clearInterval(pingInterval);
//         if (statusEl) {
//             statusEl.innerText = "Network Engine Status: Closed Connection Event Pipeline.";
//             statusEl.style.color = "#ff3333";
//         }
//     };
// }

// export function sendNetworkActions(registry, aimRay) {
//     if (!socket || socket.readyState !== WebSocket.OPEN) return;

//     const packet = {
//         type: "INPUT",
//         mx: Number(registry.input.moveX.toFixed(2)),
//         mz: Number(registry.input.moveZ.toFixed(2)),
//         yaw: Number(registry.cameraYaw.toFixed(3)),
//         pitch: Number(registry.cameraPitch.toFixed(3)),
//         sprint: registry.input.sprint
//     };
//     const serialized = JSON.stringify(packet);
//     if (serialized !== registry.lastSentPacket) {
//         registry.lastSentPacket = serialized;
//         socket.send(serialized);
//     }

//     const ev = registry.input.events;
//     if (ev.interactTap || ev.interactHold) {
//         socket.send(JSON.stringify({
//             type: "INTERACT",
//             mode: ev.interactHold ? "hold" : "tap",
//             targetId: registry.aimTarget?.id || null
//         }));
//     }
//     if (ev.dropHold) {
//         socket.send(JSON.stringify({ type: "DROP" }));
//     }
//     if (ev.fireTrigger && aimRay) {
//         socket.send(JSON.stringify({ type: "FIRE", origin: aimRay.origin, dir: aimRay.dir }));
//     }
// }
