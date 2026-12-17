"""
schema_server.py
Loads and hot-reloads data/archetypes.json and data/factions.json,
compiling hierarchical taxonomic & socket definitions into flat DOD lookup arrays.
Must remain 100% symmetrical with static/js/app/schemaClient.js.
"""

import json
import os
from typing import Dict, List, Any
import numpy as np

from services.app import config_server as CFG

FLAG_NAME_MAP: Dict[str, int] = {
	"FLAG_ACTIVE": CFG.FLAG_ACTIVE,
	"FLAG_TRANSFORM": CFG.FLAG_TRANSFORM,
	"FLAG_PHYSICS": CFG.FLAG_PHYSICS,
	"FLAG_RENDERABLE": CFG.FLAG_RENDERABLE,
	"FLAG_ANATOMY": CFG.FLAG_ANATOMY,
	"FLAG_CONTAINER": CFG.FLAG_CONTAINER,
	"FLAG_ITEM": CFG.FLAG_ITEM,
	"FLAG_PLAYER_OWNED": CFG.FLAG_PLAYER_OWNED,
	"FLAG_SLEEPER": CFG.FLAG_SLEEPER,
	"FLAG_AI_AGENT": CFG.FLAG_AI_AGENT,
	"FLAG_PROMOTED": CFG.FLAG_PROMOTED,
}

LIMB_FLAG_NAME_MAP: Dict[str, int] = {
	"LIMB_FLAG_BLEEDING": CFG.LIMB_FLAG_BLEEDING,
	"LIMB_FLAG_FRACTURED": CFG.LIMB_FLAG_FRACTURED,
	"LIMB_FLAG_SEVERED": CFG.LIMB_FLAG_SEVERED,
	"LIMB_FLAG_VITAL": CFG.LIMB_FLAG_VITAL,
	"LIMB_FLAG_LOCOMOTION": CFG.LIMB_FLAG_LOCOMOTION,
	"LIMB_FLAG_MANIPULATOR": CFG.LIMB_FLAG_MANIPULATOR,
}

EQUIP_SLOT_IDS: Dict[str, int] = {
	"none": 0,
	"helmet": 1,
	"cuirass": 2,
	"greaves": 3,
	"pauldron_l": 4,
	"pauldron_r": 5,
	"boots_l": 6,
	"boots_r": 7,
	"mainhand": 8,
	"offhand": 9,
	"backpack": 10,
}


class SchemaRegistry:
	"""Flat compiled lookup tables for archetypes, socket graphs, and faction relations."""

	def __init__(self, data_dir: str = "data") -> None:
		self.data_dir = data_dir
		self.archetype_count: int = 0
		self.key_to_id: Dict[str, int] = {}
		self.id_to_meta: List[Dict[str, Any]] = []

		# Flat DOD Archetype Tables (indexed by archetypeId)
		self.default_flags: np.ndarray = np.zeros(1, dtype=np.uint32)
		self.radius: np.ndarray = np.zeros(1, dtype=np.float32)
		self.half_height: np.ndarray = np.zeros(1, dtype=np.float32)
		self.move_speed: np.ndarray = np.zeros(1, dtype=np.float32)
		self.mass: np.ndarray = np.zeros(1, dtype=np.float32)
		self.container_slots: np.ndarray = np.zeros(1, dtype=np.uint16)
		self.equip_slot_id: np.ndarray = np.zeros(1, dtype=np.uint8)
		self.damage: np.ndarray = np.zeros(1, dtype=np.float32)
		self.armor: np.ndarray = np.zeros(1, dtype=np.float32)
		self.socket_count: np.ndarray = np.zeros(1, dtype=np.uint8)

		# Flat DOD Socket Tables (stride = MAX_LIMBS_PER_ARCHETYPE = 16)
		self.socket_parent: np.ndarray = np.full((1, CFG.MAX_LIMBS_PER_ARCHETYPE), -1, dtype=np.int8)
		self.socket_offset: np.ndarray = np.zeros((1, CFG.MAX_LIMBS_PER_ARCHETYPE, 3), dtype=np.float32)
		self.socket_size: np.ndarray = np.zeros((1, CFG.MAX_LIMBS_PER_ARCHETYPE, 3), dtype=np.float32)
		self.socket_max_hp: np.ndarray = np.full((1, CFG.MAX_LIMBS_PER_ARCHETYPE), -1.0, dtype=np.float32)
		self.socket_flags: np.ndarray = np.zeros((1, CFG.MAX_LIMBS_PER_ARCHETYPE), dtype=np.uint8)
		self.socket_equip_slot: np.ndarray = np.zeros((1, CFG.MAX_LIMBS_PER_ARCHETYPE), dtype=np.uint8)

		# 2D Faction Relationship Matrix (int8: -100 hostile to +100 allied)
		self.faction_count: int = 0
		self.faction_relations: np.ndarray = np.zeros((1, 1), dtype=np.int8)

		self._last_mtime: float = 0.0
		self.reload(force=True)

	def reload(self, force: bool = False) -> bool:
		arch_path = os.path.join(self.data_dir, "archetypes.json")
		fac_path = os.path.join(self.data_dir, "factions.json")

		mtime = max(os.path.getmtime(arch_path), os.path.getmtime(fac_path))
		if not force and mtime <= self._last_mtime:
			return False
		self._last_mtime = mtime

		with open(arch_path, "r", encoding="utf-8") as f:
			arch_data = json.load(f)

		archetypes = arch_data.get("archetypes", [])
		max_id = max((a["id"] for a in archetypes), default=0)
		count = max_id + 1
		self.archetype_count = count
		self.key_to_id.clear()
		self.id_to_meta = [{} for _ in range(count)]

		self.default_flags = np.zeros(count, dtype=np.uint32)
		self.radius = np.zeros(count, dtype=np.float32)
		self.half_height = np.zeros(count, dtype=np.float32)
		self.move_speed = np.zeros(count, dtype=np.float32)
		self.mass = np.ones(count, dtype=np.float32)
		self.container_slots = np.zeros(count, dtype=np.uint16)
		self.equip_slot_id = np.zeros(count, dtype=np.uint8)
		self.damage = np.zeros(count, dtype=np.float32)
		self.armor = np.zeros(count, dtype=np.float32)
		self.socket_count = np.zeros(count, dtype=np.uint8)

		self.socket_parent = np.full((count, CFG.MAX_LIMBS_PER_ARCHETYPE), -1, dtype=np.int8)
		self.socket_offset = np.zeros((count, CFG.MAX_LIMBS_PER_ARCHETYPE, 3), dtype=np.float32)
		self.socket_size = np.zeros((count, CFG.MAX_LIMBS_PER_ARCHETYPE, 3), dtype=np.float32)
		self.socket_max_hp = np.full((count, CFG.MAX_LIMBS_PER_ARCHETYPE), -1.0, dtype=np.float32)
		self.socket_flags = np.zeros((count, CFG.MAX_LIMBS_PER_ARCHETYPE), dtype=np.uint8)
		self.socket_equip_slot = np.zeros((count, CFG.MAX_LIMBS_PER_ARCHETYPE), dtype=np.uint8)

		for arch in archetypes:
			aid = int(arch["id"])
			self.key_to_id[arch["key"]] = aid
			self.id_to_meta[aid] = arch

			raw_flags = arch.get("flags", 0)
			if isinstance(raw_flags, list):
				bitmask = 0
				for fn in raw_flags:
					bitmask |= FLAG_NAME_MAP.get(fn, 0)
				self.default_flags[aid] = bitmask
			else:
				self.default_flags[aid] = int(raw_flags)

			self.radius[aid] = float(arch.get("radius", 0.25))
			self.half_height[aid] = float(arch.get("halfHeight", 0.5))
			self.move_speed[aid] = float(arch.get("moveSpeed", 0.0))
			self.mass[aid] = float(arch.get("mass", 1.0))
			self.container_slots[aid] = int(arch.get("containerSlots", 0))
			raw_arch_eq = arch.get("equipSlotId", arch.get("equipSlot", 0))
			if isinstance(raw_arch_eq, int):
				self.equip_slot_id[aid] = raw_arch_eq
			else:
				self.equip_slot_id[aid] = EQUIP_SLOT_IDS.get(str(raw_arch_eq).lower(), 0)

			self.damage[aid] = float(arch.get("damage", 0.0))
			self.armor[aid] = float(arch.get("armor", 0.0))

			sockets = arch.get("sockets", [])
			self.socket_count[aid] = len(sockets)
			for i, s in enumerate(sockets):
				sidx = int(s.get("idx", i))
				if 0 > sidx or sidx >= CFG.MAX_LIMBS_PER_ARCHETYPE:
					continue


				self.socket_parent[aid, sidx] = int(s.get("parent", -1))
				off = s.get("offset", [0.0, 0.0, 0.0])
				sz = s.get("size", [0.1, 0.1, 0.1])
				self.socket_offset[aid, sidx, 0] = float(off[0])
				self.socket_offset[aid, sidx, 1] = float(off[1])
				self.socket_offset[aid, sidx, 2] = float(off[2])
				self.socket_size[aid, sidx, 0] = float(sz[0])
				self.socket_size[aid, sidx, 1] = float(sz[1])
				self.socket_size[aid, sidx, 2] = float(sz[2])
				self.socket_max_hp[aid, sidx] = float(s.get("maxHp", s.get("hp", 50.0)))

				raw_flags = s.get("flags", 0)
				if isinstance(raw_flags, int):
					lflags = raw_flags
				else:
					lflags = 0
					for lf in raw_flags:
						lflags |= LIMB_FLAG_NAME_MAP.get(str(lf).lower(), 0)
				self.socket_flags[aid, sidx] = lflags

				raw_eq = s.get("equipSlot", 0)
				if isinstance(raw_eq, int):
					self.socket_equip_slot[aid, sidx] = raw_eq
				else:
					self.socket_equip_slot[aid, sidx] = EQUIP_SLOT_IDS.get(str(raw_eq).lower(), 0)



		with open(fac_path, "r", encoding="utf-8") as f:
			fac_data = json.load(f)

		rel = fac_data.get("relations", [[0]])
		self.faction_count = len(rel)
		self.faction_relations = np.array(rel, dtype=np.int8)
		return True

	def find_socket_for_equip_slot(self, archetype_id: int, equip_slot: int) -> int:
		if equip_slot == 0 or archetype_id >= self.archetype_count:
			return CFG.INVALID_LIMB_INDEX
		count = int(self.socket_count[archetype_id])
		for idx in range(count):
			if int(self.socket_equip_slot[archetype_id, idx]) == equip_slot:
				return idx
		return CFG.INVALID_LIMB_INDEX
