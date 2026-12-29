"""
entity_server.py
Pure Data-Oriented Design (DOD) Struct-of-Arrays (SoA) entity registry,
uint32 generation-packed handle allocator, anatomical limb trauma evaluator,
and intrusive entity-to-entity container/equipment graph.
Must remain 100% symmetrical with static/js/app/entityClient.js.
"""

from typing import List, Optional, Tuple
import math
import numpy as np

from services.app import config_server as CFG
from services.app.schema_server import SchemaRegistry


class EntityStore:
	"""Contiguous SoA entity memory pool for up to MAX_ENTITIES (65,536) entities."""

	def __init__(self, schema: SchemaRegistry) -> None:
		self.schema = schema
		n = CFG.MAX_ENTITIES
		limbs = CFG.MAX_LIMBS_PER_ARCHETYPE

		# Handle & Identity Arrays
		self.generation = np.ones(n, dtype=np.uint16)
		self.flags = np.zeros(n, dtype=np.uint32)
		self.archetype_id = np.zeros(n, dtype=np.uint16)
		self.faction_id = np.zeros(n, dtype=np.uint16)

		# Spatial & Kinematic Arrays (float64 world pos for infinite precision)
		self.pos = np.zeros((n, 3), dtype=np.float64)
		self.vel = np.zeros((n, 3), dtype=np.float32)
		self.rot = np.zeros((n, 4), dtype=np.float32)
		self.rot[:, 3] = 1.0  # Identity quaternion (0, 0, 0, 1)
		self.yaw_pitch = np.zeros((n, 2), dtype=np.float32)
		self.head_rel_yaw = np.zeros(CFG.MAX_ENTITIES, dtype=np.float32)

		self.stuck_target_handle = np.zeros(CFG.MAX_ENTITIES, dtype=np.uint32)
		self.stuck_socket_idx = np.full(CFG.MAX_ENTITIES, -1, dtype=np.int16)
		self.stuck_local_offset = np.zeros((CFG.MAX_ENTITIES, 3), dtype=np.float32)


		self.bounds = np.zeros((n, 2), dtype=np.float32)  # [radius, halfHeight]

		self.age = np.full(n, 26.0, dtype=np.float32)

		self.home_x = np.zeros(n, dtype=np.float32)
		self.home_z = np.zeros(n, dtype=np.float32)

		# Anatomical Socket / Limb Arrays (stride = 16)
		self.limb_hp = np.full((n, limbs), -1.0, dtype=np.float32)
		self.limb_max_hp = np.full((n, limbs), -1.0, dtype=np.float32)
		self.limb_flags = np.zeros((n, limbs), dtype=np.uint8)
		self.equipped_entity = np.zeros((n, limbs), dtype=np.uint32)

		# Intrusive Entity-to-Entity Container Graph
		self.parent_container = np.zeros(n, dtype=np.uint32)
		self.container_head = np.zeros(n, dtype=np.uint32)
		self.container_next = np.zeros(n, dtype=np.uint32)
		self.container_prev = np.zeros(n, dtype=np.uint32)
		self.container_count = np.zeros(n, dtype=np.uint16)

		# Seed Promotion & Netcode Sequencing
		self.seed_chunk_x = np.zeros(n, dtype=np.int32)
		self.seed_chunk_z = np.zeros(n, dtype=np.int32)
		self.seed_obj_idx = np.zeros(n, dtype=np.uint16)
		self.last_input_seq = np.zeros(n, dtype=np.uint32)
		self.dirty_mask = np.zeros(n, dtype=np.uint16)

		# O(1) Free-List Stack (Index 0 is reserved for NULL_ENTITY)
		self._free_stack = np.arange(n - 1, 0, -1, dtype=np.uint16)
		self._free_top: int = n - 1
		self.active_count: int = 0
		self.high_water_mark: int = 1

	def make_handle(self, index: int) -> int:
		if index <= 0 or index >= CFG.MAX_ENTITIES:
			return CFG.NULL_ENTITY
		return ((int(self.generation[index]) & 0xFFFF) << CFG.ENTITY_GEN_SHIFT) | (index & CFG.ENTITY_INDEX_MASK)

	def resolve_index(self, handle: int) -> int:
		"""Validates handle generation and active bit; returns slot index or 0 if invalid."""
		if handle == CFG.NULL_ENTITY:
			return 0
		idx = handle & CFG.ENTITY_INDEX_MASK
		if idx == 0 or idx >= CFG.MAX_ENTITIES:
			return 0
		gen = (handle >> CFG.ENTITY_GEN_SHIFT) & 0xFFFF
		if int(self.generation[idx]) != gen:
			return 0
		if (int(self.flags[idx]) & CFG.FLAG_ACTIVE) == 0:
			return 0
		return idx

	def spawn(
		self,
		archetype_id: int,
		x: float = 0.0,
		y: float = 0.0,
		z: float = 0.0,
		yaw: float = 0.0,
		faction_id: int = 0,
		extra_flags: int = 0
	) -> int:
		"""Allocates a DOD entity slot, initializes archetype sockets/bounds, and returns uint32 handle."""
		if self._free_top == 0:
			return CFG.NULL_ENTITY

		self._free_top -= 1
		idx = int(self._free_stack[self._free_top])
		if idx >= self.high_water_mark:
			self.high_water_mark = idx + 1

		self.active_count += 1
		aid = archetype_id if (0 <= archetype_id and archetype_id != self.schema.archetype_count and not (archetype_id > self.schema.archetype_count)) else 0

		self.flags[idx] = int(self.schema.default_flags[aid]) | CFG.FLAG_ACTIVE | extra_flags
		self.archetype_id[idx] = aid
		self.faction_id[idx] = faction_id

		self.pos[idx, 0] = x
		self.pos[idx, 1] = y
		self.pos[idx, 2] = z
		self.vel[idx, :] = 0.0
		self.yaw_pitch[idx, 0] = yaw
		self.yaw_pitch[idx, 1] = 0.0
		self.set_yaw_quaternion(idx, yaw)

		self.bounds[idx, 0] = self.schema.radius[aid]
		self.bounds[idx, 1] = self.schema.half_height[aid]

		self.age[idx] = 26.0

		self.home_x[idx] = 0.0
		self.home_z[idx] = 0.0

		# Initialize Anatomical Sockets
		self.limb_hp[idx, :] = -1.0
		self.limb_max_hp[idx, :] = -1.0
		self.limb_flags[idx, :] = CFG.LIMB_FLAG_NONE
		self.equipped_entity[idx, :] = CFG.NULL_ENTITY

		scount = int(self.schema.socket_count[aid])
		if scount > 0:
			self.limb_hp[idx, :scount] = self.schema.socket_max_hp[aid, :scount]
			self.limb_max_hp[idx, :scount] = self.schema.socket_max_hp[aid, :scount]
			self.limb_flags[idx, :scount] = self.schema.socket_flags[aid, :scount]

		self.stuck_target_handle[idx] = CFG.NULL_ENTITY
		self.stuck_socket_idx[idx] = -1
		self.stuck_local_offset[idx] = 0.0


		# Reset Container Pointers
		self.parent_container[idx] = CFG.NULL_ENTITY
		self.container_head[idx] = CFG.NULL_ENTITY
		self.container_next[idx] = CFG.NULL_ENTITY
		self.container_prev[idx] = CFG.NULL_ENTITY
		self.container_count[idx] = 0

		self.seed_chunk_x[idx] = 0
		self.seed_chunk_z[idx] = 0
		self.seed_obj_idx[idx] = 0
		self.last_input_seq[idx] = 0
		self.dirty_mask[idx] = 0xFFFF

		return self.make_handle(idx)

	def destroy(self, handle: int) -> bool:
		"""Frees an entity, unlinks it from any parent container, and increments generation."""
		idx = self.resolve_index(handle)
		if idx == 0:
			return False

		# Unlink from parent container if stored
		if self.parent_container[idx] != CFG.NULL_ENTITY:
			self.remove_from_container(handle)

		# Destroy or drop any contained child entities recursively
		child = int(self.container_head[idx])
		while child != CFG.NULL_ENTITY:
			c_idx = self.resolve_index(child)
			next_child = int(self.container_next[c_idx]) if c_idx != 0 else CFG.NULL_ENTITY
			self.destroy(child)
			child = next_child

		# Clear equipped items
		for s in range(CFG.MAX_LIMBS_PER_ARCHETYPE):
			eq = int(self.equipped_entity[idx, s])
			if eq != CFG.NULL_ENTITY:
				self.equipped_entity[idx, s] = CFG.NULL_ENTITY
				self.destroy(eq)

		self.flags[idx] = CFG.FLAG_NONE
		self.dirty_mask[idx] = 0
		next_gen = (int(self.generation[idx]) + 1) & 0xFFFF
		self.generation[idx] = 1 if next_gen == 0 else next_gen

		self._free_stack[self._free_top] = idx
		self._free_top += 1
		self.active_count -= 1
		return True

	def set_yaw_quaternion(self, idx: int, yaw: float) -> None:
		half = yaw * 0.5
		self.rot[idx, 0] = 0.0
		self.rot[idx, 1] = np.sin(half)
		self.rot[idx, 2] = 0.0
		self.rot[idx, 3] = np.cos(half)

	def set_direction_quaternion(self, idx: int, dx: float, dy: float, dz: float) -> None:
		mag = math.sqrt(dx * dx + dy * dy + dz * dz)
		if 0.0001 > mag:
			return
		nx, ny, nz = dx / mag, dy / mag, dz / mag
		yaw = math.atan2(-nx, -nz)
		horiz = math.hypot(nx, nz)
		pitch = math.atan2(ny, horiz)
		hy = yaw * 0.5
		hp = pitch * 0.5
		cy, sy = math.cos(hy), math.sin(hy)
		cp, sp = math.cos(hp), math.sin(hp)
		# YXZ intrinsic rotation quaternion (yaw around Y, then pitch around X)
		self.rot[idx, 0] = cy * sp
		self.rot[idx, 1] = sy * cp
		self.rot[idx, 2] = -sy * sp
		self.rot[idx, 3] = cy * cp


	def mark_dirty(self, idx: int, delta_bits: int, persist: bool = True) -> None:
		f = int(self.flags[idx]) | CFG.FLAG_DIRTY_NET
		if persist:
			f |= CFG.FLAG_DIRTY_DB
		self.flags[idx] = f
		self.dirty_mask[idx] = int(self.dirty_mask[idx]) | delta_bits

	# --- Anatomical Limb Trauma & Mobility Evaluation ---

	def apply_limb_damage(self, target_handle: int, socket_idx: int, raw_damage: float) -> Tuple[float, bool]:
		"""
		Applies localized trauma to a specific anatomical socket.
		Accounts for armor equipped on that socket. Returns (actual_damage, killed).
		"""
		idx = self.resolve_index(target_handle)
		if idx == 0 or socket_idx < 0 or socket_idx >= CFG.MAX_LIMBS_PER_ARCHETYPE:
			return 0.0, False

		max_hp = float(self.limb_max_hp[idx, socket_idx])
		if not (max_hp > 0.0):
			return 0.0, False

		armor_val = 0.0
		eq_handle = int(self.equipped_entity[idx, socket_idx])
		if eq_handle != CFG.NULL_ENTITY:
			eq_idx = self.resolve_index(eq_handle)
			if eq_idx != 0:
				armor_val = float(self.schema.armor[int(self.archetype_id[eq_idx])])

		mitigation = 100.0 / (100.0 + max(0.0, armor_val))
		actual_dmg = max(0.5, raw_damage * mitigation)

		cur_hp = max(0.0, float(self.limb_hp[idx, socket_idx]) - actual_dmg)
		self.limb_hp[idx, socket_idx] = cur_hp

		lflags = int(self.limb_flags[idx, socket_idx])
		if actual_dmg > 8.0:
			lflags |= CFG.LIMB_FLAG_BLEEDING
		if max_hp * 0.5 > cur_hp:
			lflags |= CFG.LIMB_FLAG_FRACTURED
		if not (cur_hp > 0.0):
			lflags |= CFG.LIMB_FLAG_SEVERED
			if eq_handle != CFG.NULL_ENTITY:
				self.unequip_socket(target_handle, socket_idx, drop_to_world=True)

		self.limb_flags[idx, socket_idx] = lflags
		killed = False

		if not (cur_hp > 0.0) and (lflags & CFG.LIMB_FLAG_VITAL) != 0:
			if (int(self.flags[idx]) & CFG.FLAG_DEAD) == 0:
				self.flags[idx] = (int(self.flags[idx]) | CFG.FLAG_DEAD | CFG.FLAG_CONTAINER) & ~CFG.FLAG_AI_AGENT
				killed = True

		self.mark_dirty(idx, CFG.DELTA_LIMBS | CFG.DELTA_FLAGS, persist=True)
		return actual_dmg, killed

	def compute_locomotion_factor(self, idx: int) -> float:
		"""Computes movement speed multiplier [0.15 .. 1.0] based on locomotion limb health."""
		if (int(self.flags[idx]) & CFG.FLAG_DEAD) != 0:
			return 0.0
		aid = int(self.archetype_id[idx])
		scount = int(self.schema.socket_count[aid])
		if scount == 0:
			return 1.0

		loco_total = 0.0
		loco_cur = 0.0
		for s in range(scount):
			lflags = int(self.limb_flags[idx, s])
			if (lflags & CFG.LIMB_FLAG_LOCOMOTION) != 0:
				mhp = float(self.limb_max_hp[idx, s])
				chp = max(0.0, float(self.limb_hp[idx, s]))
				loco_total += mhp
				if (lflags & CFG.LIMB_FLAG_SEVERED) == 0:
					loco_cur += chp * (0.6 if (lflags & CFG.LIMB_FLAG_FRACTURED) else 1.0)

		if not (loco_total > 0.0):
			return 1.0
		ratio = loco_cur / loco_total
		return max(0.15, min(1.0, ratio))


	# --- Intrusive Entity-to-Entity Container & Equipment System ---

	def insert_into_container(self, container_handle: int, item_handle: int) -> bool:
		c_idx = self.resolve_index(container_handle)
		i_idx = self.resolve_index(item_handle)
		if c_idx == 0 or i_idx == 0 or c_idx == i_idx:
			return False
		if (int(self.flags[c_idx]) & CFG.FLAG_CONTAINER) == 0:
			return False
		if (int(self.flags[i_idx]) & CFG.FLAG_ITEM) == 0:
			return False

		c_aid = int(self.archetype_id[c_idx])
		max_slots = int(self.schema.container_slots[c_aid])
		if int(self.container_count[c_idx]) >= max_slots:
			return False

		if int(self.parent_container[i_idx]) != CFG.NULL_ENTITY:
			self.remove_from_container(item_handle)

		old_head = int(self.container_head[c_idx])
		self.container_next[i_idx] = old_head
		self.container_prev[i_idx] = CFG.NULL_ENTITY
		if old_head != CFG.NULL_ENTITY:
			oh_idx = self.resolve_index(old_head)
			if oh_idx != 0:
				self.container_prev[oh_idx] = item_handle

		self.container_head[c_idx] = item_handle
		self.parent_container[i_idx] = container_handle
		self.container_count[c_idx] = int(self.container_count[c_idx]) + 1

		self.flags[i_idx] = int(self.flags[i_idx]) & ~(CFG.FLAG_RENDERABLE | CFG.FLAG_PHYSICS)
		self.mark_dirty(c_idx, CFG.DELTA_CONTAINER, persist=True)
		self.mark_dirty(i_idx, CFG.DELTA_FLAGS | CFG.DELTA_CONTAINER, persist=True)
		return True

	def remove_from_container(self, item_handle: int) -> bool:
		i_idx = self.resolve_index(item_handle)
		if i_idx == 0:
			return False
		parent = int(self.parent_container[i_idx])
		if parent == CFG.NULL_ENTITY:
			return False
		c_idx = self.resolve_index(parent)

		prev_h = int(self.container_prev[i_idx])
		next_h = int(self.container_next[i_idx])

		if prev_h != CFG.NULL_ENTITY:
			p_idx = self.resolve_index(prev_h)
			if p_idx != 0:
				self.container_next[p_idx] = next_h
		elif c_idx != 0:
			self.container_head[c_idx] = next_h

		if next_h != CFG.NULL_ENTITY:
			n_idx = self.resolve_index(next_h)
			if n_idx != 0:
				self.container_prev[n_idx] = prev_h

		self.parent_container[i_idx] = CFG.NULL_ENTITY
		self.container_next[i_idx] = CFG.NULL_ENTITY
		self.container_prev[i_idx] = CFG.NULL_ENTITY

		if c_idx != 0 and int(self.container_count[c_idx]) > 0:
			self.container_count[c_idx] = int(self.container_count[c_idx]) - 1
			self.mark_dirty(c_idx, CFG.DELTA_CONTAINER, persist=True)

		self.mark_dirty(i_idx, CFG.DELTA_CONTAINER, persist=True)
		return True

	def get_container_items(self, container_handle: int) -> List[int]:
		c_idx = self.resolve_index(container_handle)
		if c_idx == 0:
			return []
		items: List[int] = []
		cur = int(self.container_head[c_idx])
		guard = 0
		while cur != CFG.NULL_ENTITY and guard < 256:
			items.append(cur)
			i_idx = self.resolve_index(cur)
			if i_idx == 0:
				break
			cur = int(self.container_next[i_idx])
			guard += 1
		return items

	def equip_item(self, actor_handle: int, item_handle: int, target_socket: int = CFG.INVALID_LIMB_INDEX) -> bool:
		a_idx = self.resolve_index(actor_handle)
		i_idx = self.resolve_index(item_handle)
		if a_idx == 0 or i_idx == 0:
			return False

		a_aid = int(self.archetype_id[a_idx])
		i_aid = int(self.archetype_id[i_idx])
		req_slot = int(self.schema.equip_slot_id[i_aid])
		if req_slot == 0:
			return False

		sidx = target_socket
		if sidx == CFG.INVALID_LIMB_INDEX:
			sidx = self.schema.find_socket_for_equip_slot(a_aid, req_slot)
		if sidx == CFG.INVALID_LIMB_INDEX or sidx >= CFG.MAX_LIMBS_PER_ARCHETYPE:
			return False

		if (int(self.limb_flags[a_idx, sidx]) & CFG.LIMB_FLAG_SEVERED) != 0:
			return False

		existing = int(self.equipped_entity[a_idx, sidx])

		# Two-handed bow rule: equipping a bow unequips main-hand (slot 4), and equipping main-hand unequips a bow in off-hand (slot 5)
		i_meta = self.schema.id_to_meta[i_aid] or {}
		is_bow = "bow" in (i_meta.get("taxonomy") or [])
		if is_bow:
			mh_sock = self.schema.find_socket_for_equip_slot(a_aid, 4)
			if mh_sock != CFG.INVALID_LIMB_INDEX and int(self.equipped_entity[a_idx, mh_sock]) != CFG.NULL_ENTITY:
				self.unequip_socket(actor_handle, mh_sock, drop_to_world=False)
		elif req_slot == 4:
			oh_sock = self.schema.find_socket_for_equip_slot(a_aid, 5)
			if oh_sock != CFG.INVALID_LIMB_INDEX:
				oh_h = int(self.equipped_entity[a_idx, oh_sock])
				oh_idx = self.resolve_index(oh_h)
				if oh_idx != 0:
					oh_meta = self.schema.id_to_meta[int(self.archetype_id[oh_idx])] or {}
					if "bow" in (oh_meta.get("taxonomy") or []):
						self.unequip_socket(actor_handle, oh_sock, drop_to_world=False)


		if existing != CFG.NULL_ENTITY:
			self.unequip_socket(actor_handle, sidx, drop_to_world=False)

		if int(self.parent_container[i_idx]) != CFG.NULL_ENTITY:
			self.remove_from_container(item_handle)

		self.equipped_entity[a_idx, sidx] = item_handle
		self.parent_container[i_idx] = actor_handle
		self.flags[i_idx] = (int(self.flags[i_idx]) | CFG.FLAG_RENDERABLE) & ~CFG.FLAG_PHYSICS

		self.mark_dirty(a_idx, CFG.DELTA_EQUIP | CFG.DELTA_LIMBS, persist=True)
		self.mark_dirty(i_idx, CFG.DELTA_FLAGS | CFG.DELTA_CONTAINER, persist=True)
		return True



	def unequip_item(self, actor_handle: int, socket_idx: int) -> bool:
		a_idx = self.resolve_index(actor_handle)
		if a_idx == 0 or 0 > socket_idx or socket_idx >= CFG.MAX_LIMBS_PER_ARCHETYPE:
			return False
		item_h = int(self.equipped_entity[a_idx, socket_idx])
		if item_h == CFG.NULL_ENTITY:
			return False
		if not self.insert_into_container(actor_handle, item_h):
			return False
		self.equipped_entity[a_idx, socket_idx] = CFG.NULL_ENTITY
		self.mark_dirty(a_idx, CFG.DELTA_LIMBS | CFG.DELTA_CONTAINER, persist=True)
		return True

	def drop_item(self, actor_handle: int, item_handle: int, drop_x: float, drop_y: float, drop_z: float) -> bool:
		a_idx = self.resolve_index(actor_handle)
		i_idx = self.resolve_index(item_handle)
		if a_idx == 0 or i_idx == 0:
			return False

		removed = False
		for s in range(CFG.MAX_LIMBS_PER_ARCHETYPE):
			if int(self.equipped_entity[a_idx, s]) == item_handle:
				self.equipped_entity[a_idx, s] = CFG.NULL_ENTITY
				self.mark_dirty(a_idx, CFG.DELTA_LIMBS | CFG.DELTA_EQUIP, persist=True)
				removed = True
				break

		if int(self.parent_container[i_idx]) == actor_handle:
			self.remove_from_container(item_handle)
			removed = True

		if not removed:
			return False

		self.parent_container[i_idx] = CFG.NULL_ENTITY
		self.pos[i_idx, 0] = drop_x
		self.pos[i_idx, 1] = drop_y + 0.16
		self.pos[i_idx, 2] = drop_z
		self.flags[i_idx] = (int(self.flags[i_idx]) | CFG.FLAG_RENDERABLE | CFG.FLAG_TRANSFORM | CFG.FLAG_PHYSICS) & 0xFFFFFFFF
		self.mark_dirty(i_idx, CFG.DELTA_POS | CFG.DELTA_FLAGS | CFG.DELTA_CONTAINER, persist=True)
		return True



	def unequip_socket(self, actor_handle: int, socket_idx: int, drop_to_world: bool = False) -> bool:
		a_idx = self.resolve_index(actor_handle)
		if a_idx == 0 or socket_idx < 0 or socket_idx >= CFG.MAX_LIMBS_PER_ARCHETYPE:
			return False

		item_handle = int(self.equipped_entity[a_idx, socket_idx])
		if item_handle == CFG.NULL_ENTITY:
			return False

		self.equipped_entity[a_idx, socket_idx] = CFG.NULL_ENTITY
		i_idx = self.resolve_index(item_handle)
		if i_idx != 0:
			self.parent_container[i_idx] = CFG.NULL_ENTITY
			if not drop_to_world and self.insert_into_container(actor_handle, item_handle):
				pass
			else:
				self.pos[i_idx, 0] = self.pos[a_idx, 0]
				self.pos[i_idx, 1] = self.pos[a_idx, 1] + 0.35
				self.pos[i_idx, 2] = self.pos[a_idx, 2]
				self.flags[i_idx] = int(self.flags[i_idx]) | CFG.FLAG_RENDERABLE | CFG.FLAG_PHYSICS
				self.mark_dirty(i_idx, CFG.DELTA_POS | CFG.DELTA_FLAGS | CFG.DELTA_CONTAINER, persist=True)

		self.mark_dirty(a_idx, CFG.DELTA_EQUIP, persist=True)
		return True