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
from services.app.world_server import WorldManager

class PhysicsServer:
	"""Fixed-timestep headless physics solver operating directly on EntityStore SoA buffers."""

	def __init__(self, schema: SchemaRegistry, entities: EntityStore, world: WorldManager) -> None:
		self.schema = schema
		self.entities = entities
		self.world = world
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
			self.entities.vel[idx, 1] = 8.4 * max(0.5, loco_factor)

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

	def _resolve_settlement_collisions(self, x: float, z: float, r: float) -> Tuple[float, float]:
		from services.app.world_server import REGION_SIZE
		rx = math.floor(x / REGION_SIZE)
		rz = math.floor(z / REGION_SIZE)

		for drx in (-1, 0, 1):
			for drz in (-1, 0, 1):
				s = self.world.get_settlement_at_region(rx + drx, rz + drz)
				if s is None:
					continue
				scx, scz, rad = s["cx"], s["cz"], s["radius"]
				if math.hypot(x - scx, z - scz) > rad + 8.0:
					continue

				# 1. Central Village Well
				dx_w = x - scx
				dz_w = z - scz
				d_w = math.hypot(dx_w, dz_w)
				min_w = r + 1.22
				if 0.0001 < d_w < min_w:
					x = scx + (dx_w / d_w) * min_w
					z = scz + (dz_w / d_w) * min_w

				# 2. Walk-in Cottages (6.0m x 5.0m with 1.04m open front doorway at -Z)
				house_count = 6 if s["is_town"] else 4
				for i in range(house_count):
					ang = (i / house_count) * math.pi * 2.0 + 0.35
					hx = scx + math.cos(ang) * 16.5
					hz = scz + math.sin(ang) * 16.5
					if math.hypot(x - hx, z - hz) > 5.0:
						continue
					hyaw = math.atan2(-(scx - hx), -(scz - hz))
					cos_y = math.cos(hyaw)
					sin_y = math.sin(hyaw)
					rel_x = x - hx
					rel_z = z - hz
					# World -> Cottage local frame (inverse Y rotation)
					lx = rel_x * cos_y - rel_z * sin_y
					lz = rel_x * sin_y + rel_z * cos_y

					lx, lz = self._push_circle_from_aabb(lx, lz, r, -3.0, 3.0, 2.24, 2.52)    # Back wall
					lx, lz = self._push_circle_from_aabb(lx, lz, r, -3.02, -2.74, -2.5, 2.5)  # Left wall
					lx, lz = self._push_circle_from_aabb(lx, lz, r, 2.74, 3.02, -2.5, 2.5)    # Right wall
					lx, lz = self._push_circle_from_aabb(lx, lz, r, -3.0, -0.52, -2.52, -2.24)# Front-left
					lx, lz = self._push_circle_from_aabb(lx, lz, r, 0.52, 3.0, -2.52, -2.24)  # Front-right

					# Cottage local -> World frame
					x = hx + (lx * cos_y + lz * sin_y)
					z = hz + (-lx * sin_y + lz * cos_y)

				# 3. Perimeter Walls / Fences
				seg_count = 28 if s["is_town"] else 24
				perim_r = rad - 2.0
				half_len = 2.2 if s["is_town"] else 1.55
				half_thick = 0.32 if s["is_town"] else 0.16
				for p_idx in range(seg_count):
					pang = (p_idx / seg_count) * math.pi * 2.0
					wx = scx + math.cos(pang) * perim_r
					wz = scz + math.sin(pang) * perim_r
					if self.world.sample_road_factor(wx, wz) > 0.25:
						continue
					if math.hypot(x - wx, z - wz) > half_len + 1.5:
						continue
					wyaw = math.atan2(-(scx - wx), -(scz - wz))
					cos_y = math.cos(wyaw)
					sin_y = math.sin(wyaw)
					rel_x = x - wx
					rel_z = z - wz
					lx = rel_x * cos_y - rel_z * sin_y
					lz = rel_x * sin_y + rel_z * cos_y
					lx, lz = self._push_circle_from_aabb(lx, lz, r, -half_len, half_len, -half_thick, half_thick)
					x = wx + (lx * cos_y + lz * sin_y)
					z = wz + (-lx * sin_y + lz * cos_y)

		return x, z


	def step(self, dt: float) -> None:
		"""Advances gravity, velocity integration, ballistic projectiles, stuck arrows, building collisions, and entity separation."""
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

			if (f & CFG.FLAG_ANATOMY) != 0 and (f & CFG.FLAG_DEAD) == 0:
				next_x, next_z = self._resolve_settlement_collisions(next_x, next_z, float(bounds_arr[idx, 0]))

			was_grounded = (f & CFG.FLAG_GROUNDED) != 0
			ground_y = self.world.sample_height_exact(next_x, next_z)
			if ground_y >= next_y:
				next_y = ground_y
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

			pos_arr[idx, 0] = next_x
			pos_arr[idx, 1] = next_y
			pos_arr[idx, 2] = next_z
			vel_arr[idx, 0] = vx
			vel_arr[idx, 1] = vy
			vel_arr[idx, 2] = vz

			is_grounded = (f & CFG.FLAG_GROUNDED) != 0
			flags_arr[idx] = f
			dirty_bits = CFG.DELTA_POS | CFG.DELTA_VEL
			if was_grounded != is_grounded:
				dirty_bits |= CFG.DELTA_FLAGS
			self.entities.mark_dirty(idx, dirty_bits, persist=False)

		# Soft horizontal capsule-vs-capsule separation for active actors
		for i in range(1, hwm):
			fi = int(flags_arr[i])
			if (fi & CFG.FLAG_ACTIVE) == 0 or (fi & CFG.FLAG_PHYSICS) == 0 or (fi & CFG.FLAG_DEAD) != 0 or (fi & CFG.FLAG_ITEM) != 0:
				continue
			if int(parent_arr[i]) != CFG.NULL_ENTITY:
				continue
			ri = float(bounds_arr[i, 0])

			for j in range(i + 1, hwm):
				fj = int(flags_arr[j])
				if (fj & CFG.FLAG_ACTIVE) == 0 or (fj & CFG.FLAG_PHYSICS) == 0 or (fj & CFG.FLAG_DEAD) != 0 or (fj & CFG.FLAG_ITEM) != 0:
					continue
				if int(parent_arr[j]) != CFG.NULL_ENTITY:
					continue
				rj = float(bounds_arr[j, 0])

				dx = float(pos_arr[j, 0]) - float(pos_arr[i, 0])
				dz = float(pos_arr[j, 2]) - float(pos_arr[i, 2])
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