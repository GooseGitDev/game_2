/**
 * renderClient.js
 * Three.js WebGLRenderer, worldTick-driven day/night sky & sun lighting,
 * data-driven hierarchical skeletal socket rig builder with per-socket tapered meshes,
 * skin/tunic color variation, and smooth stance-blended multi-joint IK/FK animation solver.
 */

import * as THREE from 'three';
import { CONFIG } from './configClient.js';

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

	updateSkyAndLighting(worldTick, camLocalPos) {
		const dayFrac = ((worldTick + 18000) % CONFIG.WORLD_SUBTICKS_PER_DAY) / CONFIG.WORLD_SUBTICKS_PER_DAY;
		const sunAngle = (dayFrac - 0.25) * Math.PI * 2.0;
		const sunHeight = Math.sin(sunAngle);
		const sunHoriz = Math.cos(sunAngle);

		this.sunLight.position.set(
			camLocalPos.x + sunHoriz * 90.0,
			camLocalPos.y + Math.max(8.0, sunHeight * 120.0),
			camLocalPos.z + 35.0
		);
		this.sunLight.target.position.copy(camLocalPos);

		const dayFactor = Math.max(0.08, Math.min(1.0, (sunHeight + 0.25) * 1.1));
		this.sunLight.intensity = dayFactor * 1.5;
		this.hemiLight.intensity = 0.22 + dayFactor * 0.65;

		const camWorldY = camLocalPos.y + this.world.floatingOrigin[1];
		if (0.0 > camWorldY) {
			this.scene.background.setRGB(0.05, 0.19, 0.28);
			this.scene.fog.color.setRGB(0.05, 0.19, 0.28);
			this.scene.fog.density = Math.max(this._baseFogDensity, 0.032);
		} else {
			const r = 0.05 + dayFactor * 0.44;
			const g = 0.07 + dayFactor * 0.52;
			const b = 0.12 + dayFactor * 0.56;
			this.scene.background.setRGB(r, g, b);
			this.scene.fog.color.setRGB(r, g, b);
			this.scene.fog.density = this._baseFogDensity;
		}
	}

	syncEntities(dt, localPlayerIdx, worldTick, camState) {
		this._animTime += dt;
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

			const blendRate = Math.min(1.0, dt * 6.5);
			const targetProne = (f & (CONFIG.FLAG_DEAD | CONFIG.FLAG_SLEEPER | CONFIG.FLAG_PRONE)) !== 0 ? 1.0 : 0.0;
			const targetCrouch = (targetProne === 0.0 && (f & CONFIG.FLAG_CROUCHING) !== 0) ? 1.0 : 0.0;
			const targetAir = (targetProne === 0.0 && (f & CONFIG.FLAG_GROUNDED) === 0) ? 1.0 : 0.0;

			rig.proneBlend += (targetProne - rig.proneBlend) * blendRate;
			rig.crouchBlend += (targetCrouch - rig.crouchBlend) * blendRate;
			rig.airBlend += (targetAir - rig.airBlend) * Math.min(1.0, dt * 10.0);

			const p3 = idx * 3;
			const q4 = idx * 4;
			this.world.worldToLocal(
				this.entities.pos[p3],
				this.entities.pos[p3 + 1],
				this.entities.pos[p3 + 2],
				this._tmpVec
			);
			rig.root.position.copy(this._tmpVec);
			rig.root.quaternion.set(
				this.entities.rot[q4],
				this.entities.rot[q4 + 1],
				this.entities.rot[q4 + 2],
				this.entities.rot[q4 + 3]
			);

			if (rig.proneBlend > 0.001) {
				rig.root.rotateX(-Math.PI * 0.48 * rig.proneBlend);
				rig.root.position.y += 0.22 * rig.proneBlend;
			}
			if (rig.crouchBlend > 0.001) {
				rig.root.position.y -= 0.36 * rig.crouchBlend;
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

			const sinY = Math.sin(lookYaw);
			const cosY = Math.cos(lookYaw);
			const fwdX = -sinY;
			const fwdZ = -cosY;
			const rightX = cosY;
			const rightZ = -sinY;

			if (isFirstPerson) {
				const eyeY = wy + Math.max(0.28, halfH * 1.76);
				const eyeX = wx + fwdX * 0.22;
				const eyeZ = wz + fwdZ * 0.22;
				this.world.worldToLocal(eyeX, eyeY, eyeZ, this._tmpVec);
				this.camera.position.copy(this._tmpVec);
			} else {
				const distBack = 2.65;
				const rightOffset = 0.42;
				const camWx = wx - fwdX * distBack + rightX * rightOffset;
				const camWz = wz - fwdZ * distBack + rightZ * rightOffset;
				const terrainFloor = this.world.sampleHeightExact(camWx, camWz) + 0.35;
				const camWy = Math.max(terrainFloor, wy + Math.max(0.55, halfH * 1.72) - Math.sin(lookPitch) * 1.4);

				this.world.worldToLocal(camWx, camWy, camWz, this._tmpVec);
				this.camera.position.copy(this._tmpVec);
			}

			this.camera.rotation.y = lookYaw;
			this.camera.rotation.x = lookPitch;
		}

		this.updateSkyAndLighting(worldTick, this.camera.position);
	}


	_createEntityRig(idx) {
		const aid = this.entities.archetypeId[idx];
		const meta = this.schema.idToMeta[aid] || {};
		const vis = meta.visual || {};
		const baseMat = this.preloader.getArchetypeMaterial(aid);

		const isHumanoid18 = (aid === 1 || aid === 10 || aid === 11 || aid === 12);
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
					} else if ((aid === 10 || aid === 12) && s === 2) {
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


	_updateRigAnatomyAndEquipment(dt, idx, rig, hideHeadForFirstPerson, headRelYaw = 0.0) {
		const scount = rig.sockets.length;
		if (scount === 0) return;

		const aid = this.entities.archetypeId[idx];
		const lBase = idx * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		const sBase = aid * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
		const f = this.entities.flags[idx];

		const isDeadOrSleeper = (f & (CONFIG.FLAG_DEAD | CONFIG.FLAG_SLEEPER)) !== 0;
		const isSwinging = (f & CONFIG.FLAG_SWINGING) !== 0;
		const isHitReact = (f & CONFIG.FLAG_HIT_REACT) !== 0;

		if (isSwinging) {
			if (!rig.wasSwinging) rig.swingProgress = 0.01;
			rig.swingProgress = Math.min(1.0, rig.swingProgress + dt * 3.0);
		} else {
			rig.swingProgress = 0.0;
		}
		rig.wasSwinging = isSwinging;

		const p3 = idx * 3;
		const vx = this.entities.vel[p3];
		const vz = this.entities.vel[p3 + 2];
		const bodyYaw = this.entities.yawPitch[idx * 2];
		const sinY = Math.sin(bodyYaw);
		const cosY = Math.cos(bodyYaw);
		const fwdVel = vx * (-sinY) + vz * (-cosY);
		const strafeVel = vx * cosY + vz * (-sinY);
		const horizSpeed = Math.hypot(vx, vz);

		const isSprinting = fwdVel > 6.5 && 0.3 > rig.crouchBlend && 0.3 > rig.proneBlend;
		const cadence = isSprinting ? 13.5 : (rig.proneBlend > 0.5 ? 6.5 : 8.8);
		const phase = this._animTime * cadence;
		const strideAmp = horizSpeed > 0.2 ? Math.min(0.85, horizSpeed * (isSprinting ? 0.11 : 0.14)) : 0.0;
		const dirSign = 0.0 > fwdVel ? -1.0 : 1.0;

		const isHumanoid18 = (aid === 1 || aid === 10 || aid === 11 || aid === 12);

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
			if (mesh) {
				mesh.visible = !(hideHeadForFirstPerson && isHead);
			}

			pivot.rotation.set(0, 0, 0);

			if (!isDeadOrSleeper) {
				if (isHumanoid18) {
					this._poseHumanJoint(s, pivot, rig, phase, strideAmp, dirSign, strafeVel, isSprinting, isHitReact, headRelYaw);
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
						const eqShape = `geom_${(eqMeta.visual && eqMeta.visual.shape) || 'limb_box'}`;
						const eqGeo = this.preloader.geometries.get(eqShape) || this.preloader.geometries.get('geom_limb_box');
						const eqMat = this.preloader.getArchetypeMaterial(eqAid);
						const eqMesh = new THREE.Mesh(eqGeo, eqMat);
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
	}

	_poseHumanJoint(s, pivot, rig, phase, strideAmp, dirSign, strafeVel, isSprinting, isHitReact, headRelYaw) {
		const cb = rig.crouchBlend;
		const pb = rig.proneBlend;
		const ab = rig.airBlend;
		const stand = Math.max(0.0, 1.0 - Math.max(cb, pb));

		const sinL = Math.sin(phase) * strideAmp * dirSign;
		const sinR = Math.sin(phase + Math.PI) * strideAmp * dirSign;
		const strafeSign = Math.max(-1.0, Math.min(1.0, strafeVel * 0.25));
		const strafeSwing = Math.cos(phase) * Math.min(0.42, Math.abs(strafeVel) * 0.08);

		// Spine, Neck & Head (0: pelvis, 1: abdomen, 2: chest, 3: neck, 4: head)
		if (s === 1) {
			pivot.rotation.x = cb * 0.26 - pb * 0.18 + (isSprinting ? 0.14 : 0.0) - (isHitReact ? 0.22 : 0.0);
			pivot.rotation.y = headRelYaw * 0.08;
			if (rig.swingProgress > 0.0) pivot.rotation.y += Math.sin(rig.swingProgress * Math.PI) * 0.32;
		} else if (s === 2) {
			pivot.rotation.x = cb * 0.24 - pb * 0.22 + (isSprinting ? 0.14 : 0.0) - (isHitReact ? 0.20 : 0.0);
			pivot.rotation.y = headRelYaw * 0.16;
			pivot.rotation.z = -strafeSign * 0.06 - headRelYaw * 0.07;
			if (rig.swingProgress > 0.0) pivot.rotation.y += Math.sin(rig.swingProgress * Math.PI) * 0.35;
		} else if (s === 3) {
			pivot.rotation.y = headRelYaw * 0.36;
			pivot.rotation.x = -cb * 0.35 + pb * 0.65;
		} else if (s === 4) {
			pivot.rotation.y = headRelYaw * 0.40;
			pivot.rotation.x = -cb * 0.15 + pb * 0.55 - (isHitReact ? 0.30 : 0.0);
		}

		// Left Arm (5: upper_arm_l, 6: forearm_l, 7: hand_l) — positive X swings/bends forward (-Z)
		else if (s === 5) {
			pivot.rotation.x = stand * (-sinR * 0.72 + ab * 0.55) + cb * (0.35 - sinR * 0.4) + pb * (2.35 - sinR * 0.55);
			pivot.rotation.z = -0.06 - ab * 0.35 - pb * 0.35;
		} else if (s === 6) {
			const bend = isSprinting ? 0.95 : 0.35;
			pivot.rotation.x = stand * (bend + Math.max(0.0, -sinR) * 0.45) + cb * 0.65 + pb * 0.85;
		} else if (s === 7) {
			pivot.rotation.x = -pb * 0.65;
		}

		// Right Arm / Weapon Arm (8: upper_arm_r, 9: forearm_r, 10: hand_r) — positive X bends elbow forward
		else if (s === 8) {
			if (rig.swingProgress > 0.0) {
				const p = rig.swingProgress;
				const slash = 0.28 > p ? (p / 0.28) * 0.85 : 0.85 - Math.sin(((p - 0.28) / 0.72) * Math.PI) * 2.15;
				pivot.rotation.x = 0.35 + slash;
				pivot.rotation.z = 0.08 - Math.sin(p * Math.PI) * 0.42;
			} else {
				pivot.rotation.x = stand * (-sinL * 0.72 + ab * 0.55) + cb * (0.35 - sinL * 0.4) + pb * (2.35 - sinL * 0.55);
				pivot.rotation.z = 0.06 + ab * 0.35 + pb * 0.35;
			}
		} else if (s === 9) {
			if (rig.swingProgress > 0.0) {
				pivot.rotation.x = 0.45 + Math.sin(rig.swingProgress * Math.PI) * 0.65;
			} else {
				const bend = isSprinting ? 0.95 : 0.35;
				pivot.rotation.x = stand * (bend + Math.max(0.0, -sinL) * 0.45) + cb * 0.65 + pb * 0.85;
			}
		} else if (s === 10) {
			pivot.rotation.x = rig.swingProgress > 0.0 ? -0.35 : (-pb * 0.65);
		}

		// Left Leg (11: thigh_l, 12: shin_l, 13: foot_l) — negative X bends knee backward
		else if (s === 11) {
			pivot.rotation.x = stand * (-sinL + ab * 0.65) + cb * (0.98 - sinL * 0.45) + pb * (-sinL * 0.35);
			pivot.rotation.z = -strafeSwing - cb * 0.14 - pb * 0.16;
		} else if (s === 12) {
			const kneeSwing = Math.max(0.0, -sinL) * 1.15;
			pivot.rotation.x = stand * (-kneeSwing - ab * 0.95) + cb * (-1.72 + sinL * 0.35) + pb * (-Math.max(0.0, sinL) * 0.65);
		} else if (s === 13) {
			pivot.rotation.x = stand * (Math.max(0.0, -sinL) * 0.25) + cb * (0.74) + pb * -0.55;
			pivot.rotation.z = strafeSwing;
		}

		// Right Leg (14: thigh_r, 15: shin_r, 16: foot_r) — negative X bends knee backward
		else if (s === 14) {
			pivot.rotation.x = stand * (-sinR - ab * 0.35) + cb * (0.98 - sinR * 0.45) + pb * (-sinR * 0.35);
			pivot.rotation.z = strafeSwing + cb * 0.14 + pb * 0.16;
		} else if (s === 15) {
			const kneeSwing = Math.max(0.0, -sinR) * 1.15;
			pivot.rotation.x = stand * (-kneeSwing - ab * 0.45) + cb * (-1.72 + sinR * 0.35) + pb * (-Math.max(0.0, sinR) * 0.65);
		} else if (s === 16) {
			pivot.rotation.x = stand * (Math.max(0.0, -sinR) * 0.25) + cb * (0.74) + pb * -0.55;
			pivot.rotation.z = -strafeSwing;
		}
	}

	render() {
		this.renderer.render(this.scene, this.camera);
	}
}











// /**
//  * renderClient.js
//  * Three.js WebGLRenderer, worldTick-driven day/night sky & sun lighting,
//  * data-driven hierarchical skeletal socket rig builder, visible equipment mounts,
//  * DayZ-style 1st-person body visibility + free-look, 3rd-person shoulder cam, and Free Cam.
//  */

// import * as THREE from 'three';
// import { CONFIG } from './configClient.js';

// export class RenderClient {
// 	constructor(canvas, schema, entities, preloader, world) {
// 		this.canvas = canvas;
// 		this.schema = schema;
// 		this.entities = entities;
// 		this.preloader = preloader;
// 		this.world = world;

// 		this.renderer = new THREE.WebGLRenderer({
// 			canvas: this.canvas,
// 			antialias: true,
// 			powerPreference: 'high-performance'
// 		});
// 		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
// 		this.renderer.setSize(window.innerWidth, window.innerHeight, false);
// 		this.renderer.shadowMap.enabled = true;
// 		this.renderer.shadowMap.type = THREE.BasicShadowMap;

// 		this.scene = new THREE.Scene();
// 		this.scene.background = new THREE.Color(0x7c96ab);
// 		this.scene.fog = new THREE.FogExp2(0x7c96ab, 0.0055);

// 		this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.08, 450);
// 		this.camera.rotation.order = 'YXZ';

// 		// Sun & Hemisphere Lighting driven by global worldTick
// 		this.hemiLight = new THREE.HemisphereLight(0xdce8f2, 0x3b352e, 0.75);
// 		this.scene.add(this.hemiLight);

// 		this.sunLight = new THREE.DirectionalLight(0xfff1d6, 1.45);
// 		this.sunLight.position.set(60, 120, 40);
// 		this.scene.add(this.sunLight);
// 		this.scene.add(this.sunLight.target);

// 		this.rigs = new Map();
// 		this._tmpVec = new THREE.Vector3();
// 		this._animPhase = 0.0;

// 		window.addEventListener('resize', () => this.onResize());
// 	}

// 	onResize() {
// 		const w = window.innerWidth;
// 		const h = window.innerHeight || 1;
// 		this.camera.aspect = w / h;
// 		this.camera.updateProjectionMatrix();
// 		this.renderer.setSize(w, h, false);
// 	}

// 	updateSkyAndLighting(worldTick, camLocalPos) {
// 		const dayFrac = ((worldTick + 18000) % CONFIG.WORLD_SUBTICKS_PER_DAY) / CONFIG.WORLD_SUBTICKS_PER_DAY;
// 		const sunAngle = (dayFrac - 0.25) * Math.PI * 2.0;
// 		const sunHeight = Math.sin(sunAngle);
// 		const sunHoriz = Math.cos(sunAngle);

// 		this.sunLight.position.set(
// 			camLocalPos.x + sunHoriz * 90.0,
// 			camLocalPos.y + Math.max(8.0, sunHeight * 120.0),
// 			camLocalPos.z + 35.0
// 		);
// 		this.sunLight.target.position.copy(camLocalPos);

// 		const dayFactor = Math.max(0.08, Math.min(1.0, (sunHeight + 0.25) * 1.1));
// 		this.sunLight.intensity = dayFactor * 1.5;
// 		this.hemiLight.intensity = 0.22 + dayFactor * 0.65;

// 		const r = 0.05 + dayFactor * 0.44;
// 		const g = 0.07 + dayFactor * 0.52;
// 		const b = 0.12 + dayFactor * 0.56;
// 		this.scene.background.setRGB(r, g, b);
// 		this.scene.fog.color.setRGB(r, g, b);
// 	}

// 	syncEntities(dt, localPlayerIdx, worldTick, camState) {
// 		this._animPhase += dt * 8.0;
// 		const hwm = this.entities.highWaterMark;
// 		const flagsArr = this.entities.flags;

// 		const { isFirstPerson, freeCamActive, lookYaw, lookPitch } = camState;

// 		// Remove stale rigs for destroyed or non-renderable entities
// 		for (const [idx, rig] of this.rigs.entries()) {
// 			const f = flagsArr[idx];
// 			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_RENDERABLE) === 0 || this.entities.parentContainer[idx] !== CONFIG.NULL_ENTITY) {
// 				this.scene.remove(rig.root);
// 				this.rigs.delete(idx);
// 			}
// 		}

// 		// Create or update active entity rigs
// 		for (let idx = 1; idx !== hwm; idx++) {
// 			const f = flagsArr[idx];
// 			if ((f & CONFIG.FLAG_ACTIVE) === 0 || (f & CONFIG.FLAG_RENDERABLE) === 0) continue;
// 			if (this.entities.parentContainer[idx] !== CONFIG.NULL_ENTITY) continue;

// 			let rig = this.rigs.get(idx);
// 			if (!rig) {
// 				rig = this._createEntityRig(idx);
// 				this.rigs.set(idx, rig);
// 				this.scene.add(rig.root);
// 			}

// 			const p3 = idx * 3;
// 			const q4 = idx * 4;
// 			this.world.worldToLocal(
// 				this.entities.pos[p3],
// 				this.entities.pos[p3 + 1],
// 				this.entities.pos[p3 + 2],
// 				this._tmpVec
// 			);
// 			rig.root.position.copy(this._tmpVec);
// 			rig.root.quaternion.set(
// 				this.entities.rot[q4],
// 				this.entities.rot[q4 + 1],
// 				this.entities.rot[q4 + 2],
// 				this.entities.rot[q4 + 3]
// 			);

// 			if ((f & (CONFIG.FLAG_DEAD | CONFIG.FLAG_SLEEPER)) !== 0) {
// 				rig.root.rotateX(-Math.PI * 0.48);
// 				rig.root.position.y += 0.35;
// 			}

// 			const isLocal = idx === localPlayerIdx;
// 			const hideHead = isLocal && isFirstPerson && !freeCamActive;
// 			const headRelYaw = isLocal ? (lookYaw - this.entities.yawPitch[idx * 2]) : 0.0;
// 			this._updateRigAnatomyAndEquipment(idx, rig, hideHead, headRelYaw);
// 		}

// 		// Position camera unless detached Free Cam is controlling it directly
// 		if (!freeCamActive && localPlayerIdx > 0 && (flagsArr[localPlayerIdx] & CONFIG.FLAG_ACTIVE) !== 0) {
// 			const p3 = localPlayerIdx * 3;
// 			const y2 = localPlayerIdx * 2;
// 			const wx = this.entities.pos[p3];
// 			const wy = this.entities.pos[p3 + 1];
// 			const wz = this.entities.pos[p3 + 2];
// 			const halfH = this.entities.bounds[y2 + 1];

// 			const sinY = Math.sin(lookYaw);
// 			const cosY = Math.cos(lookYaw);
// 			const fwdX = -sinY;
// 			const fwdZ = -cosY;
// 			const rightX = cosY;
// 			const rightZ = -sinY;

// 			if (isFirstPerson) {
// 				// DayZ-style 1st person: slightly forward of neck/head so looking down shows full body without clipping
// 				const eyeY = wy + halfH * 1.76;
// 				const eyeX = wx + fwdX * 0.19;
// 				const eyeZ = wz + fwdZ * 0.19;
// 				this.world.worldToLocal(eyeX, eyeY, eyeZ, this._tmpVec);
// 				this.camera.position.copy(this._tmpVec);
// 			} else {
// 				// DayZ-style 3rd person over-the-shoulder camera with terrain height clamping
// 				const distBack = 2.65;
// 				const rightOffset = 0.42;
// 				const camWx = wx - fwdX * distBack + rightX * rightOffset;
// 				const camWz = wz - fwdZ * distBack + rightZ * rightOffset;
// 				const terrainFloor = this.world.sampleHeightExact(camWx, camWz) + 0.35;
// 				const camWy = Math.max(terrainFloor, wy + halfH * 1.72 - Math.sin(lookPitch) * 1.4);

// 				this.world.worldToLocal(camWx, camWy, camWz, this._tmpVec);
// 				this.camera.position.copy(this._tmpVec);
// 			}

// 			this.camera.rotation.y = lookYaw;
// 			this.camera.rotation.x = lookPitch;
// 		}

// 		this.updateSkyAndLighting(worldTick, this.camera.position);
// 	}

// 	_createEntityRig(idx) {
// 		const aid = this.entities.archetypeId[idx];
// 		const meta = this.schema.idToMeta[aid] || {};
// 		const vis = meta.visual || {};
// 		const mat = this.preloader.getArchetypeMaterial(aid);

// 		const root = new THREE.Group();
// 		const scount = this.schema.socketCount[aid];
// 		const sockets = new Array(scount);
// 		const limbMeshes = new Array(scount);
// 		const equipMeshes = new Array(scount).fill(null);

// 		if (scount > 0) {
// 			const stride = CONFIG.MAX_LIMBS_PER_ARCHETYPE;
// 			const sBase = aid * stride;
// 			const boxGeo = this.preloader.geometries.get('geom_limb_box');

// 			for (let s = 0; s !== scount; s++) {
// 				const pivot = new THREE.Group();
// 				const vIdx = (sBase + s) * 3;
// 				pivot.position.set(
// 					this.schema.socketOffset[vIdx],
// 					this.schema.socketOffset[vIdx + 1],
// 					this.schema.socketOffset[vIdx + 2]
// 				);

// 				const mesh = new THREE.Mesh(boxGeo, mat);
// 				mesh.scale.set(
// 					this.schema.socketSize[vIdx],
// 					this.schema.socketSize[vIdx + 1],
// 					this.schema.socketSize[vIdx + 2]
// 				);
// 				mesh.castShadow = true;
// 				mesh.receiveShadow = true;
// 				pivot.add(mesh);

// 				sockets[s] = pivot;
// 				limbMeshes[s] = mesh;
// 			}

// 			for (let s = 0; s !== scount; s++) {
// 				const parentIdx = this.schema.socketParent[sBase + s];
// 				if (parentIdx >= 0 && scount > parentIdx) {
// 					sockets[parentIdx].add(sockets[s]);
// 				} else {
// 					root.add(sockets[s]);
// 				}
// 			}
// 		} else {
// 			const shapeKey = `geom_${vis.shape || 'limb_box'}`;
// 			const geo = this.preloader.geometries.get(shapeKey) || this.preloader.geometries.get('geom_limb_box');
// 			const mesh = new THREE.Mesh(geo, mat);
// 			mesh.castShadow = true;
// 			mesh.receiveShadow = true;
// 			root.add(mesh);
// 		}

// 		return { root, sockets, limbMeshes, equipMeshes, equipHandles: new Uint32Array(scount) };
// 	}

// 	_updateRigAnatomyAndEquipment(idx, rig, hideHeadForFirstPerson, headRelYaw = 0.0) {
// 		const scount = rig.sockets.length;
// 		if (scount === 0) return;

// 		const aid = this.entities.archetypeId[idx];
// 		const lBase = idx * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
// 		const sBase = aid * CONFIG.MAX_LIMBS_PER_ARCHETYPE;
// 		const isDeadOrSleeper = (this.entities.flags[idx] & (CONFIG.FLAG_DEAD | CONFIG.FLAG_SLEEPER)) !== 0;

// 		const p3 = idx * 3;
// 		const speed = isDeadOrSleeper ? 0.0 : Math.hypot(this.entities.vel[p3], this.entities.vel[p3 + 2]);
// 		const swing = speed > 0.2 ? Math.sin(this._animPhase) * Math.min(0.75, speed * 0.12) : 0.0;

// 		for (let s = 0; s !== scount; s++) {
// 			const pivot = rig.sockets[s];
// 			const mesh = rig.limbMeshes[s];
// 			const lflags = this.entities.limbFlags[lBase + s];
// 			const sflags = this.schema.socketFlags[sBase + s];
// 			const isRootSocket = 0 > this.schema.socketParent[sBase + s];

// 			// Only non-root extremities detach/hide when severed; root socket stays intact as corpse anchor
// 			const severed = !isRootSocket && (lflags & CONFIG.LIMB_FLAG_SEVERED) !== 0;
// 			pivot.visible = !severed;
// 			if (severed) continue;

// 			const eqSlot = this.schema.socketEquipSlot[sBase + s];
// 			const isHead = eqSlot === 1;
// 			mesh.visible = !(hideHeadForFirstPerson && isHead);

// 			if (isDeadOrSleeper) {
// 				pivot.rotation.set(0, 0, 0);
// 			} else if (isHead) {
// 				pivot.rotation.y = headRelYaw;
// 			} else if ((sflags & CONFIG.LIMB_FLAG_LOCOMOTION) !== 0) {
// 				pivot.rotation.x = (s % 2 === 0 ? swing : -swing);
// 			} else if ((sflags & CONFIG.LIMB_FLAG_MANIPULATOR) !== 0) {
// 				pivot.rotation.x = (s % 2 === 0 ? -swing * 0.65 : swing * 0.65);
// 			}

// 			const eqHandle = this.entities.equippedEntity[lBase + s];
// 			if (rig.equipHandles[s] !== eqHandle) {
// 				rig.equipHandles[s] = eqHandle;
// 				if (rig.equipMeshes[s]) {
// 					pivot.remove(rig.equipMeshes[s]);
// 					rig.equipMeshes[s] = null;
// 				}
// 				if (eqHandle !== CONFIG.NULL_ENTITY) {
// 					const eqIdx = this.entities.resolveIndex(eqHandle);
// 					if (eqIdx !== 0) {
// 						const eqAid = this.entities.archetypeId[eqIdx];
// 						const eqMeta = this.schema.idToMeta[eqAid] || {};
// 						const eqShape = `geom_${(eqMeta.visual && eqMeta.visual.shape) || 'limb_box'}`;
// 						const eqGeo = this.preloader.geometries.get(eqShape) || this.preloader.geometries.get('geom_limb_box');
// 						const eqMat = this.preloader.getArchetypeMaterial(eqAid);
// 						const eqMesh = new THREE.Mesh(eqGeo, eqMat);
// 						if (isHead && hideHeadForFirstPerson) {
// 							eqMesh.visible = false;
// 						}
// 						pivot.add(eqMesh);
// 						rig.equipMeshes[s] = eqMesh;
// 					}
// 				}
// 			} else if (rig.equipMeshes[s] && isHead) {
// 				rig.equipMeshes[s].visible = !hideHeadForFirstPerson;
// 			}
// 		}
// 	}


// 	render() {
// 		this.renderer.render(this.scene, this.camera);
// 	}
// }









// import * as THREE from 'three';
// import {
//     createCharacterPrefab,
//     createCrossbowPrefab,
//     createTreeGeometries,
//     createRockAsset,
//     createBushAsset,
//     animateCharacterPrefab
// } from './prefabFactoryClient.js';
// import { CHUNK_SIZE, VIEW_RADIUS, getActiveChunkProps, getMaxActiveProps } from './worldClient.js';
// import { DEBUG_CONFIG } from './debugClient.js';

// // Manual Frustum Test Knob: 1.0 = normal screen edge, 0.5 = inset so you can watch wire spheres cull
// export const FRUSTUM_CULL_FOV_SCALE = 1.0;

// export const entityMeshes = new Map();
// const propPools = {};

// const frustum = new THREE.Frustum();
// const projScreenMatrix = new THREE.Matrix4();
// const cullCamera = new THREE.PerspectiveCamera();
// const dummyObj = new THREE.Object3D();
// const testSphere = new THREE.Sphere();

// export function createRenderer(canvas) {
//     const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
//     renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
//     return renderer;
// }

// function createPropPool(scene, propKey, meshes, wireColor) {
//     const maxCount = getMaxActiveProps(propKey);
//     const maxGroups = (VIEW_RADIUS * 2 + 1) ** 2;

//     const instancedMeshes = meshes.map(({ geometry, material }) => {
//         const im = new THREE.InstancedMesh(geometry, material, maxCount);
//         im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
//         im.frustumCulled = false;
//         scene.add(im);
//         return im;
//     });

//     // Wireframe sphere visualizing this prop type's frustum-cull group per chunk
//     const sphereWire = new THREE.InstancedMesh(
//         new THREE.SphereGeometry(1, 14, 10),
//         new THREE.MeshBasicMaterial({ color: wireColor, wireframe: true, transparent: true, opacity: 0.32 }),
//         maxGroups
//     );
//     sphereWire.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
//     sphereWire.frustumCulled = false;
//     scene.add(sphereWire);

//     return { maxCount, maxGroups, instancedMeshes, sphereWire, count: 0, sphereCount: 0 };
// }

// function initPropPools(scene) {
//     const tree = createTreeGeometries();
//     const rock = createRockAsset();
//     const bush = createBushAsset();

//     propPools.trees = createPropPool(scene, 'trees', [
//         { geometry: tree.trunkGeom, material: tree.trunkMat },
//         { geometry: tree.canopyGeom, material: tree.canopyMat }
//     ], 0x00ffcc); // Cyan wire spheres for Tree groups

//     propPools.rocks = createPropPool(scene, 'rocks', [rock], 0xffd166);   // Gold wire spheres for Rock groups
//     propPools.bushes = createPropPool(scene, 'bushes', [bush], 0x80ed99); // Green wire spheres for Bush groups
// }

// function updatePropGroupPool(pool, chunkLists, propKey) {
//     pool.count = 0;
//     pool.sphereCount = 0;
//     let culled = 0;

//     for (const chunkData of chunkLists) {
//         const group = chunkData[propKey];
//         if (!group || !group.sphere || group.items.length === 0) continue;

//         if (!frustum.intersectsSphere(group.sphere)) {
//             culled += group.items.length;
//             continue;
//         }

//         for (const p of group.items) {
//             if (pool.count >= pool.maxCount) break;
//             dummyObj.position.set(p.x, p.y, p.z);
//             dummyObj.rotation.set(0, p.yaw, 0);
//             dummyObj.scale.setScalar(p.scale);
//             dummyObj.updateMatrix();

//             for (const im of pool.instancedMeshes) im.setMatrixAt(pool.count, dummyObj.matrix);
//             pool.count++;
//         }

//         if (DEBUG_CONFIG.enabled && pool.sphereCount < pool.maxGroups) {
//             dummyObj.position.copy(group.sphere.center);
//             dummyObj.rotation.set(0, 0, 0);
//             dummyObj.scale.setScalar(group.sphere.radius);
//             dummyObj.updateMatrix();
//             pool.sphereWire.setMatrixAt(pool.sphereCount++, dummyObj.matrix);
//         }
//     }

//     for (const im of pool.instancedMeshes) {
//         im.count = pool.count;
//         im.instanceMatrix.needsUpdate = true;
//     }

//     pool.sphereWire.visible = DEBUG_CONFIG.enabled;
//     pool.sphereWire.count = DEBUG_CONFIG.enabled ? pool.sphereCount : 0;
//     if (DEBUG_CONFIG.enabled) pool.sphereWire.instanceMatrix.needsUpdate = true;

//     return culled;
// }

// export function resizeViewport(viewportWrap, gameCanvas, debugCanvas, renderer, camera) {
//     const w = viewportWrap.clientWidth || 800;
//     const h = viewportWrap.clientHeight || 500;
//     if (gameCanvas.width !== w || gameCanvas.height !== h) {
//         gameCanvas.width = w;
//         gameCanvas.height = h;
//         debugCanvas.width = w;
//         debugCanvas.height = h;
//         renderer.setSize(w, h, false);
//         camera.aspect = w / h;
//         camera.updateProjectionMatrix();
//     }
// }

// export function syncAndRenderEntities(renderer, scene, camera, registry, timeSec) {
//     if (!propPools.trees) initPropPools(scene);

//     cullCamera.copy(camera);
//     cullCamera.fov = camera.fov * FRUSTUM_CULL_FOV_SCALE;
//     cullCamera.updateProjectionMatrix();
//     cullCamera.updateMatrixWorld();

//     projScreenMatrix.multiplyMatrices(cullCamera.projectionMatrix, cullCamera.matrixWorldInverse);
//     frustum.setFromProjectionMatrix(projScreenMatrix);

//     const chunkLists = Array.from(getActiveChunkProps().values());
//     let culledCount = 0;
//     culledCount += updatePropGroupPool(propPools.trees, chunkLists, 'trees');
//     culledCount += updatePropGroupPool(propPools.rocks, chunkLists, 'rocks');
//     culledCount += updatePropGroupPool(propPools.bushes, chunkLists, 'bushes');

//     // Animated Characters & Dynamic World Items
//     const activeIds = new Set(Object.keys(registry.posX));
//     const camCx = Math.floor(camera.position.x / CHUNK_SIZE);
//     const camCz = Math.floor(camera.position.z / CHUNK_SIZE);

//     for (const [id, mesh] of entityMeshes.entries()) {
//         if (!activeIds.has(id)) {
//             if (mesh.parent) mesh.parent.remove(mesh);
//             entityMeshes.delete(id);
//         }
//     }

//     for (const id of activeIds) {
//         const kind = registry.kind[id];
//         let mesh = entityMeshes.get(id);
//         if (!mesh) {
//             mesh = kind === 'item'
//                 ? createCrossbowPrefab()
//                 : createCharacterPrefab(registry.race[id], registry.bodyType[id], registry.skinTone[id]);
//             scene.add(mesh);
//             entityMeshes.set(id, mesh);
//         }

//         if (kind === 'item') {
//             const istate = registry.itemState[id];
//             const ownerId = String(registry.ownerId[id]);
//             if (istate === 'equipped' && entityMeshes.has(ownerId)) {
//                 const socket = entityMeshes.get(ownerId).userData.rig?.rightHandSocket;
//                 if (socket && mesh.parent !== socket) {
//                     socket.add(mesh);
//                     mesh.position.set(0, -0.05, 0);
//                     mesh.rotation.set(-Math.PI / 2, 0, 0);
//                 }
//                 mesh.visible = entityMeshes.get(ownerId).visible;
//                 continue;
//             } else if (istate === 'inventory') {
//                 mesh.visible = false;
//                 continue;
//             } else if (mesh.parent !== scene) {
//                 scene.add(mesh);
//                 mesh.rotation.set(0, 0, 0);
//             }
//         }

//         const ex = registry.posX[id];
//         const ey = registry.posY[id];
//         const ez = registry.posZ[id];
//         const inChunkRange = (registry.layer[id] === registry.activeLayer) &&
//             (Math.abs(Math.floor(ex / CHUNK_SIZE) - camCx) <= VIEW_RADIUS) &&
//             (Math.abs(Math.floor(ez / CHUNK_SIZE) - camCz) <= VIEW_RADIUS);

//         testSphere.center.set(ex, ey + 0.9, ez);
//         testSphere.radius = 1.3;
//         const inFrustum = inChunkRange && frustum.intersectsSphere(testSphere);

//         mesh.visible = inFrustum;
//         if (!inFrustum) {
//             culledCount++;
//             continue;
//         }

//         mesh.position.set(ex, ey, ez);
//         mesh.rotation.y = registry.yaw[id] || 0;

//         if (kind === 'character') {
//             const speed = Math.hypot(registry.velX[id] || 0, registry.velZ[id] || 0);
//             animateCharacterPrefab(mesh, speed, timeSec, registry.heldItem[id] !== null);
//         }
//     }

//     renderer.render(scene, camera);

//     registry.renderStats = {
//         drawCalls: renderer.info.render.calls,
//         triangles: renderer.info.render.triangles,
//         instancedProps: propPools.trees.count + propPools.rocks.count + propPools.bushes.count,
//         culledObjects: culledCount
//     };
// }
