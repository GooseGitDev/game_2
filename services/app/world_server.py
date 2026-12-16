"""
world_server.py
Deterministic chunk heightfield & dormant seed-object generator,
worker-process offloadable chunk builder, chunk modification delta log,
and dormant-to-entity promotion system.
"""

import math
from typing import Dict, List, Tuple
import numpy as np

from services.app import config_server as CFG
from services.app import math_server as M
from services.app.schema_server import SchemaRegistry
from services.app.entity_server import EntityStore

def build_chunk_payload(cx: int, cz: int, world_seed: int, flora_aid: int, mineral_aid: int) -> dict:
	"""
	Pure function safe for ProcessPoolExecutor workers.
	Computes deterministic (33x33) heightfield grid and dormant seed objects for chunk (cx, cz).
	"""
	res = CFG.CHUNK_RESOLUTION
	stride = CFG.CHUNK_VERTEX_STRIDE
	origin_x = float(cx * CFG.CHUNK_SIZE)
	origin_z = float(cz * CFG.CHUNK_SIZE)

	heights = np.zeros((res + 1, res + 1), dtype=np.float32)
	for gz in range(res + 1):
		wz = origin_z + gz * stride
		for gx in range(res + 1):
			wx = origin_x + gx * stride
			heights[gz, gx] = M.sample_terrain_height(wx, wz, world_seed)

	# Deterministic dormant static scatter (trees, mineral veins)
	chunk_hash = M.hash_2d(cx, cz, world_seed)
	rng_state = chunk_hash if chunk_hash != 0 else 0x12345678
	objects: List[Tuple[int, float, float, float, float, float]] = []

	# Up to 24 candidate scatter slots per 64x64m chunk
	for slot in range(24):
		rng_state, rx = M.mulberry32_step(rng_state)
		rng_state, rz = M.mulberry32_step(rng_state)
		rng_state, r_type = M.mulberry32_step(rng_state)
		rng_state, r_yaw = M.mulberry32_step(rng_state)
		rng_state, r_scale = M.mulberry32_step(rng_state)

		wx = origin_x + rx * float(CFG.CHUNK_SIZE)
		wz = origin_z + rz * float(CFG.CHUNK_SIZE)
		wy, moisture, temp, biome_id = M.sample_biome_values(wx, wz, world_seed)

		# Skip underwater or sheer alpine peaks
		if 0.8 > wy or wy > 56.0:
			continue

		# Slope check via finite difference
		hx1 = M.sample_terrain_height(wx + 1.0, wz, world_seed)
		hz1 = M.sample_terrain_height(wx, wz + 1.0, world_seed)
		slope = max(abs(hx1 - wy), abs(hz1 - wy))
		if slope > 1.35:
			continue

		yaw = r_yaw * math.tau
		scale = 0.8 + r_scale * 0.55

		# Biome-weighted flora vs mineral placement
		flora_thresh = 0.72 if biome_id == 4 else 0.35
		if biome_id in (3, 4, 5) and flora_thresh > r_type:
			objects.append((flora_aid, wx, wy, wz, yaw, scale))
		elif biome_id in (2, 6) and 0.28 > r_type:
			objects.append((mineral_aid, wx, wy, wz, yaw, scale))
		elif 0.12 > r_type:
			objects.append((mineral_aid, wx, wy, wz, yaw, scale))

	return {
		"cx": cx,
		"cz": cz,
		"heights": heights,
		"objects": objects,
	}

class WorldManager:
	"""Authoritative world chunk cache, modification delta tracker, and entity promoter."""

	def __init__(self, schema: SchemaRegistry, entities: EntityStore, world_seed: int = CFG.DEFAULT_WORLD_SEED) -> None:
		self.schema = schema
		self.entities = entities
		self.world_seed = world_seed

		self.flora_aid = self.schema.key_to_id.get("flora_ash_pine", 4)
		self.mineral_aid = self.schema.key_to_id.get("mineral_iron_vein", 5)

		# Active cached chunks: (cx, cz) -> payload dict
		self.chunks: Dict[Tuple[int, int], dict] = {}
		# Persisted chunk deltas: (cx, cz) -> { local_obj_idx: state_code (1=promoted, 2=depleted) }
		self.chunk_deltas: Dict[Tuple[int, int], Dict[int, int]] = {}
		# Lookup from (cx, cz, local_obj_idx) -> live uint32 EntityHandle
		self.promoted_lookup: Dict[Tuple[int, int, int], int] = {}

	def world_to_chunk(self, wx: float, wz: float) -> Tuple[int, int]:
		cx = math.floor(wx / float(CFG.CHUNK_SIZE))
		cz = math.floor(wz / float(CFG.CHUNK_SIZE))
		return cx, cz

	def get_or_generate_chunk(self, cx: int, cz: int) -> dict:
		key = (cx, cz)
		chunk = self.chunks.get(key)
		if chunk is None:
			chunk = build_chunk_payload(cx, cz, self.world_seed, self.flora_aid, self.mineral_aid)
			self.chunks[key] = chunk
		return chunk

	def install_worker_chunk(self, payload: dict) -> None:
		key = (int(payload["cx"]), int(payload["cz"]))
		self.chunks[key] = payload

	def sample_height_exact(self, wx: float, wz: float) -> float:
		"""Bilinear interpolation on cached chunk heightfield if loaded, else exact math sampler."""
		cx, cz = self.world_to_chunk(wx, wz)
		chunk = self.chunks.get((cx, cz))
		if chunk is None:
			return M.sample_terrain_height(wx, wz, self.world_seed)

		heights: np.ndarray = chunk["heights"]
		stride = CFG.CHUNK_VERTEX_STRIDE
		lx = (wx - float(cx * CFG.CHUNK_SIZE)) / stride
		lz = (wz - float(cz * CFG.CHUNK_SIZE)) / stride

		res = CFG.CHUNK_RESOLUTION
		gx = max(0, min(res - 1, int(math.floor(lx))))
		gz = max(0, min(res - 1, int(math.floor(lz))))
		fx = max(0.0, min(1.0, lx - gx))
		fz = max(0.0, min(1.0, lz - gz))

		h00 = float(heights[gz, gx])
		h10 = float(heights[gz, gx + 1])
		h01 = float(heights[gz + 1, gx])
		h11 = float(heights[gz + 1, gx + 1])

		hx0 = h00 + fx * (h10 - h00)
		hx1 = h01 + fx * (h11 - h01)
		return hx0 + fz * (hx1 - hx0)

	def is_seed_object_modified(self, cx: int, cz: int, obj_idx: int) -> bool:
		mods = self.chunk_deltas.get((cx, cz))
		if mods is None:
			return False
		return obj_idx in mods

	def promote_seed_object(self, cx: int, cz: int, obj_idx: int) -> int:
		"""
		Promotes a deterministic dormant seed object into a live uint32 DOD entity.
		Returns existing handle if already promoted, or NULL_ENTITY if invalid/depleted.
		"""
		existing = self.promoted_lookup.get((cx, cz, obj_idx), CFG.NULL_ENTITY)
		if existing != CFG.NULL_ENTITY and self.entities.resolve_index(existing) != 0:
			return existing

		mods = self.chunk_deltas.setdefault((cx, cz), {})
		if mods.get(obj_idx) == 2:
			return CFG.NULL_ENTITY

		chunk = self.get_or_generate_chunk(cx, cz)
		objects = chunk["objects"]
		if 0 > obj_idx or obj_idx >= len(objects):
			return CFG.NULL_ENTITY

		aid, wx, wy, wz, yaw, scale = objects[obj_idx]
		handle = self.entities.spawn(
			archetype_id=aid,
			x=wx,
			y=wy,
			z=wz,
			yaw=yaw,
			faction_id=0,
			extra_flags=CFG.FLAG_PROMOTED | CFG.FLAG_DIRTY_DB
		)
		if handle == CFG.NULL_ENTITY:
			return CFG.NULL_ENTITY

		idx = self.entities.resolve_index(handle)
		self.entities.seed_chunk_x[idx] = cx
		self.entities.seed_chunk_z[idx] = cz
		self.entities.seed_obj_idx[idx] = obj_idx
		self.entities.bounds[idx, 0] *= scale
		self.entities.bounds[idx, 1] *= scale

		mods[obj_idx] = 1
		self.promoted_lookup[(cx, cz, obj_idx)] = handle
		return handle

	def mark_seed_object_depleted(self, cx: int, cz: int, obj_idx: int) -> None:
		mods = self.chunk_deltas.setdefault((cx, cz), {})
		mods[obj_idx] = 2
		self.promoted_lookup.pop((cx, cz, obj_idx), None)

	def find_safe_spawn_point(self, center_x: float = 0.0, center_z: float = 0.0) -> Tuple[float, float, float]:
		"""Searches outward in a spiral for dry, flat ground above sea level."""
		for radius in range(0, 512, 8):
			steps = 1 if radius == 0 else 16
			for i in range(steps):
				angle = (float(i) / float(steps)) * math.tau
				wx = center_x + math.cos(angle) * float(radius)
				wz = center_z + math.sin(angle) * float(radius)
				wy = M.sample_terrain_height(wx, wz, self.world_seed)
				if wy >= 1.5 and 40.0 >= wy:
					return wx, wy + 0.05, wz
		wy = M.sample_terrain_height(center_x, center_z, self.world_seed)
		return center_x, max(2.0, wy + 0.05), center_z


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
