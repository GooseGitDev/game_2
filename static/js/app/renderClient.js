/**
 * renderClient.js
 * Three.js WebGLRenderer, worldTick-driven day/night sky & sun lighting,
 * data-driven hierarchical skeletal socket rig builder with per-socket tapered meshes,
 * skin/tunic color variation, and smooth stance-blended multi-joint IK/FK animation solver.
 */

import * as THREE from 'three';
import { CONFIG } from './configClient.js';
import { computeAgeMorph } from './mathClient.js';

export class RenderClient {
	constructor(canvas, schema, entities, preloader, world) {
		this.canvas = canvas;
		this.schema = schema;
		this.entities = entities;
		this.preloader = preloader;
		this.world = world;

		this.renderer = new THREE.WebGLRenderer({
			canvas: this.canvas,
			antialias: true,
			powerPreference: 'high-performance'
		});
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		this.renderer.setSize(window.innerWidth, window.innerHeight, false);
		this.renderer.shadowMap.enabled = true;
		this.renderer.shadowMap.type = THREE.BasicShadowMap;

		this.scene = new THREE.Scene();
		this.scene.background = new THREE.Color(0x7c96ab);
		this.scene.fog = new THREE.FogExp2(0x7c96ab, 0.0055);
		this._baseFogDensity = 0.0055;

		this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.08, 450);
		this.camera.rotation.order = 'YXZ';

		this.hemiLight = new THREE.HemisphereLight(0xdce8f2, 0x3b352e, 0.75);
		this.scene.add(this.hemiLight);

		this.sunLight = new THREE.DirectionalLight(0xfff1d6, 1.45);
		this.sunLight.position.set(60, 120, 40);
		this.scene.add(this.sunLight);
		this.scene.add(this.sunLight.target);

		this.rigs = new Map();
		this._tmpVec = new THREE.Vector3();
		this._animTime = 0.0;

		window.addEventListener('resize', () => this.onResize());
	}

	onResize() {
		const w = window.innerWidth;
		const h = window.innerHeight || 1;
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this.renderer.setSize(w, h, false);
	}

	getDayFraction(worldTick) {
		const sub = CONFIG.WORLD_SUBTICKS_PER_DAY;
		const off = this.timeOffsetTicks || 0;
		const wrapped = (((worldTick + 18000 + off) % sub) + sub) % sub;
		return wrapped / sub;
	}

	getFormattedClock(worldTick) {
		const frac = this.getDayFraction(worldTick);
		const totalMins = Math.floor(frac * 24 * 60);
		const hh = Math.floor(totalMins / 60) % 24;
		const mm = totalMins % 60;
		const ampm = hh >= 12 ? 'PM' : 'AM';
		const h12 = (hh % 12) === 0 ? 12 : (hh % 12);
		return `${String(h12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${ampm}`;
	}

	updateSkyAndLighting(worldTick, camLocalPos) {
		const dayFrac = this.getDayFraction(worldTick);
		const sunAngle = (dayFrac - 0.25) * Math.PI * 2.0;
		const sunHeight = Math.sin(sunAngle);
		const sunHoriz = Math.cos(sunAngle);

		this.sunLight.position.set(
			camLocalPos.x + sunHoriz * 95.0,
			camLocalPos.y + Math.max(8.0, sunHeight * 120.0),
			camLocalPos.z + 35.0
		);
		this.sunLight.target.position.copy(camLocalPos);

		const dayFactor = Math.max(0.06, Math.min(1.0, (sunHeight + 0.22) * 1.15));
		// Golden hour warmth near horizon (-0.18 < sunHeight < 0.25)
		const twilight = Math.max(0.0, 1.0 - Math.abs(sunHeight - 0.03) * 4.2);

		this.sunLight.intensity = dayFactor * 1.55;
		this.sunLight.color.setRGB(
			1.0,
			0.95 - twilight * 0.28,
			0.88 - twilight * 0.45
		);
		this.hemiLight.intensity = 0.16 + dayFactor * 0.68;

		const camWorldY = camLocalPos.y + this.world.floatingOrigin[1];
		if (this.world.activeInterior && this.world.activeInterior.useOffset) {
			this.scene.background.setRGB(0.03, 0.03, 0.04);
			this.scene.fog.color.setRGB(0.03, 0.03, 0.04);
			this.scene.fog.density = this._baseFogDensity;
		} else if (0.0 > camWorldY) {
			this.scene.background.setRGB(0.05, 0.19, 0.28);
			this.scene.fog.color.setRGB(0.05, 0.19, 0.28);
			this.scene.fog.density = Math.max(this._baseFogDensity, 0.032);
		} else {
			const r = 0.03 + dayFactor * 0.44 + twilight * 0.28;
			const g = 0.04 + dayFactor * 0.53 + twilight * 0.11;
			const b = 0.09 + dayFactor * 0.59 - twilight * 0.04;
			this.scene.background.setRGB(r, g, b);
			this.scene.fog.color.setRGB(r, g, b);
			this.scene.fog.density = this._baseFogDensity;
		}
	}





	_createEntityRig(idx) {
		const aid = this.entities.archetypeId[idx];
		const meta = this.schema.idToMeta[aid] || {};
		const vis = meta.visual || {};
		const baseMat = this.preloader.getArchetypeMaterial(aid);

		// const isHumanoid18 = (aid === 1 || aid === 10);
		const isHumanoid18 = Boolean(meta && Array.isArray(meta.taxonomy) && meta.taxonomy.includes('humanoid'));
		const isFemale = Boolean(meta && meta.key && meta.key.includes('female'));

		let skinMat = baseMat;
		let clothMat = baseMat;

		if (isHumanoid18) {
			const h = this.entities.getHandle(idx);
			const skinPalette = [0xebd0b9, 0xdcb08e, 0xc68e68, 0xa86f4b, 0x825134, 0x593622];
			const clothPalette = [0x4a433b, 0x3b444b, 0x52483c, 0x3e4a3d, 0x4f3b44];
			const skinHex = skinPalette[(h >>> 0) % skinPalette.length];
			const clothHex = clothPalette[((h >>> 4) + aid) % clothPalette.length];
			const grain = this.preloader.textures.get('tex_noise_grain') || null;
			skinMat = new THREE.MeshStandardMaterial({ color: skinHex, roughness: 0.72, metalness: 0.03, map: grain });
			clothMat = new THREE.MeshStandardMaterial({ color: clothHex, roughness: 0.90, metalness: 0.02, map: grain });
		}

		const root = new THREE.Group();
		const scount = this.schema.socketCount[aid];
		const sockets = new Array(scount);
		const limbMeshes = new Array(scount).fill(null);
		const equipMeshes = new Array(scount).fill(null);

		if (scount > 0) {
			const stride = CONFIG.MAX_LIMBS_PER_ARCHETYPE;
			const sBase = aid * stride;

			for (let s = 0; s !== scount; s++) {
				const pivot = new THREE.Group();
				const vIdx = (sBase + s) * 3;
				pivot.position.set(
					this.schema.socketOffset[vIdx],
					this.schema.socketOffset[vIdx + 1],
					this.schema.socketOffset[vIdx + 2]
				);

				const sockShape = (this.schema.socketShapes && this.schema.socketShapes[sBase + s]) || 'limb_box';
				if (sockShape !== 'none') {
					const geo = this.preloader.geometries.get(`geom_${sockShape}`) || this.preloader.geometries.get('geom_limb_box');
					const mesh = new THREE.Mesh(geo, isHumanoid18 ? skinMat : baseMat);
					mesh.scale.set(
						this.schema.socketSize[vIdx],
						this.schema.socketSize[vIdx + 1],
						this.schema.socketSize[vIdx + 2]
					);
					mesh.castShadow = true;
					mesh.receiveShadow = true;
					pivot.add(mesh);
					limbMeshes[s] = mesh;

					// Base cloth undergarments on pelvis & female chest when unarmored
					if (isHumanoid18 && s === 0) {
						const wrapGeo = (aid === 12)
							? new THREE.CylinderGeometry(0.47, 0.56, 1.35, 10)
							: new THREE.CylinderGeometry(0.47, 0.49, 1.04, 10);
						wrapGeo.rotateY(Math.PI * 0.25);
						const wrapMesh = new THREE.Mesh(wrapGeo, clothMat);
						wrapMesh.scale.set(
							this.schema.socketSize[vIdx],
							this.schema.socketSize[vIdx + 1],
							this.schema.socketSize[vIdx + 2]
						);
						if (aid === 12) {
							wrapMesh.position.y = -0.02;
						}
						pivot.add(wrapMesh);
					// } else if ((aid === 10 || aid === 12) && s === 2) {
					} else if (isFemale && s === 2) {
						const bandGeo = new THREE.CylinderGeometry(0.50, 0.45, 0.36, 10);
						bandGeo.rotateY(Math.PI * 0.25);
						const bandMesh = new THREE.Mesh(bandGeo, clothMat);
						bandMesh.scale.set(
							this.schema.socketSize[vIdx],
							this.schema.socketSize[vIdx + 1],
							this.schema.socketSize[vIdx + 2]
						);
						bandMesh.position.y = 0.02;
						pivot.add(bandMesh);
					}
				}

				sockets[s] = pivot;
			}

			for (let s = 0; s !== scount; s++) {
				const parentIdx = this.schema.socketParent[sBase + s];
				if (parentIdx >= 0 && scount > parentIdx) {
					sockets[parentIdx].add(sockets[s]);
				} else {
					root.add(sockets[s]);
				}
			}
		} else {
			const shapeKey = `geom_${vis.shape || 'limb_box'}`;
			const geo = this.preloader.geometries.get(shapeKey) || this.preloader.geometries.get('geom_limb_box');
			const mesh = new THREE.Mesh(geo, baseMat);
			mesh.castShadow = true;
			mesh.receiveShadow = true;
			root.add(mesh);
		}

		return {
			aid,
			root,
			sockets,
			limbMeshes,
			equipMeshes,
			equipHandles: new Uint32Array(scount),
			crouchBlend: 0.0,
			proneBlend: 0.0,
			airBlend: 0.0,
			swingProgress: 0.0,
			wasSwinging: false
		};
	}


	syncEntities(dt, localPlayerIdx, worldTick, camState) {
		this._animTime = (Number.isFinite(this._animTime) ? this._animTime : 0.0) + Math.min(0.1, Math.max(0.0, dt));
		const hwm = this.entities.highWaterMark;
		const flagsArr = this.entities.flags;

		const { isFirstPerson, freeCamActive, lookYaw, lookPitch } = camState;

		for (const [idx, rig] of this.rigs.entries()) {
			const f = flagsArr[idx];
			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_RENDERABLE) === 0 || this.entities.parentContainer[idx] !== CONFIG.NULL_ENTITY) {
				this.scene.remove(rig.root);
				this.rigs.delete(idx);
			}
		}

		const localInSkyCell = localPlayerIdx > 0 && this.entities.pos[localPlayerIdx * 3 + 1] > 1000.0;

		for (let idx = 1; idx !== hwm; idx++) {
			const f = flagsArr[idx];
			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_RENDERABLE) === 0) continue;
			if (this.entities.parentContainer[idx] !== CONFIG.NULL_ENTITY) continue;

			let rig = this.rigs.get(idx);
			if (rig && rig.aid !== this.entities.archetypeId[idx]) {
				this.scene.remove(rig.root);
				rig = null;
			}
			if (!rig) {
				rig = this._createEntityRig(idx);
				this.rigs.set(idx, rig);
				this.scene.add(rig.root);
			}
			rig.root.visible = true;

			const p3 = idx * 3;
			const q4 = idx * 4;
			const wx = this.entities.pos[p3];
			const wy = this.entities.pos[p3 + 1];
			if (localInSkyCell && 1000.0 > wy) {
				if (rig) rig.root.visible = false;
				continue;
			}

			const wz = this.entities.pos[p3 + 2];
			const isGrounded = (f & CONFIG.FLAG_GROUNDED) !== 0;
			const isDeadOrSleeper = (f & (CONFIG.FLAG_DEAD | CONFIG.FLAG_SLEEPER)) !== 0;
			const isSwimming = !isDeadOrSleeper && !isGrounded && -0.35 > wy;

			const blendRate = Math.min(1.0, dt * 6.5);
			const targetProne = (!isSwimming && (f & (CONFIG.FLAG_DEAD | CONFIG.FLAG_SLEEPER | CONFIG.FLAG_PRONE)) !== 0) ? 1.0 : 0.0;
			const targetCrouch = (targetProne === 0.0 && !isSwimming && (f & CONFIG.FLAG_CROUCHING) !== 0) ? 1.0 : 0.0;
			const targetSwim = isSwimming ? 1.0 : 0.0;
			const targetAir = (targetProne === 0.0 && !isSwimming && !isGrounded) ? 1.0 : 0.0;

			rig.proneBlend += (targetProne - rig.proneBlend) * blendRate;
			rig.crouchBlend += (targetCrouch - rig.crouchBlend) * blendRate;
			rig.swimBlend = (rig.swimBlend || 0.0) + (targetSwim - (rig.swimBlend || 0.0)) * blendRate;
			rig.airBlend += (targetAir - rig.airBlend) * Math.min(1.0, dt * 10.0);

			this.world.worldToLocal(wx, wy, wz, this._tmpVec);
			rig.root.position.copy(this._tmpVec);
			rig.root.quaternion.set(
				this.entities.rot[q4],
				this.entities.rot[q4 + 1],
				this.entities.rot[q4 + 2],
				this.entities.rot[q4 + 3]
			);

			if ((f & CONFIG.FLAG_ITEM) !== 0) {
				const itemHalfH = this.entities.bounds[idx * 2 + 1] || 0.15;
				rig.root.position.y += itemHalfH;
				rig.root.rotateZ(0.35);
			}

			// Prone & Swim rotate around torso center at ground+0.18m so yaw spins cleanly around center of body (never like a clock hand)
			if (rig.proneBlend > 0.001) {
				rig.root.position.y += 0.18 * rig.proneBlend;
				rig.root.rotateX(-Math.PI * 0.48 * rig.proneBlend);
			}
			if (rig.swimBlend > 0.001) {
				rig.root.position.y += 0.55 * rig.swimBlend;
				rig.root.rotateX(-1.22 * rig.swimBlend);
			}
			if (rig.crouchBlend > 0.001) {
				rig.root.position.y -= 0.34 * rig.crouchBlend;
			}

			const isLocal = idx === localPlayerIdx;
			const hideHead = isLocal && isFirstPerson && !freeCamActive;
			const headRelYaw = isLocal ? (lookYaw - this.entities.yawPitch[idx * 2]) : (this.entities.headRelYaw[idx] || 0.0);
			this._updateRigAnatomyAndEquipment(dt, idx, rig, hideHead, headRelYaw);
		}

		if (!freeCamActive && localPlayerIdx > 0 && (flagsArr[localPlayerIdx] & CONFIG.FLAG_ACTIVE) !== 0) {
			const p3 = localPlayerIdx * 3;
			const y2 = localPlayerIdx * 2;
			const wx = this.entities.pos[p3];
			const wy = this.entities.pos[p3 + 1];
			const wz = this.entities.pos[p3 + 2];
			const halfH = this.entities.bounds[y2 + 1];
			const localRig = this.rigs.get(localPlayerIdx);
			const pb = localRig ? localRig.proneBlend : 0.0;
			const cb = localRig ? localRig.crouchBlend : 0.0;
			const sb = localRig ? (localRig.swimBlend || 0.0) : 0.0;

			const sinY = Math.sin(lookYaw);
			const cosY = Math.cos(lookYaw);
			const fwdX = -sinY;
			const fwdZ = -cosY;
			const rightX = cosY;
			const rightZ = -sinY;

			if (isFirstPerson) {
				const standEye = wy + Math.max(0.28, halfH * 1.76);
				const crouchEye = wy + Math.max(0.25, halfH * 1.15);
				const proneEye = wy + 0.38;
				const swimEye = wy + 0.92;
				const eyeY = standEye * (1.0 - Math.max(cb, Math.max(pb, sb)))
					+ crouchEye * cb * (1.0 - pb)
					+ proneEye * pb
					+ swimEye * sb;
				const fwdShift = 0.22 + 0.44 * Math.max(pb, sb);
				const eyeX = wx + fwdX * fwdShift;
				const eyeZ = wz + fwdZ * fwdShift;
				this.world.worldToLocal(eyeX, eyeY, eyeZ, this._tmpVec);
				this.camera.position.copy(this._tmpVec);
			} else {
				const distBack = 2.65;
				const rightOffset = 0.42;
				const camWx = wx - fwdX * distBack + rightX * rightOffset;
				const camWz = wz - fwdZ * distBack + rightZ * rightOffset;
				const terrainFloor = this.world.sampleHeightExact(camWx, camWz) + 0.35;
				const targetHeight = Math.max(0.45, halfH * 1.72 * (1.0 - 0.55 * pb));
				const camWy = Math.max(terrainFloor, wy + targetHeight - Math.sin(lookPitch) * 1.4);

				this.world.worldToLocal(camWx, camWy, camWz, this._tmpVec);
				this.camera.position.copy(this._tmpVec);
			}

			this.camera.rotation.y = lookYaw;
			this.camera.rotation.x = lookPitch;
		}

		this.updateSkyAndLighting(worldTick, this.camera.position);
	}

	_updateRigAnatomyAndEquipment(dt, idx, rig, hideHeadForFirstPerson, headRelYaw = 0.0) {
		const scount = rig.sockets.length;
		if (scount === 0) return;

		const aid = this.entities.archetypeId[idx];
		const lBase = idx * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		const sBase = aid * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		const f = this.entities.flags[idx];

		const isDeadOrSleeper = (f & (CONFIG.FLAG_DEAD | CONFIG.FLAG_SLEEPER)) !== 0;
		const isSwinging = (f & CONFIG.FLAG_SWINGING) !== 0;
		const isDrawingBow = (f & CONFIG.FLAG_DRAWING_BOW) !== 0;
		const isHitReact = (f & CONFIG.FLAG_HIT_REACT) !== 0;

		if (isSwinging) {
			if (!rig.wasSwinging) rig.swingProgress = 0.01;
			rig.swingProgress = Math.min(1.0, rig.swingProgress + dt * 3.0);
		} else {
			rig.swingProgress = 0.0;
		}
		rig.wasSwinging = isSwinging;

		if (isDrawingBow) {
			rig.bowDrawBlend = Math.min(1.0, (rig.bowDrawBlend || 0.0) + dt * 1.15);
		} else {
			rig.bowDrawBlend = Math.max(0.0, (rig.bowDrawBlend || 0.0) - dt * 14.0);
		}

		const p3 = idx * 3;
		const wx = this.entities.pos[p3];
		const wz = this.entities.pos[p3 + 2];
		let vx = this.entities.vel[p3];
		let vz = this.entities.vel[p3 + 2];

		if (rig.prevWx === undefined) {
			rig.prevWx = wx;
			rig.prevWz = wz;
		}
		if (dt > 0.0001 && 0.05 > Math.hypot(vx, vz)) {
			vx = (wx - rig.prevWx) / dt;
			vz = (wz - rig.prevWz) / dt;
		}
		rig.prevWx = wx;
		rig.prevWz = wz;

		const bodyYaw = this.entities.yawPitch[idx * 2];

		if (rig.prevBodyYaw === undefined) {
			rig.prevBodyYaw = bodyYaw;
			rig.turnRateSmoothed = 0.0;
			rig.pivotPhase = 0.0;
		}
		let dYaw = bodyYaw - rig.prevBodyYaw;
		while (dYaw > Math.PI) dYaw -= Math.PI * 2.0;
		while (-Math.PI > dYaw) dYaw += Math.PI * 2.0;
		rig.prevBodyYaw = bodyYaw;

		const rawTurnRate = dt > 0.0001 ? (dYaw / dt) : 0.0;
		rig.turnRateSmoothed += (rawTurnRate - rig.turnRateSmoothed) * Math.min(1.0, dt * 12.0);
		const absTurnRate = Math.abs(rig.turnRateSmoothed);

		const sinY = Math.sin(bodyYaw);
		const cosY = Math.cos(bodyYaw);
		const fwdVel = vx * (-sinY) + vz * (-cosY);
		const strafeVel = vx * cosY + vz * (-sinY);
		const horizSpeed = Math.hypot(vx, vz);

		const isTurningInPlace = 0.25 >= horizSpeed && absTurnRate > 0.18;
		const turnStepAmp = isTurningInPlace ? Math.min(0.42, absTurnRate * 0.11) : 0.0;
		if (turnStepAmp > 0.01) {
			rig.pivotPhase += dt * Math.max(7.5, Math.min(15.0, absTurnRate * 4.2));
		} else {
			rig.pivotPhase = 0.0;
		}

		const sb = rig.swimBlend || 0.0;
		const isSprinting = fwdVel > 6.5 && 0.3 > rig.crouchBlend && 0.3 > rig.proneBlend && 0.3 > sb && 0.1 > rig.bowDrawBlend;
		const cadence = isSprinting ? 13.5 : (sb > 0.5 ? 7.2 : (rig.proneBlend > 0.5 ? 6.8 : 8.8));
		const phase = this._animTime * cadence;
		const effectiveSpeed = Math.max(horizSpeed, isTurningInPlace && rig.proneBlend > 0.5 ? absTurnRate * 0.8 : 0.0);
		const strideAmp = effectiveSpeed > 0.2 ? Math.min(0.85, effectiveSpeed * (isSprinting ? 0.11 : 0.14)) : 0.0;
		const dirSign = -0.15 > fwdVel ? -1.0 : 1.0;

		const archMeta = this.schema.idToMeta[aid];
		const isHumanoid18 = Boolean(archMeta && Array.isArray(archMeta.taxonomy) && archMeta.taxonomy.includes('humanoid')) && scount >= 17;

		const rawAge = this.entities.age ? this.entities.age[idx] : 26.0;
		const ageYears = (Number.isFinite(rawAge) && rawAge > 0) ? rawAge : 26.0;
		const morph = isHumanoid18 ? computeAgeMorph(ageYears) : null;

		if (morph) {
			const baseR = this.schema.radius[aid] || 0.34;
			const baseHh = this.schema.halfHeight[aid] || 0.90;
			this.entities.bounds[idx * 2] = baseR * morph.widthScale;
			this.entities.bounds[idx * 2 + 1] = baseHh * morph.heightScale;
		}

		for (let s = 0; s !== scount; s++) {
			const pivot = rig.sockets[s];
			const mesh = rig.limbMeshes[s];
			const lflags = this.entities.limbFlags[lBase + s];
			const parentIdx = this.schema.socketParent[sBase + s];
			const isRootSocket = 0 > parentIdx;

			const severed = !isRootSocket && (lflags & CONFIG.LIMB_FLAG_SEVERED) !== 0;
			pivot.visible = !severed;
			if (severed) continue;

			const eqSlot = this.schema.socketEquipSlot[sBase + s];
			const isHead = eqSlot === 1;
			const hideProneTorso = hideHeadForFirstPerson && rig.proneBlend > 0.35 && (s === 2 || s === 3);
			if (mesh) {
				mesh.visible = !(hideHeadForFirstPerson && (isHead || hideProneTorso));
			}

			const vIdx = (sBase + s) * 3;
			if (s === 0) {
				const legH = morph ? (morph.heightScale * morph.legRel) : 1.0;
				const wScale = morph ? morph.widthScale : 1.0;
				const horizBlend = Math.max(rig.proneBlend, sb);
				pivot.position.y = this.schema.socketOffset[vIdx + 1] * legH * (1.0 - 0.85 * horizBlend);
				pivot.scale.set(wScale, legH, wScale);
			} else if (morph && s === 1) {
				const torsoRatio = 1.0 / Math.max(0.5, morph.legRel);
				pivot.scale.set(1.0, torsoRatio, 1.0);
			} else if (morph && s === 4) {
				const headCounter = morph.headRel;
				pivot.scale.set(headCounter, headCounter * Math.max(0.5, morph.legRel), headCounter);
			}

			pivot.rotation.set(0, 0, 0);

			if (!isDeadOrSleeper) {
				if (isHumanoid18) {
					this._poseHumanJoint(s, pivot, rig, phase, strideAmp, dirSign, strafeVel, isSprinting, isHitReact, headRelYaw, morph, turnStepAmp);
				} else {
					const sideSign = (s % 2 === 0) ? 1.0 : -1.0;
					const sflags = this.schema.socketFlags[sBase + s];
					if (isHead) {
						pivot.rotation.y = headRelYaw;
					} else if ((sflags & CONFIG.LIMB_FLAG_LOCOMOTION) !== 0) {
						pivot.rotation.x = Math.sin(phase) * strideAmp * dirSign * sideSign;
					} else if ((sflags & CONFIG.LIMB_FLAG_MANIPULATOR) !== 0) {
						pivot.rotation.x = -Math.sin(phase) * strideAmp * 0.65 * dirSign * sideSign;
					}
				}
			}

			const eqHandle = this.entities.equippedEntity[lBase + s];
			if (rig.equipHandles[s] !== eqHandle) {
				rig.equipHandles[s] = eqHandle;
				if (rig.equipMeshes[s]) {
					pivot.remove(rig.equipMeshes[s]);
					rig.equipMeshes[s] = null;
				}
				if (eqHandle !== CONFIG.NULL_ENTITY) {
					const eqIdx = this.entities.resolveIndex(eqHandle);
					if (eqIdx !== 0) {
						const eqAid = this.entities.archetypeId[eqIdx];
						const eqMeta = this.schema.idToMeta[eqAid] || {};
						const rawShape = (eqMeta.visual && eqMeta.visual.shape) || 'limb_box';
						const eqShape = `geom_${rawShape}`;
						const eqGeo = this.preloader.geometries.get(eqShape) || this.preloader.geometries.get('geom_limb_box');
						const eqMat = this.preloader.getArchetypeMaterial(eqAid);
						const eqMesh = new THREE.Mesh(eqGeo, eqMat);
						if (rawShape === 'sword' || rawShape === 'weapon_sword') {
							eqMesh.rotation.z = Math.PI * 0.5;
							eqMesh.position.set(-0.09, -0.045, 0.04);
						} else if (rawShape === 'bow') {
							eqMesh.rotation.x = -Math.PI * 0.5;
							eqMesh.rotation.y = 0.28;
							eqMesh.position.set(0.032, -0.045, -0.06);
						} else if (rawShape === 'quiver') {
							eqMesh.scale.x = -1.0;
						}

						if (isHead && hideHeadForFirstPerson) {
							eqMesh.visible = false;
						}
						pivot.add(eqMesh);
						rig.equipMeshes[s] = eqMesh;
					}
				}
			} else if (rig.equipMeshes[s] && isHead) {
				rig.equipMeshes[s].visible = !hideHeadForFirstPerson;
			}
		}

		// Subtle hemp bowstring + nocked arrow when drawing bow
		const bowMesh = rig.equipMeshes[7];
		const bowAid = rig.equipHandles[7] ? this.entities.archetypeId[this.entities.resolveIndex(rig.equipHandles[7])] : 0;
		const bowShape = bowAid ? (this.schema.idToMeta[bowAid]?.visual?.shape || '') : '';
		if (bowMesh && bowShape === 'bow') {
			if (!rig.bowStringLine) {
				const sGeo = new THREE.BufferGeometry();
				sGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
				const sMat = new THREE.LineBasicMaterial({ color: 0x7a6e5d, transparent: true, opacity: 0.65 });
				rig.bowStringLine = new THREE.Line(sGeo, sMat);
				rig.bowStringLine.frustumCulled = false;
				bowMesh.add(rig.bowStringLine);
			}
			if (!rig.bowArrowMesh) {
				const arrGeo = this.preloader.geometries.get('geom_arrow') || this.preloader.geometries.get('geom_limb_box');
				const arrowAid = this.schema.keyToId.get('item_iron_arrow') || 0;
				const arrMat = this.preloader.getArchetypeMaterial(arrowAid);
				rig.bowArrowMesh = new THREE.Mesh(arrGeo, arrMat);
				bowMesh.add(rig.bowArrowMesh);
			}
			const bd = rig.bowDrawBlend || 0.0;
			bowMesh.rotation.y = 0.28 + bd * 0.26;

			rig.bowStringLine.visible = true;
			const posAttr = rig.bowStringLine.geometry.getAttribute('position');
			const flex = bd * 0.06;
			const nockZ = 0.14 + bd * 0.46;
			posAttr.setXYZ(0, 0.0, 0.52 - flex, 0.14 + flex);
			posAttr.setXYZ(1, 0.0, -0.06, nockZ);
			posAttr.setXYZ(2, 0.0, -0.64 + flex, 0.14 + flex);
			posAttr.needsUpdate = true;

			rig.bowArrowMesh.visible = bd > 0.05;
			if (rig.bowArrowMesh.visible) {
				rig.bowArrowMesh.rotation.set(0, 0, 0);
				rig.bowArrowMesh.position.set(0.022, -0.06, nockZ - 0.39);
			}
		} else {
			if (rig.bowStringLine) rig.bowStringLine.visible = false;
			if (rig.bowArrowMesh) rig.bowArrowMesh.visible = false;
		}
	}


	_poseHumanJoint(s, pivot, rig, phase, strideAmp, dirSign, strafeVel, isSprinting, isHitReact, headRelYaw, morph = null, turnStepAmp = 0.0) {
		const cb = rig.crouchBlend;
		const pb = rig.proneBlend;
		const sb = rig.swimBlend || 0.0;
		const ab = rig.airBlend;
		const bd = rig.bowDrawBlend || 0.0;
		const stand = Math.max(0.0, 1.0 - Math.max(cb, Math.max(pb, sb)));
		const stoop = morph ? morph.spineStoop : 0.0;

		const sinL = Math.sin(phase) * strideAmp * dirSign;
		const sinR = Math.sin(phase + Math.PI) * strideAmp * dirSign;
		const strafeSign = Math.max(-1.0, Math.min(1.0, strafeVel * 0.25));
		const strafeSwing = strideAmp > 0.05 ? (Math.cos(phase) * Math.min(0.28, Math.abs(strafeVel) * 0.06)) : 0.0;

		const turnDir = Math.max(-1.0, Math.min(1.0, (rig.turnRateSmoothed || 0.0) * 0.35));
		const pPhase = rig.pivotPhase || 0.0;
		const liftL = Math.max(0.0, Math.sin(pPhase)) * turnStepAmp * (1.0 - pb);
		const liftR = Math.max(0.0, Math.sin(pPhase + Math.PI)) * turnStepAmp * (1.0 - pb);
		const twistL = Math.cos(pPhase) * turnStepAmp * 0.55 * turnDir * (1.0 - pb);
		const twistR = Math.cos(pPhase + Math.PI) * turnStepAmp * 0.55 * turnDir * (1.0 - pb);

		// Spine, Neck & Head (0: pelvis, 1: abdomen, 2: chest, 3: neck, 4: head)
		// Archer stance twists chest LEFT (+bd) so left shoulder points at target and right shoulder pulls back
		if (s === 1) {
			pivot.rotation.x = -cb * 0.34 - pb * 0.08 - sb * 0.14 - (isSprinting ? 0.14 : 0.0) + (isHitReact ? 0.24 : 0.0) - stoop * 0.55;
			pivot.rotation.y = headRelYaw * 0.08 + bd * 0.20 + turnDir * 0.06 + pb * sinL * 0.12;
			if (rig.swingProgress > 0.0) pivot.rotation.y += Math.sin(rig.swingProgress * Math.PI) * 0.32;
		} else if (s === 2) {
			pivot.rotation.x = -cb * 0.28 - pb * 0.10 - sb * 0.18 - (isSprinting ? 0.14 : 0.0) + (isHitReact ? 0.26 : 0.0) - stoop * 0.45;
			pivot.rotation.y = headRelYaw * 0.16 + bd * 0.36 + turnDir * 0.10 - pb * sinL * 0.14;
			pivot.rotation.z = -strafeSign * 0.06 - headRelYaw * 0.07;
			if (rig.swingProgress > 0.0) pivot.rotation.y += Math.sin(rig.swingProgress * Math.PI) * 0.35;
		} else if (s === 3) {
			pivot.rotation.y = headRelYaw * 0.36 - bd * 0.26 + turnDir * 0.08;
			pivot.rotation.x = cb * 0.34 + pb * 0.58 + sb * 0.68 + (isHitReact ? 0.18 : 0.0) + stoop * 0.35;
		} else if (s === 4) {
			pivot.rotation.y = headRelYaw * 0.40 - bd * 0.26 + turnDir * 0.10;
			pivot.rotation.x = cb * 0.28 + pb * 0.48 + sb * 0.54 + (isHitReact ? 0.34 : 0.0) + stoop * 0.25;
		}
		// Left Arm / Bow Arm (5: upper_arm_l, 6: forearm_l, 7: hand_l) — YXZ order cancels chest yaw so bow stays dead-ahead
		else if (s === 5) {
			if (bd > 0.01) {
				pivot.rotation.order = 'YXZ';
				pivot.rotation.y = -0.38 * bd;
				pivot.rotation.x = 1.54 - cb * 0.28;
				pivot.rotation.z = 0.04 * bd;
			} else {
				pivot.rotation.order = 'XYZ';
				const crawlArmL = 2.68 + sinR * 0.48;
				const swimArmL = Math.sin(phase) * 1.35 + 1.45;
				pivot.rotation.x = stand * (-sinR * 0.72 + ab * 0.55 + (liftR - liftL) * 0.25)
					+ cb * (0.42 - sinR * 0.4)
					+ pb * crawlArmL
					+ sb * swimArmL;
				pivot.rotation.z = -0.06 - ab * 0.35 - pb * (0.68 + Math.max(0.0, -sinR) * 0.22) - sb * (0.28 + Math.max(0.0, Math.cos(phase)) * 0.45);
			}
		} else if (s === 6) {
			if (bd > 0.01) {
				pivot.rotation.x = 0.04;
			} else {
				pivot.rotation.x = stand * (0.28 + Math.max(0.0, -sinR * 0.55))
					+ cb * 0.78
					+ pb * (1.25 + Math.max(0.0, sinR) * 0.35)
					+ sb * (0.35 + Math.max(0.0, -Math.sin(phase)) * 0.55);
				pivot.rotation.z = pb * 0.45;
			}
		} else if (s === 7) {
			pivot.rotation.x = 0.08 + bd * 0.10;
		}

		// Right Arm / Weapon & Draw Arm (8: upper_arm_r, 9: forearm_r, 10: hand_r) — horizontal elbow-out draw across chest
		else if (s === 8) {
			if (bd > 0.01) {
				pivot.rotation.order = 'XYZ';
				pivot.rotation.x = 0.25 * bd;
				pivot.rotation.z = 1.45 * bd;
				pivot.rotation.y = 0.0;
			} else {
				pivot.rotation.order = 'XYZ';
				const crawlArmR = 2.68 + sinL * 0.48;
				const swimArmR = Math.sin(phase + Math.PI) * 1.35 + 1.45;
				let baseX = stand * (-sinL * 0.72 + ab * 0.55 + (liftL - liftR) * 0.25)
					+ cb * (0.42 - sinL * 0.4)
					+ pb * crawlArmR
					+ sb * swimArmR;
				if (rig.swingProgress > 0.0) {
					baseX = -1.45 + Math.sin(rig.swingProgress * Math.PI) * 2.85;
				}
				pivot.rotation.x = baseX;
				pivot.rotation.z = 0.06 + ab * 0.35 + pb * (0.68 + Math.max(0.0, -sinL) * 0.22) + sb * (0.28 + Math.max(0.0, Math.cos(phase + Math.PI)) * 0.45);
			}
		} else if (s === 9) {
			if (bd > 0.01) {
				// Fold right forearm strictly horizontally across the chest toward the cheek/jaw
				pivot.rotation.order = 'YXZ';
				pivot.rotation.y = -1.52 * bd;
				pivot.rotation.x = 1.85 * bd;
				pivot.rotation.z = 0.0;
			} else {
				pivot.rotation.order = 'XYZ';
				let baseX = stand * (0.28 + Math.max(0.0, -sinL * 0.55))
					+ cb * 0.78
					+ pb * (1.25 + Math.max(0.0, sinL) * 0.35)
					+ sb * (0.35 + Math.max(0.0, -Math.sin(phase + Math.PI)) * 0.55);
				if (rig.swingProgress > 0.0) {
					baseX = 0.95 - Math.sin(rig.swingProgress * Math.PI) * 0.75;
				}
				pivot.rotation.x = baseX;
				pivot.rotation.z = -pb * 0.45;
			}
		} else if (s === 10) {
			pivot.rotation.x = rig.swingProgress > 0.0 ? 0.35 : 0.08;
		}




		// Left Leg (11: thigh_l, 12: shin_l, 13: foot_l)
		else if (s === 11) {
			const crawlThighL = 0.18 + Math.max(0.0, sinL) * 0.85;
			const swimKickL = Math.sin(phase * 1.8) * (0.22 + strideAmp * 0.35);
			pivot.rotation.x = stand * (sinL * 0.85 - ab * 0.42 + liftL * 0.95)
				+ cb * (1.24 + sinL * 0.45 + liftL * 0.45)
				+ pb * crawlThighL
				+ sb * swimKickL;
			pivot.rotation.y = twistL;
			pivot.rotation.z = strafeSwing + liftL * 0.12 + pb * Math.max(0.0, sinL) * 0.38;
		} else if (s === 12) {
			const kneeBend = Math.max(0.0, -sinL * 0.95) * (isSprinting ? 1.35 : 1.0) + liftL * 1.35;
			const crawlKneeL = 0.18 + Math.max(0.0, sinL) * 1.05;
			const swimKneeL = Math.max(0.0, -Math.sin(phase * 1.8)) * 0.45;
			pivot.rotation.x = -(stand * (kneeBend + ab * 0.65) + cb * (1.92 - sinL * 0.35) + pb * crawlKneeL + sb * swimKneeL);
		} else if (s === 13) {
			pivot.rotation.x = cb * 0.68 - pb * 0.75 - sb * 0.65 + ab * 0.25 + liftL * 0.35;
			pivot.rotation.y = -twistL * 0.65;
		}

		// Right Leg (14: thigh_r, 15: shin_r, 16: foot_r)
		else if (s === 14) {
			const crawlThighR = 0.18 + Math.max(0.0, sinR) * 0.85;
			const swimKickR = Math.sin(phase * 1.8 + Math.PI) * (0.22 + strideAmp * 0.35);
			pivot.rotation.x = stand * (sinR * 0.85 - ab * 0.42 + liftR * 0.95)
				+ cb * (1.24 + sinR * 0.45 + liftR * 0.45)
				+ pb * crawlThighR
				+ sb * swimKickR;
			pivot.rotation.y = twistR;
			pivot.rotation.z = -strafeSwing - liftR * 0.12 - pb * Math.max(0.0, sinR) * 0.38;
		} else if (s === 15) {
			const kneeBend = Math.max(0.0, -sinR * 0.95) * (isSprinting ? 1.35 : 1.0) + liftR * 1.35;
			const crawlKneeR = 0.18 + Math.max(0.0, sinR) * 1.05;
			const swimKneeR = Math.max(0.0, -Math.sin(phase * 1.8 + Math.PI)) * 0.45;
			pivot.rotation.x = -(stand * (kneeBend + ab * 0.65) + cb * (1.92 - sinR * 0.35) + pb * crawlKneeR + sb * swimKneeR);
		} else if (s === 16) {
			pivot.rotation.x = cb * 0.68 - pb * 0.75 - sb * 0.65 + ab * 0.25 + liftR * 0.35;
			pivot.rotation.y = -twistR * 0.65;
		}
	}


			
	render() {
		this.renderer.render(this.scene, this.camera);
	}
}














