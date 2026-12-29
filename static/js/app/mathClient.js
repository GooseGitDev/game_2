/**
 * mathClient.js
 * Bit-exact 32-bit deterministic PRNG, integer spatial hashing, gradient noise,
 * and multi-scale Daggerfall-inspired terrain/biome samplers.
 * Must remain 100% deterministic and identical to services/app/math_server.py.
 */

export function u32(val) {
	return val >>> 0;
}

export function imul32(a, b) {
	return Math.imul(a >>> 0, b >>> 0) >>> 0;
}

export function mulberry32Step(state) {
	const s = ((state >>> 0) + 0x6D2B79F5) >>> 0;
	let t = imul32(s ^ (s >>> 15), 1 | s);
	t = ((t + imul32(t ^ (t >>> 7), 61 | t)) ^ t) >>> 0;
	const out = ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
	return [s, out];
}

export function hash2D(ix, iz, seed) {
	let h = ((seed >>> 0) ^ imul32(ix | 0, 0x27D4EB2D)) >>> 0;
	h = (h ^ imul32(iz | 0, 0x165667B1)) >>> 0;
	h = imul32(h ^ (h >>> 15), 0x85EBCA6B);
	h = imul32(h ^ (h >>> 13), 0xC2B2AE35);
	return (h ^ (h >>> 16)) >>> 0;
}

export function hash3D(ix, iy, iz, seed) {
	let h = ((seed >>> 0) ^ imul32(ix | 0, 0x27D4EB2D)) >>> 0;
	h = (h ^ imul32(iy | 0, 0x9E3779B1)) >>> 0;
	h = (h ^ imul32(iz | 0, 0x165667B1)) >>> 0;
	h = imul32(h ^ (h >>> 15), 0x85EBCA6B);
	h = imul32(h ^ (h >>> 13), 0xC2B2AE35);
	return (h ^ (h >>> 16)) >>> 0;
}

export function hashToFloat(h) {
	return (h >>> 0) / 4294967296.0;
}

export function hashToSigned(h) {
	return ((h >>> 0) / 2147483648.0) - 1.0;
}

export function quintic(t) {
	return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

export function lerp(a, b, t) {
	return a + t * (b - a);
}

export function clamp(v, lo, hi) {
	return v < lo ? lo : (v > hi ? hi : v);
}

export function smoothstep(edge0, edge1, x) {
	const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
	return t * t * (3.0 - 2.0 * t);
}

export function valueNoise2D(x, z, seed) {
	const ix = Math.floor(x);
	const iz = Math.floor(z);
	const fx = x - ix;
	const fz = z - iz;

	const u = quintic(fx);
	const v = quintic(fz);

	const n00 = hashToSigned(hash2D(ix, iz, seed));
	const n10 = hashToSigned(hash2D(ix + 1, iz, seed));
	const n01 = hashToSigned(hash2D(ix, iz + 1, seed));
	const n11 = hashToSigned(hash2D(ix + 1, iz + 1, seed));

	const nx0 = lerp(n00, n10, u);
	const nx1 = lerp(n01, n11, u);
	return lerp(nx0, nx1, v);
}

export function fbm2D(x, z, seed, octaves = 4, lacunarity = 2.0, gain = 0.5) {
	let amp = 1.0;
	let freq = 1.0;
	let total = 0.0;
	let norm = 0.0;
	for (let i = 0; i < octaves; i++) {
		total += amp * valueNoise2D(x * freq, z * freq, ((seed >>> 0) + Math.imul(i, 1013)) >>> 0);
		norm += amp;
		amp *= gain;
		freq *= lacunarity;
	}
	return norm > 0.0 ? total / norm : 0.0;
}

export function ridgedFbm2D(x, z, seed, octaves = 4, lacunarity = 2.05, gain = 0.5) {
	let amp = 0.5;
	let freq = 1.0;
	let total = 0.0;
	let weight = 1.0;
	let norm = 0.0;
	for (let i = 0; i < octaves; i++) {
		let n = 1.0 - Math.abs(valueNoise2D(x * freq, z * freq, ((seed >>> 0) + Math.imul(i, 2027)) >>> 0));
		n = n * n * weight;
		weight = clamp(n * 2.0, 0.0, 1.0);
		total += n * amp;
		norm += amp;
		amp *= gain;
		freq *= lacunarity;
	}
	return norm > 0.0 ? total / norm : 0.0;
}

export function sampleTerrainHeight(wx, wz, seed) {
	const s = seed >>> 0;
	const continent = fbm2D(wx * 0.000244140625, wz * 0.000244140625, s, 4);
	const regional = fbm2D(wx * 0.001953125, wz * 0.001953125, (s ^ 0x5A17) >>> 0, 4);
	const ridges = ridgedFbm2D(wx * 0.0009765625, wz * 0.0009765625, (s ^ 0x9E37) >>> 0, 4);
	const detail = fbm2D(wx * 0.03125, wz * 0.03125, (s ^ 0x3C6E) >>> 0, 2);

	const riverChannel = Math.abs(fbm2D(wx * 0.00048828125, wz * 0.00048828125, (s ^ 0x7F4A) >>> 0, 3));
	const riverCarve = 1.0 - smoothstep(0.0, 0.045, riverChannel);

	const mountainMask = smoothstep(0.15, 0.65, continent);
	let baseHeight = (continent * 42.0) + (regional * 14.0) + (ridges * 85.0 * mountainMask) + (detail * 1.6);

	if (baseHeight > -2.0) {
		baseHeight -= riverCarve * (8.5 + Math.max(0.0, baseHeight * 0.25));
	}

	return baseHeight;
}

export function sampleBiomeValues(wx, wz, seed) {
	const s = seed >>> 0;
	const h = sampleTerrainHeight(wx, wz, s);
	const moisture = clamp(
		0.5 + 0.5 * fbm2D(wx * 0.0003662109375, wz * 0.0003662109375, (s ^ 0x1B87) >>> 0, 3),
		0.0,
		1.0
	);
	const tempRaw = 0.5 + 0.5 * fbm2D(wx * 0.000244140625, wz * 0.000244140625, (s ^ 0x4D21) >>> 0, 2);
	const temperature = clamp(tempRaw - Math.max(0.0, h) * 0.0065, 0.0, 1.0);

	let biomeId = 3;
	if (h < -1.5) {
		biomeId = 0;
	} else if (h < 1.2) {
		biomeId = moisture > 0.68 ? 5 : 1;
	} else if (h > 58.0) {
		biomeId = 7;
	} else if (h > 34.0 || temperature < 0.28) {
		biomeId = 6;
	} else if (temperature > 0.72 && moisture < 0.30) {
		biomeId = 2;
	} else if (moisture > 0.56) {
		biomeId = 4;
	}

	return { height: h, moisture, temperature, biomeId };
}
export function computeAgeMorph(ageYears = 25.0) {
	const safeAge = Number.isFinite(ageYears) && ageYears > 0 ? ageYears : 26.0;
	const age = Math.max(0.5, Math.min(100.0, safeAge));
	let heightScale = 1.0;
	let headRel = 1.0;
	let widthScale = 1.0;
	let legRel = 1.0;
	let spineStoop = 0.0;
	let hairGray = 0.0;

	if (19.0 > age) {
		const u = (age - 0.5) / 18.5;
		const ease = u * u * (3.0 - 2.0 * u);
		heightScale = 0.38 + 0.62 * ease;
		headRel = 1.42 - 0.42 * Math.pow(u, 0.72);
		widthScale = 0.52 + 0.48 * Math.pow(u, 0.85) + (1.0 - u) * 0.06;
		legRel = 0.76 + 0.24 * Math.pow(u, 0.80);
	} else if (age > 52.0) {
		const eu = Math.min(1.0, (age - 52.0) / 38.0);
		heightScale = 1.0 - 0.055 * eu;
		widthScale = 1.0 - 0.04 * eu;
		spineStoop = 0.16 * eu;
		hairGray = Math.min(1.0, (age - 48.0) / 28.0);
	}

	return {
		age,
		heightScale,
		headRel,
		widthScale,
		legRel,
		spineStoop,
		hairGray
	};
}
