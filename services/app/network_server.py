"""
network_server.py
Zero-JSON binary WebSocket protocol packer/unpacker (little-endian struct),
128m Area of Interest (AOI) spatial hash filtering, and per-client entity visibility tracking.
Must remain 100% symmetrical with static/js/app/networkClient.js.
"""

import math
import struct
from typing import Dict, List, Optional, Set, Tuple
from fastapi import WebSocket

from services.app import config_server as CFG
from services.app.entity_server import EntityStore

LE = chr(60)
HDR_STRUCT = struct.Struct(LE + "BI")
WELCOME_STRUCT = struct.Struct(LE + "BIIIddd")
PONG_STRUCT = struct.Struct(LE + "BId")
INPUT_BODY = struct.Struct(LE + "IfHbbff")
INTERACT_BODY = struct.Struct(LE + "BIiiH")
CONTAINER_BODY = struct.Struct(LE + "BIIB")

# SPAWN_REC_BASE = struct.Struct(LE + "IHHIdddffffI")
SPAWN_REC_BASE = struct.Struct(LE + "IHHIdddffffIfHff")


LIMB_REC_STRUCT = struct.Struct(LE + "ffBI")

class ClientSession:
	"""Tracks a connected player's WebSocket, controlled entity handle, and AOI known entities."""

	def __init__(self, user_id: str, websocket: WebSocket, entity_handle: int) -> None:
		self.user_id = user_id
		self.websocket = websocket
		self.entity_handle = entity_handle
		self.known_entities: Set[int] = set()
		self.known_chunks: Set[Tuple[int, int]] = set()
		self.last_ack_seq: int = 0
class NetworkServer:
	"""Manages binary WebSocket serialization and AOI spatial hash broadcasting."""

	def __init__(self, entities: EntityStore) -> None:
		self.entities = entities
		self.sessions: Dict[str, ClientSession] = {}
		self.aoi_buckets: Dict[Tuple[int, int], List[int]] = {}

	# def register_session(self, user_id: str, websocket: WebSocket, entity_handle: int) -> ClientSession:
	# 	session = ClientSession(user_id, websocket, entity_handle)
	# 	self.sessions[user_id] = session
	# 	print(f"[NET] Registered user={user_id} handle={entity_handle} total_sessions={len(self.sessions)}")
	# 	return session
	async def register_session_async(self, user_id: str, websocket: WebSocket, entity_handle: int) -> ClientSession:
		old = self.sessions.pop(user_id, None)
		if old is not None:
			try:
				await old.websocket.close(code=4009, reason="Logged in from another location")
			except Exception:
				pass
		session = ClientSession(user_id, websocket, entity_handle)
		self.sessions[user_id] = session
		print(f"[NET] Registered user={user_id} handle={entity_handle} total_sessions={len(self.sessions)}")
		return session


	def unregister_session(self, user_id: str) -> Optional[ClientSession]:
		return self.sessions.pop(user_id, None)

	def world_to_aoi_cell(self, wx: float, wz: float) -> Tuple[int, int]:
		return (
			int(math.floor(wx / float(CFG.AOI_CELL_SIZE))),
			int(math.floor(wz / float(CFG.AOI_CELL_SIZE))),
		)

	def rebuild_aoi_grid(self) -> None:
		"""Rebuilds spatial hash buckets for all active world-space entities."""
		self.aoi_buckets.clear()
		hwm = self.entities.high_water_mark
		flags_arr = self.entities.flags
		pos_arr = self.entities.pos
		parent_arr = self.entities.parent_container

		for idx in range(1, hwm):
			f = int(flags_arr[idx])
			if (f & CFG.FLAG_ACTIVE) == 0 or (f & CFG.FLAG_TRANSFORM) == 0:
				continue
			if int(parent_arr[idx]) != CFG.NULL_ENTITY:
				continue
			cell = self.world_to_aoi_cell(float(pos_arr[idx, 0]), float(pos_arr[idx, 2]))
			self.aoi_buckets.setdefault(cell, []).append(idx)


	def build_welcome_packet(self, world_tick: int, world_seed: int, handle: int) -> bytes:
		idx = self.entities.resolve_index(handle)
		x = float(self.entities.pos[idx, 0]) if idx != 0 else 0.0
		y = float(self.entities.pos[idx, 1]) if idx != 0 else 2.0
		z = float(self.entities.pos[idx, 2]) if idx != 0 else 0.0
		return WELCOME_STRUCT.pack(CFG.OP_S_WELCOME, world_tick, world_seed, handle, x, y, z)

	def build_pong_packet(self, world_tick: int, client_time_ms: float) -> bytes:
		return PONG_STRUCT.pack(CFG.OP_S_PONG, world_tick, client_time_ms)

	def _pack_full_entity_spawn(self, buf: bytearray, idx: int) -> None:
		handle = self.entities.make_handle(idx)
		aid = int(self.entities.archetype_id[idx])
		fac = int(self.entities.faction_id[idx])
		flags = int(self.entities.flags[idx])
		px, py, pz = float(self.entities.pos[idx, 0]), float(self.entities.pos[idx, 1]), float(self.entities.pos[idx, 2])
		qx, qy, qz, qw = (
			float(self.entities.rot[idx, 0]),
			float(self.entities.rot[idx, 1]),
			float(self.entities.rot[idx, 2]),
			float(self.entities.rot[idx, 3]),
		)
		parent = int(self.entities.parent_container[idx])
		age_val = float(self.entities.age[idx])
		seed_u16 = int(self.entities.seed_obj_idx[idx]) & 0xFFFF
		hx = float(self.entities.home_x[idx])
		hz = float(self.entities.home_z[idx])

		buf.extend(SPAWN_REC_BASE.pack(handle, aid, fac, flags, px, py, pz, qx, qy, qz, qw, parent, age_val, seed_u16, hx, hz))

		scount = int(self.entities.schema.socket_count[aid])
		buf.append(scount & 0xFF)
		for s in range(scount):
			buf.extend(LIMB_REC_STRUCT.pack(
				float(self.entities.limb_hp[idx, s]),
				float(self.entities.limb_max_hp[idx, s]),
				int(self.entities.limb_flags[idx, s]),
				int(self.entities.equipped_entity[idx, s])
			))


	def _pack_entity_delta(self, buf: bytearray, idx: int, mask: int) -> None:
		handle = self.entities.make_handle(idx)
		buf.extend(struct.pack(LE + "IH", handle, mask & 0xFFFF))

		if (mask & CFG.DELTA_POS) != 0:
			buf.extend(struct.pack(
				LE + "ddd",
				float(self.entities.pos[idx, 0]),
				float(self.entities.pos[idx, 1]),
				float(self.entities.pos[idx, 2]),
			))
		if (mask & CFG.DELTA_ROT) != 0:
			head_i8 = max(-127, min(127, int(round((float(self.entities.head_rel_yaw[idx]) / 2.4) * 127.0))))
			buf.extend(struct.pack(
				LE + "ffffb",
				float(self.entities.rot[idx, 0]),
				float(self.entities.rot[idx, 1]),
				float(self.entities.rot[idx, 2]),
				float(self.entities.rot[idx, 3]),
				head_i8,
			))

		if (mask & CFG.DELTA_VEL) != 0:
			buf.extend(struct.pack(
				LE + "fff",
				float(self.entities.vel[idx, 0]),
				float(self.entities.vel[idx, 1]),
				float(self.entities.vel[idx, 2]),
			))
		if (mask & CFG.DELTA_FLAGS) != 0:
			buf.extend(struct.pack(LE + "If", int(self.entities.flags[idx]), float(self.entities.age[idx])))

		if (mask & CFG.DELTA_LIMBS) != 0:
			aid = int(self.entities.archetype_id[idx])
			scount = int(self.entities.schema.socket_count[aid])
			buf.append(scount & 0xFF)
			for s in range(scount):
				buf.extend(struct.pack(
					LE + "fB",
					float(self.entities.limb_hp[idx, s]),
					int(self.entities.limb_flags[idx, s])
				))

		if (mask & CFG.DELTA_EQUIP) != 0:
			aid = int(self.entities.archetype_id[idx])
			scount = int(self.entities.schema.socket_count[aid])
			buf.append(scount & 0xFF)
			for s in range(scount):
				buf.extend(struct.pack(LE + "I", int(self.entities.equipped_entity[idx, s])))

		if (mask & CFG.DELTA_CONTAINER) != 0:
			buf.extend(struct.pack(
				LE + "IIH",
				int(self.entities.parent_container[idx]),
				int(self.entities.container_head[idx]),
				int(self.entities.container_count[idx])
			))


	def build_aoi_packets_for_session(self, session: ClientSession, world_tick: int) -> List[bytes]:
		"""
		Computes visible entities within AOI_RADIUS_CELLS around session's player,
		returning [spawn_pkt?, despawn_pkt?, delta_pkt?] binary frames.
		"""
		p_idx = self.entities.resolve_index(session.entity_handle)
		if p_idx == 0:
			return []

		px = float(self.entities.pos[p_idx, 0])
		pz = float(self.entities.pos[p_idx, 2])
		ccx, ccz = self.world_to_aoi_cell(px, pz)
		rad = CFG.AOI_RADIUS_CELLS

		visible_handles: Set[int] = set()
		visible_indices: List[int] = []

		for ox in range(-rad, rad + 1):
			for oz in range(-rad, rad + 1):
				bucket = self.aoi_buckets.get((ccx + ox, ccz + oz))
				if not bucket:
					continue
				for idx in bucket:
					h = self.entities.make_handle(idx)
					visible_handles.add(h)
					visible_indices.append(idx)

		extra_indices: List[int] = []
		for idx in visible_indices:
			h = self.entities.make_handle(idx)
			for item_h in self.entities.get_container_items(h):
				if item_h not in visible_handles:
					i_idx = self.entities.resolve_index(item_h)
					if i_idx != 0:
						visible_handles.add(item_h)
						extra_indices.append(i_idx)
			for s in range(CFG.MAX_LIMBS_PER_ARCHETYPE):
				eq_h = int(self.entities.equipped_entity[idx, s])
				if eq_h != CFG.NULL_ENTITY and eq_h not in visible_handles:
					e_idx = self.entities.resolve_index(eq_h)
					if e_idx != 0:
						visible_handles.add(eq_h)
						extra_indices.append(e_idx)

		visible_indices.extend(extra_indices)

		packets: List[bytes] = []

		# 1. Newly entered entities -> OP_S_ENTITY_SPAWN
		new_indices = [
			idx for idx in visible_indices
			if self.entities.make_handle(idx) not in session.known_entities
		]
		if new_indices:
			spawn_buf = bytearray(HDR_STRUCT.pack(CFG.OP_S_ENTITY_SPAWN, world_tick))
			spawn_buf.extend(struct.pack(LE + "H", len(new_indices)))
			for idx in new_indices:
				self._pack_full_entity_spawn(spawn_buf, idx)
				session.known_entities.add(self.entities.make_handle(idx))
			packets.append(bytes(spawn_buf))

		# 2. Exited or destroyed entities -> OP_S_ENTITY_DESPAWN
		exited = [h for h in session.known_entities if h not in visible_handles]
		if exited:
			despawn_buf = bytearray(HDR_STRUCT.pack(CFG.OP_S_ENTITY_DESPAWN, world_tick))
			despawn_buf.extend(struct.pack(LE + "H", len(exited)))
			for h in exited:
				despawn_buf.extend(struct.pack(LE + "I", h))
				session.known_entities.remove(h)
			packets.append(bytes(despawn_buf))

		# 3. Dirty known entities -> OP_S_SNAPSHOT_DELTA
		dirty_indices = [
			idx for idx in visible_indices
			if (int(self.entities.flags[idx]) & CFG.FLAG_DIRTY_NET) != 0
			and self.entities.make_handle(idx) in session.known_entities
		]
		if dirty_indices:
			delta_buf = bytearray(HDR_STRUCT.pack(CFG.OP_S_SNAPSHOT_DELTA, world_tick))
			delta_buf.extend(struct.pack(LE + "IH", session.last_ack_seq, len(dirty_indices)))
			for idx in dirty_indices:
				mask = int(self.entities.dirty_mask[idx]) or (CFG.DELTA_POS | CFG.DELTA_ROT)
				self._pack_entity_delta(delta_buf, idx, mask)
			packets.append(bytes(delta_buf))

		return packets

	def clear_network_dirty_flags(self) -> None:
		hwm = self.entities.high_water_mark
		for idx in range(1, hwm):
			if (int(self.entities.flags[idx]) & CFG.FLAG_DIRTY_NET) != 0:
				self.entities.flags[idx] = int(self.entities.flags[idx]) & ~CFG.FLAG_DIRTY_NET
				self.entities.dirty_mask[idx] = 0
















# import json
# import math
# from fastapi import WebSocket
# from services.app.ecs_registry_server import spawn_or_link_player, disconnect_player
# from services.app.world_server import get_terrain_height

# async def on_connect(registry: dict, websocket: WebSocket):
#     await websocket.accept()
#     eid = spawn_or_link_player(registry, websocket)
#     print(f"📡 Entity #{eid} connected")
#     await websocket.send_json({"type": "WELCOME", "id": eid, "seed": registry["seed"]})

# def on_disconnect(registry: dict, websocket: WebSocket):
#     eid = disconnect_player(registry, websocket)
#     if eid is not None:
#         print(f"💤 Entity #{eid} disconnected (persisting in world)")

# async def on_message(registry: dict, websocket: WebSocket, raw_text: str):
#     eid = registry["ws_to_id"].get(websocket)
#     if eid is None:
#         return
#     try:
#         packet = json.loads(raw_text)
#     except json.JSONDecodeError:
#         return

#     msg_type = packet.get("type")
#     if msg_type == "AUTH":
#         account_id = packet.get("userId")
#         if account_id:
#             disconnect_player(registry, websocket)
#             eid = spawn_or_link_player(registry, websocket, account_id)
#             await websocket.send_json({"type": "WELCOME", "id": eid, "seed": registry["seed"]})

#     elif msg_type == "INPUT" and eid in registry["inputs"]:
#         inp = registry["inputs"][eid]
#         inp["move_x"] = max(-1.0, min(1.0, float(packet.get("mx", 0.0))))
#         inp["move_z"] = max(-1.0, min(1.0, float(packet.get("mz", 0.0))))
#         inp["yaw"] = float(packet.get("yaw", inp["yaw"]))
#         inp["pitch"] = float(packet.get("pitch", 0.0))
#         inp["sprint"] = bool(packet.get("sprint", False))

#     elif msg_type == "INTERACT":
#         handle_interact(registry, eid, packet.get("mode", "tap"), packet.get("targetId"))

#     elif msg_type == "DROP":
#         handle_drop(registry, eid)

#     elif msg_type == "FIRE":
#         await handle_fire(registry, eid, packet.get("origin"), packet.get("dir"))

#     elif msg_type == "PING":
#         await websocket.send_json({"type": "PONG", "t": packet.get("t", 0)})

# def handle_interact(registry: dict, eid: int, mode: str, target_id):
#     tid = int(target_id) if target_id is not None else None

#     # 1. Interacting with a world item within 3.5m reach
#     if tid in registry["kind"] and registry["kind"][tid] == "item" and registry["item_state"][tid] == "world":
#         dist = math.hypot(registry["pos_x"][tid] - registry["pos_x"][eid], registry["pos_z"][tid] - registry["pos_z"][eid])
#         if dist <= 3.5 and registry["layer"][tid] == registry["layer"][eid]:
#             registry["owner_id"][tid] = eid
#             if mode == "hold":
#                 # Stow currently held item if any, then equip new item directly into hands
#                 prev = registry["held_item"][eid]
#                 if prev is not None:
#                     registry["item_state"][prev] = "inventory"
#                     registry["inventory"][eid].append(prev)
#                 registry["held_item"][eid] = tid
#                 registry["item_state"][tid] = "equipped"
#             else:
#                 # Tap: put straight into inventory
#                 registry["item_state"][tid] = "inventory"
#                 registry["inventory"][eid].append(tid)
#             return

#     # 2. Hold with no world target: toggle equip/holster first inventory item
#     if mode == "hold":
#         held = registry["held_item"][eid]
#         if held is not None:
#             registry["item_state"][held] = "inventory"
#             registry["inventory"][eid].append(held)
#             registry["held_item"][eid] = None
#         elif registry["inventory"][eid]:
#             nxt = registry["inventory"][eid].pop(0)
#             registry["held_item"][eid] = nxt
#             registry["item_state"][nxt] = "equipped"

# def handle_drop(registry: dict, eid: int):
#     held = registry["held_item"][eid]
#     if held is None:
#         return
#     yaw = registry["yaw"][eid]
#     dx = registry["pos_x"][eid] - math.sin(yaw) * 1.1
#     dz = registry["pos_z"][eid] - math.cos(yaw) * 1.1
#     layer = registry["layer"][eid]

#     registry["held_item"][eid] = None
#     registry["owner_id"][held] = None
#     registry["item_state"][held] = "world"
#     registry["pos_x"][held] = round(dx, 2)
#     registry["pos_z"][held] = round(dz, 2)
#     registry["pos_y"][held] = get_terrain_height(registry["seed"], dx, dz, layer)
#     registry["yaw"][held] = round(yaw, 2)
#     registry["layer"][held] = layer

# async def handle_fire(registry: dict, eid: int, origin: list | None, direction: list | None):
#     held = registry["held_item"][eid]
#     if held is None or registry["item_type"].get(held) != "crossbow":
#         return

#     yaw = registry["yaw"][eid]
#     ox, oy, oz = (origin if origin and len(origin) == 3 else [
#         registry["pos_x"][eid], registry["pos_y"][eid] + 1.45, registry["pos_z"][eid]
#     ])
#     dx, dy, dz = (direction if direction and len(direction) == 3 else [-math.sin(yaw), 0.0, -math.cos(yaw)])
#     dlen = math.hypot(dx, dy, dz) or 1.0
#     dx, dy, dz = dx / dlen, dy / dlen, dz / dlen

#     max_range = 60.0
#     best_t = max_range
#     hit_id = None

#     # Authoritative 3D Ray-vs-Sphere/Cylinder check against all other entities
#     for tid, kind in registry["kind"].items():
#         if tid == eid or registry["layer"][tid] != registry["layer"][eid]:
#             continue
#         if kind == "item" and registry["item_state"][tid] != "world":
#             continue

#         cx = registry["pos_x"][tid]
#         cy = registry["pos_y"][tid] + (0.9 if kind == "character" else 0.2)
#         cz = registry["pos_z"][tid]
#         radius = 0.55 if kind == "character" else 0.4

#         vx, vy, vz = cx - ox, cy - oy, cz - oz
#         proj = vx * dx + vy * dy + vz * dz
#         if proj < 0 or proj > best_t:
#             continue
#         dist_sq = (vx * vx + vy * vy + vz * vz) - proj * proj
#         if dist_sq <= radius * radius:
#             best_t = proj
#             hit_id = tid

#     end_pt = [round(ox + dx * best_t, 2), round(oy + dy * best_t, 2), round(oz + dz * best_t, 2)]
#     shot_msg = json.dumps({
#         "type": "SHOT",
#         "shooterId": eid,
#         "hitId": hit_id,
#         "dist": round(best_t, 1),
#         "start": [round(ox, 2), round(oy, 2), round(oz, 2)],
#         "end": end_pt
#     })
#     for ws in list(registry["ws_to_id"].keys()):
#         try:
#             await ws.send_text(shot_msg)
#         except Exception:
#             pass

# async def broadcast_state(registry: dict):
#     if not registry["id_to_ws"]:
#         return

#     entities = {}
#     for eid, kind in registry["kind"].items():
#         ent = {
#             "k": kind,
#             "x": round(registry["pos_x"][eid], 2),
#             "y": round(registry["pos_y"][eid], 2),
#             "z": round(registry["pos_z"][eid], 2),
#             "vx": round(registry["vel_x"][eid], 2),
#             "vz": round(registry["vel_z"][eid], 2),
#             "yaw": round(registry["yaw"][eid], 3),
#             "l": registry["layer"][eid],
#             "on": registry["connected"][eid],
#         }
#         if kind == "character":
#             ent["race"] = registry["race"][eid]
#             ent["body"] = registry["body_type"][eid]
#             ent["skin"] = registry["skin_tone"][eid]
#             ent["held"] = registry["held_item"][eid]
#             ent["inv"] = registry["inventory"][eid]
#         elif kind == "item":
#             ent["itype"] = registry["item_type"][eid]
#             ent["istate"] = registry["item_state"][eid]
#             ent["owner"] = registry["owner_id"][eid]
#         entities[str(eid)] = ent

#     payload = json.dumps({"type": "STATE", "entities": entities})
#     for ws in list(registry["ws_to_id"].keys()):
#         try:
#             await ws.send_text(payload)
#         except Exception:
#             pass
