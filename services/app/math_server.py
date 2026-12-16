"""
math_server.py
Bit-exact 32-bit deterministic PRNG, integer spatial hashing, gradient noise,
and multi-scale Daggerfall-inspired terrain/biome samplers.
Must remain 100% deterministic and identical to static/js/app/mathClient.js.
"""

import math
from typing import Tuple


def u32(val: int) -> int:
	return val & 0xFFFFFFFF


def imul32(a: int, b: int) -> int:
	return ((a & 0xFFFFFFFF) * (b & 0xFFFFFFFF)) & 0xFFFFFFFF


def mulberry32_step(state: int) -> Tuple[int, float]:
	"""Advances a 32-bit Mulberry32 state and returns (next_state, float_0_to_1)."""
	s = (state + 0x6D2B79F5) & 0xFFFFFFFF
	t = imul32(s ^ (s >> 15), 1 | s)
	t = (t + imul32(t ^ (t >> 7), 61 | t)) ^ t
	out = ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0
	return s, out


def hash_2d(ix: int, iz: int, seed: int) -> int:
	"""Deterministic 32-bit spatial hash for integer 2D coordinates."""
	h = (seed ^ imul32(ix & 0xFFFFFFFF, 0x27D4EB2D)) & 0xFFFFFFFF
	h = (h ^ imul32(iz & 0xFFFFFFFF, 0x165667B1)) & 0xFFFFFFFF
	h = imul32(h ^ (h >> 15), 0x85EBCA6B)
	h = imul32(h ^ (h >> 13), 0xC2B2AE35)
	return (h ^ (h >> 16)) & 0xFFFFFFFF


def hash_3d(ix: int, iy: int, iz: int, seed: int) -> int:
	"""Deterministic 32-bit spatial hash for integer 3D coordinates."""
	h = (seed ^ imul32(ix & 0xFFFFFFFF, 0x27D4EB2D)) & 0xFFFFFFFF
	h = (h ^ imul32(iy & 0xFFFFFFFF, 0x9E3779B1)) & 0xFFFFFFFF
	h = (h ^ imul32(iz & 0xFFFFFFFF, 0x165667B1)) & 0xFFFFFFFF
	h = imul32(h ^ (h >> 15), 0x85EBCA6B)
	h = imul32(h ^ (h >> 13), 0xC2B2AE35)
	return (h ^ (h >> 16)) & 0xFFFFFFFF


def hash_to_float(h: int) -> float:
	"""Maps a uint32 hash to [0.0, 1.0)."""
	return (h & 0xFFFFFFFF) / 4294967296.0


def hash_to_signed(h: int) -> float:
	"""Maps a uint32 hash to [-1.0, 1.0)."""
	return ((h & 0xFFFFFFFF) / 2147483648.0) - 1.0


def quintic(t: float) -> float:
	return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def lerp(a: float, b: float, t: float) -> float:
	return a + t * (b - a)


def clamp(v: float, lo: float, hi: float) -> float:
	if v < lo:
		return lo
	if v > hi:
		return hi
	return v


def smoothstep(edge0: float, edge1: float, x: float) -> float:
	t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
	return t * t * (3.0 - 2.0 * t)


def value_noise_2d(x: float, z: float, seed: int) -> float:
	"""Deterministic 2D quintic-interpolated value noise in [-1.0, 1.0]."""
	ix = math.floor(x)
	iz = math.floor(z)
	fx = x - ix
	fz = z - iz

	u = quintic(fx)
	v = quintic(fz)

	n00 = hash_to_signed(hash_2d(ix, iz, seed))
	n10 = hash_to_signed(hash_2d(ix + 1, iz, seed))
	n01 = hash_to_signed(hash_2d(ix, iz + 1, seed))
	n11 = hash_to_signed(hash_2d(ix + 1, iz + 1, seed))

	nx0 = lerp(n00, n10, u)
	nx1 = lerp(n01, n11, u)
	return lerp(nx0, nx1, v)


def fbm_2d(
	x: float,
	z: float,
	seed: int,
	octaves: int = 4,
	lacunarity: float = 2.0,
	gain: float = 0.5
) -> float:
	"""Fractal Brownian Motion 2D noise normalized roughly to [-1.0, 1.0]."""
	amp = 1.0
	freq = 1.0
	total = 0.0
	norm = 0.0
	for i in range(octaves):
		total += amp * value_noise_2d(x * freq, z * freq, (seed + i * 1013) & 0xFFFFFFFF)
		norm += amp
		amp *= gain
		freq *= lacunarity
	return total / norm if norm > 0.0 else 0.0


def ridged_fbm_2d(
	x: float,
	z: float,
	seed: int,
	octaves: int = 4,
	lacunarity: float = 2.05,
	gain: float = 0.5
) -> float:
	"""Ridged multifractal noise in [0.0, 1.0] for mountain spines and canyons."""
	amp = 0.5
	freq = 1.0
	total = 0.0
	weight = 1.0
	norm = 0.0
	for i in range(octaves):
		n = 1.0 - abs(value_noise_2d(x * freq, z * freq, (seed + i * 2027) & 0xFFFFFFFF))
		n = n * n * weight
		weight = clamp(n * 2.0, 0.0, 1.0)
		total += n * amp
		norm += amp
		amp *= gain
		freq *= lacunarity
	return total / norm if norm > 0.0 else 0.0


def sample_terrain_height(wx: float, wz: float, seed: int) -> float:
	"""
	Multi-scale world elevation sampler (meters).
	Combines continental shelves, mountain ridges, rolling plains, and river valleys.
	Sea level = 0.0m.
	"""
	# Continental macro-elevation (wavelength ~ 4096m)
	continent = fbm_2d(wx * 0.000244140625, wz * 0.000244140625, seed, octaves=4)
	# Regional relief (wavelength ~ 512m)
	regional = fbm_2d(wx * 0.001953125, wz * 0.001953125, (seed ^ 0x5A17) & 0xFFFFFFFF, octaves=4)
	# Mountain ridges (wavelength ~ 1024m)
	ridges = ridged_fbm_2d(wx * 0.0009765625, wz * 0.0009765625, (seed ^ 0x9E37) & 0xFFFFFFFF, octaves=4)
	# Local micro-detail (wavelength ~ 32m)
	detail = fbm_2d(wx * 0.03125, wz * 0.03125, (seed ^ 0x3C6E) & 0xFFFFFFFF, octaves=2)

	# River valley carving along low-frequency zero-crossings
	river_channel = abs(fbm_2d(wx * 0.00048828125, wz * 0.00048828125, (seed ^ 0x7F4A) & 0xFFFFFFFF, octaves=3))
	river_carve = 1.0 - smoothstep(0.0, 0.045, river_channel)

	# Combine macro + mountain mask
	mountain_mask = smoothstep(0.15, 0.65, continent)
	base_height = (continent * 42.0) + (regional * 14.0) + (ridges * 85.0 * mountain_mask) + (detail * 1.6)

	# Carve riverbeds below sea/water table on land
	if base_height > -2.0:
		base_height -= river_carve * (8.5 + max(0.0, base_height * 0.25))

	return base_height


def sample_biome_values(wx: float, wz: float, seed: int) -> Tuple[float, float, float, int]:
	"""
	Returns (height, moisture, temperature, biome_id) for world coordinates (wx, wz).
	biome_id:
	  0 = Ocean/Deep Water
	  1 = Coast/Sand
	  2 = Ashlands/Volcanic Wastes
	  3 = Temperate Plains/Grassland
	  4 = Dense Forest/Woodland
	  5 = Swamp/Marsh
	  6 = Highland/Tundra
	  7 = Alpine Peaks
	"""
	h = sample_terrain_height(wx, wz, seed)
	moisture = clamp(
		0.5 + 0.5 * fbm_2d(wx * 0.0003662109375, wz * 0.0003662109375, (seed ^ 0x1B87) & 0xFFFFFFFF, octaves=3),
		0.0,
		1.0
	)
	temp_raw = 0.5 + 0.5 * fbm_2d(wx * 0.000244140625, wz * 0.000244140625, (seed ^ 0x4D21) & 0xFFFFFFFF, octaves=2)
	# Lapse rate: colder at higher elevations
	temperature = clamp(temp_raw - max(0.0, h) * 0.0065, 0.0, 1.0)

	if h < -1.5:
		biome_id = 0
	elif h < 1.2:
		biome_id = 5 if moisture > 0.68 else 1
	elif h > 58.0:
		biome_id = 7
	elif h > 34.0 or temperature < 0.28:
		biome_id = 6
	elif temperature > 0.72 and moisture < 0.30:
		biome_id = 2
	elif moisture > 0.56:
		biome_id = 4
	else:
		biome_id = 3

	return h, moisture, temperature, biome_id