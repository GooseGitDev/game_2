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


REGION_SIZE: float = 256.0  # 8x8 chunks per macro settlement region

CITIZEN_FIRST_NAMES = (
	"Alaric", "Brenna", "Cedric", "Daria", "Edric", "Fiora", "Garrick", "Helena",
	"Ivar", "Jorunn", "Kaelen", "Lyra", "Marek", "Nadia", "Orin", "Petra",
	"Rowan", "Sera", "Torin", "Valen", "Wren", "Ysolda"
)
CITIZEN_SURNAMES = (
	"Ashford", "Briarwood", "Copperfield", "Dunmore", "Emberfall", "Frostholm",
	"Greystone", "Hearthwood", "Ironvale", "Mossbank", "Oakhaven", "Redwater",
	"Stonebridge", "Thornbury", "Westfall"
)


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

		self.chunk_seed_cache: Dict[Tuple[int, int], List[dict]] = {}
		self.chunks = self.chunk_seed_cache

		self.flora_aid: int = self.schema.key_to_id.get("flora_ash_pine", 4)
		self.mineral_aid: int = self.schema.key_to_id.get("mineral_iron_vein", 5)
		self.chunk_deltas: Dict[Tuple[int, int], Dict[int, int]] = {}

		self.chunk_seed_cache: Dict[Tuple[int, int], List[dict]] = {}
		self._settlement_cache: Dict[Tuple[int, int], Optional[dict]] = {}


	def _raw_terrain_height(self, wx: float, wz: float) -> float:
		return sample_terrain_height(wx, wz, self.world_seed)


	def get_settlement_at_region(self, rx: int, rz: int) -> Optional[dict]:
		key = (rx, rz)
		if key in self._settlement_cache:
			return self._settlement_cache[key]

		if rx == 0 and rz == 0:
			# Guaranteed starter hamlet just northeast of world origin
			scx, scz = 24.0, -28.0
			base_y = max(3.2, self._raw_terrain_height(scx, scz))
			info = {
				"rx": 0, "rz": 0,
				"cx": scx, "cz": scz,
				"base_y": base_y,
				"radius": 34.0,
				"is_town": False,
				"seed": _hash2d(self.world_seed, 0, 0)
			}
			self._settlement_cache[key] = info
			return info

		h = _hash2d(self.world_seed, rx, rz)
		# ~75% of 256m regions contain a settlement if dry land
		if (h % 100) >= 75:
			self._settlement_cache[key] = None
			return None

		off_x = 56.0 + ((h >> 8) & 0xFF) / 255.0 * (REGION_SIZE - 112.0)
		off_z = 56.0 + ((h >> 16) & 0xFF) / 255.0 * (REGION_SIZE - 112.0)
		scx = rx * REGION_SIZE + off_x
		scz = rz * REGION_SIZE + off_z
		raw_y = self._raw_terrain_height(scx, scz)
		if 2.2 > raw_y:
			self._settlement_cache[key] = None
			return None

		is_town = ((h >> 4) & 3) == 0
		info = {
			"rx": rx, "rz": rz,
			"cx": scx, "cz": scz,
			"base_y": raw_y,
			"radius": 44.0 if is_town else 32.0,
			"is_town": is_town,
			"seed": h
		}
		self._settlement_cache[key] = info
		return info

	def _segment_road_factor(self, wx: float, wz: float, s1: dict, s2: dict) -> float:
		ax, az = s1["cx"], s1["cz"]
		bx, bz = s2["cx"], s2["cz"]
		abx = bx - ax
		abz = bz - az
		ab_len_sq = abx * abx + abz * abz
		if 1.0 > ab_len_sq:
			return 0.0

		t = max(0.0, min(1.0, ((wx - ax) * abx + (wz - az) * abz) / ab_len_sq))
		ab_len = math.sqrt(ab_len_sq)
		perp_x = -abz / ab_len
		perp_z = abx / ab_len

		# Natural meandering curve between settlements
		curve_hash = (s1["seed"] ^ s2["seed"]) & 0xFFFF
		amp1 = (((curve_hash & 0xFF) / 127.5) - 1.0) * 26.0
		amp2 = ((((curve_hash >> 8) & 0xFF) / 127.5) - 1.0) * 11.0
		lateral = math.sin(t * math.pi) * amp1 + math.sin(t * math.pi * 2.0) * amp2

		px = ax + abx * t + perp_x * lateral
		pz = az + abz * t + perp_z * lateral
		dist = math.hypot(wx - px, wz - pz)

		half_w = 3.4
		if dist >= half_w + 1.8:
			return 0.0
		if half_w >= dist:
			return 1.0
		u = 1.0 - (dist - half_w) / 1.8
		return u * u * (3.0 - 2.0 * u)

	def sample_road_factor(self, wx: float, wz: float) -> float:
		rx = math.floor(wx / REGION_SIZE)
		rz = math.floor(wz / REGION_SIZE)
		best = 0.0

		for drx in (-1, 0, 1):
			for drz in (-1, 0, 1):
				s1 = self.get_settlement_at_region(rx + drx, rz + drz)
				if s1 is None:
					continue
				# Plaza clearing around village well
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

	def sample_height_exact(self, wx: float, wz: float) -> float:
		raw_y = self._raw_terrain_height(wx, wz)
		rx = math.floor(wx / REGION_SIZE)
		rz = math.floor(wz / REGION_SIZE)

		for drx in (-1, 0, 1):
			for drz in (-1, 0, 1):
				s = self.get_settlement_at_region(rx + drx, rz + drz)
				if s is None:
					continue
				dist = math.hypot(wx - s["cx"], wz - s["cz"])
				flat_r = s["radius"]
				blend_r = flat_r + 16.0
				if blend_r > dist:
					if flat_r >= dist:
						return s["base_y"]
					u = (dist - flat_r) / 16.0
					smooth = u * u * (3.0 - 2.0 * u)
					raw_y = s["base_y"] * (1.0 - smooth) + raw_y * smooth
		return raw_y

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

		# 1. Check overlapping settlements for buildings, walls, fences, props & citizens
		rx_min = math.floor((x0 - 64.0) / REGION_SIZE)
		rx_max = math.floor((x1 + 64.0) / REGION_SIZE)
		rz_min = math.floor((z0 - 64.0) / REGION_SIZE)
		rz_max = math.floor((z1 + 64.0) / REGION_SIZE)

		in_any_settlement = False
		for rx in range(rx_min, rx_max + 1):
			for rz in range(rz_min, rz_max + 1):
				s = self.get_settlement_at_region(rx, rz)
				if s is None:
					continue
				scx, scz, base_y, rad = s["cx"], s["cz"], s["base_y"], s["radius"]
				if math.hypot((x0 + cs * 0.5) - scx, (z0 + cs * 0.5) - scz) <= rad + cs:
					in_any_settlement = True

				# Central village well
				if in_chunk(scx, scz):
					objs.append({
						"seed_idx": len(objs),
						"archetype_key": "prop_village_well",
						"x": scx, "y": base_y, "z": scz, "yaw": 0.0, "faction_id": 1
					})

				# Walk-in cottages around plaza ring (radius ~16m)
				house_count = 6 if s["is_town"] else 4
				for i in range(house_count):
					ang = (i / house_count) * math.pi * 2.0 + 0.35
					hx = scx + math.cos(ang) * 16.5
					hz = scz + math.sin(ang) * 16.5
					# Face doorway (-Z) toward the plaza center
					hyaw = math.atan2(-(scx - hx), -(scz - hz))
					if in_chunk(hx, hz):
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": "struct_cottage",
							"x": hx, "y": base_y, "z": hz, "yaw": hyaw, "faction_id": 1
						})
						# Interior furniture (bed & table)
						sin_h, cos_h = math.sin(hyaw), math.cos(hyaw)
						bx = hx + cos_h * 1.7 + sin_h * 1.1
						bz = hz - sin_h * 1.7 + cos_h * 1.1
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": "prop_wooden_bed",
							"x": bx, "y": base_y + 0.15, "z": bz, "yaw": hyaw, "faction_id": 1
						})
						tx = hx - cos_h * 1.5 + sin_h * 0.9
						tz = hz + sin_h * 1.5 + cos_h * 0.9
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": "prop_oak_table",
							"x": tx, "y": base_y + 0.15, "z": tz, "yaw": hyaw, "faction_id": 1
						})

					# Unique resident citizen outside each cottage
					nx = scx + math.cos(ang) * 10.5
					nz = scz + math.sin(ang) * 10.5
					if in_chunk(nx, nz):
						ch = _hash2d(s["seed"], i + 11, i + 29)
						citizen_keys = (
							"humanoid_imperial_male",
							"humanoid_imperial_female",
							"humanoid_imperial_boy",
							"humanoid_imperial_girl"
						)
						ckey = citizen_keys[ch % len(citizen_keys)]
						fname = CITIZEN_FIRST_NAMES[(ch >> 3) % len(CITIZEN_FIRST_NAMES)]
						sname = CITIZEN_SURNAMES[(ch >> 9) % len(CITIZEN_SURNAMES)]
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": ckey,
							"citizen_name": f"{fname} {sname}",
							"x": nx, "y": base_y + 0.05, "z": nz, "yaw": hyaw + math.pi, "faction_id": 1
						})

				# Market stalls & street lanterns flanking the plaza
				for m in range(2):
					mang = m * math.pi + 0.85
					mx = scx + math.cos(mang) * 8.2
					mz = scz + math.sin(mang) * 8.2
					myaw = math.atan2(-(scx - mx), -(scz - mz))
					if in_chunk(mx, mz):
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": "prop_market_stall",
							"x": mx, "y": base_y, "z": mz, "yaw": myaw, "faction_id": 1
						})

				for l_idx in range(4):
					lang = (l_idx / 4.0) * math.pi * 2.0 + 0.2
					lx = scx + math.cos(lang) * 7.2
					lz = scz + math.sin(lang) * 7.2
					if in_chunk(lx, lz):
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": "prop_lantern_post",


							"x": lx, "y": base_y, "z": lz, "yaw": lang, "faction_id": 1
						})

				# Perimeter stone walls (towns) or split-rail fences (hamlets) with road gate openings
				seg_count = 28 if s["is_town"] else 24
				perim_r = rad - 2.0
				wall_key = "struct_stone_wall" if s["is_town"] else "struct_wood_fence"
				for p_idx in range(seg_count):
					pang = (p_idx / seg_count) * math.pi * 2.0
					wx = scx + math.cos(pang) * perim_r
					wz = scz + math.sin(pang) * perim_r
					if self.sample_road_factor(wx, wz) > 0.25:
						continue
					if in_chunk(wx, wz):
						wyaw = math.atan2(-(scx - wx), -(scz - wz))
						objs.append({
							"seed_idx": len(objs),
							"archetype_key": wall_key,
							"x": wx, "y": base_y, "z": wz, "yaw": wyaw, "faction_id": 1
						})

				if s["is_town"]:
					for t_idx in range(4):
						tang = (t_idx / 4.0) * math.pi * 2.0 + 0.785
						tx = scx + math.cos(tang) * (perim_r + 0.8)
						tz = scz + math.sin(tang) * (perim_r + 0.8)
						if in_chunk(tx, tz):
							objs.append({
								"seed_idx": len(objs),
								"archetype_key": "struct_watchtower",
								"x": tx, "y": base_y, "z": tz, "yaw": tang, "faction_id": 1
							})

		# 2. Wilderness trees, ore veins, and occasional roadside landmarks outside settlements
		ch_hash = _hash2d(self.world_seed, cx, cz)
		wild_count = 6 if not in_any_settlement else 1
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


	def ensure_settlement_citizens_spawned(self, wx: float, wz: float) -> None:
		"""Materializes dormant deterministic citizens in settlements near (wx, wz) as active AI agents."""
		rx = math.floor(wx / REGION_SIZE)
		rz = math.floor(wz / REGION_SIZE)
		for drx in (-1, 0, 1):
			for drz in (-1, 0, 1):
				s = self.get_settlement_at_region(rx + drx, rz + drz)
				if s is None:
					continue
				if math.hypot(wx - s["cx"], wz - s["cz"]) > s["radius"] + 48.0:
					continue
				cx_min = math.floor((s["cx"] - s["radius"]) / CFG.CHUNK_SIZE)
				cx_max = math.floor((s["cx"] + s["radius"]) / CFG.CHUNK_SIZE)
				cz_min = math.floor((s["cz"] - s["radius"]) / CFG.CHUNK_SIZE)
				cz_max = math.floor((s["cz"] + s["radius"]) / CFG.CHUNK_SIZE)
				for cx in range(cx_min, cx_max + 1):
					for cz in range(cz_min, cz_max + 1):
						objs = self.generate_chunk_seed_objects(cx, cz)
						for spec in objs:
							if "citizen_name" not in spec:
								continue
							key = (cx, cz, spec["seed_idx"])
							existing = self.promoted_seed_objects.get(key, CFG.NULL_ENTITY)
							if existing != CFG.NULL_ENTITY and self.entities.resolve_index(existing) != 0:
								continue
							aid = self.schema.key_to_id.get(spec["archetype_key"], 0)
							if aid == 0:
								continue
							handle = self.entities.spawn(
								archetype_id=aid,
								x=spec["x"],
								y=spec["y"],
								z=spec["z"],
								yaw=spec["yaw"],
								faction_id=spec.get("faction_id", 1),
								extra_flags=CFG.FLAG_AI_AGENT | CFG.FLAG_DIRTY_NET
							)
							if handle != CFG.NULL_ENTITY:
								self.promoted_seed_objects[key] = handle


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











# import math

# WORLD_SEED = 1337
# CHUNK_SIZE = 32.0  # 32m x 32m metric chunks

# def get_terrain_height(seed: int, x: float, z: float, layer: int = 0) -> float:
#     """Deterministic low-poly mountain & rolling hill heightfield (1 unit = 1 meter)."""
#     if layer != 0:
#         return 0.0  # Flat floor baseline for underground cave/interior layers

#     s = seed * 0.013
#     # Broad Daggerfall-style mountain ridges + local rolling hills
#     ridge = math.sin(x * 0.025 + s) * math.cos(z * 0.025 - s) * 14.0
#     hills = math.sin(x * 0.09 - s * 2.0) * 2.2 + math.cos(z * 0.08 + s) * 2.2
#     detail = math.sin((x + z) * 0.22) * 0.45
#     return round(ridge + hills + detail, 3)

# def get_chunk_coords(x: float, z: float) -> tuple[int, int]:
#     return math.floor(x / CHUNK_SIZE), math.floor(z / CHUNK_SIZE)
