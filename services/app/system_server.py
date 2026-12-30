"""
system_server.py
Authoritative systemic simulation:
- Global deterministic worldTick clock & day/night phase
- Fixed-size stimulus ring buffer (sound, sight, stealth)
- 2D faction hostility matrix queries
- Melee/combat raycast resolution with localized limb trauma, swing/hit flags & bleeding ticks
- Systemic NPC daily schedules & AI perception/pursuit loop
"""

import math
from typing import Optional
import numpy as np

from services.app import config_server as CFG
from services.app.schema_server import SchemaRegistry
from services.app.entity_server import EntityStore
from services.app.world_server import WorldManager
from services.app.physics_server import PhysicsServer

STIMULUS_RING_SIZE: int = 256
STIM_SOUND: int = 1
STIM_COMBAT: int = 2

class SystemServer:
	"""Runs systemic world simulation rules over flat DOD SoA buffers."""

	def __init__(
		self,
		schema: SchemaRegistry,
		entities: EntityStore,
		world: WorldManager,
		physics: PhysicsServer
	) -> None:
		self.schema = schema
		self.entities = entities
		self.world = world
		self.physics = physics

		self.world_tick: int = 0
		self.day_fraction: float = 0.25
		self.time_offset_ticks: int = 0


		# Fixed Stimulus Ring Buffer (DOD flat arrays)
		self.stim_type = np.zeros(STIMULUS_RING_SIZE, dtype=np.uint8)
		self.stim_source = np.zeros(STIMULUS_RING_SIZE, dtype=np.uint32)
		self.stim_pos = np.zeros((STIMULUS_RING_SIZE, 3), dtype=np.float64)
		self.stim_radius = np.zeros(STIMULUS_RING_SIZE, dtype=np.float32)
		self.stim_tick = np.zeros(STIMULUS_RING_SIZE, dtype=np.uint32)
		self._stim_cursor: int = 0

		# Per-entity action cooldowns & animation state timers
		self.attack_cooldown = np.zeros(CFG.MAX_ENTITIES, dtype=np.uint16)
		self.swing_timer = np.zeros(CFG.MAX_ENTITIES, dtype=np.uint8)
		self.hit_react_timer = np.zeros(CFG.MAX_ENTITIES, dtype=np.uint8)

		self.bow_draw_ticks = np.zeros(CFG.MAX_ENTITIES, dtype=np.uint16)

		self.ai_paused: bool = False


		self.ai_target = np.zeros(CFG.MAX_ENTITIES, dtype=np.uint32)
		self.ai_home_pos = np.zeros((CFG.MAX_ENTITIES, 3), dtype=np.float64)

	def emit_stimulus(
		self,
		stim_type: int,
		source_handle: int,
		x: float,
		y: float,
		z: float,
		radius: float
	) -> None:
		slot = self._stim_cursor % STIMULUS_RING_SIZE
		self.stim_type[slot] = stim_type
		self.stim_source[slot] = source_handle
		self.stim_pos[slot, 0] = x
		self.stim_pos[slot, 1] = y
		self.stim_pos[slot, 2] = z
		self.stim_radius[slot] = radius
		self.stim_tick[slot] = self.world_tick
		self._stim_cursor += 1

	def get_faction_relation(self, fac_a: int, fac_b: int) -> int:
		if fac_a == fac_b:
			return 100
		fc = self.schema.faction_count
		if fac_a >= 0 and fc > fac_a and fac_b >= 0 and fc > fac_b:
			return int(self.schema.faction_relations[fac_a, fac_b])
		return 0

	def get_equipped_bow_aid(self, idx: int) -> int:
		aid = int(self.entities.archetype_id[idx])
		scount = int(self.schema.socket_count[aid])
		bow_aid = self.schema.key_to_id.get("item_hunting_bow", 13)
		for s in range(scount):
			eq_h = int(self.entities.equipped_entity[idx, s])
			if eq_h != CFG.NULL_ENTITY:
				eq_idx = self.entities.resolve_index(eq_h)
				if eq_idx != 0 and int(self.entities.archetype_id[eq_idx]) == bow_aid:
					return bow_aid
		return 0

	def _pop_one_arrow_handle(self, actor_idx: int, actor_handle: int) -> int:
		arrow_aid = self.schema.key_to_id.get("item_iron_arrow", 14)
		quiver_aid = self.schema.key_to_id.get("item_leather_quiver", 15)

		aid = int(self.entities.archetype_id[actor_idx])
		scount = int(self.schema.socket_count[aid])
		quiver_handle = CFG.NULL_ENTITY
		for s in range(scount):
			eq_h = int(self.entities.equipped_entity[actor_idx, s])
			if eq_h != CFG.NULL_ENTITY:
				eq_idx = self.entities.resolve_index(eq_h)
				if eq_idx != 0 and int(self.entities.archetype_id[eq_idx]) == quiver_aid:
					quiver_handle = eq_h
					break

		for idx in range(1, self.entities.high_water_mark):
			if (int(self.entities.flags[idx]) & CFG.FLAG_ACTIVE) == 0:
				continue
			if int(self.entities.archetype_id[idx]) != arrow_aid:
				continue
			p_cont = int(self.entities.parent_container[idx])
			if (quiver_handle != CFG.NULL_ENTITY and p_cont == quiver_handle) or p_cont == actor_handle:
				ah = self.entities.make_handle(idx)
				self.entities.remove_from_container(ah)
				return ah
		return CFG.NULL_ENTITY

	def update_bow_action(self, idx: int, holding_primary: bool) -> bool:
		"""Handles click-and-hold bow draw and release-to-fire. Returns True if bow handled the input."""
		bow_aid = self.get_equipped_bow_aid(idx)
		if bow_aid == 0:
			if self.bow_draw_ticks[idx] > 0:
				self.bow_draw_ticks[idx] = 0
				self.entities.flags[idx] = int(self.entities.flags[idx]) & ~CFG.FLAG_DRAWING_BOW
				self.entities.mark_dirty(idx, CFG.DELTA_FLAGS, persist=False)
			return False

		flags = int(self.entities.flags[idx])
		if (flags & CFG.FLAG_ACTIVE) == 0 or (flags & CFG.FLAG_DEAD) != 0:
			return True

		if holding_primary:
			if self.bow_draw_ticks[idx] == 0:
				self.entities.flags[idx] = flags | CFG.FLAG_DRAWING_BOW
				self.entities.mark_dirty(idx, CFG.DELTA_FLAGS, persist=False)
			if 24 > self.bow_draw_ticks[idx]:
				self.bow_draw_ticks[idx] += 1
			return True

		drawn = int(self.bow_draw_ticks[idx])
		if drawn > 0:
			self.bow_draw_ticks[idx] = 0
			self.entities.flags[idx] = flags & ~CFG.FLAG_DRAWING_BOW
			self.entities.mark_dirty(idx, CFG.DELTA_FLAGS, persist=False)

			attacker_handle = self.entities.make_handle(idx)
			ah = self._pop_one_arrow_handle(idx, attacker_handle) if drawn >= 3 else CFG.NULL_ENTITY
			if ah != CFG.NULL_ENTITY:
				a_idx = self.entities.resolve_index(ah)
				if a_idx != 0:
					draw_ratio = min(1.0, drawn / 20.0)
					launch_speed = 15.0 + draw_ratio * 31.0

					yaw = float(self.entities.yaw_pitch[idx, 0])
					pitch = float(self.entities.yaw_pitch[idx, 1])
					cos_p = math.cos(pitch)
					dx = -math.sin(yaw) * cos_p
					dy = math.sin(pitch)
					dz = -math.cos(yaw) * cos_p

					ox = float(self.entities.pos[idx, 0]) + dx * 0.65
					oy = float(self.entities.pos[idx, 1]) + float(self.entities.bounds[idx, 1]) * 1.45 + dy * 0.45
					oz = float(self.entities.pos[idx, 2]) + dz * 0.65

					self.entities.pos[a_idx, 0] = ox
					self.entities.pos[a_idx, 1] = oy
					self.entities.pos[a_idx, 2] = oz
					self.entities.vel[a_idx, 0] = dx * launch_speed
					self.entities.vel[a_idx, 1] = dy * launch_speed
					self.entities.vel[a_idx, 2] = dz * launch_speed
					self.entities.stuck_target_handle[a_idx] = attacker_handle
					self.entities.flags[a_idx] = (int(self.entities.flags[a_idx]) | CFG.FLAG_RENDERABLE | CFG.FLAG_TRANSFORM | CFG.FLAG_PHYSICS | CFG.FLAG_PROJECTILE | CFG.FLAG_DIRTY_NET) & 0xFFFFFFFF
					self.entities.set_direction_quaternion(a_idx, dx, dy, dz)
					self.entities.mark_dirty(a_idx, CFG.DELTA_POS | CFG.DELTA_ROT | CFG.DELTA_VEL | CFG.DELTA_FLAGS | CFG.DELTA_CONTAINER, persist=False)
					self.emit_stimulus(STIM_SOUND, attacker_handle, ox, oy, oz, 14.0)
		return True



	def perform_primary_attack(self, attacker_idx: int) -> Optional[int]:
		"""Executes a forward melee/tool strike from attacker_idx, returning hit EntityHandle or None."""
		if 0 >= attacker_idx or attacker_idx >= CFG.MAX_ENTITIES:
			return None
		if self.attack_cooldown[attacker_idx] > 0:
			return None

		flags = int(self.entities.flags[attacker_idx])
		if (flags & CFG.FLAG_ACTIVE) == 0 or (flags & CFG.FLAG_DEAD) != 0:
			return None

		self.attack_cooldown[attacker_idx] = 10
		self.swing_timer[attacker_idx] = 8
		self.entities.flags[attacker_idx] = int(self.entities.flags[attacker_idx]) | CFG.FLAG_SWINGING
		self.entities.mark_dirty(attacker_idx, CFG.DELTA_FLAGS, persist=False)

		attacker_handle = self.entities.make_handle(attacker_idx)

		base_dmg = 12.0
		aid = int(self.entities.archetype_id[attacker_idx])
		scount = int(self.schema.socket_count[aid])
		for s in range(scount):
			eq_h = int(self.entities.equipped_entity[attacker_idx, s])
			if eq_h != CFG.NULL_ENTITY:
				eq_idx = self.entities.resolve_index(eq_h)
				if eq_idx != 0:
					wdmg = float(self.schema.damage[int(self.entities.archetype_id[eq_idx])])
					if wdmg > 0.0:
						base_dmg = max(base_dmg, wdmg)

		yaw = float(self.entities.yaw_pitch[attacker_idx, 0])
		pitch = float(self.entities.yaw_pitch[attacker_idx, 1])
		cos_p = math.cos(pitch)
		dx = -math.sin(yaw) * cos_p
		dy = math.sin(pitch)
		dz = -math.cos(yaw) * cos_p

		ox = float(self.entities.pos[attacker_idx, 0])
		oy = float(self.entities.pos[attacker_idx, 1]) + float(self.entities.bounds[attacker_idx, 1]) * 1.3
		oz = float(self.entities.pos[attacker_idx, 2])

		self.emit_stimulus(STIM_COMBAT, attacker_handle, ox, oy, oz, 24.0)

		hit = self.physics.raycast_entities((ox, oy, oz), (dx, dy, dz), max_dist=2.75, ignore_idx=attacker_idx)
		if hit is None:
			return None

		target_handle, _, hit_socket = hit
		t_idx = self.entities.resolve_index(target_handle)
		if t_idx == 0:
			return None

		_, killed = self.entities.apply_limb_damage(target_handle, hit_socket, base_dmg)
		self.hit_react_timer[t_idx] = 6
		self.entities.flags[t_idx] = int(self.entities.flags[t_idx]) | CFG.FLAG_HIT_REACT
		self.entities.mark_dirty(t_idx, CFG.DELTA_FLAGS, persist=False)

		if (int(self.entities.flags[t_idx]) & CFG.FLAG_AI_AGENT) != 0 and not killed:
			self.ai_target[t_idx] = attacker_handle

		return target_handle

	def step(self, dt: float) -> None:
		self.world_tick += 1
		# self.day_fraction = ((self.world_tick + 18000) % CFG.WORLD_SUBTICKS_PER_DAY) / float(CFG.WORLD_SUBTICKS_PER_DAY)
		sub = CFG.WORLD_SUBTICKS_PER_DAY
		self.day_fraction = (((self.world_tick + 18000 + self.time_offset_ticks) % sub) + sub) % sub / float(sub)

		hwm = self.entities.high_water_mark
		for idx in range(1, hwm):
			if self.attack_cooldown[idx] > 0:
				self.attack_cooldown[idx] -= 1

			if self.swing_timer[idx] > 0:
				self.swing_timer[idx] -= 1
				if self.swing_timer[idx] == 0:
					self.entities.flags[idx] = int(self.entities.flags[idx]) & ~CFG.FLAG_SWINGING
					self.entities.mark_dirty(idx, CFG.DELTA_FLAGS, persist=False)

			if self.hit_react_timer[idx] > 0:
				self.hit_react_timer[idx] -= 1
				if self.hit_react_timer[idx] == 0:
					self.entities.flags[idx] = int(self.entities.flags[idx]) & ~CFG.FLAG_HIT_REACT
					self.entities.mark_dirty(idx, CFG.DELTA_FLAGS, persist=False)

			f = int(self.entities.flags[idx])
			if (f & CFG.FLAG_ACTIVE) == 0:
				continue

			if (f & CFG.FLAG_ANATOMY) != 0 and (f & CFG.FLAG_DEAD) == 0 and (self.world_tick % 20) == 0:
				self._step_bleeding(idx)

			if not self.ai_paused and (f & CFG.FLAG_AI_AGENT) != 0 and (f & CFG.FLAG_DEAD) == 0 and ((self.world_tick + idx) % 4) == 0:
				self._step_ai_agent(idx)


	def _step_bleeding(self, idx: int) -> None:
		aid = int(self.entities.archetype_id[idx])
		scount = int(self.schema.socket_count[aid])
		bleed_count = 0
		for s in range(scount):
			if (int(self.entities.limb_flags[idx, s]) & CFG.LIMB_FLAG_BLEEDING) != 0:
				bleed_count += 1
		if bleed_count > 0:
			handle = self.entities.make_handle(idx)
			self.entities.apply_limb_damage(handle, 0, float(bleed_count) * 0.75)

	def _step_ai_agent(self, idx: int) -> None:
		ax = float(self.entities.pos[idx, 0])
		ay = float(self.entities.pos[idx, 1])
		az = float(self.entities.pos[idx, 2])
		my_fac = int(self.entities.faction_id[idx])

		if self.ai_home_pos[idx, 0] == 0.0 and self.ai_home_pos[idx, 2] == 0.0:
			self.ai_home_pos[idx, 0] = ax
			self.ai_home_pos[idx, 1] = ay
			self.ai_home_pos[idx, 2] = az

		target_h = int(self.ai_target[idx])
		t_idx = self.entities.resolve_index(target_h) if target_h != CFG.NULL_ENTITY else 0

		if t_idx != 0:
			if (int(self.entities.flags[t_idx]) & CFG.FLAG_DEAD) != 0:
				t_idx = 0
				self.ai_target[idx] = CFG.NULL_ENTITY
			else:
				dist = math.hypot(float(self.entities.pos[t_idx, 0]) - ax, float(self.entities.pos[t_idx, 2]) - az)
				if dist > 42.0:
					t_idx = 0
					self.ai_target[idx] = CFG.NULL_ENTITY

		if t_idx == 0 and my_fac != 1:
			best_dist = 22.0
			for other in range(1, self.entities.high_water_mark):
				if other == idx:
					continue
				of = int(self.entities.flags[other])
				if (of & CFG.FLAG_ACTIVE) == 0 or (of & CFG.FLAG_DEAD) != 0 or (of & CFG.FLAG_ANATOMY) == 0:
					continue
				rel = self.get_faction_relation(my_fac, int(self.entities.faction_id[other]))
				if rel > -25:
					continue
				odist = math.hypot(float(self.entities.pos[other, 0]) - ax, float(self.entities.pos[other, 2]) - az)
				if best_dist > odist:
					best_dist = odist
					t_idx = other
					self.ai_target[idx] = self.entities.make_handle(other)

		if t_idx != 0:
			tx = float(self.entities.pos[t_idx, 0])
			tz = float(self.entities.pos[t_idx, 2])
			dx = tx - ax
			dz = tz - az
			dist = math.hypot(dx, dz)
			yaw = math.atan2(-dx, -dz)

			if dist > 2.1:
				self.physics.apply_actor_input(idx, 0.0, 1.0, yaw, 0.0, CFG.BTN_SPRINT, 0)
			else:
				self.physics.apply_actor_input(idx, 0.0, 0.0, yaw, 0.0, CFG.BTN_PRIMARY, 0)
				self.perform_primary_attack(idx)
		else:
			if my_fac == 1:
				phase = (self.world_tick // 120) + idx * 7
				if (phase % 3) == 0:
					if abs(float(self.entities.vel[idx, 0])) > 0.01 or abs(float(self.entities.vel[idx, 2])) > 0.01:
						self.physics.apply_actor_input(idx, 0.0, 0.0, float(self.entities.yaw_pitch[idx, 0]), 0.0, CFG.BTN_NONE, 0)
				else:
					ang = ((phase * 1.6180339) % 1.0) * math.tau
					dist_r = 6.0 + ((idx * 13 + phase) % 14)
					goal_x = float(self.ai_home_pos[idx, 0]) + math.cos(ang) * dist_r
					goal_z = float(self.ai_home_pos[idx, 2]) + math.sin(ang) * dist_r
					dx = goal_x - ax
					dz = goal_z - az
					if math.hypot(dx, dz) > 1.4:
						yaw = math.atan2(-dx, -dz)
						self.physics.apply_actor_input(idx, 0.0, 0.42, yaw, 0.0, CFG.BTN_NONE, 0)
					elif abs(float(self.entities.vel[idx, 0])) > 0.01 or abs(float(self.entities.vel[idx, 2])) > 0.01:
						self.physics.apply_actor_input(idx, 0.0, 0.0, float(self.entities.yaw_pitch[idx, 0]), 0.0, CFG.BTN_NONE, 0)
			else:
				angle = (self.day_fraction * math.tau * 4.0) + float(idx)
				goal_x = float(self.ai_home_pos[idx, 0]) + math.cos(angle) * 8.0
				goal_z = float(self.ai_home_pos[idx, 2]) + math.sin(angle) * 8.0
				dx = goal_x - ax
				dz = goal_z - az
				if math.hypot(dx, dz) > 1.5:
					yaw = math.atan2(-dx, -dz)
					self.physics.apply_actor_input(idx, 0.0, 0.45, yaw, 0.0, CFG.BTN_NONE, 0)
				elif abs(float(self.entities.vel[idx, 0])) > 0.01 or abs(float(self.entities.vel[idx, 2])) > 0.01:
					self.physics.apply_actor_input(idx, 0.0, 0.0, float(self.entities.yaw_pitch[idx, 0]), 0.0, CFG.BTN_NONE, 0)
