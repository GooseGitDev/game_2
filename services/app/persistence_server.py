"""
persistence_server.py
Delta-only asynchronous Supabase PostgreSQL persistence layer.
Handles persistent player/sleeper character records, dirty DOD entity flushes,
chunk modification deltas, and graceful shutdown flushes.
"""

import json
import logging
import os
from typing import Any, Dict, List, Optional, Tuple

try:
	import asyncpg
except ImportError:
	asyncpg = None

from services.app import config_server as CFG
from services.app.entity_server import EntityStore
from services.app.world_server import WorldServer

logger = logging.getLogger("game_2.persistence")

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS game2_players (
	user_id TEXT PRIMARY KEY,
	entity_uuid TEXT UNIQUE NOT NULL,
	archetype_id INTEGER NOT NULL DEFAULT 1,
	faction_id INTEGER NOT NULL DEFAULT 1,
	pos_x DOUBLE PRECISION NOT NULL DEFAULT 0,
	pos_y DOUBLE PRECISION NOT NULL DEFAULT 0,
	pos_z DOUBLE PRECISION NOT NULL DEFAULT 0,
	yaw REAL NOT NULL DEFAULT 0,
	flags BIGINT NOT NULL DEFAULT 0,
	limb_hp JSONB NOT NULL DEFAULT '[]'::jsonb,
	limb_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
	inventory JSONB NOT NULL DEFAULT '[]'::jsonb,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS game2_world_deltas (
	chunk_x INTEGER NOT NULL,
	chunk_z INTEGER NOT NULL,
	obj_idx INTEGER NOT NULL,
	state_code INTEGER NOT NULL,
	archetype_id INTEGER NOT NULL DEFAULT 0,
	pos_x DOUBLE PRECISION NOT NULL DEFAULT 0,
	pos_y DOUBLE PRECISION NOT NULL DEFAULT 0,
	pos_z DOUBLE PRECISION NOT NULL DEFAULT 0,
	limb_hp JSONB NOT NULL DEFAULT '[]'::jsonb,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	PRIMARY KEY (chunk_x, chunk_z, obj_idx)
);
"""


class PersistenceServer:
	"""Asynchronous delta-only Supabase PostgreSQL bridge."""

	def __init__(self, entities: EntityStore, world: WorldServer) -> None:
		self.entities = entities
		self.world = world
		self.dsn: str = os.getenv("SUPABASE_DB_URL") or os.getenv("DATABASE_URL") or ""
		self.pool: Optional[Any] = None

		# Maps Supabase user_id (UUID str) <-> live uint32 EntityHandle (active or sleeper)
		self.user_to_handle: Dict[str, int] = {}
		self.handle_to_user: Dict[int, str] = {}

	async def start(self) -> None:
		if not self.dsn or asyncpg is None:
			logger.warning("PersistenceServer running in ephemeral mode (no DATABASE_URL or asyncpg).")
			return
		try:
			self.pool = await asyncpg.create_pool(dsn=self.dsn, min_size=1, max_size=5, command_timeout=15)
			async with self.pool.acquire() as conn:
				await conn.execute(SCHEMA_SQL)
			await self._hydrate_world_state()
			logger.info("PersistenceServer connected to Supabase PostgreSQL and hydrated world deltas.")
		except Exception as exc:
			logger.error("Failed to initialize PostgreSQL pool: %s", exc)
			self.pool = None

	async def stop(self) -> None:
		await self.flush_dirty_deltas(force_all=True)
		if self.pool is not None:
			await self.pool.close()
			self.pool = None

	async def _hydrate_world_state(self) -> None:
		"""Restores persisted sleepers and modified chunk objects into the live DOD store on boot."""
		if self.pool is None:
			return
		async with self.pool.acquire() as conn:
			# 1. Restore chunk object deltas
			rows = await conn.fetch(
				"SELECT chunk_x, chunk_z, obj_idx, state_code, limb_hp FROM game2_world_deltas"
			)
			for r in rows:
				cx, cz, oidx, code = int(r["chunk_x"]), int(r["chunk_z"]), int(r["obj_idx"]), int(r["state_code"])
				self.world.chunk_deltas.setdefault((cx, cz), {})[oidx] = code
				if code == 1:
					handle = self.world.promote_seed_object(cx, cz, oidx)
					idx = self.entities.resolve_index(handle)
					if idx != 0:
						hp_list = json.loads(r["limb_hp"]) if isinstance(r["limb_hp"], str) else r["limb_hp"]
						for s, val in enumerate(hp_list[:CFG.MAX_LIMBS_PER_ARCHETYPE]):
							self.entities.limb_hp[idx, s] = float(val)
						self.entities.flags[idx] &= ~CFG.FLAG_DIRTY_DB

			# 2. Restore offline player sleepers into the world
			p_rows = await conn.fetch("SELECT * FROM game2_players")
			for pr in p_rows:
				uid = str(pr["user_id"])
				handle = self.entities.spawn(
					archetype_id=int(pr["archetype_id"]),
					x=float(pr["pos_x"]),
					y=float(pr["pos_y"]),
					z=float(pr["pos_z"]),
					yaw=float(pr["yaw"]),
					faction_id=int(pr["faction_id"]),
					extra_flags=CFG.FLAG_PLAYER_OWNED | CFG.FLAG_SLEEPER
				)
				if handle == CFG.NULL_ENTITY:
					continue
				idx = self.entities.resolve_index(handle)
				self._apply_saved_anatomy_and_items(idx, handle, pr)
				self.entities.flags[idx] &= ~CFG.FLAG_DIRTY_DB
				self.user_to_handle[uid] = handle
				self.handle_to_user[handle] = uid

	def _apply_saved_anatomy_and_items(self, idx: int, owner_handle: int, row: Any) -> None:
		hp_list = json.loads(row["limb_hp"]) if isinstance(row["limb_hp"], str) else row["limb_hp"]
		lf_list = json.loads(row["limb_flags"]) if isinstance(row["limb_flags"], str) else row["limb_flags"]
		inv_list = json.loads(row["inventory"]) if isinstance(row["inventory"], str) else row["inventory"]

		for s, val in enumerate(hp_list[:CFG.MAX_LIMBS_PER_ARCHETYPE]):
			self.entities.limb_hp[idx, s] = float(val)
		for s, val in enumerate(lf_list[:CFG.MAX_LIMBS_PER_ARCHETYPE]):
			self.entities.limb_flags[idx, s] = int(val)

		for item_rec in inv_list:
			item_aid = int(item_rec.get("aid", 0))
			if item_aid <= 0:
				continue
			ih = self.entities.spawn(archetype_id=item_aid)
			if ih == CFG.NULL_ENTITY:
				continue
			eq_sock = int(item_rec.get("socket", -1))
			if eq_sock >= 0:
				self.entities.equip_item(owner_handle, ih, eq_sock)
			else:
				self.entities.insert_into_container(owner_handle, ih)

	def get_or_spawn_player(self, user_id: str) -> Tuple[int, bool]:
		"""
		Wakes an existing sleeper entity for user_id or spawns a brand-new character
		with starter gear atomically on initial account entry. Returns (entity_handle, is_new).
		"""
		existing = self.user_to_handle.get(user_id, CFG.NULL_ENTITY)
		if existing != CFG.NULL_ENTITY:
			idx = self.entities.resolve_index(existing)
			if idx != 0:
				# Wake sleeper atomically
				self.entities.flags[idx] = (int(self.entities.flags[idx]) | CFG.FLAG_ACTIVE | CFG.FLAG_RENDERABLE | CFG.FLAG_PLAYER_OWNED) & ~CFG.FLAG_SLEEPER
				self.entities.mark_dirty(idx, CFG.DELTA_FLAGS | CFG.DELTA_POS | CFG.DELTA_EQUIP, persist=True)
				return existing, False

		# Spawn directly on the open cobblestone plaza inside Starter Town (0, 0)
		s0 = self.world.get_settlement_at_region(0, 0)
		uhash = hash(user_id)
		angle = (uhash & 0xFFFF) / 65536.0 * 6.2831853
		base_x = (float(s0["cx"]) + 3.5) if s0 is not None else 143.5
		base_z = (float(s0["cz"]) + 3.5) if s0 is not None else 143.5
		sx = base_x + 2.2 * __import__("math").cos(angle)
		sz = base_z + 2.2 * __import__("math").sin(angle)
		sy = self.world.sample_height_exact(sx, sz) + 0.05

		body_choices = [
			self.entities.schema.key_to_id.get("humanoid_imperial_male", 1),
			self.entities.schema.key_to_id.get("humanoid_imperial_female", 10),
		]
		chosen_aid = body_choices[abs(uhash) % len(body_choices)]

		handle = self.entities.spawn(
			archetype_id=chosen_aid,
			x=sx,
			y=sy,
			z=sz,
			yaw=0.0,
			faction_id=1,
			extra_flags=CFG.FLAG_PLAYER_OWNED | CFG.FLAG_DIRTY_DB
		)

		idx = self.entities.resolve_index(handle)
		if idx != 0:
			# Hold FLAG_ACTIVE off until all starting gear is attached so AOI never sees a naked ghost
			ready_flags = int(self.entities.flags[idx]) | CFG.FLAG_ACTIVE | CFG.FLAG_RENDERABLE | CFG.FLAG_PLAYER_OWNED
			self.entities.flags[idx] = ready_flags & ~CFG.FLAG_ACTIVE

			# Temporarily mark active for equip_item / insert_into_container resolution, then seal atomically
			self.entities.flags[idx] = ready_flags
			for item_key in ("item_iron_broadsword", "item_chitin_cuirass", "item_leather_quiver"):
				item_aid = self.entities.schema.key_to_id.get(item_key, 0)
				if item_aid != 0:
					item_h = self.entities.spawn(
						archetype_id=item_aid,
						x=sx, y=sy, z=sz, yaw=0.0, faction_id=1, extra_flags=CFG.FLAG_DIRTY_DB
					)
					if item_h != CFG.NULL_ENTITY:
						self.entities.equip_item(handle, item_h)
						if item_key == "item_leather_quiver":
							arrow_aid = self.entities.schema.key_to_id.get("item_iron_arrow", 0)
							if arrow_aid != 0:
								for _ in range(12):
									arr_h = self.entities.spawn(
										archetype_id=arrow_aid,
										x=sx, y=sy, z=sz, yaw=0.0, faction_id=1, extra_flags=CFG.FLAG_DIRTY_DB
									)
									if arr_h != CFG.NULL_ENTITY:
										self.entities.insert_into_container(item_h, arr_h)

			bow_aid = self.entities.schema.key_to_id.get("item_hunting_bow", 0)
			if bow_aid != 0:
				bow_h = self.entities.spawn(
					archetype_id=bow_aid,
					x=sx, y=sy, z=sz, yaw=0.0, faction_id=1, extra_flags=CFG.FLAG_DIRTY_DB
				)
				if bow_h != CFG.NULL_ENTITY:
					self.entities.insert_into_container(handle, bow_h)

			self.entities.flags[idx] = ready_flags
			self.entities.mark_dirty(idx, 0xFFFF, persist=True)

		self.user_to_handle[user_id] = handle
		self.handle_to_user[handle] = user_id
		return handle, True


	def set_player_sleeper(self, user_id: str) -> None:
		"""Transitions a disconnecting player's entity into a persistent world sleeper."""
		handle = self.user_to_handle.get(user_id, CFG.NULL_ENTITY)
		idx = self.entities.resolve_index(handle)
		if idx != 0:
			self.entities.vel[idx, :] = 0.0
			self.entities.flags[idx] = int(self.entities.flags[idx]) | CFG.FLAG_SLEEPER
			self.entities.mark_dirty(idx, CFG.DELTA_FLAGS | CFG.DELTA_VEL, persist=True)

	def _serialize_player_inventory(self, idx: int, handle: int) -> List[dict]:
		records: List[dict] = []
		for s in range(CFG.MAX_LIMBS_PER_ARCHETYPE):
			eq_h = int(self.entities.equipped_entity[idx, s])
			if eq_h != CFG.NULL_ENTITY:
				eq_idx = self.entities.resolve_index(eq_h)
				if eq_idx != 0:
					records.append({"aid": int(self.entities.archetype_id[eq_idx]), "socket": s})

		for item_h in self.entities.get_container_items(handle):
			i_idx = self.entities.resolve_index(item_h)
			if i_idx != 0:
				records.append({"aid": int(self.entities.archetype_id[i_idx]), "socket": -1})
		return records

	async def flush_dirty_deltas(self, force_all: bool = False) -> int:
		"""Asynchronously writes only modified player/sleeper and promoted chunk entities to PostgreSQL."""
		if self.pool is None:
			return 0

		player_upserts = []
		world_upserts = []
		cleared_indices: List[int] = []

		hwm = self.entities.high_water_mark
		for idx in range(1, hwm):
			f = int(self.entities.flags[idx])
			if (f & CFG.FLAG_ACTIVE) == 0:
				continue
			if not force_all and (f & CFG.FLAG_DIRTY_DB) == 0:
				continue

			handle = self.entities.make_handle(idx)
			if (f & CFG.FLAG_PLAYER_OWNED) != 0:
				uid = self.handle_to_user.get(handle)
				if uid:
					inv_json = json.dumps(self._serialize_player_inventory(idx, handle))
					hp_json = json.dumps([float(x) for x in self.entities.limb_hp[idx]])
					lf_json = json.dumps([int(x) for x in self.entities.limb_flags[idx]])
					player_upserts.append((
						uid,
						f"p_{uid}",
						int(self.entities.archetype_id[idx]),
						int(self.entities.faction_id[idx]),
						float(self.entities.pos[idx, 0]),
						float(self.entities.pos[idx, 1]),
						float(self.entities.pos[idx, 2]),
						float(self.entities.yaw_pitch[idx, 0]),
						int(f & ~CFG.FLAG_DIRTY_DB),
						hp_json,
						lf_json,
						inv_json
					))
					cleared_indices.append(idx)

			elif (f & CFG.FLAG_PROMOTED) != 0:
				cx = int(self.entities.seed_chunk_x[idx])
				cz = int(self.entities.seed_chunk_z[idx])
				oidx = int(self.entities.seed_obj_idx[idx])
				state_code = 2 if (f & CFG.FLAG_DEAD) != 0 else 1
				hp_json = json.dumps([float(x) for x in self.entities.limb_hp[idx]])
				world_upserts.append((
					cx,
					cz,
					oidx,
					state_code,
					int(self.entities.archetype_id[idx]),
					float(self.entities.pos[idx, 0]),
					float(self.entities.pos[idx, 1]),
					float(self.entities.pos[idx, 2]),
					hp_json
				))
				cleared_indices.append(idx)

		if not player_upserts and not world_upserts:
			return 0

		try:
			async with self.pool.acquire() as conn:
				if player_upserts:
					await conn.executemany(
						"""
						INSERT INTO game2_players
						(user_id, entity_uuid, archetype_id, faction_id, pos_x, pos_y, pos_z, yaw, flags, limb_hp, limb_flags, inventory, updated_at)
						VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12::jsonb, NOW())
						ON CONFLICT (user_id) DO UPDATE SET
							archetype_id = EXCLUDED.archetype_id,
							faction_id = EXCLUDED.faction_id,
							pos_x = EXCLUDED.pos_x,
							pos_y = EXCLUDED.pos_y,
							pos_z = EXCLUDED.pos_z,
							yaw = EXCLUDED.yaw,
							flags = EXCLUDED.flags,
							limb_hp = EXCLUDED.limb_hp,
							limb_flags = EXCLUDED.limb_flags,
							inventory = EXCLUDED.inventory,
							updated_at = NOW()
						""",
						player_upserts
					)
				if world_upserts:
					await conn.executemany(
						"""
						INSERT INTO game2_world_deltas
						(chunk_x, chunk_z, obj_idx, state_code, archetype_id, pos_x, pos_y, pos_z, limb_hp, updated_at)
						VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW())
						ON CONFLICT (chunk_x, chunk_z, obj_idx) DO UPDATE SET
							state_code = EXCLUDED.state_code,
							limb_hp = EXCLUDED.limb_hp,
							updated_at = NOW()
						""",
						world_upserts
					)

			for idx in cleared_indices:
				self.entities.flags[idx] = int(self.entities.flags[idx]) & ~CFG.FLAG_DIRTY_DB
			return len(cleared_indices)
		except Exception as exc:
			logger.error("Delta flush failed: %s", exc)
			return 0