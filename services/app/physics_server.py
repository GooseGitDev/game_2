"""
physics_server.py
Headless server-authoritative kinematics, terrain heightmap grounding,
spatial-hash capsule-vs-capsule depenetration, and raycast hit detection.
Must remain 100% symmetrical with static/js/app/physicsClient.js.
"""

import math
from typing import Dict, List, Optional, Tuple

from services.app import config_server as CFG
from services.app.schema_server import SchemaRegistry
from services.app.entity_server import EntityStore
from services.app.world_server import WorldManager, _hash2d


class PhysicsServer:

	"""Fixed-timestep headless physics solver operating directly on EntityStore SoA buffers."""

	def __init__(self, schema: SchemaRegistry, entities: EntityStore, world: WorldManager) -> None:
		self.schema = schema
		self.entities = entities
		self.world = world
		self.player_jump_mult: Dict[int, float] = {}

		self._broadphase_buckets: Dict[Tuple[int, int], List[int]] = {}

	def apply_actor_input(
		self,
		idx: int,
		move_x: float,
		move_y: float,
		yaw: float,
		pitch: float,
		buttons: int,
		seq: int,
		speed_mult: float = 1.0,
		head_rel_yaw: float = 0.0
	) -> None:
		"""Applies standardized virtual controller state, stance flags, and velocity."""
		if 0 >= idx or idx >= CFG.MAX_ENTITIES:
			return
		flags = int(self.entities.flags[idx])
		if (flags & CFG.FLAG_ACTIVE) == 0 or (flags & CFG.FLAG_DEAD) != 0:
			return

		prev_flags = flags
		self.entities.last_input_seq[idx] = seq
		self.entities.yaw_pitch[idx, 0] = yaw
		self.entities.yaw_pitch[idx, 1] = max(-1.52, min(1.52, pitch))
		self.entities.head_rel_yaw[idx] = max(-2.4, min(2.4, head_rel_yaw))
		self.entities.set_yaw_quaternion(idx, yaw)

		aid = int(self.entities.archetype_id[idx])
		base_speed = float(self.schema.move_speed[aid])
		base_hh = float(self.schema.half_height[aid])
		loco_factor = self.entities.compute_locomotion_factor(idx)
		clamped_mult = max(0.5, min(50.0, speed_mult))
		speed = base_speed * loco_factor * clamped_mult

		# Stance resolution (Prone > Crouch > Standing)
		if (buttons & CFG.BTN_PRONE) != 0:
			flags = (flags | CFG.FLAG_PRONE) & ~CFG.FLAG_CROUCHING
			speed *= 0.24
			self.entities.bounds[idx, 1] = base_hh * 0.28
		elif (buttons & CFG.BTN_CROUCH) != 0:
			flags = (flags | CFG.FLAG_CROUCHING) & ~CFG.FLAG_PRONE
			speed *= 0.50
			self.entities.bounds[idx, 1] = base_hh * 0.65
		else:
			flags &= ~(CFG.FLAG_CROUCHING | CFG.FLAG_PRONE)
			self.entities.bounds[idx, 1] = base_hh
			if (buttons & CFG.BTN_SPRINT) != 0 and loco_factor > 0.65:
				speed *= 1.55

		mag = math.hypot(move_x, move_y)
		nx = (move_x / mag) if mag > 1.0 else move_x
		ny = (move_y / mag) if mag > 1.0 else move_y

		sin_y = math.sin(yaw)
		cos_y = math.cos(yaw)
		fwd_x = -sin_y
		fwd_z = -cos_y
		right_x = cos_y
		right_z = -sin_y

		vx = (fwd_x * ny + right_x * nx) * speed
		vz = (fwd_z * ny + right_z * nx) * speed

		self.entities.vel[idx, 0] = vx
		self.entities.vel[idx, 2] = vz

		if (buttons & CFG.BTN_JUMP) != 0 and (flags & CFG.FLAG_GROUNDED) != 0 and loco_factor > 0.35:
			flags &= ~(CFG.FLAG_CROUCHING | CFG.FLAG_PRONE | CFG.FLAG_GROUNDED)
			self.entities.bounds[idx, 1] = base_hh
			j_mult = self.player_jump_mult.get(idx, 1.0)
			self.entities.vel[idx, 1] = 8.4 * max(0.5, loco_factor) * j_mult


		self.entities.flags[idx] = flags
		delta_bits = CFG.DELTA_POS | CFG.DELTA_ROT | CFG.DELTA_VEL
		if flags != prev_flags:
			delta_bits |= CFG.DELTA_FLAGS
		self.entities.mark_dirty(idx, delta_bits, persist=False)


	@staticmethod
	def _push_circle_from_aabb(lx: float, lz: float, r: float, min_x: float, max_x: float, min_z: float, max_z: float) -> Tuple[float, float]:
		cx = max(min_x, min(max_x, lx))
		cz = max(min_z, min(max_z, lz))
		dx = lx - cx
		dz = lz - cz
		dist_sq = dx * dx + dz * dz
		if dist_sq >= r * r:
			return lx, lz
		if dist_sq > 0.000001:
			dist = math.sqrt(dist_sq)
			push = (r - dist) / dist
			return lx + dx * push, lz + dz * push
		# Center inside box: push out along shallowest axis
		pen_left = abs(lx - min_x)
		pen_right = abs(max_x - lx)
		pen_top = abs(lz - min_z)
		pen_bot = abs(max_z - lz)
		m = min(pen_left, pen_right, pen_top, pen_bot)
		if m == pen_left:
			return min_x - r, lz
		if m == pen_right:
			return max_x + r, lz
		if m == pen_top:
			return lx, min_z - r
		return lx, max_z + r

	def _resolve_settlement_collisions(self, x: float, y: float, z: float, r: float) -> Tuple[float, float, float]:
		"""Resolves 3D horizontal wall push AND walkable top surfaces (piers, crates, fences, roofs)."""
		from services.app.world_server import REGION_SIZE
		rx = math.floor(x / REGION_SIZE)
		rz = math.floor(z / REGION_SIZE)
		floor_y = -9999.0

		for drx in (-1, 0, 1):
			for drz in (-1, 0, 1):
				s = self.world.get_settlement_at_region(rx + drx, rz + drz)
				if s is None:
					continue
				if math.hypot(x - s["cx"], z - s["cz"]) > s["radius"] * 1.6 + 24.0:
					continue

				layout = self.world.get_settlement_layout(s)

				# 1. Props & Watchtowers
				for p in layout["props"]:
					py_base = float(p.get("y", s["base_y"]))
					dx = x - p["x"]
					dz = z - p["z"]
					d = math.hypot(dx, dz)
					pkey = p["archetype_key"]

					if pkey == "prop_watchtower":
						cone_base_y = py_base + 6.4
						cone_top_y = py_base + 8.9
						max_r = 2.45
						if d > max_r + r:
							continue
						if y >= cone_base_y - 0.35:
							cone_y = cone_base_y + max(0.0, 1.0 - d / max_r) * (cone_top_y - cone_base_y)
							if y >= cone_y - 0.35:
								if cone_y > floor_y:
									floor_y = cone_y
							elif d > 0.0001:
								cur_cone_r = max_r * max(0.05, 1.0 - (y - cone_base_y) / (cone_top_y - cone_base_y))
								if cur_cone_r + r > d:
									x = p["x"] + (dx / d) * (cur_cone_r + r)
									z = p["z"] + (dz / d) * (cur_cone_r + r)
						else:
							min_d = 2.15 + r
							if min_d > d and d > 0.0001:
								x = p["x"] + (dx / d) * min_d
								z = p["z"] + (dz / d) * min_d
						continue

					if pkey == "prop_village_well":
						rim_top_y = py_base + 1.05
						roof_bot_y = py_base + 2.10
						roof_peak_y = py_base + 2.85
						roof_r = 1.55
						if d > roof_r + r:
							continue
						if y >= roof_bot_y - 0.35:
							roof_y = roof_bot_y + max(0.0, 1.0 - d / roof_r) * (roof_peak_y - roof_bot_y)
							if y >= roof_y - 0.35:
								if roof_y > floor_y:
									floor_y = roof_y
							elif d > 0.0001:
								x = p["x"] + (dx / d) * (roof_r + r)
								z = p["z"] + (dz / d) * (roof_r + r)
						else:
							min_d = 1.25 + r
							if y >= rim_top_y - 0.32:
								if min_d >= d and rim_top_y > floor_y:
									floor_y = rim_top_y
							elif min_d > d and d > 0.0001:
								x = p["x"] + (dx / d) * min_d
								z = p["z"] + (dz / d) * min_d
						continue

					pr = float(p.get("radius", 0.8))
					min_d = pr + r
					if d >= min_d:
						continue
					top_y = py_base + float(p.get("height", 1.2))
					if y >= top_y - 0.32:
						if top_y > floor_y:
							floor_y = top_y
					elif d > 0.0001:
						x = p["x"] + (dx / d) * min_d
						z = p["z"] + (dz / d) * min_d


				# 2. Buildings, Stilt Warehouses & Walkable Timber Piers
				for b in layout["buildings"]:
					hw = b["half_w"]
					hd = b["half_d"]
					wing = b.get("wing")
					max_span = max(hw, hd + (wing["hd"] * 2.0 if wing else 0.0))
					if abs(x - b["x"]) > max_span + 2.5 or abs(z - b["z"]) > max_span + 2.5:
						continue
					byaw = b["yaw"]
					cos_y = math.cos(byaw)
					sin_y = math.sin(byaw)
					rel_x = x - b["x"]
					rel_z = z - b["z"]
					lx = rel_x * cos_y - rel_z * sin_y
					lz = rel_x * sin_y + rel_z * cos_y
					by_base = float(b.get("y", s["base_y"]))

					bot_y, top_y = self._eval_building_roof_y(b["archetype_key"], by_base, lx, lz, hw, hd)
					if y + 1.45 >= bot_y:
						if y >= top_y - 0.35:
							if hw + r * 0.65 >= abs(lx) and hd + r * 0.65 >= abs(lz) and top_y > floor_y:
								floor_y = top_y
						else:
							lx, lz = self._push_circle_from_aabb(lx, lz, r + 0.14, -hw, hw, -hd, hd)

					if wing is not None:
						w_min_x = wing["cx"] - wing["hw"]
						w_max_x = wing["cx"] + wing["hw"]
						w_min_z = wing["cz"] - wing["hd"]
						w_max_z = wing["cz"] + wing["hd"]
						wt = max(0.0, 1.0 - abs(lx - wing["cx"]) / max(0.1, wing["hw"] + 0.3))
						is_manor = b["archetype_key"] == "struct_manor"
						w_roof_h = 2.40 if is_manor else 1.75
						w_top_y = by_base + (6.34 if is_manor else 3.24) + w_roof_h * wt

						if y >= w_top_y - 0.35:
							if w_min_x - r * 0.65 <= lx <= w_max_x + r * 0.65 and w_min_z - r * 0.65 <= lz <= w_max_z + r * 0.65 and w_top_y > floor_y:
								floor_y = w_top_y
						else:
							lx, lz = self._push_circle_from_aabb(lx, lz, r + 0.14, w_min_x, w_max_x, w_min_z, w_max_z)

					x = b["x"] + (lx * cos_y + lz * sin_y)
					z = b["z"] + (-lx * sin_y + lz * cos_y)



				# 3. Perimeter Stone Walls & Jumpable Wood Fences

				for w in layout["walls"]:
					hw = w["half_w"]
					hd = w["half_d"]
					if abs(x - w["x"]) > hw + 2.0 or abs(z - w["z"]) > hd + 2.0:
						continue
					wyaw = w["yaw"]
					cos_y = math.cos(wyaw)
					sin_y = math.sin(wyaw)
					rel_x = x - w["x"]
					rel_z = z - w["z"]
					lx = rel_x * cos_y - rel_z * sin_y
					lz = rel_x * sin_y + rel_z * cos_y

					wy_base = float(w.get("y", s["base_y"]))
					top_y = wy_base + (2.95 if w["archetype_key"] == "struct_stone_wall" else 1.05)

					if y >= top_y - 0.32:
						if hw + r * 0.5 >= abs(lx) and hd + r * 0.5 >= abs(lz) and top_y > floor_y:
							floor_y = top_y
					else:
						lx, lz = self._push_circle_from_aabb(lx, lz, r, -hw, hw, -hd, hd)
						x = w["x"] + (lx * cos_y + lz * sin_y)
						z = w["z"] + (-lx * sin_y + lz * cos_y)

		return x, z, floor_y

	@staticmethod
	def _eval_building_roof_y(akey: str, by_base: float, lx: float, lz: float, hw: float, hd: float) -> Tuple[float, float]:
		"""Returns (bottom_clearance_y, top_surface_y) at local (lx, lz) including pitched roof slopes."""
		if akey == "struct_wooden_pier":
			return 0.68, 0.96
		if akey == "struct_harbor_warehouse":
			return 0.62, 5.03
		if akey == "struct_cottage":
			t = max(0.0, 1.0 - abs(lx) / max(0.1, hw + 0.4))
			return by_base - 2.4, by_base + 3.10 + 2.05 * t
		if akey == "struct_longhouse":
			t = max(0.0, 1.0 - abs(lz) / max(0.1, hd + 0.45))
			return by_base - 2.4, by_base + 3.36 + 2.45 * t
		if akey == "struct_manor":
			t = max(0.0, 1.0 - abs(lz) / max(0.1, hd + 0.7))
			return by_base - 2.4, by_base + 6.36 + 3.10 * t
		if akey == "struct_smithy":
			if lx > 3.1:
				return by_base - 2.4, by_base + 5.60
			t = max(0.0, 1.0 - abs(lz) / max(0.1, hd + 0.4))
			return by_base - 2.4, by_base + 3.26 + 2.15 * t
		if akey == "struct_chapel":
			if -6.8 >= lz and 2.4 >= abs(lx):
				st = max(0.0, 1.0 - math.hypot(lx, lz + 9.2) / 3.4)
				return by_base - 2.4, by_base + 10.2 + 4.8 * st
			t = max(0.0, 1.0 - abs(lx) / max(0.1, hw + 0.5))
			return by_base - 2.4, by_base + 5.56 + 3.65 * t
		return by_base - 2.4, by_base + 3.2


	def _get_interior_colliders(self, room: dict) -> list:
		# wing = room.get("wing")
		# if wing is not None:
		# 	w_min_x = float(wing["cx"]) - (float(wing["hw"]) - 0.18)
		# 	w_max_x = float(wing["cx"]) + (float(wing["hw"]) - 0.18)
		# 	w_max_z = float(wing["cz"]) + (float(wing["hd"]) - 0.18)
		# 	w_mid_z = (id_h + w_max_z) * 0.5
		# 	add_x_door(id_h + 0.1, w_min_x, w_max_x, float(wing["cx"]), 1.45, 0.0, ih)
		# 	add_prop("bed", w_max_x - 0.9, w_max_z - 1.25, 0.0)
		# 	add_prop("shelf", w_min_x + 0.32, w_mid_z, math.pi * 0.5)
		# 	if shape == "manor":
		# 		add_prop("bed", w_max_x - 0.9, w_max_z - 1.25, 0.0, 3.05)

		if "colliders" in room:
			return room["colliders"]

		iw = float(room["iw"])
		id_h = float(room["id"])
		ih = float(room["ih"])
		shape = room.get("shape", "cottage")

		rx = int(room.get("rx", 0))
		rz = int(room.get("rz", 0))
		b_idx = int(room.get("b_idx", 0))
		bh = int(room.get("bh", 0))
		# room_seed = _hash2d(self.world.seed, rx * 131 + b_idx, rz * 977 + bh)
		room_seed = _hash2d(self.world.world_seed, rx * 131 + b_idx, rz * 977 + bh)

		flip_x = -1.0 if ((room_seed & 1) == 1 and shape != "manor") else 1.0
		door_off = ((room_seed >> 5) % 3) - 1

		walls = []

		def add_box(x0: float, z0: float, x1: float, z1: float, y0: float = 0.0, wh: float = 2.95, thick: float = 0.16) -> None:
			cx = (x0 + x1) * 0.5
			cz = (z0 + z1) * 0.5
			w = max(thick, abs(x1 - x0))
			d = max(thick, abs(z1 - z0))
			walls.append((cx - w * 0.5, cx + w * 0.5, cz - d * 0.5, cz + d * 0.5, y0, y0 + wh))

		def add_z_door(wx: float, z_start: float, z_end: float, door_z: float, door_w: float = 1.35, y0: float = 0.0, wh: float = 2.95) -> None:
			d0 = door_z - door_w * 0.5
			d1 = door_z + door_w * 0.5
			if d0 > z_start + 0.1:
				add_box(wx, z_start, wx, d0, y0, wh)
			if z_end > d1 + 0.1:
				add_box(wx, d1, wx, z_end, y0, wh)

		def add_x_door(wz: float, x_start: float, x_end: float, door_x: float, door_w: float = 1.35, y0: float = 0.0, wh: float = 2.95) -> None:
			d0 = door_x - door_w * 0.5
			d1 = door_x + door_w * 0.5
			if d0 > x_start + 0.1:
				add_box(x_start, wz, d0, wz, y0, wh)
			if x_end > d1 + 0.1:
				add_box(d1, wz, x_end, wz, y0, wh)

		def add_prop(kind: str, lx: float, lz: float, yaw: float = 0.0, ly: float = 0.0, sc: float = 1.0) -> None:
			dims = {
				"bed": (0.62, 1.05, 0.55),
				"table": (0.76, 0.50, 0.85),
				"hearth": (0.80, 0.42, 2.80),
				"chair": (0.26, 0.26, 0.90),
				"shelf": (0.56, 0.22, 1.85),
			}
			pb = dims.get(kind)
			if not pb:
				return
			cp = abs(math.cos(yaw))
			sp = abs(math.sin(yaw))
			hx = (pb[0] * cp + pb[1] * sp) * sc
			hz = (pb[0] * sp + pb[1] * cp) * sc
			walls.append((lx - hx, lx + hx, lz - hz, lz + hz, ly, ly + pb[2] * sc))

		if shape == "manor":
			f2 = 3.05
			walls.append((-4.55, -4.35, -2.6, 3.2, f2, f2 + 1.05))
			# add_box(-7.78, -2.4, -7.78, 3.2, 0.0, f2 + 0.85, 0.14)
			# add_box(-5.82, -2.4, -5.82, 3.2, 0.0, f2 + 0.85, 0.14)
			add_z_door(1.8, 0.0, id_h, 3.6, 1.45, 0.0, 2.95)
			add_x_door(0.0, 1.8, iw, 5.6, 1.45, 0.0, 2.95)
			add_prop("hearth", 0.0, id_h - 0.42, math.pi, 0.0)
			add_prop("table", -0.8, 1.6, 0.0, 0.0)
			add_prop("chair", -1.8, 1.6, math.pi * 0.5, 0.0)
			add_prop("chair", 0.2, 1.6, -math.pi * 0.5, 0.0)
			add_prop("shelf", iw - 0.32, -3.5, -math.pi * 0.5, 0.0)
			add_prop("table", 5.5, 3.8, 0.0, 0.0)
			up_h = ih - f2
			add_z_door(1.2, -id_h, 0.0, -3.6, 1.4, f2, up_h)
			add_z_door(1.2, 0.0, id_h, 3.6, 1.4, f2, up_h)
			add_box(1.2, 0.0, iw, 0.0, f2, up_h)
			add_prop("bed", iw - 1.1, -id_h + 1.4, math.pi, f2)
			add_prop("shelf", iw - 0.32, -1.2, -math.pi * 0.5, f2)
			add_prop("bed", iw - 1.1, id_h - 1.4, 0.0, f2)
			add_prop("bed", 3.4, id_h - 1.4, 0.0, f2)
		elif shape == "longhouse":
			add_z_door(-3.4, -id_h, id_h, -1.0 + door_off * 0.6, 1.4, 0.0, ih)
			add_z_door(3.4, -id_h, id_h, -1.0 - door_off * 0.6, 1.4, 0.0, ih)
			add_prop("hearth", 0.0, id_h - 0.42, math.pi)
			add_prop("table", 0.0, 0.2, 0.0)
			add_prop("chair", -1.0, 0.2, math.pi * 0.5)
			add_prop("chair", 1.0, 0.2, -math.pi * 0.5)
			add_prop("bed", -iw + 0.9, id_h - 1.3, 0.0)
			add_prop("bed", -iw + 0.9, -id_h + 1.3, math.pi)
			add_prop("bed", iw - 0.9, id_h - 1.3, 0.0)
			add_prop("shelf", iw - 0.32, -id_h + 1.4, -math.pi * 0.5)

		elif shape == "smithy":
			add_z_door(0.8, -id_h, id_h, -1.5, 1.4, 0.0, ih)
			add_prop("hearth", -2.8, id_h - 0.45, math.pi, 0.0, 1.25)
			add_prop("table", -2.6, -0.4, 0.0)
			add_prop("bed", iw - 0.9, id_h - 1.3, 0.0)
			add_prop("shelf", iw - 0.32, -id_h + 1.4, -math.pi * 0.5)
		elif shape == "chapel":
			add_z_door(3.2, 4.5, id_h, 6.8, 1.4, 0.0, ih)
			add_x_door(4.5, 3.2, iw, 5.4, 1.4, 0.0, ih)
			add_prop("table", 0.0, id_h - 2.4, 0.0, 0.0, 1.3)
			for row in range(4):
				pz = -5.5 + row * 2.6
				add_prop("chair", -2.6, pz, 0.0)
				add_prop("chair", -4.2, pz, 0.0)
				add_prop("chair", 2.6, pz, 0.0)
				add_prop("chair", 4.2, pz, 0.0)
			add_prop("bed", iw - 0.9, id_h - 1.3, 0.0)
			add_prop("shelf", iw - 0.32, 6.2, -math.pi * 0.5)
		elif shape == "harbor_warehouse":
			add_z_door(1.8, 2.0, id_h, 4.4, 1.4, 0.0, ih)
			add_x_door(2.0, 1.8, iw, 4.2, 1.4, 0.0, ih)
			add_prop("table", 4.4, 5.6, 0.0)
			add_prop("chair", 4.4, 4.6, 0.0)
			add_prop("bed", iw - 0.9, id_h - 1.3, 0.0)
		else:
			part_x = min(1.4, iw * 0.25) * flip_x
			add_z_door(part_x, -id_h, id_h, -1.2 + door_off * 0.5, 1.35, 0.0, ih)
			add_prop("hearth", -1.8 * flip_x, id_h - 0.42, math.pi)
			add_prop("table", -1.8 * flip_x, -0.2, 0.0)
			add_prop("chair", -2.7 * flip_x, -0.2, math.pi * 0.5 * flip_x)
			add_prop("chair", -0.9 * flip_x, -0.2, -math.pi * 0.5 * flip_x)
			add_prop("bed", (iw - 0.85) * flip_x, id_h - 1.25, 0.0)
			add_prop("shelf", (iw - 0.32) * flip_x, -id_h + 1.2, -math.pi * 0.5 * flip_x)


		wing = room.get("wing")
		if wing is not None:
			w_min_x = float(wing["cx"]) - (float(wing["hw"]) - 0.18)
			w_max_x = float(wing["cx"]) + (float(wing["hw"]) - 0.18)
			w_max_z = float(wing["cz"]) + (float(wing["hd"]) - 0.18)
			w_mid_z = (id_h + w_max_z) * 0.5
			add_x_door(id_h + 0.1, w_min_x, w_max_x, float(wing["cx"]), 1.45, 0.0, ih)
			add_prop("bed", w_max_x - 0.9, w_max_z - 1.25, 0.0)
			add_prop("shelf", w_min_x + 0.32, w_mid_z, math.pi * 0.5)
			if shape == "manor":
				add_prop("bed", w_max_x - 0.9, w_max_z - 1.25, 0.0, 3.05)

		room["colliders"] = walls
		return walls


	def step(self, dt: float) -> None:
		"""Advances gravity, velocity integration, ballistic projectiles, stuck arrows, 3D building collisions, and entity separation."""
		hwm = self.entities.high_water_mark
		flags_arr = self.entities.flags
		pos_arr = self.entities.pos
		vel_arr = self.entities.vel
		bounds_arr = self.entities.bounds
		parent_arr = self.entities.parent_container

		for idx in range(1, hwm):
			f = int(flags_arr[idx])
			if (f & CFG.FLAG_ACTIVE) == 0:
				continue

			is_proj = (f & CFG.FLAG_PROJECTILE) != 0
			stuck_h = int(self.entities.stuck_target_handle[idx])

			# Embedded arrow attached to a living or dead body
			if not is_proj and stuck_h != CFG.NULL_ENTITY:
				t_idx = self.entities.resolve_index(stuck_h)
				if t_idx != 0 and (int(flags_arr[t_idx]) & CFG.FLAG_ACTIVE) != 0:
					pos_arr[idx, 0] = float(pos_arr[t_idx, 0]) + float(self.entities.stuck_local_offset[idx, 0])
					pos_arr[idx, 1] = float(pos_arr[t_idx, 1]) + float(self.entities.stuck_local_offset[idx, 1])
					pos_arr[idx, 2] = float(pos_arr[t_idx, 2]) + float(self.entities.stuck_local_offset[idx, 2])
					self.entities.mark_dirty(idx, CFG.DELTA_POS, persist=False)
				else:
					self.entities.stuck_target_handle[idx] = CFG.NULL_ENTITY
					ground_y = self.world.sample_height_exact(float(pos_arr[idx, 0]), float(pos_arr[idx, 2]))
					pos_arr[idx, 1] = ground_y + 0.12
					self.entities.mark_dirty(idx, CFG.DELTA_POS, persist=False)
				continue

			if (f & CFG.FLAG_PHYSICS) == 0 or int(parent_arr[idx]) != CFG.NULL_ENTITY:
				continue

			old_x = float(pos_arr[idx, 0])
			old_y = float(pos_arr[idx, 1])
			old_z = float(pos_arr[idx, 2])

			vx = float(vel_arr[idx, 0])
			vy = float(vel_arr[idx, 1]) + CFG.GRAVITY * dt
			vz = float(vel_arr[idx, 2])

			next_x = old_x + vx * dt
			next_y = old_y + vy * dt
			next_z = old_z + vz * dt

			if is_proj:
				seg_dx = next_x - old_x
				seg_dy = next_y - old_y
				seg_dz = next_z - old_z
				seg_len = math.sqrt(seg_dx * seg_dx + seg_dy * seg_dy + seg_dz * seg_dz)
				if seg_len > 0.0001:
					self.entities.set_direction_quaternion(idx, seg_dx, seg_dy, seg_dz)
					shooter_idx = self.entities.resolve_index(stuck_h) if stuck_h != CFG.NULL_ENTITY else 0
					hit = self.raycast_entities(
						(old_x, old_y, old_z),
						(seg_dx / seg_len, seg_dy / seg_len, seg_dz / seg_len),
						max_dist=seg_len + 0.15,
						ignore_idx=shooter_idx
					)
					if hit is not None:
						target_h, hit_dist, hit_socket = hit
						t_idx = self.entities.resolve_index(target_h)
						if t_idx != 0:
							hit_x = old_x + (seg_dx / seg_len) * (hit_dist + 0.24)
							hit_y = old_y + (seg_dy / seg_len) * (hit_dist + 0.24)
							hit_z = old_z + (seg_dz / seg_len) * (hit_dist + 0.24)

							arrow_dmg = float(self.schema.damage[int(self.entities.archetype_id[idx])])
							total_dmg = 34.0 + max(0.0, arrow_dmg)
							self.entities.apply_limb_damage(target_h, hit_socket, total_dmg)

							f &= ~(CFG.FLAG_PROJECTILE | CFG.FLAG_PHYSICS)
							flags_arr[idx] = f
							vel_arr[idx, 0] = 0.0
							vel_arr[idx, 1] = 0.0
							vel_arr[idx, 2] = 0.0
							self.entities.stuck_target_handle[idx] = target_h
							self.entities.stuck_socket_idx[idx] = hit_socket
							self.entities.stuck_local_offset[idx, 0] = hit_x - float(pos_arr[t_idx, 0])
							self.entities.stuck_local_offset[idx, 1] = hit_y - float(pos_arr[t_idx, 1])
							self.entities.stuck_local_offset[idx, 2] = hit_z - float(pos_arr[t_idx, 2])
							pos_arr[idx, 0] = hit_x
							pos_arr[idx, 1] = hit_y
							pos_arr[idx, 2] = hit_z
							self.entities.mark_dirty(idx, CFG.DELTA_POS | CFG.DELTA_ROT | CFG.DELTA_VEL | CFG.DELTA_FLAGS, persist=False)
							continue

				ground_y = self.world.sample_height_exact(next_x, next_z)
				if ground_y >= next_y:
					f &= ~CFG.FLAG_PROJECTILE
					flags_arr[idx] = f
					pos_arr[idx, 0] = next_x
					pos_arr[idx, 1] = ground_y + 0.12
					pos_arr[idx, 2] = next_z
					vel_arr[idx, 0] = 0.0
					vel_arr[idx, 1] = 0.0
					vel_arr[idx, 2] = 0.0
					self.entities.stuck_target_handle[idx] = CFG.NULL_ENTITY
					self.entities.mark_dirty(idx, CFG.DELTA_POS | CFG.DELTA_ROT | CFG.DELTA_VEL | CFG.DELTA_FLAGS, persist=False)
					continue

				pos_arr[idx, 0] = next_x
				pos_arr[idx, 1] = next_y
				pos_arr[idx, 2] = next_z
				vel_arr[idx, 0] = vx
				vel_arr[idx, 1] = vy
				vel_arr[idx, 2] = vz
				self.entities.mark_dirty(idx, CFG.DELTA_POS | CFG.DELTA_ROT | CFG.DELTA_VEL, persist=False)
				continue

			ent_h = self.entities.make_handle(idx)
			room = getattr(self, "active_interiors", {}).get(ent_h)
			r = float(bounds_arr[idx, 0])

			total_dx = vx * dt
			total_dz = vz * dt
			move_dist = math.hypot(total_dx, total_dz)
			sub_steps = max(1, min(32, int(math.ceil(move_dist / 0.25))))
			step_dx = total_dx / sub_steps
			step_dz = total_dz / sub_steps
			step_dy = (vy * dt) / sub_steps

			cur_x = old_x
			cur_y = old_y
			cur_z = old_z
			ground_y = 0.0

			for _ in range(sub_steps):
				next_x = cur_x + step_dx
				next_y = cur_y + step_dy
				next_z = cur_z + step_dz

				if room is not None:
					ryaw = room["room_yaw"]
					cos_r = math.cos(ryaw)
					sin_r = math.sin(ryaw)
					rel_x = next_x - room["anchor_x"]
					rel_z = next_z - room["anchor_z"]
					lx = rel_x * cos_r - rel_z * sin_r
					lz = rel_x * sin_r + rel_z * cos_r
					local_foot_y = cur_y - float(room["anchor_y"])
					local_floor_y = 0.0

					for min_x, max_x, min_z, max_z, min_y, max_y in self._get_interior_colliders(room):
						if local_foot_y >= max_y - 0.18 and max_y <= 2.6:
							if min_x - r * 0.45 <= lx <= max_x + r * 0.45 and min_z - r * 0.45 <= lz <= max_z + r * 0.45:
								local_floor_y = max(local_floor_y, max_y)
						elif local_foot_y + 1.6 >= min_y and max_y > local_foot_y + 0.15:
							lx, lz = self._push_circle_from_aabb(lx, lz, r + 0.18, min_x, max_x, min_z, max_z)

					if room.get("shape") == "manor":
						floor2_y = 3.05
						t = max(0.0, min(1.0, (lz - (-2.4)) / 5.6))
						sy = t * floor2_y
						if sy > local_foot_y + 0.24:
							lx, lz = self._push_circle_from_aabb(lx, lz, r + 0.12, -7.75, -5.85, -2.4, 3.2)
						elif -7.75 - r * 0.3 <= lx <= -5.85 + r * 0.3 and -2.4 - r * 0.5 <= lz <= 3.2 + r * 0.5:
							local_floor_y = max(local_floor_y, sy)

						if local_foot_y >= floor2_y - 0.35:
							if (-4.4 - r * 0.4 <= lx <= room["iw"] + r * 0.4) or (-room["iw"] - r * 0.4 <= lx <= -4.4 and 3.2 - r * 0.4 <= lz <= room["id"] + r * 0.4):
								local_floor_y = max(local_floor_y, floor2_y)


					lim_w = max(0.5, room["iw"] - (r + 0.36))
					lim_d = max(0.5, room["id"] - (r + 0.36))
					wing = room.get("wing")
					if wing is not None and lz > lim_d:
						w_min_x = float(wing["cx"]) - (float(wing["hw"]) - 0.18)
						w_max_x = float(wing["cx"]) + (float(wing["hw"]) - 0.18)
						w_max_z = float(wing["cz"]) + (float(wing["hd"]) - 0.18)
						if w_min_x + (r + 0.25) <= lx <= w_max_x - (r + 0.25):
							lx = max(w_min_x + (r + 0.32), min(w_max_x - (r + 0.32), lx))
							lz = min(w_max_z - (r + 0.36), lz)
						else:
							lx = max(-lim_w, min(lim_w, lx))
							lz = max(-lim_d, min(lim_d, lz))
					else:
						lx = max(-lim_w, min(lim_w, lx))
						lz = max(-lim_d, min(lim_d, lz))


					next_x = room["anchor_x"] + (lx * cos_r + lz * sin_r)
					next_z = room["anchor_z"] + (-lx * sin_r + lz * cos_r)
					ground_y = float(room["anchor_y"]) + local_floor_y

					actor_h = float(bounds_arr[idx, 1]) * 2.0
					ceil_limit_y = float(room["anchor_y"]) + float(room["ih"]) - actor_h - 0.08
					if room.get("shape") == "manor" and float(room["anchor_y"]) + 2.85 > cur_y + actor_h * 0.5:
						if (lx >= -4.4 - r * 0.3) or (-4.4 >= lx and lz >= 3.2 - r * 0.3):
							ceil_limit_y = min(ceil_limit_y, float(room["anchor_y"]) + 2.83 - actor_h)
					if next_y > ceil_limit_y:
						next_y = ceil_limit_y
						if vy > 0.0:
							vy = 0.0


				else:
					surf_y = -9999.0
					if (f & CFG.FLAG_ANATOMY) != 0 and (f & CFG.FLAG_DEAD) == 0:
						is_moving = abs(vx) > 0.01 or abs(vz) > 0.01
						if (f & CFG.FLAG_PLAYER_OWNED) != 0 or (f & CFG.FLAG_GROUNDED) == 0 or is_moving:
							next_x, next_z, surf_y = self._resolve_settlement_collisions(next_x, cur_y, next_z, r)
					ground_y = max(self.world.sample_height_exact(next_x, next_z), surf_y)

				if ground_y >= next_y:
					next_y = ground_y
					vy = 0.0
				cur_x = next_x
				cur_y = next_y
				cur_z = next_z

			was_grounded = (f & CFG.FLAG_GROUNDED) != 0
			if ground_y + 0.02 >= cur_y:
				cur_y = ground_y
				vy = 0.0
				f |= CFG.FLAG_GROUNDED
				vx *= 0.82
				vz *= 0.82
				if 0.01 > abs(vx):
					vx = 0.0
				if 0.01 > abs(vz):
					vz = 0.0
			else:
				f &= ~CFG.FLAG_GROUNDED

			pos_arr[idx, 0] = cur_x
			pos_arr[idx, 1] = cur_y
			pos_arr[idx, 2] = cur_z
			vel_arr[idx, 0] = vx
			vel_arr[idx, 1] = vy
			vel_arr[idx, 2] = vz

			is_grounded = (f & CFG.FLAG_GROUNDED) != 0
			flags_arr[idx] = f
			dirty_bits = CFG.DELTA_POS | CFG.DELTA_VEL
			if was_grounded != is_grounded:
				dirty_bits |= CFG.DELTA_FLAGS
			self.entities.mark_dirty(idx, dirty_bits, persist=False)

		# Soft horizontal capsule-vs-capsule separation for active moving actors
		for i in range(1, hwm):
			fi = int(flags_arr[i])
			if (fi & CFG.FLAG_ACTIVE) == 0 or (fi & CFG.FLAG_PHYSICS) == 0 or (fi & CFG.FLAG_DEAD) != 0 or (fi & CFG.FLAG_ITEM) != 0:
				continue
			if int(parent_arr[i]) != CFG.NULL_ENTITY:
				continue
			if (fi & CFG.FLAG_PLAYER_OWNED) == 0 and 0.01 > abs(float(vel_arr[i, 0])) and 0.01 > abs(float(vel_arr[i, 2])):
				continue
			xi = float(pos_arr[i, 0])
			zi = float(pos_arr[i, 2])
			ri = float(bounds_arr[i, 0])

			for j in range(1, hwm):
				if i == j:
					continue
				fj = int(flags_arr[j])
				if (fj & CFG.FLAG_ACTIVE) == 0 or (fj & CFG.FLAG_PHYSICS) == 0 or (fj & CFG.FLAG_DEAD) != 0 or (fj & CFG.FLAG_ITEM) != 0:
					continue
				if int(parent_arr[j]) != CFG.NULL_ENTITY:
					continue
				dx = float(pos_arr[j, 0]) - xi
				if abs(dx) >= 1.5:
					continue
				dz = float(pos_arr[j, 2]) - zi
				if abs(dz) >= 1.5:
					continue
				rj = float(bounds_arr[j, 0])

				min_dist = ri + rj
				dist_sq = dx * dx + dz * dz
				if dist_sq >= min_dist * min_dist or 0.000001 >= dist_sq:
					continue

				dist = math.sqrt(dist_sq)
				overlap = (min_dist - dist) * 0.5
				nx = dx / dist
				nz = dz / dist

				pos_arr[i, 0] -= nx * overlap
				pos_arr[i, 2] -= nz * overlap
				pos_arr[j, 0] += nx * overlap
				pos_arr[j, 2] += nz * overlap
				self.entities.mark_dirty(i, CFG.DELTA_POS, persist=False)
				self.entities.mark_dirty(j, CFG.DELTA_POS, persist=False)



	def _resolve_capsule_collisions(self, bounds_arr, pos_arr, flags_arr) -> None:
		"""Soft horizontal capsule-vs-capsule depenetration across neighboring 4m spatial buckets."""
		for (cx, cz), bucket in self._broadphase_buckets.items():
			for idx_a in bucket:
				fa = int(flags_arr[idx_a])
				if (fa & CFG.FLAG_PHYSICS) == 0:
					continue
				ra = float(bounds_arr[idx_a, 0])
				ha = float(bounds_arr[idx_a, 1]) * 2.0
				ax = float(pos_arr[idx_a, 0])
				ay = float(pos_arr[idx_a, 1])
				az = float(pos_arr[idx_a, 2])

				for ox in (-1, 0, 1):
					for oz in (-1, 0, 1):
						neighbors = self._broadphase_buckets.get((cx + ox, cz + oz))
						if not neighbors:
							continue
						for idx_b in neighbors:
							if idx_a >= idx_b:
								continue
							fb = int(flags_arr[idx_b])
							if (fb & (CFG.FLAG_PHYSICS | CFG.FLAG_PROMOTED)) == 0:
								continue

							rb = float(bounds_arr[idx_b, 0])
							hb = float(bounds_arr[idx_b, 1]) * 2.0
							bx = float(pos_arr[idx_b, 0])
							by = float(pos_arr[idx_b, 1])
							bz = float(pos_arr[idx_b, 2])

							if ay > by + hb or by > ay + ha:
								continue

							dx = ax - bx
							dz = az - bz
							dist_sq = dx * dx + dz * dz
							min_dist = ra + rb
							if (min_dist * min_dist) > dist_sq:
								dist = math.sqrt(dist_sq) if dist_sq > 1e-8 else 0.001
								pen = (min_dist - dist) * 0.5
								nx = dx / dist
								nz = dz / dist

								b_movable = (fb & CFG.FLAG_PHYSICS) != 0 and (fb & CFG.FLAG_PROMOTED) == 0
								if b_movable:
									pos_arr[idx_a, 0] += nx * pen
									pos_arr[idx_a, 2] += nz * pen
									pos_arr[idx_b, 0] -= nx * pen
									pos_arr[idx_b, 2] -= nz * pen
									self.entities.mark_dirty(idx_b, CFG.DELTA_POS, persist=False)
								else:
									pos_arr[idx_a, 0] += nx * (pen * 2.0)
									pos_arr[idx_a, 2] += nz * (pen * 2.0)

								self.entities.mark_dirty(idx_a, CFG.DELTA_POS, persist=False)

	def raycast_entities(
		self,
		origin: Tuple[float, float, float],
		direction: Tuple[float, float, float],
		max_dist: float,
		ignore_idx: int = 0
	) -> Optional[Tuple[int, float, int]]:
		"""
		Casts a ray against active entity capsules.
		Returns (entity_handle, hit_distance, hit_socket_idx) or None.
		"""
		ox, oy, oz = origin
		dx, dy, dz = direction
		inv_len = 1.0 / (math.hypot(dx, dy, dz) or 1.0)
		dx *= inv_len
		dy *= inv_len
		dz *= inv_len

		best_dist = max_dist
		best_handle = CFG.NULL_ENTITY
		best_socket = 0

		hwm = self.entities.high_water_mark
		for idx in range(1, hwm):
			if idx == ignore_idx:
				continue
			f = int(self.entities.flags[idx])
			if (f & CFG.FLAG_ACTIVE) == 0 or (f & CFG.FLAG_TRANSFORM) == 0:
				continue

			ex = float(self.entities.pos[idx, 0])
			ey = float(self.entities.pos[idx, 1])
			ez = float(self.entities.pos[idx, 2])
			rad = float(self.entities.bounds[idx, 0])
			height = float(self.entities.bounds[idx, 1]) * 2.0

			oc_x = ox - ex
			oc_z = oz - ez
			a = dx * dx + dz * dz
			if 1e-8 > a:
				continue
			b = 2.0 * (oc_x * dx + oc_z * dz)
			c = (oc_x * oc_x + oc_z * oc_z) - rad * rad
			disc = b * b - 4.0 * a * c
			if 0.0 > disc:
				continue

			t = (-b - math.sqrt(disc)) / (2.0 * a)
			if 0.0 > t or t > best_dist:
				continue

			hit_y = oy + dy * t
			if hit_y >= ey and (ey + height) >= hit_y:
				best_dist = t
				best_handle = self.entities.make_handle(idx)
				rel_y = hit_y - ey
				best_socket = self._resolve_hit_socket(idx, rel_y)

		if best_handle == CFG.NULL_ENTITY:
			return None
		return best_handle, best_dist, best_socket

	def _resolve_hit_socket(self, idx: int, local_y: float) -> int:
		aid = int(self.entities.archetype_id[idx])
		scount = int(self.schema.socket_count[aid])
		if 1 >= scount:
			return 0

		best_sock = 0
		best_diff = 999.0
		for s in range(scount):
			if (int(self.entities.limb_flags[idx, s]) & CFG.LIMB_FLAG_SEVERED) != 0:
				continue
			sy = float(self.schema.socket_offset[aid, s, 1])
			parent = int(self.schema.socket_parent[aid, s])
			guard = 0
			while parent >= 0 and 8 > guard:
				sy += float(self.schema.socket_offset[aid, parent, 1])
				parent = int(self.schema.socket_parent[aid, parent])
				guard += 1
			diff = abs(sy - local_y)
			if best_diff > diff:
				best_diff = diff
				best_sock = s
		return best_sock