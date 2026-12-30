/**
 * physicsClient.js
 * Client-side movement prediction, deterministic heightmap grounding,
 * input history ring buffer, and authoritative server reconciliation rewind/replay.
 * Matches services/app/physics_server.py bit-for-bit.
 */

import { CONFIG } from './configClient.js';

const HISTORY_SIZE = 128;

export class PhysicsClient {
	constructor(schema, entities, world) {
		this.schema = schema;
		this.entities = entities;
		this.world = world;

		this.history = new Array(HISTORY_SIZE);
		for (let i = 0; i !== HISTORY_SIZE; i++) {
			this.history[i] = {
				seq: 0,
				dt: 0,
				moveX: 0,
				moveY: 0,
				yaw: 0,
				pitch: 0,
				buttons: 0,
				speedMult: 1.0
			};
		}
		this.historyCount = 0;
	}

	recordAndPredict(localIdx, inputFrame) {
		if (0 >= localIdx) return;

		const speedMult = inputFrame.speedMult || 1.0;
		const slot = inputFrame.seq % HISTORY_SIZE;
		const rec = this.history[slot];
		rec.seq = inputFrame.seq;
		rec.dt = inputFrame.dt;
		rec.moveX = inputFrame.moveX;
		rec.moveY = inputFrame.moveY;
		rec.yaw = inputFrame.yaw;
		rec.pitch = inputFrame.pitch;
		rec.buttons = inputFrame.buttons;
		rec.speedMult = speedMult;
		if (HISTORY_SIZE > this.historyCount) {
			this.historyCount++;
		}

		this._stepSingleActor(
			localIdx,
			inputFrame.moveX,
			inputFrame.moveY,
			inputFrame.yaw,
			inputFrame.pitch,
			inputFrame.buttons,
			inputFrame.dt,
			speedMult
		);
	}

	reconcile(localIdx, ackSeq, authX, authY, authZ, authVx, authVy, authVz, latestSeq) {
		if (0 >= localIdx) return;

		const p3 = localIdx * 3;
		const predX = this.entities.pos[p3];
		const predY = this.entities.pos[p3 + 1];
		const predZ = this.entities.pos[p3 + 2];

		this.entities.pos[p3] = authX;
		this.entities.pos[p3 + 1] = authY;
		this.entities.pos[p3 + 2] = authZ;
		this.entities.vel[p3] = authVx;
		this.entities.vel[p3 + 1] = authVy;
		this.entities.vel[p3 + 2] = authVz;

		const startSeq = ackSeq + 1;
		const maxReplay = Math.min(HISTORY_SIZE - 1, Math.max(0, latestSeq - ackSeq));
		for (let i = 0; i !== maxReplay; i++) {
			const seq = startSeq + i;
			const rec = this.history[seq % HISTORY_SIZE];
			if (rec.seq === seq) {
				this._stepSingleActor(
					localIdx,
					rec.moveX,
					rec.moveY,
					rec.yaw,
					rec.pitch,
					rec.buttons,
					rec.dt,
					rec.speedMult
				);
			}
		}

		const curMult = Math.max(1.0, this.history[latestSeq % HISTORY_SIZE]?.speedMult || 1.0);
		const deadzone = 0.30 * curMult;
		const errX = this.entities.pos[p3] - predX;
		const errY = this.entities.pos[p3 + 1] - predY;
		const errZ = this.entities.pos[p3 + 2] - predZ;
		const errDist = Math.hypot(errX, errY, errZ);

		if (deadzone >= errDist) {
			this.entities.pos[p3] = predX;
			this.entities.pos[p3 + 1] = predY;
			this.entities.pos[p3 + 2] = predZ;
		} else {
			const alpha = errDist > 6.0 ? 0.5 : 0.12;
			this.entities.pos[p3] = predX + errX * alpha;
			this.entities.pos[p3 + 1] = predY + errY * alpha;
			this.entities.pos[p3 + 2] = predZ + errZ * alpha;
		}


	}

	// _stepSingleActor(idx, moveX, moveY, yaw, pitch, buttons, dt, speedMult = 1.0) {
	// 	let f = this.entities.flags[idx];
	// 	if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_DEAD) !== 0) return;

	// 	const y2 = idx * 2;
	// 	this.entities.yawPitch[y2] = yaw;
	// 	this.entities.yawPitch[y2 + 1] = Math.max(-1.52, Math.min(1.52, pitch));
	// 	this.entities.setYawQuaternion(idx, yaw, true);

	// 	const aid = this.entities.archetypeId[idx];
	// 	const baseSpeed = this.schema.moveSpeed[aid];
	// 	const locoFactor = this.entities.computeLocomotionFactor(idx);
	// 	let speed = baseSpeed * locoFactor * speedMult;

	// 	if ((buttons & CONFIG.BTN_SPRINT) !== 0 && locoFactor > 0.65) {
	// 		speed *= 1.55;
	// 	} else if ((buttons & CONFIG.BTN_CROUCH) !== 0) {
	// 		speed *= 0.50;
	// 	}

	// 	const mag = Math.hypot(moveX, moveY);
	// 	const nx = mag > 1.0 ? moveX / mag : moveX;
	// 	const ny = mag > 1.0 ? moveY / mag : moveY;

	// 	const sinY = Math.sin(yaw);
	// 	const cosY = Math.cos(yaw);
	// 	const fwdX = -sinY;
	// 	const fwdZ = -cosY;
	// 	const rightX = cosY;
	// 	const rightZ = -sinY;

	// 	const p3 = idx * 3;
	// 	let vx = (fwdX * ny + rightX * nx) * speed;
	// 	let vy = this.entities.vel[p3 + 1];
	// 	let vz = (fwdZ * ny + rightZ * nx) * speed;

	// 	if ((buttons & CONFIG.BTN_JUMP) !== 0 && (f & CONFIG.FLAG_GROUNDED) !== 0 && locoFactor > 0.35) {
	// 		vy = 8.4 * Math.max(0.5, locoFactor);
	// 		f &= ~CONFIG.FLAG_GROUNDED;
	// 	}

	// 	vy += CONFIG.GRAVITY * dt;

	// 	const nextX = this.entities.pos[p3] + vx * dt;
	// 	let nextY = this.entities.pos[p3 + 1] + vy * dt;
	// 	const nextZ = this.entities.pos[p3 + 2] + vz * dt;

	// 	const groundY = this.world.sampleHeightExact(nextX, nextZ);
	// 	if (groundY >= nextY) {
	// 		nextY = groundY;
	// 		vy = 0.0;
	// 		f |= CONFIG.FLAG_GROUNDED;
	// 		vx *= 0.82;
	// 		vz *= 0.82;
	// 		if (0.01 > Math.abs(vx)) vx = 0.0;
	// 		if (0.01 > Math.abs(vz)) vz = 0.0;
	// 	} else {
	// 		f &= ~CONFIG.FLAG_GROUNDED;
	// 	}

	// 	this.entities.pos[p3] = nextX;
	// 	this.entities.pos[p3 + 1] = nextY;
	// 	this.entities.pos[p3 + 2] = nextZ;
	// 	this.entities.vel[p3] = vx;
	// 	this.entities.vel[p3 + 1] = vy;
	// 	this.entities.vel[p3 + 2] = vz;
	// 	this.entities.flags[idx] = f;
	// }

	_stepSingleActor(idx, moveX, moveY, yaw, pitch, buttons, dt, speedMult = 1.0) {
		let f = this.entities.flags[idx];
		if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_DEAD) !== 0) return;

		const y2 = idx * 2;
		this.entities.yawPitch[y2] = yaw;
		this.entities.yawPitch[y2 + 1] = Math.max(-1.52, Math.min(1.52, pitch));
		this.entities.setYawQuaternion(idx, yaw, true);

		const aid = this.entities.archetypeId[idx];
		const baseSpeed = this.schema.moveSpeed[aid];
		const baseHh = this.schema.halfHeight[aid];
		const locoFactor = this.entities.computeLocomotionFactor(idx);
		let speed = baseSpeed * locoFactor * speedMult;

		if ((buttons & CONFIG.BTN_PRONE) !== 0) {
			f = (f | CONFIG.FLAG_PRONE) & ~CONFIG.FLAG_CROUCHING;
			speed *= 0.24;
			this.entities.bounds[y2 + 1] = baseHh * 0.28;
		} else if ((buttons & CONFIG.BTN_CROUCH) !== 0) {
			f = (f | CONFIG.FLAG_CROUCHING) & ~CONFIG.FLAG_PRONE;
			speed *= 0.50;
			this.entities.bounds[y2 + 1] = baseHh * 0.65;
		} else {
			f &= ~(CONFIG.FLAG_CROUCHING | CONFIG.FLAG_PRONE);
			this.entities.bounds[y2 + 1] = baseHh;
			if ((buttons & CONFIG.BTN_SPRINT) !== 0 && locoFactor > 0.65) {
				speed *= 1.55;
			}
		}

		const mag = Math.hypot(moveX, moveY);
		const nx = mag > 1.0 ? moveX / mag : moveX;
		const ny = mag > 1.0 ? moveY / mag : moveY;

		const sinY = Math.sin(yaw);
		const cosY = Math.cos(yaw);
		const fwdX = -sinY;
		const fwdZ = -cosY;
		const rightX = cosY;
		const rightZ = -sinY;

		const p3 = idx * 3;
		let vx = (fwdX * ny + rightX * nx) * speed;
		let vy = this.entities.vel[p3 + 1];
		let vz = (fwdZ * ny + rightZ * nx) * speed;

		if ((buttons & CONFIG.BTN_JUMP) !== 0 && (f & CONFIG.FLAG_GROUNDED) !== 0 && locoFactor > 0.35) {
			f &= ~(CONFIG.FLAG_CROUCHING | CONFIG.FLAG_PRONE | CONFIG.FLAG_GROUNDED);
			this.entities.bounds[y2 + 1] = baseHh;
			vy = 8.4 * Math.max(0.5, locoFactor);
		}

		vy += CONFIG.GRAVITY * dt;

		const oldY = this.entities.pos[p3 + 1];
		let nextX = this.entities.pos[p3] + vx * dt;
		let nextY = oldY + vy * dt;
		let nextZ = this.entities.pos[p3 + 2] + vz * dt;

		const rad = this.entities.bounds[y2] || 0.34;
		let surfY = -9999.0;
		let groundY = 0.0;

		if (this.world.activeInterior) {
			const room = this.world.activeInterior;
			const cosR = Math.cos(room.roomYaw);
			const sinR = Math.sin(room.roomYaw);
			const relX = nextX - room.anchorX;
			const relZ = nextZ - room.anchorZ;
			let lx = relX * cosR - relZ * sinR;
			let lz = relX * sinR + relZ * cosR;
			const limW = Math.max(0.5, room.iw - (rad + 0.36));
			const limD = Math.max(0.5, room.id - (rad + 0.36));

			lx = Math.max(-limW, Math.min(limW, lx));
			lz = Math.max(-limD, Math.min(limD, lz));
			nextX = room.anchorX + (lx * cosR + lz * sinR);
			nextZ = room.anchorZ + (-lx * sinR + lz * cosR);
			groundY = room.anchorY;
		} else {
			if (this.world.resolveSettlementCollisions) {
				const resolved = this.world.resolveSettlementCollisions(nextX, oldY, nextZ, rad);
				nextX = resolved[0];
				nextZ = resolved[1];
				surfY = resolved[2];
			}
			groundY = Math.max(this.world.sampleHeightExact(nextX, nextZ), surfY);
		}

		if (groundY >= nextY) {
			nextY = groundY;
			vy = 0.0;
			f |= CONFIG.FLAG_GROUNDED;
			vx *= 0.82;
			vz *= 0.82;
			if (0.01 > Math.abs(vx)) vx = 0.0;
			if (0.01 > Math.abs(vz)) vz = 0.0;
		} else {
			f &= ~CONFIG.FLAG_GROUNDED;
		}


		this.entities.pos[p3] = nextX;
		this.entities.pos[p3 + 1] = nextY;
		this.entities.pos[p3 + 2] = nextZ;
		this.entities.vel[p3] = vx;
		this.entities.vel[p3 + 1] = vy;
		this.entities.vel[p3 + 2] = vz;
		this.entities.flags[idx] = f;
	}


}
