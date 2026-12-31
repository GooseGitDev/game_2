"""
game_server.py
Central backend hub & fixed-timestep (20Hz) authoritative simulation loop.
Coordinates DOD entities, worker-pool chunk generation, headless physics,
systemic AI/combat, binary AOI netcode, and periodic delta-only DB flushes.
"""

import asyncio
# from concurrent.futures import ProcessPoolExecutor
from concurrent.futures import ThreadPoolExecutor
import logging
import math
import struct
import time
from typing import Dict, Optional, Set, Tuple
from fastapi import WebSocket

from services.app import config_server as CFG
from services.app.schema_server import SchemaRegistry
from services.app.entity_server import EntityStore
from services.app.world_server import WorldManager, build_chunk_payload, compute_age_morph

from services.app.physics_server import PhysicsServer
from services.app.system_server import SystemServer
from services.app.persistence_server import PersistenceServer
from services.app.network_server import NetworkServer

logger = logging.getLogger("game_2.server")

# Client -> Server binary unpackers (Little-Endian)
# INPUT_STRUCT = struct.Struct("<BIIfHbbff")       # Op, Tick, Seq, Dt, Buttons, MoveX, MoveY, Yaw, Pitch (25 bytes)
LE = chr(60)
INPUT_STRUCT = struct.Struct(LE + "BIIfHbbffBb")    # struct.Struct(LE + "BIIfHbbffB")
INTERACT_STRUCT = struct.Struct("<BIBIiiH")      # Op, Tick, ActionType, TargetHandle, ChunkX, ChunkZ, SeedObjIdx (20 bytes)
CONTAINER_STRUCT = struct.Struct("<BIBIIB")      # Op, Tick, SubOp, ItemHandle, TargetContainer, TargetSocket (15 bytes)
INV_ACTION_STRUCT = struct.Struct(LE + "BIBIBH")
PING_STRUCT = struct.Struct("<BId")              # Op, Tick, ClientTimeMs (13 bytes)


class GameServer:
	"""Top-level authoritative simulation orchestrator."""

	def __init__(self, world_seed: int = CFG.DEFAULT_WORLD_SEED) -> None:
		self.world_seed = world_seed
		self.schema = SchemaRegistry(data_dir="data")
		self.entities = EntityStore(self.schema)
		self.world = WorldManager(self.schema, self.entities, world_seed=world_seed)
		self.physics = PhysicsServer(self.schema, self.entities, self.world)
		self.systems = SystemServer(self.schema, self.entities, self.world, self.physics)
		self.persistence = PersistenceServer(self.entities, self.world)
		self.network = NetworkServer(self.entities)

		self.active_interiors: Dict[int, dict] = {}
		self.physics.active_interiors = self.active_interiors

		self._running: bool = False
		self._loop_task: Optional[asyncio.Task] = None
		self._worker_pool: Optional[ProcessPoolExecutor] = None
		self._pending_chunks: Set[Tuple[int, int]] = set()
		self._last_db_flush_tick: int = 0
		self._last_schema_check_tick: int = 0

	async def start(self) -> None:
		if self._running:
			return
		self._running = True
		# self._worker_pool = ProcessPoolExecutor(max_workers=2)
		self._worker_pool = ThreadPoolExecutor(max_workers=2)

		await self.persistence.start()

		# Pre-warm origin chunks & seed initial ambient wildlife/patrols if world is fresh
		for cx in range(-2, 3):
			for cz in range(-2, 3):
				self.world.get_or_generate_chunk(cx, cz)

		if self.entities.active_count == 0:
			self._seed_initial_ecosystem()

		self._loop_task = asyncio.create_task(self._simulation_loop())
		logger.info("GameServer started (seed=%d, tick_rate=%dHz).", self.world_seed, CFG.SERVER_TICK_RATE)

	async def stop(self) -> None:
		self._running = False
		if self._loop_task is not None:
			self._loop_task.cancel()
			try:
				await self._loop_task
			except asyncio.CancelledError:
				pass
			self._loop_task = None

		for session in list(self.network.sessions.values()):
			try:
				await session.websocket.close()
			except Exception:
				pass
		self.network.sessions.clear()

		await self.persistence.stop()
		if self._worker_pool is not None:
			procs = getattr(self._worker_pool, "_processes", None)
			if procs:
				for p in list(procs.values()):
					try:
						p.terminate()
					except Exception:
						pass
			self._worker_pool.shutdown(wait=False, cancel_futures=True)
			self._worker_pool = None

		logger.info("GameServer stopped cleanly.")


	def _seed_initial_ecosystem(self) -> None:
		"""Populates initial systemic wildlife, xeno patrols, and lootable world containers."""
		hound_aid = self.schema.key_to_id.get("fauna_ash_hound", 3)
		xeno_aid = self.schema.key_to_id.get("xeno_tristalker_quadarm", 2)
		chest_aid = self.schema.key_to_id.get("container_wooden_chest", 9)
		sword_aid = self.schema.key_to_id.get("item_iron_broadsword", 6)

		# Spawn a few wild Ash Hounds nearby
		for i in range(4):
			sx, sy, sz = self.world.find_safe_spawn_point(28.0 + i * 14.0, -24.0 + i * 10.0)
			self.entities.spawn(hound_aid, sx, sy, sz, yaw=float(i), faction_id=3)

		# Spawn a Xeno Tristalker further out
		xx, xy, xz = self.world.find_safe_spawn_point(-65.0, 55.0)
		self.entities.spawn(xeno_aid, xx, xy, xz, yaw=0.5, faction_id=4)

		# Spawn a reinforced chest near origin containing a spare sword
		cx, cy, cz = self.world.find_safe_spawn_point(8.0, 6.0)
		chest_h = self.entities.spawn(chest_aid, cx, cy, cz, yaw=0.0, faction_id=0)
		if chest_h != CFG.NULL_ENTITY:
			spare_sword = self.entities.spawn(sword_aid)
			if spare_sword != CFG.NULL_ENTITY:
				self.entities.insert_into_container(chest_h, spare_sword)

	async def on_client_authenticated(self, user_id: str, websocket: WebSocket) -> int:
		"""Wakes or spawns player entity, registers session, and sends OP_S_WELCOME."""
		handle, _ = self.persistence.get_or_spawn_player(user_id)
		await self.network.register_session_async(user_id, websocket, handle)

		idx = self.entities.resolve_index(handle)
		if idx != 0:
			px = float(self.entities.pos[idx, 0])
			pz = float(self.entities.pos[idx, 2])
			pyaw = float(self.entities.yaw_pitch[idx, 0])
			cx, cz = self.world.world_to_chunk(px, pz)
			self._ensure_chunks_around(cx, cz)
			self.world.ensure_settlement_citizens_spawned(px, pz, pyaw)

		welcome_bytes = self.network.build_welcome_packet(self.systems.world_tick, self.world_seed, handle)
		await websocket.send_bytes(welcome_bytes)
		return handle


	def on_client_disconnected(self, user_id: str) -> None:
		"""Converts disconnected player into persistent world sleeper."""
		self.network.unregister_session(user_id)
		self.persistence.set_player_sleeper(user_id)

	def _ensure_chunks_around(self, center_cx: int, center_cz: int) -> None:
		"""Schedules missing chunks around active players onto the worker pool with backpressure."""
		if self._worker_pool is None or len(self._pending_chunks) >= 4:
			return
		loop = asyncio.get_running_loop()
		for ox in range(-1, 2):
			for oz in range(-1, 2):
				if len(self._pending_chunks) >= 4:
					return
				key = (center_cx + ox, center_cz + oz)
				if key in self.world.chunks or key in self._pending_chunks:
					continue
				self._pending_chunks.add(key)
				fut = loop.run_in_executor(
					self._worker_pool,
					build_chunk_payload,
					key[0],
					key[1],
					self.world_seed,
					self.world.flora_aid,
					self.world.mineral_aid,
				)
				fut.add_done_callback(lambda f, k=key: self._on_worker_chunk_ready(k, f))


	def _on_worker_chunk_ready(self, key: Tuple[int, int], fut: asyncio.Future) -> None:
		self._pending_chunks.discard(key)
		try:
			payload = fut.result()
			self.world.install_worker_chunk(payload)
			if 120 > self.entities.active_count:
				cx, cz = key
				if ((cx * 73856093) ^ (cz * 19349663)) % 3 == 0:
					wx = float(cx * CFG.CHUNK_SIZE) + 32.0
					wz = float(cz * CFG.CHUNK_SIZE) + 32.0
					if self.world.is_inside_settlement(wx, wz):
						return
					wy = self.world.sample_height_exact(wx, wz)
					if wy >= 1.5 and 48.0 >= wy:
						is_xeno = ((cx + cz) & 3) == 0
						aid = self.schema.key_to_id.get("xeno_tristalker_quadarm" if is_xeno else "fauna_ash_hound", 3)
						fac = 4 if is_xeno else 3
						self.entities.spawn(aid, wx, wy + 0.05, wz, yaw=0.0, faction_id=fac)
		except Exception as exc:
			logger.error("Chunk worker failed for %s: %s", key, exc)


	async def handle_client_packet(self, user_id: str, data: bytes) -> None:
		"""Routes inbound binary opcodes from an authenticated WebSocket client."""
		if 5 > len(data):
			return
		session = self.network.sessions.get(user_id)
		if session is None:
			return

		opcode = data[0]
		p_idx = self.entities.resolve_index(session.entity_handle)

		if opcode == CFG.OP_C_INPUT and len(data) >= INPUT_STRUCT.size:
			_, _, seq, _, buttons, move_x_i8, move_y_i8, yaw, pitch, speed_deci, head_i8 = INPUT_STRUCT.unpack_from(data, 0)
			if session.last_ack_seq != 0 and session.last_ack_seq >= seq:
				return
			session.last_ack_seq = seq
			if p_idx != 0:
				mx = max(-1.0, min(1.0, float(move_x_i8) / 127.0))
				my = max(-1.0, min(1.0, float(move_y_i8) / 127.0))
				speed_mult = max(0.5, min(50.0, float(speed_deci) / 10.0))
				head_rel = (float(head_i8) / 127.0) * 2.4
				self.physics.apply_actor_input(p_idx, mx, my, yaw, pitch, buttons, seq, speed_mult, head_rel)
				is_primary = (buttons & CFG.BTN_PRIMARY) != 0
				if not self.systems.update_bow_action(p_idx, is_primary):
					if is_primary:
						self.systems.perform_primary_attack(p_idx)

		elif opcode == CFG.OP_C_INTERACT and len(data) >= INTERACT_STRUCT.size:
			_, _, mode, target_handle, cx, cz, obj_idx = INTERACT_STRUCT.unpack_from(data, 0)
			if p_idx != 0:
				p_handle = self.entities.make_handle(p_idx)
				self._handle_interact(p_idx, p_handle, mode, target_handle, cx, cz, obj_idx)

		elif opcode == CFG.OP_C_INVENTORY_ACTION and len(data) >= INV_ACTION_STRUCT.size:
			_, _, act_type, item_h, sock_idx, _ = INV_ACTION_STRUCT.unpack_from(data, 0)
			if p_idx != 0:
				p_handle = self.entities.make_handle(p_idx)
				if act_type == 1:
					self.entities.equip_item(p_handle, item_h)
				elif act_type == 2:
					self.entities.unequip_socket(p_handle, sock_idx, drop_to_world=False)
				elif act_type == 3:
					yaw = float(self.entities.yaw_pitch[p_idx, 0])
					dx = float(self.entities.pos[p_idx, 0]) - math.sin(yaw) * 0.85
					dz = float(self.entities.pos[p_idx, 2]) - math.cos(yaw) * 0.85
					dy = self.world.sample_height_exact(dx, dz) + 0.08
					self.entities.drop_item(p_handle, item_h, dx, dy, dz)

		elif opcode == CFG.OP_C_DEBUG_SPAWN and len(data) >= 7:
			_, _, spawn_aid = struct.unpack_from(LE + "BIH", data, 0)
			if spawn_aid == 0xFFFF:
				self.systems.ai_paused = not self.systems.ai_paused
				if self.systems.ai_paused:
					for idx in range(1, self.entities.high_water_mark):
						if (int(self.entities.flags[idx]) & CFG.FLAG_AI_AGENT) != 0:
							self.entities.vel[idx, 0] = 0.0
							self.entities.vel[idx, 2] = 0.0
							self.entities.mark_dirty(idx, CFG.DELTA_VEL, persist=False)
			elif spawn_aid == 0xFFFE and len(data) >= 15:
				target_h, new_age = struct.unpack_from(LE + "If", data, 7)
				t_idx = self.entities.resolve_index(target_h)
				if t_idx != 0:
					clamped_age = max(0.5, min(100.0, float(new_age)))
					self.entities.age[t_idx] = clamped_age
					aid = int(self.entities.archetype_id[t_idx])
					hs, ws = compute_age_morph(clamped_age)
					self.entities.bounds[t_idx, 0] = float(self.schema.radius[aid]) * ws
					self.entities.bounds[t_idx, 1] = float(self.schema.half_height[aid]) * hs
					self.entities.mark_dirty(t_idx, CFG.DELTA_FLAGS | CFG.DELTA_POS, persist=True)

			elif spawn_aid == 0xFFFD and len(data) >= 11:
				_, _, _, offset_ticks = struct.unpack_from(LE + "BIHi", data, 0)
				self.systems.time_offset_ticks = int(offset_ticks)

			elif spawn_aid == 0xFFFC and len(data) >= 11 and p_idx != 0:
				_, _, _, j_mult = struct.unpack_from(LE + "BIHf", data, 0)
				self.physics.player_jump_mult[p_idx] = max(0.2, min(15.0, float(j_mult)))


			elif p_idx != 0 and 0 < spawn_aid < self.schema.archetype_count:
				yaw = float(self.entities.yaw_pitch[p_idx, 0])
				sx = float(self.entities.pos[p_idx, 0]) - math.sin(yaw) * 2.2
				sz = float(self.entities.pos[p_idx, 2]) - math.cos(yaw) * 2.2
				sy = self.world.sample_height_exact(sx, sz) + 0.05
				self.entities.spawn(
					archetype_id=spawn_aid,
					x=sx,
					y=sy,
					z=sz,
					yaw=yaw + math.pi,
					faction_id=2 if spawn_aid in (2, 3) else 1,
					extra_flags=CFG.FLAG_DIRTY_NET
				)

		elif opcode == CFG.OP_C_PING and len(data) >= PING_STRUCT.size:
			_, _, client_ms = PING_STRUCT.unpack_from(data, 0)
			pong = self.network.build_pong_packet(self.systems.world_tick, client_ms)
			asyncio.create_task(self._safe_send(session.websocket, pong))


	def _handle_interact(
		self,
		actor_idx: int,
		actor_handle: int,
		action_type: int,
		target_handle: int,
		cx: int,
		cz: int,
		seed_obj_idx: int
	) -> None:
		ax = float(self.entities.pos[actor_idx, 0])
		ay = float(self.entities.pos[actor_idx, 1])
		az = float(self.entities.pos[actor_idx, 2])

		if action_type == 4:
			use_offset = (seed_obj_idx & 0x8000) != 0
			b_idx = seed_obj_idx & 0x7FFF

			# If player is already inside an interior, check exit door or mode switch
			cur_int = self.active_interiors.get(actor_handle)
			if cur_int is not None and b_idx == 0x7FFF:
				# Exit back to exterior doorstep
				ext_x = cur_int["door_out_x"]
				ext_y = cur_int["door_out_y"]
				ext_z = cur_int["door_out_z"]
				self.entities.pos[actor_idx, 0] = ext_x
				self.entities.pos[actor_idx, 1] = ext_y
				self.entities.pos[actor_idx, 2] = ext_z
				self.entities.vel[actor_idx, :] = 0.0
				self.entities.yaw_pitch[actor_idx, 0] = cur_int["ext_yaw"]
				self.entities.set_yaw_quaternion(actor_idx, cur_int["ext_yaw"])
				self.entities.mark_dirty(actor_idx, CFG.DELTA_POS | CFG.DELTA_ROT | CFG.DELTA_VEL, persist=True)
				del self.active_interiors[actor_handle]
				return

			s = self.world.get_settlement_at_region(cx, cz)
			if s is None:
				return
			layout = self.world.get_settlement_layout(s)
			buildings = layout.get("buildings", [])
			if b_idx >= len(buildings):
				return
			b = buildings[b_idx]
			byaw = float(b["yaw"])
			sin_b = math.sin(byaw)
			cos_b = math.cos(byaw)
			hw = float(b["half_w"])
			hd = float(b["half_d"])
			bh = float(b.get("height", 3.2))
			by_base = float(b.get("y", s["base_y"]))

			door_x = float(b["x"]) - sin_b * hd
			door_z = float(b["z"]) - cos_b * hd
			if cur_int is None and math.hypot(ax - door_x, az - door_z) > 5.8:
				return


			if use_offset:
				anchor_x = float((cx * 64 + b_idx) * 256)
				anchor_y = 2000.0
				anchor_z = float((cz * 64) * 256)
				room_yaw = 0.0
			else:
				anchor_x = float(b["x"])
				anchor_y = by_base + 0.14
				anchor_z = float(b["z"])
				room_yaw = byaw

			r_sin = math.sin(room_yaw)
			r_cos = math.cos(room_yaw)
			iw = max(1.4, hw - 0.16)
			id_half = max(1.4, hd - 0.16)
			spawn_in_x = anchor_x - r_sin * (id_half - 0.85)
			spawn_in_z = anchor_z - r_cos * (id_half - 0.85)
			in_yaw = room_yaw

			self.entities.pos[actor_idx, 0] = spawn_in_x
			self.entities.pos[actor_idx, 1] = anchor_y + 0.02
			self.entities.pos[actor_idx, 2] = spawn_in_z
			self.entities.vel[actor_idx, :] = 0.0
			self.entities.yaw_pitch[actor_idx, 0] = in_yaw
			self.entities.set_yaw_quaternion(actor_idx, in_yaw)
			self.entities.flags[actor_idx] |= CFG.FLAG_GROUNDED
			self.entities.mark_dirty(actor_idx, CFG.DELTA_POS | CFG.DELTA_ROT | CFG.DELTA_VEL | CFG.DELTA_FLAGS, persist=True)

			self.active_interiors[actor_handle] = {
				"rx": cx,
				"rz": cz,
				"b_idx": b_idx,
				"shape": b["archetype_key"].replace("struct_", ""),
				"wing": b.get("wing"),
				"bh": int(b.get("bh", 0)),
				"use_offset": use_offset,
				"anchor_x": anchor_x,
				"anchor_y": anchor_y,
				"anchor_z": anchor_z,
				"room_yaw": room_yaw,
				"iw": iw,
				"id": id_half,
				"ih": max(2.2, bh - 0.12),
				"door_out_x": float(b["x"]) - sin_b * (hd + 1.15),
				"door_out_y": by_base + 0.05,
				"door_out_z": float(b["z"]) - cos_b * (hd + 1.15),
				"ext_yaw": byaw,
			}


			return

		if target_handle == CFG.NULL_ENTITY and seed_obj_idx != 0xFFFF:
			target_handle = self.world.promote_seed_object(cx, cz, seed_obj_idx)

		t_idx = self.entities.resolve_index(target_handle)
		if t_idx == 0:
			return

		dist = math.hypot(float(self.entities.pos[t_idx, 0]) - ax, float(self.entities.pos[t_idx, 2]) - az)
		if dist > 4.5:
			return

		t_flags = int(self.entities.flags[t_idx])
		# Pick up loose world item (including arrows stuck in terrain)
		if (t_flags & CFG.FLAG_ITEM) != 0 and int(self.entities.parent_container[t_idx]) == CFG.NULL_ENTITY:
			if (t_flags & CFG.FLAG_PROJECTILE) == 0 and int(self.entities.stuck_target_handle[t_idx]) == CFG.NULL_ENTITY:
				self.entities.insert_into_container(actor_handle, target_handle)
		elif (t_flags & CFG.FLAG_DEAD) != 0:
			# Recover all arrows stuck inside this dead body
			for a_idx in range(1, self.entities.high_water_mark):
				if (int(self.entities.flags[a_idx]) & CFG.FLAG_ACTIVE) == 0:
					continue
				if int(self.entities.stuck_target_handle[a_idx]) == target_handle:
					self.entities.stuck_target_handle[a_idx] = CFG.NULL_ENTITY
					self.entities.stuck_socket_idx[a_idx] = -1
					ah = self.entities.make_handle(a_idx)
					self.entities.insert_into_container(actor_handle, ah)
		elif action_type == 1:
			self.systems.perform_primary_attack(actor_idx)



	def _handle_container_op(
		self,
		actor_idx: int,
		actor_handle: int,
		sub_op: int,
		item_handle: int,
		target_container_handle: int,
		target_socket: int
	) -> None:
		i_idx = self.entities.resolve_index(item_handle)
		if i_idx == 0:
			return

		if sub_op == CFG.CONTAINER_OP_TRANSFER:
			self.entities.insert_into_container(target_container_handle, item_handle)
		elif sub_op == CFG.CONTAINER_OP_EQUIP:
			self.entities.equip_item(actor_handle, item_handle, target_socket)
		elif sub_op == CFG.CONTAINER_OP_UNEQUIP:
			self.entities.unequip_socket(actor_handle, target_socket, drop_to_world=False)
		elif sub_op == CFG.CONTAINER_OP_DROP:
			if int(self.entities.parent_container[i_idx]) == actor_handle:
				self.entities.remove_from_container(item_handle)
				self.entities.pos[i_idx, 0] = self.entities.pos[actor_idx, 0]
				self.entities.pos[i_idx, 1] = self.entities.pos[actor_idx, 1] + 0.35
				self.entities.pos[i_idx, 2] = self.entities.pos[actor_idx, 2]
				self.entities.flags[i_idx] = int(self.entities.flags[i_idx]) | CFG.FLAG_RENDERABLE | CFG.FLAG_PHYSICS
				self.entities.mark_dirty(i_idx, CFG.DELTA_POS | CFG.DELTA_FLAGS | CFG.DELTA_CONTAINER, persist=True)

	# async def _simulation_loop(self) -> None:
	# 	dt = CFG.SERVER_FIXED_DT
	# 	next_tick_time = time.perf_counter()

	# 	while self._running:
	# 		now = time.perf_counter()
	# 		sleep_for = next_tick_time - now
	# 		if sleep_for > 0.0:
	# 			await asyncio.sleep(sleep_for)
	# 		next_tick_time += dt
	# 		if time.perf_counter() - next_tick_time > 0.25:
	# 			next_tick_time = time.perf_counter() + dt

	# 		# 1. Step Systemic Simulation & Physics
	# 		self.systems.step(dt)
	# 		self.physics.step(dt)

	# 		# 2. Rebuild AOI Spatial Hash & Ensure Chunks / Citizens Around Active Players
	# 		self.network.rebuild_aoi_grid()
	# 		player_states: List[Tuple[float, float, float]] = []
	# 		for session in list(self.network.sessions.values()):
	# 			p_idx = self.entities.resolve_index(session.entity_handle)
	# 			if p_idx != 0:
	# 				px = float(self.entities.pos[p_idx, 0])
	# 				pz = float(self.entities.pos[p_idx, 2])
	# 				pyaw = float(self.entities.yaw_pitch[p_idx, 0])
	# 				player_states.append((px, pz, pyaw))
	# 				cx, cz = self.world.world_to_chunk(px, pz)
	# 				self._ensure_chunks_around(cx, cz)

	# 		if player_states and (self.systems.world_tick % 10) == 0:
	# 			self.world.sync_citizens_around_players(player_states)



	# 		# 3. Broadcast AOI Binary Snapshots to Connected Clients
	# 		wtick = self.systems.world_tick
	# 		for uid, session in list(self.network.sessions.items()):
	# 			packets = self.network.build_aoi_packets_for_session(session, wtick)
	# 			if packets:
	# 				try:
	# 					for pkt in packets:
	# 						await session.websocket.send_bytes(pkt)
	# 				except Exception:
	# 					self.on_client_disconnected(uid)

	# 		self.network.clear_network_dirty_flags()


	# 		# 4. Hot-reload data schemas every 5 seconds (100 ticks)
	# 		if wtick - self._last_schema_check_tick >= 100:
	# 			self._last_schema_check_tick = wtick
	# 			self.schema.reload(force=False)

	# 		# 5. Periodic Delta-Only PostgreSQL Flush every 15 seconds (300 ticks)
	# 		if wtick - self._last_db_flush_tick >= 300:
	# 			self._last_db_flush_tick = wtick
	# 			asyncio.create_task(self.persistence.flush_dirty_deltas(force_all=False))


	async def _simulation_loop(self) -> None:
		dt = CFG.SERVER_FIXED_DT
		next_tick_time = time.perf_counter()

		while self._running:
			now = time.perf_counter()
			sleep_for = next_tick_time - now
			if sleep_for > 0.0:
				await asyncio.sleep(sleep_for)
			next_tick_time += dt
			if time.perf_counter() - next_tick_time > 0.25:
				next_tick_time = time.perf_counter() + dt

			try:
				# 1. Step Systemic Simulation & Physics
				self.systems.step(dt)
				self.physics.step(dt)

				# 2. Rebuild AOI Spatial Hash & Ensure Chunks / Citizens Around Active Players
				self.network.rebuild_aoi_grid()
				player_states: List[Tuple[float, float, float]] = []
				for session in list(self.network.sessions.values()):
					p_idx = self.entities.resolve_index(session.entity_handle)
					if p_idx != 0:
						px = float(self.entities.pos[p_idx, 0])
						pz = float(self.entities.pos[p_idx, 2])
						pyaw = float(self.entities.yaw_pitch[p_idx, 0])
						player_states.append((px, pz, pyaw))
						cx, cz = self.world.world_to_chunk(px, pz)
						self._ensure_chunks_around(cx, cz)

				if player_states and (self.systems.world_tick % 10) == 0:
					self.world.sync_citizens_around_players(player_states)

				# 3. Broadcast AOI Binary Snapshots to Connected Clients
				wtick = self.systems.world_tick
				for uid, session in list(self.network.sessions.items()):
					packets = self.network.build_aoi_packets_for_session(session, wtick)
					if packets:
						try:
							for pkt in packets:
								await session.websocket.send_bytes(pkt)
						except Exception:
							self.on_client_disconnected(uid)

				self.network.clear_network_dirty_flags()

				# 4. Hot-reload data schemas every 5 seconds (100 ticks)
				if wtick - self._last_schema_check_tick >= 100:
					self._last_schema_check_tick = wtick
					self.schema.reload(force=False)

				# 5. Periodic Delta-Only PostgreSQL Flush every 15 seconds (300 ticks)
				if wtick - self._last_db_flush_tick >= 300:
					self._last_db_flush_tick = wtick
					asyncio.create_task(self.persistence.flush_dirty_deltas(force_all=False))
			except Exception:
				logger.exception("Simulation loop tick exception:")







