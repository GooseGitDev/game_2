"""
config_server.py
Shared simulation constants, DOD SoA strides, 32-bit bitmasks, and binary protocol OpCodes.
Must remain 100% symmetrical with static/js/app/configClient.js.
"""

# --- Engine & Simulation Rates ---
SERVER_TICK_RATE: int = 20
SERVER_FIXED_DT: float = 1.0 / SERVER_TICK_RATE
CLIENT_TICK_RATE: int = 60
CLIENT_FIXED_DT: float = 1.0 / CLIENT_TICK_RATE

# --- World & Spatial Partitioning ---
DEFAULT_WORLD_SEED: int = 133742069
CHUNK_SIZE: int = 64
CHUNK_RESOLUTION: int = 32
CHUNK_VERTEX_STRIDE: float = float(CHUNK_SIZE) / float(CHUNK_RESOLUTION)
AOI_CELL_SIZE: int = 128
AOI_RADIUS_CELLS: int = 2
WORLD_SUBTICKS_PER_DAY: int = 72000  # 1 real hour = 24h in-game at 20Hz
GRAVITY: float = -24.0

# --- DOD Entity Pool & Stride Constants ---
MAX_ENTITIES: int = 65536
NULL_ENTITY: int = 0
ENTITY_INDEX_MASK: int = 0x0000FFFF
ENTITY_GEN_SHIFT: int = 16

MAX_LIMBS_PER_ARCHETYPE: int = 24
INVALID_LIMB_INDEX: int = 255

# --- 32-Bit Entity Component & State Bitmasks ---
FLAG_NONE: int = 0x00000000
FLAG_ACTIVE: int = 0x00000001
FLAG_TRANSFORM: int = 0x00000002
FLAG_PHYSICS: int = 0x00000004
FLAG_RENDERABLE: int = 0x00000008
FLAG_ANATOMY: int = 0x00000010
FLAG_CONTAINER: int = 0x00000020
FLAG_ITEM: int = 0x00000040
FLAG_PLAYER_OWNED: int = 0x00000080
FLAG_SLEEPER: int = 0x00000100
FLAG_AI_AGENT: int = 0x00000200
FLAG_PROMOTED: int = 0x00000400
FLAG_DIRTY_NET: int = 0x00000800
FLAG_DIRTY_DB: int = 0x00001000
FLAG_DEAD: int = 0x00002000
FLAG_CROUCHING: int = 1 << 20
FLAG_PRONE: int = 1 << 21
FLAG_SWINGING: int = 1 << 22
FLAG_HIT_REACT: int = 1 << 23
FLAG_DRAWING_BOW: int = 1 << 24
FLAG_PROJECTILE: int = 1 << 25
FLAG_DOOR_OPEN: int = 1 << 26


FLAG_GROUNDED: int = 0x00004000

# --- Per-Limb Status Flags (uint8) ---
LIMB_FLAG_NONE: int = 0x00
LIMB_FLAG_BLEEDING: int = 0x01
LIMB_FLAG_FRACTURED: int = 0x02
LIMB_FLAG_SEVERED: int = 0x04
LIMB_FLAG_VITAL: int = 0x08
LIMB_FLAG_LOCOMOTION: int = 0x10
LIMB_FLAG_MANIPULATOR: int = 0x20

# --- Standardized Virtual Controller Button Bitmasks (uint16) ---
BTN_NONE: int = 0x0000
BTN_JUMP: int = 0x0001        # Face South / Space
BTN_INTERACT: int = 0x0002    # Face West / E
BTN_CROUCH: int = 0x0004      # Face East / C
BTN_INVENTORY: int = 0x0008   # Face North / Tab
BTN_PRIMARY: int = 0x0010     # R2 / Left Mouse
BTN_SECONDARY: int = 0x0020   # L2 / Right Mouse
BTN_SPRINT: int = 0x0040      # L1 / Shift
BTN_BLOCK: int = 0x0080       # R1 / Alt
BTN_DPAD_UP: int = 0x0100
BTN_DPAD_DOWN: int = 0x0200
BTN_DPAD_LEFT: int = 0x0400
BTN_DPAD_RIGHT: int = 0x0800
BTN_START: int = 0x1000       # Menu / Esc
BTN_SELECT: int = 0x2000      # Map / Debug / M
BTN_PRONE: int = 1 << 14

# --- Binary WebSocket Protocol OpCodes (uint8) ---
# Client -> Server (0x01 - 0x7F)
OP_C_AUTH: int = 0x01
OP_C_INPUT: int = 0x02
OP_C_INTERACT: int = 0x03
OP_C_CONTAINER_OP: int = 0x04
OP_C_PING: int = 0x05
OP_C_INVENTORY_ACTION: int = 0x05
OP_C_DEBUG_SPAWN: int = 0x06

# Server -> Client (0x80 - 0xFF)
OP_S_WELCOME: int = 0x81
OP_S_SNAPSHOT_DELTA: int = 0x82
OP_S_ENTITY_SPAWN: int = 0x83
OP_S_ENTITY_DESPAWN: int = 0x84
OP_S_CHUNK_DELTA: int = 0x85
OP_S_PONG: int = 0x86

# --- Delta Snapshot Dirty Field Bitmasks (uint16) ---
DELTA_POS: int = 0x0001
DELTA_ROT: int = 0x0002
DELTA_VEL: int = 0x0004
DELTA_FLAGS: int = 0x0008
DELTA_LIMBS: int = 0x0010
DELTA_EQUIP: int = 0x0020
DELTA_CONTAINER: int = 0x0040

# --- Container Sub-Operations (uint8) ---
CONTAINER_OP_TRANSFER: int = 0x01
CONTAINER_OP_EQUIP: int = 0x02
CONTAINER_OP_UNEQUIP: int = 0x03
CONTAINER_OP_DROP: int = 0x04
CONTAINER_OP_PICKUP: int = 0x05