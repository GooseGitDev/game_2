"""
world_server.py
Deterministic infinite terrain, macro-region settlements (Daggerfall-scale),
natural meandering road splines, and Morrowind-style promote-on-interact citizens & buildings.
"""

import math
from typing import Dict, List, Optional, Tuple

from services.app import config_server as CFG
from services.app.schema_server import SchemaRegistry
from services.app.entity_server import EntityStore
from services.app.math_server import sample_terrain_height


# REGION_SIZE: float = 256.0  # 8x8 chunks per macro settlement region
REGION_SIZE: float = 1536.0  


_NAME_ONSETS = ("Al", "Ar", "Br", "Cal", "Cor", "Dar", "Ed", "El", "Fen", "Gar", "Hal", "Hel", "Is", "Jor", "Kael", "Lor", "Mar", "Nor", "Os", "Per", "Quin", "Ror", "Sel", "Tor", "Val", "Wil")
_NAME_MIDS = ("a", "e", "i", "o", "an", "ar", "el", "en", "er", "in", "or", "ul", "yn")
_MALE_ENDINGS = ("ic", "en", "an", "or", "us", "rik", "wyn", "ard", "mund", "ton", "drin", "mar")
_FEMALE_ENDINGS = ("a", "ia", "ina", "elle", "wen", "ra", "lyn", "ora", "isa", "eth", "yla", "ara")
_SURNAME_PREFIX = ("Ash", "Briar", "Brook", "Copper", "Dun", "Ember", "Fair", "Frost", "Grey", "Hearth", "High", "Iron", "Moss", "Oak", "Red", "River", "Silver", "Stone", "Thorn", "West", "White", "Wood")
_SURNAME_SUFFIX = ("bank", "bridge", "brook", "cliff", "croft", "dale", "fell", "field", "ford", "gate", "glen", "haven", "hill", "holm", "mead", "ridge", "stead", "vale", "ward", "water", "wick", "wood")

def generate_family_surname(seed: int) -> str:
	p = _SURNAME_PREFIX[seed % len(_SURNAME_PREFIX)]
	s = _SURNAME_SUFFIX[(seed >> 7) % len(_SURNAME_SUFFIX)]
	return f"{p}{s}"

def generate_given_name(seed: int, is_female: bool) -> str:
	onset = _NAME_ONSETS[seed % len(_NAME_ONSETS)]
	use_mid = ((seed >> 5) & 1) == 1
	mid = _NAME_MIDS[(seed >> 6) % len(_NAME_MIDS)] if use_mid else ""
	endings = _FEMALE_ENDINGS if is_female else _MALE_ENDINGS
	end = endings[(seed >> 11) % len(endings)]
	raw = f"{onset}{mid}{end}"
	return raw[0].upper() + raw[1:].lower()

def compute_age_morph(age_years: float = 25.0) -> Tuple[float, float]:
	"""Returns (height_scale, width_scale) matching mathClient.computeAgeMorph 1:1."""
	age = max(0.5, min(100.0, float(age_years)))
	if 19.0 > age:
		u = (age - 0.5) / 18.5
		ease = u * u * (3.0 - 2.0 * u)
		height_scale = 0.38 + 0.62 * ease
		width_scale = 0.52 + 0.48 * (u ** 0.85) + (1.0 - u) * 0.06
		return height_scale, width_scale
	if age > 52.0:
		eu = min(1.0, (age - 52.0) / 38.0)
		return 1.0 - 0.055 * eu, 1.0 - 0.04 * eu
	return 1.0, 1.0

def _hash2d(seed: int, ix: int, iz: int) -> int:
	h = (seed ^ (ix * 374761393) ^ (iz * 668265263)) & 0xFFFFFFFF
	h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
	return (h ^ (h >> 16)) & 0xFFFFFFFF


class WorldManager:
	"""Deterministic world generator with settlements, natural roads, and persistent promotion."""

	def __init__(self, schema: SchemaRegistry, entities: EntityStore, world_seed: int = CFG.DEFAULT_WORLD_SEED) -> None:
		self.schema = schema
		self.entities = entities
		self.world_seed: int = int(world_seed)
		self.promoted_seed_objects: Dict[Tuple[int, int, int], int] = {}

		self._scatter_cache: Dict[Tuple[int, int], List[dict]] = {}
		self.scatter_node_hp: Dict[Tuple[int, int, int], int] = {}
		self.depleted_scatter_nodes: Dict[Tuple[int, int, int], int] = {}

		self.chunk_seed_cache: Dict[Tuple[int, int], List[dict]] = {}
		self.chunks = self.chunk_seed_cache
		self._settlement_cache: Dict[Tuple[int, int], Optional[dict]] = {}
		self._spawned_settlements: set = set()
		self.active_citizen_handles: Dict[Tuple[int, int, int], int] = {}
		self._height_cache: Dict[Tuple[int, int], float] = {}


		self.citizen_names: Dict[int, str] = {}
		self.citizen_homes: Dict[int, Tuple[float, float]] = {}

		self.flora_aid: int = self.schema.key_to_id.get("flora_ash_pine", 4)
		self.mineral_aid: int = self.schema.key_to_id.get("mineral_iron_vein", 5)
		self.chunk_deltas: Dict[Tuple[int, int], Dict[int, int]] = {}


	def _raw_terrain_height(self, wx: float, wz: float) -> float:
		return sample_terrain_height(wx, wz, self.world_seed)






	def find_safe_spawn_point(self, near_x: float = 0.0, near_z: float = 0.0) -> Tuple[float, float, float]:
		for r in range(0, 64, 2):
			for a_step in range(12):
				ang = (a_step / 12.0) * math.pi * 2.0
				tx = near_x + math.cos(ang) * r
				tz = near_z + math.sin(ang) * r
				ty = self.sample_height_exact(tx, tz)
				if ty > 2.0:
					return tx, ty + 0.05, tz
		return near_x, max(2.5, self.sample_height_exact(near_x, near_z)) + 0.05, near_z

	def get_or_generate_chunk(self, cx: int, cz: int) -> List[dict]:
		return self.generate_chunk_seed_objects(cx, cz)

	def install_worker_chunk(self, payload: dict) -> None:
		cx = int(payload.get("cx", 0))
		cz = int(payload.get("cz", 0))
		self.chunks[(cx, cz)] = self.generate_chunk_seed_objects(cx, cz)


	def world_to_chunk(self, wx: float, wz: float) -> Tuple[int, int]:
		return math.floor(wx / CFG.CHUNK_SIZE), math.floor(wz / CFG.CHUNK_SIZE)

	def get_settlement_at_region(self, rx: int, rz: int) -> Optional[dict]:
		key = (rx, rz)
		if key in self._settlement_cache:
			return self._settlement_cache[key]

		if rx == 0 and rz == 0:
			scx, scz = 140.0, 140.0
			best_ry = self._raw_terrain_height(scx, scz)
			if 2.8 > best_ry or best_ry > 24.0:
				for gx in range(128, 1281, 64):
					for gz in range(128, 1281, 64):
						ry = self._raw_terrain_height(float(gx), float(gz))
						if 2.8 <= ry <= 24.0:
							scx, scz, best_ry = float(gx), float(gz), ry
							break
					if 2.8 <= best_ry <= 24.0:
						break

			base_y = max(3.2, best_ry)
			info = {
				"rx": 0, "rz": 0,
				"cx": scx, "cz": scz,
				"base_y": base_y,
				"radius": 86.0,
				"tier": 1,
				"is_town": True,
				"seed": _hash2d(self.world_seed, 0, 0)
			}
			self._settlement_cache[key] = info
			return info

		h = _hash2d(self.world_seed, rx, rz)
		if (h % 100) >= 72:
			self._settlement_cache[key] = None
			return None

		# Sample 12 candidate sites in region and strongly incentivize coastal harbor sites!
		best_candidate = None
		best_score = -9999.0
		for c_idx in range(12):
			ch = _hash2d(h, c_idx + 17, c_idx * 31 + 7)
			cx_cand = rx * REGION_SIZE + 240.0 + ((ch & 0xFF) / 255.0) * (REGION_SIZE - 480.0)
			cz_cand = rz * REGION_SIZE + 240.0 + (((ch >> 8) & 0xFF) / 255.0) * (REGION_SIZE - 480.0)
			ry = self._raw_terrain_height(cx_cand, cz_cand)
			if 1.8 > ry or ry > 38.0:
				continue

			# Check nearby water at 36m and 64m rings to reward natural harbors
			water_hits = 0
			for a_i in range(8):
				ang = (a_i / 8.0) * math.pi * 2.0
				if -0.3 > self._raw_terrain_height(cx_cand + math.cos(ang) * 42.0, cz_cand + math.sin(ang) * 42.0):
					water_hits += 2
				if -0.5 > self._raw_terrain_height(cx_cand + math.cos(ang) * 72.0, cz_cand + math.sin(ang) * 72.0):
					water_hits += 1

			# Sweet spot: 2..8 water hits means shoreline harbor without being submerged
			port_bonus = 140.0 if (2 <= water_hits <= 9) else (40.0 if water_hits > 0 else 0.0)
			score = port_bonus - abs(ry - 5.5) * 1.5 + ((ch >> 16) & 0x3F)
			if score > best_score:
				best_score = score
				best_candidate = (cx_cand, cz_cand, ry)

		if best_candidate is None:
			self._settlement_cache[key] = None
			return None

		scx, scz, raw_y = best_candidate
		tier_roll = (h >> 4) % 10
		tier = 2 if tier_roll <= 1 else (1 if 5 >= tier_roll else 0)
		radii = (78.0, 134.0, 210.0)
		info = {
			"rx": rx, "rz": rz,
			"cx": scx, "cz": scz,
			"base_y": raw_y,
			"radius": radii[tier],
			"tier": tier,
			"is_town": tier >= 1,
			"seed": h
		}
		self._settlement_cache[key] = info
		return info


	def _get_road_polyline(self, s1: dict, s2: dict) -> List[Tuple[float, float]]:
		cache_key = (s1["rx"], s1["rz"], s2["rx"], s2["rz"])
		if not hasattr(self, "_road_cache"):
			self._road_cache = {}
		if cache_key in self._road_cache:
			return self._road_cache[cache_key]

		ax, az = s1["cx"], s1["cz"]
		bx, bz = s2["cx"], s2["cz"]
		abx, abz = bx - ax, bz - az
		ab_len = max(1.0, math.hypot(abx, abz))
		perp_x, perp_z = -abz / ab_len, abx / ab_len

		ch = (s1["seed"] ^ s2["seed"]) & 0xFFFFFFFF
		amp1 = (((ch & 0xFF) / 127.5) - 1.0) * 185.0
		amp2 = ((((ch >> 8) & 0xFF) / 127.5) - 1.0) * 85.0
		amp3 = ((((ch >> 16) & 0xFF) / 127.5) - 1.0) * 38.0
		phase2 = (((ch >> 24) & 0xFF) / 255.0) * math.pi * 2.0

		steps = 28
		pts: List[Tuple[float, float]] = []
		for i in range(steps + 1):
			t = i / steps
			env = math.sin(t * math.pi)
			lateral = env * (
				amp1 * math.sin(t * math.pi)
				+ amp2 * math.sin(t * math.pi * 2.3 + phase2)
				+ amp3 * math.cos(t * math.pi * 4.7)
			)
			px = ax + abx * t + perp_x * lateral
			pz = az + abz * t + perp_z * lateral

			# Steer intermediate road points away from shallow shoreline / ocean water
			if 0 < i < steps:
				for _ in range(5):
					hy = self._raw_terrain_height(px, pz)
					if hy >= 1.45:
						break
					# Sample 4 cardinal offsets and step toward highest dry ground
					best_nx, best_nz, best_hy = px, pz, hy
					for dx_s, dz_s in ((14.0, 0.0), (-14.0, 0.0), (0.0, 14.0), (0.0, -14.0)):
						ny = self._raw_terrain_height(px + dx_s, pz + dz_s)
						if ny > best_hy:
							best_hy = ny
							best_nx, best_nz = px + dx_s, pz + dz_s
					if best_nx == px and best_nz == pz:
						break
					px, pz = best_nx, best_nz

			pts.append((px, pz))

		self._road_cache[cache_key] = pts
		return pts

	def _segment_road_factor(self, wx: float, wz: float, s1: dict, s2: dict) -> float:
		pts = self._get_road_polyline(s1, s2)
		best = 0.0
		half_w = 3.6
		max_r = half_w + 1.8

		for i in range(len(pts) - 1):
			ax, az = pts[i]
			bx, bz = pts[i + 1]
			abx, abz = bx - ax, bz - az
			lsq = abx * abx + abz * abz
			if 0.1 >= lsq:
				continue
			t = max(0.0, min(1.0, ((wx - ax) * abx + (wz - az) * abz) / lsq))
			dist = math.hypot(wx - (ax + abx * t), wz - (az + abz * t))
			if dist >= max_r:
				continue
			if half_w >= dist:
				return 1.0
			u = 1.0 - (dist - half_w) / 1.8
			f = u * u * (3.0 - 2.0 * u)
			if f > best:
				best = f
		return best

	def _get_settlement_stamps(self, s: dict) -> List[dict]:
		if "stamps" in s:
			return s["stamps"]

		scx, scz, rad, seed = s["cx"], s["cz"], s["radius"], s["seed"]
		combo = (seed >> 6) % 5
		stamps: List[dict] = []

		if combo == 0:
			# L-Shaped / Winged Rectangular Town
			stamps.append({"cx": scx, "cz": scz, "hx": rad * 1.05, "hz": rad * 0.72, "is_circle": False})
			stamps.append({"cx": scx + rad * 0.48, "cz": scz + rad * 0.55, "hx": rad * 0.58, "hz": rad * 0.68, "is_circle": False})
		elif combo == 1:
			# Twin-District Dumbbell City (Square Plaza + Circular Citadel Keep)
			stamps.append({"cx": scx - rad * 0.35, "cz": scz, "hx": rad * 0.78, "hz": rad * 0.78, "is_circle": False})
			stamps.append({"cx": scx + rad * 0.45, "cz": scz + rad * 0.15, "hx": rad * 0.72, "hz": rad * 0.72, "is_circle": True})
		elif combo == 2:
			# Classic Circular Walled Ring City
			stamps.append({"cx": scx, "cz": scz, "hx": rad, "hz": rad, "is_circle": True})
		elif combo == 3:
			# Cross-Shaped Bastion Fortress (Overlapping N-S and E-W Halls)
			stamps.append({"cx": scx, "cz": scz, "hx": rad * 1.25, "hz": rad * 0.58, "is_circle": False})
			stamps.append({"cx": scx, "cz": scz, "hx": rad * 0.58, "hz": rad * 1.25, "is_circle": False})
		else:
			# Tri-Lobe Organic Cluster (3 Overlapping Circular & Square Wards)
			stamps.append({"cx": scx, "cz": scz, "hx": rad * 0.85, "hz": rad * 0.85, "is_circle": True})
			stamps.append({"cx": scx - rad * 0.55, "cz": scz - rad * 0.35, "hx": rad * 0.62, "hz": rad * 0.55, "is_circle": False})
			stamps.append({"cx": scx + rad * 0.52, "cz": scz + rad * 0.42, "hx": rad * 0.60, "hz": rad * 0.60, "is_circle": True})

		s["stamps"] = stamps
		return stamps

	def _point_norm_in_stamp(self, wx: float, wz: float, st: dict, pad: float = 0.0) -> float:
		if st["is_circle"]:
			return math.hypot(wx - st["cx"], wz - st["cz"]) / (st["hx"] + pad)
		return max(abs(wx - st["cx"]) / (st["hx"] + pad), abs(wz - st["cz"]) / (st["hz"] + pad))

	def _settlement_norm_dist(self, wx: float, wz: float, s: dict) -> float:
		best = 999.0
		for st in self._get_settlement_stamps(s):
			d = self._point_norm_in_stamp(wx, wz, st, pad=6.0)
			if best > d:
				best = d
		return best



	def _build_perimeter_polygon(self, s: dict) -> List[Tuple[float, float]]:
		scx, scz, rad, seed = s["cx"], s["cz"], s["radius"], s["seed"]
		shape_type = (seed >> 6) % 4  # 0: Rectangle Grid, 1: Ribbon Valley, 2: Circular Ring, 3: 5/6/8-gon Bastion
		if shape_type == 0:
			hx = rad * 1.12
			hz = rad * 0.88
			return [(scx - hx, scz - hz), (scx + hx, scz - hz), (scx + hx, scz + hz), (scx - hx, scz + hz)]
		if shape_type == 1:
			hx = rad * 1.38
			hz = rad * 0.64
			return [(scx - hx, scz - hz), (scx + hx, scz - hz), (scx + hx, scz + hz), (scx - hx, scz + hz)]
		if shape_type == 2:
			sides = 24
			return [(scx + math.cos((i / sides) * math.pi * 2.0) * rad, scz + math.sin((i / sides) * math.pi * 2.0) * rad) for i in range(sides)]
		sides = (5, 6, 8)[(seed >> 10) % 3]
		rot_off = ((seed >> 12) & 0xFF) / 255.0 * 0.6
		return [(scx + math.cos((i / sides) * math.pi * 2.0 + rot_off) * rad, scz + math.sin((i / sides) * math.pi * 2.0 + rot_off) * rad) for i in range(sides)]



	def sample_height_exact(self, wx: float, wz: float) -> float:
		h_key = (int(math.floor(wx * 2.0)), int(math.floor(wz * 2.0)))
		cached = self._height_cache.get(h_key)
		if cached is not None:
			return cached

		raw_y = self._raw_terrain_height(wx, wz)
		if 0.35 >= raw_y:
			if len(self._height_cache) > 65536:
				self._height_cache.clear()
			self._height_cache[h_key] = raw_y
			return raw_y

		rx = math.floor(wx / REGION_SIZE)
		rz = math.floor(wz / REGION_SIZE)
		res_y = raw_y

		for drx in (-1, 0, 1):
			for drz in (-1, 0, 1):
				s = self.get_settlement_at_region(rx + drx, rz + drz)
				if s is None:
					continue
				nd = self._settlement_norm_dist(wx, wz, s)
				if 1.32 > nd:
					shore_fade = min(1.0, max(0.0, (raw_y - 0.35) / 1.15))
					if 1.0 >= nd:
						res_y = raw_y * (1.0 - shore_fade) + s["base_y"] * shore_fade
						break
					u = (nd - 1.0) / 0.32
					smooth = u * u * (3.0 - 2.0 * u)
					blend = (1.0 - smooth) * shore_fade
					res_y = s["base_y"] * blend + res_y * (1.0 - blend)

		if len(self._height_cache) > 65536:
			self._height_cache.clear()
		self._height_cache[h_key] = res_y
		return res_y


	def sample_road_factor(self, wx: float, wz: float) -> float:
		if 0.25 > self.sample_height_exact(wx, wz):
			return 0.0

		rx = math.floor(wx / REGION_SIZE)
		rz = math.floor(wz / REGION_SIZE)
		best = 0.0

		for drx in (-1, 0, 1):
			for drz in (-1, 0, 1):
				s1 = self.get_settlement_at_region(rx + drx, rz + drz)
				if s1 is None:
					continue
				d_plaza = math.hypot(wx - s1["cx"], wz - s1["cz"])
				if 9.5 > d_plaza:
					f = 1.0 if 6.5 >= d_plaza else (1.0 - (d_plaza - 6.5) / 3.0)
					if f > best:
						best = f

				for n_rx, n_rz in ((rx + drx + 1, rz + drz), (rx + drx, rz + drz + 1)):
					s2 = self.get_settlement_at_region(n_rx, n_rz)
					if s2 is not None:
						rf = self._segment_road_factor(wx, wz, s1, s2)
						if rf > best:
							best = rf
		return best

	_STREET_PREFIXES = (
		"Highgate", "Alder", "Anvil", "Harbor", "Oakwood", "Silver", "Barrow",
		"Lantern", "Briar", "Stonebridge", "Copper", "Millwright", "Cinder", "Thorn"
	)
	_STREET_SUFFIXES = ("Way", "Lane", "Street", "Row", "Avenue", "Road", "Walk", "Cross")


	_TOWN_PREFIXES = (
		"Oak", "High", "Iron", "Silver", "Ash", "Thorn", "Briar", "Stone",
		"Raven", "White", "Red", "Frost", "Alder", "Barrow", "Harrow", "Dun"
	)
	_TOWN_SUFFIXES = (
		"haven", "barrow", "ford", "mere", "wick", "watch", "vale", "bridge",
		"keep", "stead", "gate", "hollow", "crest", "moor", "wood", "shire"
	)

	def _generate_settlement_name(self, seed: int) -> str:
		h = _hash2d(seed, 4219, 8837)
		p = self._TOWN_PREFIXES[h % len(self._TOWN_PREFIXES)]
		s = self._TOWN_SUFFIXES[(h >> 8) % len(self._TOWN_SUFFIXES)]
		return f"{p}{s}"



	def _generate_street_name(self, seed: int, row_idx: int) -> str:
		h = _hash2d(seed, row_idx * 41 + 7, 9013)
		p = self._STREET_PREFIXES[h % len(self._STREET_PREFIXES)]
		s = self._STREET_SUFFIXES[(h >> 7) % len(self._STREET_SUFFIXES)]
		return f"{p} {s}"


	def _populate_household(self, citizens: List[dict], seed: int, lot_idx: int, b: dict) -> None:
		bx, by, bz, byaw, hd = float(b["x"]), float(b["y"]), float(b["z"]), float(b["yaw"]), float(b["half_d"])
		bkey = b["archetype_key"]
		address = b.get("address", "")
		hh = _hash2d(seed, lot_idx * 37 + 13, int(bx) ^ int(bz))
		sin_b = math.sin(byaw)
		cos_b = math.cos(byaw)
		front_x = bx - sin_b * (hd + 1.8)
		front_z = bz - cos_b * (hd + 1.8)

		surname_hash = _hash2d(int(round(front_x * 10.0)), int(round(front_z * 10.0)), 7717)
		surname = generate_family_surname(surname_hash)
		parent_age = 26.0 + float((hh >> 8) % 24)
		members = []

		# Civic / commercial buildings get dedicated adult proprietors instead of families
		if bkey in ("struct_chapel", "struct_smithy", "struct_harbor_warehouse"):
			is_fem = ((hh >> 2) & 1) == 1
			members.append(("humanoid_imperial_female" if is_fem else "humanoid_imperial_male", is_fem, parent_age, 0.0, 0.0))
			if ((hh >> 5) & 1) == 1:
				members.append(("humanoid_imperial_male" if is_fem else "humanoid_imperial_female", not is_fem, parent_age - 3.0, 1.1, 0.2))
		else:
			# Residential household capacity scales with house size (Cottage: 1..4, Longhouse: 2..6, Manor: 3..8)
			max_cap = 8 if bkey == "struct_manor" else (6 if bkey == "struct_longhouse" else 4)
			adult_pattern = hh % 5
			if adult_pattern in (0, 1, 2) or max_cap >= 6:
				members.append(("humanoid_imperial_male", False, parent_age + 2.0, -0.85, 0.0))
				members.append(("humanoid_imperial_female", True, parent_age, 0.85, 0.2))
			elif adult_pattern == 3:
				members.append(("humanoid_imperial_male", False, parent_age, 0.0, 0.0))
			else:
				members.append(("humanoid_imperial_female", True, parent_age, 0.0, 0.0))

			max_children = max(0, max_cap - len(members) - 1)
			child_count = (hh >> 4) % (max_children + 1)
			max_child_age = max(1.5, min(17.5, parent_age - 18.0))
			for c_i in range(child_count):
				ch_sub = _hash2d(hh, c_i + 91, lot_idx)
				is_girl = (ch_sub & 1) == 1
				child_age = max(0.8, max_child_age - c_i * 2.4 - ((ch_sub >> 3) % 15) * 0.1)
				members.append(("humanoid_imperial_female" if is_girl else "humanoid_imperial_male", is_girl, round(child_age, 1), -1.4 + c_i * 1.1, 1.2))

			if len(members) < max_cap and ((hh >> 13) % 3) == 0:
				is_grandma = ((hh >> 15) & 1) == 1
				elder_age = 62.0 + float((hh >> 16) % 22)
				members.append(("humanoid_imperial_female" if is_grandma else "humanoid_imperial_male", is_grandma, elder_age, 1.6, -0.4))

		for m_i, (akey, is_fem, age_val, lat_off, fwd_off) in enumerate(members):
			mh = _hash2d(hh, m_i + 5, m_i * 19 + 3)
			given = generate_given_name(mh, is_fem)
			wx = front_x + cos_b * lat_off - sin_b * fwd_off
			wz = front_z - sin_b * lat_off - cos_b * fwd_off
			wy = max(0.25, self.sample_height_exact(wx, wz)) + 0.05
			citizens.append({
				"archetype_key": akey,
				"citizen_name": f"{given} {surname}",
				"family_surname": surname,
				"address": address,
				"name_seed": mh,
				"age": age_val,
				"home_x": front_x,
				"home_z": front_z,
				"x": wx,
				"y": wy,
				"z": wz,
				"yaw": byaw + math.pi
			})

	def _pick_building_spec(self, bh: int, tier: int, allow_large: bool, civic_counts: dict, max_smithies: int) -> dict:
		roll = bh % 20
		w_scale = 0.90 + ((bh >> 5) & 7) * 0.04
		d_scale = 0.90 + ((bh >> 8) & 7) * 0.035

		if tier >= 2 and allow_large and roll == 0 and civic_counts.get("chapel", 0) < 1:
			civic_counts["chapel"] = civic_counts.get("chapel", 0) + 1
			return {"archetype_key": "struct_chapel", "hw": 8.0, "hd": 12.0, "height": 5.40, "plan": "rect", "wing": None, "w_scale": 1.0, "d_scale": 1.0}
		if tier >= 1 and allow_large and roll in (1, 2):
			hw, hd, h = round(10.0 * w_scale, 2), round(7.5 * d_scale, 2), 6.20
			plan_roll = (bh >> 11) % 3
			wing = None
			if plan_roll == 1:
				side = -1.0 if ((bh >> 13) & 1) == 0 else 1.0
				whw, whd = 4.4, 5.2
				wing = {"cx": side * (hw - whw), "cz": hd + whd - 0.2, "hw": whw, "hd": whd, "height": 6.20}
			elif plan_roll == 2:
				whw, whd = 4.8, 5.0
				wing = {"cx": 0.0, "cz": hd + whd - 0.2, "hw": whw, "hd": whd, "height": 6.20}
			return {"archetype_key": "struct_manor", "hw": hw, "hd": hd, "height": h, "plan": ("l_shape" if plan_roll == 1 else ("t_shape" if plan_roll == 2 else "rect")), "wing": wing, "w_scale": w_scale, "d_scale": d_scale}
		if roll in (3, 4) and civic_counts.get("smithy", 0) < max_smithies:
			civic_counts["smithy"] = civic_counts.get("smithy", 0) + 1
			return {"archetype_key": "struct_smithy", "hw": 7.0, "hd": 5.0, "height": 3.30, "plan": "rect", "wing": None, "w_scale": 1.0, "d_scale": 1.0}
		if roll in (5, 6, 7, 8):
			hw, hd, h = round(8.0 * w_scale, 2), round(5.0 * d_scale, 2), 3.40
			plan_roll = (bh >> 11) % 3
			wing = None
			if plan_roll == 1:
				side = -1.0 if ((bh >> 13) & 1) == 0 else 1.0
				whw, whd = 3.6, 4.2
				wing = {"cx": side * (hw - whw), "cz": hd + whd - 0.2, "hw": whw, "hd": whd, "height": 3.40}
			elif plan_roll == 2:
				whw, whd = 3.8, 4.0
				wing = {"cx": 0.0, "cz": hd + whd - 0.2, "hw": whw, "hd": whd, "height": 3.40}
			return {"archetype_key": "struct_longhouse", "hw": hw, "hd": hd, "height": h, "plan": ("l_shape" if plan_roll == 1 else ("t_shape" if plan_roll == 2 else "rect")), "wing": wing, "w_scale": w_scale, "d_scale": d_scale}

		hw, hd, h = round(5.5 * w_scale, 2), round(4.5 * d_scale, 2), 3.10
		plan_roll = (bh >> 11) % 3
		wing = None
		if plan_roll == 1:
			side = -1.0 if ((bh >> 13) & 1) == 0 else 1.0
			whw, whd = 3.0, 3.6
			wing = {"cx": side * (hw - whw), "cz": hd + whd - 0.2, "hw": whw, "hd": whd, "height": 3.10}
		return {"archetype_key": "struct_cottage", "hw": hw, "hd": hd, "height": h, "plan": ("l_shape" if plan_roll == 1 else "rect"), "wing": wing, "w_scale": w_scale, "d_scale": d_scale}

	def get_settlement_layout(self, s: dict) -> dict:
		if "layout" in s:
			return s["layout"]

		scx, scz, base_y, rad, seed, is_town = s["cx"], s["cz"], s["base_y"], s["radius"], s["seed"], s["is_town"]
		tier = s.get("tier", 1 if is_town else 0)
		s["name"] = self._generate_settlement_name(seed)

		stamps = self._get_settlement_stamps(s)

		streets: List[Tuple[float, float, float, float, float]] = []
		buildings: List[dict] = []
		walls: List[dict] = []
		props: List[dict] = []
		citizens: List[dict] = []
		signposts: List[dict] = []

		props.append({"archetype_key": "prop_village_well", "x": scx, "y": base_y, "z": scz, "yaw": 0.0, "radius": 1.25, "height": 1.0})

		is_port = False
		for chk in range(16):
			ca = (chk / 16.0) * math.pi * 2.0
			if 0.65 > self._raw_terrain_height(scx + math.cos(ca) * (rad * 1.15), scz + math.sin(ca) * (rad * 1.15)):
				is_port = True
				break
		s["is_port"] = is_port

		min_x = min(st["cx"] - st["hx"] for st in stamps)
		max_x = max(st["cx"] + st["hx"] for st in stamps)
		min_z = min(st["cz"] - st["hz"] for st in stamps)
		max_z = max(st["cz"] + st["hz"] for st in stamps)

		for i in range(len(stamps) - 1):
			streets.append((stamps[i]["cx"], stamps[i]["cz"], stamps[i + 1]["cx"], stamps[i + 1]["cz"], 2.8))

		def _overlaps_existing(nx: float, nz: float, nhw: float, nhd: float) -> bool:
			for eb in buildings:
				eb_hd = eb["half_d"] + (eb["wing"]["hd"] if eb.get("wing") else 0.0)
				if (nhw + eb["half_w"] + 1.85) > abs(nx - eb["x"]) and (nhd + eb_hd + 1.85) > abs(nz - eb["z"]):
					return True
			return False

		civic_counts: dict = {}
		max_smithies = max(1, int(rad // 55.0))
		avenue_step = 44.0
		z_cursor = scz - math.floor((scz - min_z) / avenue_step) * avenue_step
		row_idx = 0
		lot_global = 0

		while max_z - 12.0 >= z_cursor:
			street_name = self._generate_street_name(seed, row_idx)
			seg_start = None
			x_scan = min_x
			while max_x >= x_scan:
				inside = 0.94 >= self._settlement_norm_dist(x_scan, z_cursor, s) and self._raw_terrain_height(x_scan, z_cursor) >= 0.45
				if inside and seg_start is None:
					seg_start = x_scan
				elif (not inside or x_scan + 4.0 > max_x) and seg_start is not None:
					if x_scan - seg_start >= 18.0:
						streets.append((seg_start, z_cursor, x_scan, z_cursor, 2.5))
						sign_x = min(x_scan - 2.0, max(seg_start + 2.0, scx + 3.2))
						sign_y = self.sample_height_exact(sign_x, z_cursor + 2.6)
						props.append({"archetype_key": "prop_street_signpost", "x": sign_x, "y": sign_y, "z": z_cursor + 2.6, "yaw": 0.0, "radius": 0.25, "height": 2.45})
						signposts.append({"name": street_name, "x": sign_x, "y": sign_y, "z": z_cursor + 2.6})
					seg_start = None
				x_scan += 4.0

			for side_idx, side in enumerate((-1.0, 1.0)):
				base_row_z = z_cursor + side * 16.5
				base_yaw = 0.0 if side > 0.0 else math.pi
				cursor_x = min_x + 12.0
				house_num = (row_idx + 1) * 100 + (2 if side > 0.0 else 1)
				while max_x - 12.0 >= cursor_x:
					if 14.0 > abs(cursor_x - scx) and 14.0 > abs(base_row_z - scz):
						cursor_x += 15.0
						continue
					bh = _hash2d(seed, int(base_row_z) + lot_global * 17, int(cursor_x))
					z_jitter = (((bh >> 9) & 15) / 15.0) * 3.8 - 1.4
					yaw_jitter = ((((bh >> 13) & 15) / 15.0) - 0.5) * 0.24
					lot_z = base_row_z + side * z_jitter
					byaw = base_yaw + yaw_jitter
					spec = self._pick_building_spec(bh, tier, True, civic_counts, max_smithies)
					bkey, hw, hd, bh_height = spec["archetype_key"], spec["hw"], spec["hd"], spec["height"]
					tot_hd = hd + (spec["wing"]["hd"] if spec["wing"] else 0.0)
					if 0.88 >= self._settlement_norm_dist(cursor_x, lot_z, s) and not _overlaps_existing(cursor_x, lot_z, hw + 0.5, tot_hd + 0.5):
						lot_raw_y = self._raw_terrain_height(cursor_x, lot_z)
						if lot_raw_y >= 0.90 and 0.15 >= self.sample_road_factor(cursor_x, lot_z):
							gy = self.sample_height_exact(cursor_x, lot_z)
							addr = f"{house_num} {street_name}"
							b_rec = {
								"archetype_key": bkey, "x": cursor_x, "y": gy, "z": lot_z, "yaw": byaw,
								"half_w": hw, "half_d": hd, "height": bh_height, "address": addr, "street": street_name,
								"plan": spec["plan"], "wing": spec["wing"], "w_scale": spec["w_scale"], "d_scale": spec["d_scale"], "bh": bh
							}
							buildings.append(b_rec)
							self._populate_household(citizens, seed, lot_global, b_rec)
							house_num += 2
						elif -0.55 <= lot_raw_y < 0.85 and (bh % 4) == 0 and not _overlaps_existing(cursor_x, lot_z, 7.4, 9.4):
							addr = f"{house_num} Harbor Row"
							b_rec = {
								"archetype_key": "struct_harbor_warehouse", "x": cursor_x, "y": 0.0, "z": lot_z, "yaw": byaw,
								"half_w": 7.0, "half_d": 9.0, "height": 4.30, "address": addr, "street": "Harbor Row",
								"plan": "rect", "wing": None, "w_scale": 1.0, "d_scale": 1.0, "bh": bh
							}
							buildings.append(b_rec)
							self._populate_household(citizens, seed, lot_global, b_rec)
							house_num += 2
					cursor_x += hw * 2.0 + 1.5 + ((bh >> 4) & 7) * 0.85
					lot_global += 1

			z_cursor += avenue_step
			row_idx += 1

		streets.append((scx, min_z - 2.0, scx, max_z + 2.0, 2.8))

		stall_count = max(2, min(8, int(rad // 22.0)))
		for m in range(stall_count):
			mang = (m / float(stall_count)) * math.pi * 2.0 + 0.42
			mx, mz = scx + math.cos(mang) * 9.5, scz + math.sin(mang) * 9.5
			if self._raw_terrain_height(mx, mz) >= 0.65:
				props.append({"archetype_key": "prop_market_stall", "x": mx, "y": self.sample_height_exact(mx, mz), "z": mz, "yaw": math.atan2(-(scx - mx), -(scz - mz)), "radius": 1.4, "height": 2.4})

		for l_idx in range(4):
			lang = (l_idx / 4.0) * math.pi * 2.0 + 0.2
			lx, lz = scx + math.cos(lang) * 7.5, scz + math.sin(lang) * 7.5
			if self._raw_terrain_height(lx, lz) >= 0.65:
				props.append({"archetype_key": "prop_lantern_post", "x": lx, "y": self.sample_height_exact(lx, lz), "z": lz, "yaw": lang, "radius": 0.35, "height": 3.1})

		seg_width = 4.3 if is_town else 3.0
		wall_key = "struct_stone_wall" if is_town else "struct_wood_fence"
		half_len = 2.2 if is_town else 1.55
		half_thick = 0.32 if is_town else 0.16

		for s_i, st in enumerate(stamps):
			if st["is_circle"]:
				sides = 24
				poly = [(st["cx"] + math.cos((k / sides) * math.pi * 2.0) * st["hx"], st["cz"] + math.sin((k / sides) * math.pi * 2.0) * st["hz"]) for k in range(sides)]
			else:
				poly = [
					(st["cx"] - st["hx"], st["cz"] - st["hz"]),
					(st["cx"] + st["hx"], st["cz"] - st["hz"]),
					(st["cx"] + st["hx"], st["cz"] + st["hz"]),
					(st["cx"] - st["hx"], st["cz"] + st["hz"]),
				]

			for e_idx in range(len(poly)):
				p0x, p0z = poly[e_idx]
				p1x, p1z = poly[(e_idx + 1) % len(poly)]
				edx, edz = p1x - p0x, p1z - p0z
				elen = math.hypot(edx, edz)
				steps = max(1, int(math.ceil(elen / seg_width)))
				wyaw = math.atan2(-edz, edx)

				for step_k in range(steps):
					u = (step_k + 0.5) / steps
					wx, wz = p0x + edx * u, p0z + edz * u

					inside_other = False
					for o_i, other_st in enumerate(stamps):
						if o_i != s_i and 0.96 > self._point_norm_in_stamp(wx, wz, other_st, pad=0.0):
							inside_other = True
							break
					if inside_other:
						continue

					if 0.85 > self._raw_terrain_height(wx, wz):
						continue

					rf = self.sample_road_factor(wx, wz)
					if rf > 0.22:
						swx = wx + math.cos(wyaw) * 5.2
						swz = wz - math.sin(wyaw) * 5.2
						if self._raw_terrain_height(swx, swz) >= 0.75:
							too_close = any(math.hypot(swx - sp["x"], swz - sp["z"]) < 24.0 for sp in signposts)
							if not too_close:
								swy = self.sample_height_exact(swx, swz)
								kind_label = "City" if tier >= 3 else ("Town" if is_town else "Village")
								label = f"Welcome to {s['name']} ({kind_label})"
								props.append({"archetype_key": "prop_street_signpost", "x": swx, "y": swy, "z": swz, "yaw": wyaw + math.pi * 0.5, "radius": 0.25, "height": 2.45})
								signposts.append({"name": label, "kind": "town", "x": swx, "y": swy, "z": swz})
						continue

					# Internal streets: Stone walls stay closed; Wood fences open randomly
					if not is_town:
						on_street = False
						for sx1, sz1, sx2, sz2, sw in streets:
							abx, abz = sx2 - sx1, sz2 - sz1
							lsq = abx * abx + abz * abz
							if lsq > 0.1:
								t = max(0.0, min(1.0, ((wx - sx1) * abx + (wz - sz1) * abz) / lsq))
								if math.hypot(wx - (sx1 + abx * t), wz - (sz1 + abz * t)) <= sw + 1.4:
									on_street = True
									break
						if on_street:
							wh_gate = _hash2d(seed, int(wx), int(wz))
							if (wh_gate % 3) == 0:
								continue

					walls.append({"archetype_key": wall_key, "x": wx, "y": self.sample_height_exact(wx, wz), "z": wz, "yaw": wyaw, "half_w": half_len, "half_d": half_thick})

				if is_town and (not st["is_circle"] or (e_idx % 4) == 0) and self._raw_terrain_height(p0x, p0z) >= 0.85:
					inside_other = False
					for o_i, other_st in enumerate(stamps):
						if o_i != s_i and 0.94 > self._point_norm_in_stamp(p0x, p0z, other_st, pad=0.0):
							inside_other = True
							break
					if not inside_other and 0.22 >= self.sample_road_factor(p0x, p0z):
						props.append({"archetype_key": "prop_watchtower", "x": p0x, "y": self.sample_height_exact(p0x, p0z), "z": p0z, "yaw": wyaw, "radius": 2.15, "height": 6.4})

		# Port piers, cargo stacks & moored boats
		if is_port:
			pier_count = 0
			for ring_idx in range(32):
				if pier_count >= 4:
					break
				ang = (ring_idx / 32.0) * math.pi * 2.0
				out_x = math.cos(ang)
				out_z = math.sin(ang)
				out_yaw = math.atan2(-out_x, -out_z)
				cur_r = 16.0
				while rad * 1.25 >= cur_r:
					sx = scx + out_x * cur_r
					sz = scz + out_z * cur_r
					h_val = self._raw_terrain_height(sx, sz)
					if 0.25 >= h_val >= -0.35:
						pier_x = sx + out_x * 5.2
						pier_z = sz + out_z * 5.2
						if -0.45 >= self._raw_terrain_height(pier_x, pier_z):
							ph = _hash2d(seed, int(pier_x), int(pier_z))
							buildings.append({"archetype_key": "struct_wooden_pier", "x": pier_x, "y": 0.0, "z": pier_z, "yaw": out_yaw, "half_w": 1.8, "half_d": 6.0, "height": 0.96})
							if (ph & 1) == 0:
								cx_bank = sx + math.sin(out_yaw) * 2.8 + math.cos(out_yaw) * 2.2
								cz_bank = sz + math.cos(out_yaw) * 2.8 - math.sin(out_yaw) * 2.2
								if self._raw_terrain_height(cx_bank, cz_bank) >= 0.15:
									props.append({"archetype_key": "prop_cargo_stack", "x": cx_bank, "y": max(0.05, self.sample_height_exact(cx_bank, cz_bank)), "z": cz_bank, "yaw": out_yaw, "radius": 1.1, "height": 0.95})
							if ((ph >> 2) & 1) == 0:
								bx_boat = pier_x + math.cos(out_yaw) * 3.8
								# bz_boat = pierZ - math.sin(out_yaw) * 3.8
								bz_boat = pier_z - math.sin(out_yaw) * 3.8
								if -0.5 >= self._raw_terrain_height(bx_boat, bz_boat):
									props.append({"archetype_key": "prop_moored_boat", "x": bx_boat, "y": 0.0, "z": bz_boat, "yaw": out_yaw, "radius": 2.2, "height": 0.65})
							pier_count += 1
							break
					cur_r += 4.0

		layout = {
			"streets": streets,
			"buildings": buildings,
			"walls": walls,
			"props": props,
			"citizens": citizens,
			"signposts": signposts,
		}
		s["layout"] = layout
		return layout



	def is_inside_settlement(self, wx: float, wz: float) -> bool:
		rx = math.floor(wx / REGION_SIZE)
		rz = math.floor(wz / REGION_SIZE)
		for drx in (-1, 0, 1):
			for drz in (-1, 0, 1):
				s = self.get_settlement_at_region(rx + drx, rz + drz)
				if s is not None and 1.15 >= self._settlement_norm_dist(wx, wz, s):
					return True
		return False


	def generate_chunk_seed_objects(self, cx: int, cz: int) -> List[dict]:
		key = (cx, cz)
		if key in self.chunk_seed_cache:
			return self.chunk_seed_cache[key]

		cs = CFG.CHUNK_SIZE
		x0 = cx * cs
		z0 = cz * cs
		x1 = x0 + cs
		z1 = z0 + cs
		objs: List[dict] = []

		def in_chunk(px: float, pz: float) -> bool:
			return x0 <= px < x1 and z0 <= pz < z1

		rx_min = math.floor((x0 - 280.0) / REGION_SIZE)
		rx_max = math.floor((x1 + 280.0) / REGION_SIZE)
		rz_min = math.floor((z0 - 280.0) / REGION_SIZE)
		rz_max = math.floor((z1 + 280.0) / REGION_SIZE)

		in_any_settlement = False
		for rx in range(rx_min, rx_max + 1):
			for rz in range(rz_min, rz_max + 1):
				s = self.get_settlement_at_region(rx, rz)
				if s is None:
					continue
				scx, scz, rad = s["cx"], s["cz"], s["radius"]
				if math.hypot((x0 + cs * 0.5) - scx, (z0 + cs * 0.5) - scz) <= rad * 1.5 + cs:
					in_any_settlement = True

				layout = self.get_settlement_layout(s)

				for p in layout["props"]:
					if in_chunk(p["x"], p["z"]):
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": p["archetype_key"],
							"x": p["x"], "y": p["y"], "z": p["z"],
							"yaw": p["yaw"], "faction_id": 1
						})

				for b in layout["buildings"]:
					if in_chunk(b["x"], b["z"]):
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": b["archetype_key"],
							"x": b["x"], "y": b["y"], "z": b["z"],
							"yaw": b["yaw"], "faction_id": 1
						})

				for w in layout["walls"]:
					if in_chunk(w["x"], w["z"]):
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": w["archetype_key"],
							"x": w["x"], "y": w["y"], "z": w["z"],
							"yaw": w["yaw"], "faction_id": 1
						})

				for c in layout["citizens"]:
					if in_chunk(c["x"], c["z"]):
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": c["archetype_key"],
							"citizen_name": c["citizen_name"],
							"x": c["x"], "y": c["y"], "z": c["z"],
							"yaw": c["yaw"], "faction_id": 1
						})

		ch_hash = _hash2d(self.world_seed, cx, cz)
		wild_count = 6 if not in_any_settlement else 0
		for w_i in range(wild_count):
			wh = _hash2d(ch_hash, w_i + 101, w_i + 307)
			wx = x0 + ((wh & 0xFF) / 255.0) * cs
			wz = z0 + (((wh >> 8) & 0xFF) / 255.0) * cs
			wy = self.sample_height_exact(wx, wz)
			if 1.8 > wy:
				continue
			if self.sample_road_factor(wx, wz) > 0.1:
				continue
			akey = "flora_ash_pine" if (wh % 4) != 0 else "mineral_iron_vein"
			objs.append({
				"seed_idx": len(objs),
				"archetype_key": akey,
				"x": wx, "y": wy, "z": wz,
				"yaw": ((wh >> 16) & 0xFF) / 255.0 * math.pi * 2.0,
				"faction_id": 0
			})

		self.chunk_seed_cache[key] = objs
		return objs

	# def generate_chunk_seed_objects(self, cx: int, cz: int) -> List[dict]:
	# 	key = (cx, cz)
	# 	if key in self.chunk_seed_cache:
	# 		return self.chunk_seed_cache[key]

	# 	cs = CFG.CHUNK_SIZE
	# 	x0 = cx * cs
	# 	z0 = cz * cs
	# 	x1 = x0 + cs
	# 	z1 = z0 + cs
	# 	objs: List[dict] = []

	# 	def in_chunk(px: float, pz: float) -> bool:
	# 		return x0 <= px < x1 and z0 <= pz < z1

	# 	# 1. Check overlapping settlements for buildings, walls, fences, props & citizens
	# 	rx_min = math.floor((x0 - 64.0) / REGION_SIZE)
	# 	rx_max = math.floor((x1 + 64.0) / REGION_SIZE)
	# 	rz_min = math.floor((z0 - 64.0) / REGION_SIZE)
	# 	rz_max = math.floor((z1 + 64.0) / REGION_SIZE)

	# 	in_any_settlement = False
	# 	for rx in range(rx_min, rx_max + 1):
	# 		for rz in range(rz_min, rz_max + 1):
	# 			s = self.get_settlement_at_region(rx, rz)
	# 			if s is None:
	# 				continue
	# 			scx, scz, base_y, rad = s["cx"], s["cz"], s["base_y"], s["radius"]
	# 			if math.hypot((x0 + cs * 0.5) - scx, (z0 + cs * 0.5) - scz) <= rad + cs:
	# 				in_any_settlement = True

	# 			# Central village well
	# 			if in_chunk(scx, scz):
	# 				objs.append({
	# 					"seed_idx": len(objs),
	# 					"archetype_key": "prop_village_well",
	# 					"x": scx, "y": base_y, "z": scz, "yaw": 0.0, "faction_id": 1
	# 				})

	# 			# Walk-in cottages around plaza ring (radius ~16m)
	# 			house_count = 6 if s["is_town"] else 4
	# 			for i in range(house_count):
	# 				ang = (i / house_count) * math.pi * 2.0 + 0.35
	# 				hx = scx + math.cos(ang) * 16.5
	# 				hz = scz + math.sin(ang) * 16.5
	# 				# Face doorway (-Z) toward the plaza center
	# 				hyaw = math.atan2(-(scx - hx), -(scz - hz))
	# 				if in_chunk(hx, hz):
	# 					objs.append({
	# 						"seed_idx": len(objs),
	# 						"archetype_key": "struct_cottage",
	# 						"x": hx, "y": base_y, "z": hz, "yaw": hyaw, "faction_id": 1
	# 					})
	# 					# Interior furniture (bed & table)
	# 					sin_h, cos_h = math.sin(hyaw), math.cos(hyaw)
	# 					bx = hx + cos_h * 1.7 + sin_h * 1.1
	# 					bz = hz - sin_h * 1.7 + cos_h * 1.1
	# 					objs.append({
	# 						"seed_idx": len(objs),
	# 						"archetype_key": "prop_wooden_bed",
	# 						"x": bx, "y": base_y + 0.15, "z": bz, "yaw": hyaw, "faction_id": 1
	# 					})
	# 					tx = hx - cos_h * 1.5 + sin_h * 0.9
	# 					tz = hz + sin_h * 1.5 + cos_h * 0.9
	# 					objs.append({
	# 						"seed_idx": len(objs),
	# 						"archetype_key": "prop_oak_table",
	# 						"x": tx, "y": base_y + 0.15, "z": tz, "yaw": hyaw, "faction_id": 1
	# 					})

	# 				# Unique resident citizen outside each cottage
	# 				nx = scx + math.cos(ang) * 10.5
	# 				nz = scz + math.sin(ang) * 10.5
	# 				if in_chunk(nx, nz):
	# 					ch = _hash2d(s["seed"], i + 11, i + 29)
	# 					citizen_keys = (
	# 						"humanoid_imperial_male",
	# 						"humanoid_imperial_female",
	# 						"humanoid_imperial_boy",
	# 						"humanoid_imperial_girl"
	# 					)
	# 					ckey = citizen_keys[ch % len(citizen_keys)]
	# 					fname = CITIZEN_FIRST_NAMES[(ch >> 3) % len(CITIZEN_FIRST_NAMES)]
	# 					sname = CITIZEN_SURNAMES[(ch >> 9) % len(CITIZEN_SURNAMES)]
	# 					objs.append({
	# 						"seed_idx": len(objs),
	# 						"archetype_key": ckey,
	# 						"citizen_name": f"{fname} {sname}",
	# 						"x": nx, "y": base_y + 0.05, "z": nz, "yaw": hyaw + math.pi, "faction_id": 1
	# 					})

	# 			# Market stalls & street lanterns flanking the plaza
	# 			for m in range(2):
	# 				mang = m * math.pi + 0.85
	# 				mx = scx + math.cos(mang) * 8.2
	# 				mz = scz + math.sin(mang) * 8.2
	# 				myaw = math.atan2(-(scx - mx), -(scz - mz))
	# 				if in_chunk(mx, mz):
	# 					objs.append({
	# 						"seed_idx": len(objs),
	# 						"archetype_key": "prop_market_stall",
	# 						"x": mx, "y": base_y, "z": mz, "yaw": myaw, "faction_id": 1
	# 					})

	# 			for l_idx in range(4):
	# 				lang = (l_idx / 4.0) * math.pi * 2.0 + 0.2
	# 				lx = scx + math.cos(lang) * 7.2
	# 				lz = scz + math.sin(lang) * 7.2
	# 				if in_chunk(lx, lz):
	# 					objs.append({
	# 						"seed_idx": len(objs),
	# 						"archetype_key": "prop_lantern_post",


	# 						"x": lx, "y": base_y, "z": lz, "yaw": lang, "faction_id": 1
	# 					})

	# 			# Perimeter stone walls (towns) or split-rail fences (hamlets) with road gate openings
	# 			seg_count = 28 if s["is_town"] else 24
	# 			perim_r = rad - 2.0
	# 			wall_key = "struct_stone_wall" if s["is_town"] else "struct_wood_fence"
	# 			for p_idx in range(seg_count):
	# 				pang = (p_idx / seg_count) * math.pi * 2.0
	# 				wx = scx + math.cos(pang) * perim_r
	# 				wz = scz + math.sin(pang) * perim_r
	# 				if self.sample_road_factor(wx, wz) > 0.25:
	# 					continue
	# 				if in_chunk(wx, wz):
	# 					wyaw = math.atan2(-(scx - wx), -(scz - wz))
	# 					objs.append({
	# 						"seed_idx": len(objs),
	# 						"archetype_key": wall_key,
	# 						"x": wx, "y": base_y, "z": wz, "yaw": wyaw, "faction_id": 1
	# 					})

	# 			if s["is_town"]:
	# 				for t_idx in range(4):
	# 					tang = (t_idx / 4.0) * math.pi * 2.0 + 0.785
	# 					tx = scx + math.cos(tang) * (perim_r + 0.8)
	# 					tz = scz + math.sin(tang) * (perim_r + 0.8)
	# 					if in_chunk(tx, tz):
	# 						objs.append({
	# 							"seed_idx": len(objs),
	# 							"archetype_key": "struct_watchtower",
	# 							"x": tx, "y": base_y, "z": tz, "yaw": tang, "faction_id": 1
	# 						})

	# 	# 2. Wilderness trees, ore veins, and occasional roadside landmarks outside settlements
	# 	ch_hash = _hash2d(self.world_seed, cx, cz)
	# 	wild_count = 6 if not in_any_settlement else 1
	# 	for w_i in range(wild_count):
	# 		wh = _hash2d(ch_hash, w_i + 101, w_i + 307)
	# 		wx = x0 + ((wh & 0xFF) / 255.0) * cs
	# 		wz = z0 + (((wh >> 8) & 0xFF) / 255.0) * cs
	# 		wy = self.sample_height_exact(wx, wz)
	# 		if 1.8 > wy:
	# 			continue
	# 		if self.sample_road_factor(wx, wz) > 0.1:
	# 			continue
	# 		akey = "flora_ash_pine" if (wh % 4) != 0 else "mineral_iron_vein"
	# 		objs.append({
	# 			"seed_idx": len(objs),
	# 			"archetype_key": akey,
	# 			"x": wx, "y": wy, "z": wz,
	# 			"yaw": ((wh >> 16) & 0xFF) / 255.0 * math.pi * 2.0,
	# 			"faction_id": 0
	# 		})

	# 	self.chunk_seed_cache[key] = objs
	# 	return objs

	@staticmethod
	def _mulberry32_step(state: int) -> Tuple[int, float]:
		state = (state + 0x6D2B79F5) & 0xFFFFFFFF
		t = state
		t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
		t = (t ^ (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF))) & 0xFFFFFFFF
		val = ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0
		return state, val

	def get_chunk_scatter(self, cx: int, cz: int) -> List[dict]:
		key = (cx, cz)
		if key in self._scatter_cache:
			return self._scatter_cache[key]

		cs = CFG.CHUNK_SIZE
		origin_x = cx * cs
		origin_z = cz * cs
		ch_hash = _hash2d(cx, cz, self.world_seed)
		rng_state = ch_hash if ch_hash != 0 else 0x12345678
		objs: List[dict] = []

		for _slot in range(24):
			rng_state, rx = self._mulberry32_step(rng_state)
			rng_state, rz = self._mulberry32_step(rng_state)
			rng_state, r_type = self._mulberry32_step(rng_state)
			rng_state, r_yaw = self._mulberry32_step(rng_state)
			rng_state, r_scale = self._mulberry32_step(rng_state)

			wx = origin_x + rx * cs
			wz = origin_z + rz * cs
			_, _, _, biome_id = self._sample_biome_values(wx, wz)
			wy = self.sample_height_exact(wx, wz)

			if 0.8 > wy or wy > 56.0:
				continue
			if self.sample_road_factor(wx, wz) > 0.08:
				continue

			reg_x = math.floor(wx / REGION_SIZE)
			reg_z = math.floor(wz / REGION_SIZE)
			sett = self.get_settlement_at_region(reg_x, reg_z)
			if sett is not None and (sett["radius"] + 6.0) > math.hypot(wx - sett["cx"], wz - sett["cz"]):
				continue

			hx1 = self.sample_height_exact(wx + 1.0, wz)
			hz1 = self.sample_height_exact(wx, wz + 1.0)
			if max(abs(hx1 - wy), abs(hz1 - wy)) > 1.35:
				continue

			yaw = r_yaw * math.pi * 2.0
			scale = 0.8 + r_scale * 0.55
			flora_thresh = 0.72 if biome_id == 4 else 0.35
			kind = None
			if biome_id in (3, 4, 5) and flora_thresh > r_type:
				kind = "flora"
			elif biome_id in (2, 6) and 0.28 > r_type:
				kind = "mineral"
			elif 0.12 > r_type:
				kind = "mineral"

			if kind is None:
				continue

			objs.append({
				"obj_idx": len(objs),
				"kind": kind,
				"wx": wx,
				"wy": wy,
				"wz": wz,
				"yaw": yaw,
				"scale": scale,
			})

		self._scatter_cache[key] = objs
		return objs

	def harvest_scatter_node(self, cx: int, cz: int, obj_idx: int, world_tick: int) -> Tuple[str, Optional[dict]]:
		"""Applies 1 harvest hit to a tree/rock. Returns ('hit'|'depleted'|'invalid', node_dict)."""
		nodes = self.get_chunk_scatter(cx, cz)
		if 0 > obj_idx or obj_idx >= len(nodes):
			return "invalid", None
		node = nodes[obj_idx]
		nkey = (cx, cz, obj_idx)
		if nkey in self.depleted_scatter_nodes:
			return "invalid", node

		hp = self.scatter_node_hp.get(nkey, 3) - 1
		if hp > 0:
			self.scatter_node_hp[nkey] = hp
			return "hit", node

		self.scatter_node_hp.pop(nkey, None)
		self.depleted_scatter_nodes[nkey] = world_tick + 2400  # Respawns after 120s (2400 ticks)

		# Spawn physical Wood Logs or Iron Ore Chunks at the base of the node
		drop_key = "item_wood_log" if node["kind"] == "flora" else "item_iron_ore"
		drop_aid = self.schema.key_to_id.get(drop_key, 0)
		if drop_aid != 0:
			drop_count = 2 if node["scale"] >= 1.05 else 1
			for d_i in range(drop_count):
				ang = node["yaw"] + d_i * 2.1
				dx = node["wx"] + math.cos(ang) * 0.75
				dz = node["wz"] + math.sin(ang) * 0.75
				dy = self.sample_height_exact(dx, dz) + 0.18
				self.entities.spawn(
					archetype_id=drop_aid,
					x=dx, y=dy, z=dz,
					yaw=ang,
					faction_id=0,
					extra_flags=CFG.FLAG_DIRTY_NET | CFG.FLAG_DIRTY_DB
				)
		return "depleted", node



	def promote_seed_object(self, cx: int, cz: int, seed_obj_idx: int) -> int:
		key = (cx, cz, seed_obj_idx)
		existing = self.promoted_seed_objects.get(key, CFG.NULL_ENTITY)
		if existing != CFG.NULL_ENTITY and self.entities.resolve_index(existing) != 0:
			return existing

		objs = self.generate_chunk_seed_objects(cx, cz)
		if 0 > seed_obj_idx or seed_obj_idx >= len(objs):
			return CFG.NULL_ENTITY

		spec = objs[seed_obj_idx]
		aid = self.schema.key_to_id.get(spec["archetype_key"], 0)
		if aid == 0:
			return CFG.NULL_ENTITY

		handle = self.entities.spawn(
			archetype_id=aid,
			x=spec["x"],
			y=spec["y"],
			z=spec["z"],
			yaw=spec["yaw"],
			faction_id=spec.get("faction_id", 0),
			extra_flags=CFG.FLAG_PROMOTED | CFG.FLAG_DIRTY_NET | CFG.FLAG_DIRTY_DB
		)
		if handle != CFG.NULL_ENTITY:
			self.promoted_seed_objects[key] = handle
		return handle



	@staticmethod
	def _is_occluded_by_building(px: float, pz: float, tx: float, tz: float, layout: dict) -> bool:
		"""Fast 2D segment-vs-AABB check to see if any building blocks line of sight between (px, pz) and (tx, tz)."""
		dx = tx - px
		dz = tz - pz
		dist = math.hypot(dx, dz)
		if 6.0 >= dist:
			return False
		inv_d = 1.0 / dist
		ux = dx * inv_d
		uz = dz * inv_d
		for b in layout["buildings"]:
			bx, bz = b["x"], b["z"]
			rel_x = bx - px
			rel_z = bz - pz
			proj = rel_x * ux + rel_z * uz
			if 2.0 >= proj or proj >= dist - 2.0:
				continue
			perp_sq = (rel_x * rel_x + rel_z * rel_z) - proj * proj
			b_rad = min(b["half_w"], b["half_d"]) * 0.92
			if b_rad * b_rad >= perp_sq:
				return True
		return False

	def sync_citizens_around_players(self, player_states: List[Tuple[float, float, float]]) -> None:
		"""View-aware citizen streaming: culls behind players aggressively (>36m) and spawns only outside peripheral view or behind buildings."""
		if not player_states:
			return

		# Precompute player position + forward look unit vectors
		viewers = []
		for st in player_states:
			px, pz = st[0], st[1]
			yaw = st[2] if len(st) > 2 else 0.0
			viewers.append((px, pz, -math.sin(yaw), -math.cos(yaw)))

		# 1. Aggressive culling: despawn if >96m from all players OR >36m behind all players' peripheral cones
		stale_keys = []
		active_coords: List[Tuple[float, float]] = []
		for key, handle in self.active_citizen_handles.items():
			idx = self.entities.resolve_index(handle)
			if idx == 0:
				stale_keys.append(key)
				continue
			f = int(self.entities.flags[idx])
			if (f & CFG.FLAG_ACTIVE) == 0 or (f & CFG.FLAG_DEAD) != 0 or (f & CFG.FLAG_PLAYER_OWNED) != 0:
				stale_keys.append(key)
				continue

			cx = float(self.entities.pos[idx, 0])
			cz = float(self.entities.pos[idx, 2])

			keep = False
			for px, pz, fx, fz in viewers:
				dx = cx - px
				dz = cz - pz
				d = math.hypot(dx, dz)
				if 36.0 >= d:
					keep = True
					break
				if 96.0 >= d:
					dot = (dx * fx + dz * fz) / d
					# Keep only if within forward/side peripheral arc (dot >= -0.25)
					if dot >= -0.25:
						keep = True
						break

			if not keep:
				self.entities.destroy(handle)
				self.citizen_names.pop(handle, None)
				self.citizen_homes.pop(handle, None)
				stale_keys.append(key)
			else:
				active_coords.append((cx, cz))

		for k in stale_keys:
			self.active_citizen_handles.pop(k, None)

		# 2. Spawn up to 28 citizens per player ONLY outside front view cone (dot <= 0.35), behind buildings, or beyond fog (>78m)
		per_player_cap = 28
		for px, pz, fx, fz in viewers:
			local_count = sum(1 for cx, cz in active_coords if 96.0 >= math.hypot(px - cx, pz - cz))
			if local_count >= per_player_cap:
				continue

			rx0 = math.floor(px / REGION_SIZE)
			rz0 = math.floor(pz / REGION_SIZE)
			for drx in (-1, 0, 1):
				for drz in (-1, 0, 1):
					if local_count >= per_player_cap:
						break
					r_key = (rx0 + drx, rz0 + drz)
					s = self.get_settlement_at_region(r_key[0], r_key[1])
					if s is None:
						continue
					if math.hypot(px - s["cx"], pz - s["cz"]) > s["radius"] * 1.5 + 95.0:
						continue

					layout = self.get_settlement_layout(s)
					candidates = []
					for c_idx, spec in enumerate(layout["citizens"]):
						sx, sz = spec["x"], spec["z"]
						if 0.94 >= self._settlement_norm_dist(sx, sz, s):
							dx = sx - px
							dz = sz - pz
							d = math.hypot(dx, dz)
							if 14.0 > d or d > 92.0:
								continue
							dot = (dx * fx + dz * fz) / d
							# Allow spawn if: (a) outside front view cone (dot <= 0.35), (b) beyond fog (>78m), or (c) occluded by a building
							if 0.35 >= dot or d > 78.0 or self._is_occluded_by_building(px, pz, sx, sz, layout):
								candidates.append((d, c_idx, spec))
					candidates.sort(key=lambda item: item[0])

					for d, c_idx, spec in candidates:
						if local_count >= per_player_cap:
							break
						c_key = (r_key[0], r_key[1], c_idx)
						existing = self.active_citizen_handles.get(c_key, CFG.NULL_ENTITY)
						if existing != CFG.NULL_ENTITY and self.entities.resolve_index(existing) != 0:
							continue

						# Ensure no OTHER player is staring directly at this unoccluded spot at close range
						visible_to_other = False
						for opx, opz, ofx, ofz in viewers:
							odx = spec["x"] - opx
							odz = spec["z"] - opz
							od = math.hypot(odx, odz)
							if 14.0 <= od <= 78.0:
								odot = (odx * ofx + odz * ofz) / od
								if odot > 0.35 and not self._is_occluded_by_building(opx, opz, spec["x"], spec["z"], layout):
									visible_to_other = True
									break
						if visible_to_other:
							continue

						aid = self.schema.key_to_id.get(spec["archetype_key"], 1)
						handle = self.entities.spawn(
							archetype_id=aid,
							x=spec["x"],
							y=spec["y"],
							z=spec["z"],
							yaw=spec["yaw"],
							faction_id=1,
							extra_flags=CFG.FLAG_AI_AGENT | CFG.FLAG_DIRTY_NET
						)
						if handle != CFG.NULL_ENTITY:
							ent_idx = self.entities.resolve_index(handle)
							if ent_idx != 0:
								age_val = float(spec.get("age", 26.0))
								self.entities.age[ent_idx] = age_val
								hs, ws = compute_age_morph(age_val)
								self.entities.bounds[ent_idx, 0] *= ws
								self.entities.bounds[ent_idx, 1] *= hs
								self.entities.home_x[ent_idx] = float(spec.get("home_x", 0.0))
								self.entities.home_z[ent_idx] = float(spec.get("home_z", 0.0))
								self.entities.seed_obj_idx[ent_idx] = int(spec.get("name_seed", 1)) & 0xFFFF

							self.active_citizen_handles[c_key] = handle
							self.citizen_names[handle] = spec["citizen_name"]
							self.citizen_homes[handle] = (spec["home_x"], spec["home_z"])
							active_coords.append((spec["x"], spec["z"]))
							local_count += 1


	def ensure_settlement_citizens_spawned(self, wx: float, wz: float, yaw: float = 0.0) -> None:
		self.sync_citizens_around_players([(wx, wz, yaw)])


def build_chunk_payload(cx: int, cz: int, world_seed: int, flora_aid: int, mineral_aid: int) -> dict:
	"""Background worker payload builder for ProcessPoolExecutor."""
	return {
		"cx": int(cx),
		"cz": int(cz),
		"world_seed": int(world_seed),
		"flora_aid": int(flora_aid),
		"mineral_aid": int(mineral_aid),
	}




WorldServer = WorldManager











