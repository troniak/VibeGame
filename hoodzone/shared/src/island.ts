/**
 * Deterministic Kestrel Isle generation: heightmap, river, roads, bridges, buildings and tree spots.
 * Everything comes from (seed, size), so the client and a future server build the same island.
 */
import { POIS, ROAD_LINKS, RIVER_POINTS, type PoiDef } from './map';
import { clamp, createRng, fbm, lerp } from './rng';

export interface IslandConfig {
  seed: number;
  /** Island width in metres. 1000 by default; 1500 is supported. */
  size: number;
}

export const DEFAULT_ISLAND: IslandConfig = { seed: 7, size: 1000 };

export const SEA_LEVEL = 0;

export interface Vec2 { x: number; z: number }

export interface Poi extends PoiDef { baseY: number }

export interface Road { from: string; to: string; a: Vec2; b: Vec2; width: number }

/** A bridge deck: a rectangle centred at (x,z), long along `dir` (unit vector), at height y. */
export interface Bridge { x: number; z: number; y: number; dirX: number; dirZ: number; length: number; width: number }

/** Axis-aligned box sitting on the ground. Players collide with it and can stand on it. */
export interface Building { poi: string; x: number; z: number; w: number; d: number; h: number; y: number; color: number }

export interface Island {
  config: IslandConfig;
  size: number;
  half: number;
  pois: Poi[];
  river: Vec2[];
  riverHalfWidth: number;
  roads: Road[];
  bridges: Bridge[];
  buildings: Building[];
  /** Ground height (terrain only) via the cached grid, bilinear. Below SEA_LEVEL is water. */
  heightAt(x: number, z: number): number;
  /** Walkable surface: terrain, bridge decks and building roofs. `fromY` ignores roofs above it (+ step). */
  surfaceAt(x: number, z: number, fromY?: number): number;
  /** Distance to the river centre line. */
  riverDistance(x: number, z: number): number;
  isLand(x: number, z: number): boolean;
  /** Deterministic tree positions (on land, outside POIs, away from roads and river). */
  treeSpots(count: number): { x: number; z: number; y: number; scale: number }[];
}

function segDist(px: number, pz: number, a: Vec2, b: Vec2): { d: number; t: number } {
  const dx = b.x - a.x, dz = b.z - a.z;
  const len2 = dx * dx + dz * dz || 1;
  const t = clamp(((px - a.x) * dx + (pz - a.z) * dz) / len2, 0, 1);
  const x = a.x + dx * t, z = a.z + dz * t;
  return { d: Math.hypot(px - x, pz - z), t };
}

function polyDist(px: number, pz: number, pts: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) best = Math.min(best, segDist(px, pz, pts[i], pts[i + 1]).d);
  return best;
}

function segIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const r = { x: b.x - a.x, z: b.z - a.z }, s = { x: d.x - c.x, z: d.z - c.z };
  const den = r.x * s.z - r.z * s.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * s.z - (c.z - a.z) * s.x) / den;
  const u = ((c.x - a.x) * r.z - (c.z - a.z) * r.x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a.x + r.x * t, z: a.z + r.z * t };
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

export function createIsland(config: IslandConfig = DEFAULT_ISLAND): Island {
  const { seed, size } = config;
  const half = size / 2;
  const k = size / 1000;
  const river: Vec2[] = RIVER_POINTS.map(([x, z]) => ({ x: x * half, z: z * half }));
  const riverHalfWidth = 9 * k;

  /** River channel and soft banks: pulls the height below water near the river centre line. */
  function carveRiver(h: number, x: number, z: number): number {
    const rd = polyDist(x, z, river);
    const channel = 1 - smoothstep(riverHalfWidth * 0.6, riverHalfWidth * 2.6, rd);
    return lerp(h, Math.min(h, -3.5), channel);
  }

  /** Land shape and hills, before POI flattening. */
  function naturalHeight(x: number, z: number): number {
    const nx = x / half, nz = z / half;
    const warp = (fbm(x / (220 * k) + 10, z / (220 * k) - 4, seed + 11, 3) - 0.5) * 0.28;
    const dist = Math.hypot(nx, nz) + warp;
    const coast = 1 - smoothstep(0.74, 0.92, dist);
    const rolling = fbm(x / (170 * k), z / (170 * k), seed, 4);
    // Highlands in the north-east, gentle lowlands in the south-west.
    const highland = smoothstep(-0.2, 0.7, nx - nz) * 26;
    let h = 3 + rolling * 22 + highland * fbm(x / (90 * k), z / (90 * k), seed + 3, 3);
    h = h * coast - (1 - coast) * 14;
    return carveRiver(h, x, z);
  }

  const pois: Poi[] = POIS.map(p => {
    const px = p.x * k, pz = p.z * k;
    return { ...p, x: px, z: pz, radius: p.radius * k, baseY: Math.max(2.5, naturalHeight(px, pz)) };
  });

  function rawHeight(x: number, z: number): number {
    let h = naturalHeight(x, z);
    for (const p of pois) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.radius * 1.5) h = lerp(h, p.baseY, 1 - smoothstep(p.radius * 0.85, p.radius * 1.5, d));
    }
    // Re-carve the river so POI flattening near the banks never dams it.
    return carveRiver(h, x, z);
  }

  // Cache heights on a grid for fast, consistent sampling.
  const step = 2 * k;
  const n = Math.round(size / step) + 1;
  const grid = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) grid[j * n + i] = rawHeight(-half + i * step, -half + j * step);

  function heightAt(x: number, z: number): number {
    const fx = clamp((x + half) / step, 0, n - 1.001), fz = clamp((z + half) / step, 0, n - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
    const a = grid[j * n + i], b = grid[j * n + i + 1], c = grid[(j + 1) * n + i], d = grid[(j + 1) * n + i + 1];
    return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
  }

  const byId = new Map(pois.map(p => [p.id, p]));
  const roads: Road[] = ROAD_LINKS.map(([from, to]) => {
    const a = byId.get(from)!, b = byId.get(to)!;
    return { from, to, a: { x: a.x, z: a.z }, b: { x: b.x, z: b.z }, width: 7 * k };
  });

  const bridges: Bridge[] = [];
  for (const road of roads) {
    for (let i = 0; i < river.length - 1; i++) {
      const hit = segIntersect(road.a, road.b, river[i], river[i + 1]);
      if (!hit) continue;
      const len = Math.hypot(road.b.x - road.a.x, road.b.z - road.a.z);
      const dirX = (road.b.x - road.a.x) / len, dirZ = (road.b.z - road.a.z) / len;
      const span = riverHalfWidth * 6;
      const y = Math.max(heightAt(hit.x - dirX * span / 2, hit.z - dirZ * span / 2), heightAt(hit.x + dirX * span / 2, hit.z + dirZ * span / 2), 1.5) + 0.3;
      bridges.push({ x: hit.x, z: hit.z, y, dirX, dirZ, length: span, width: road.width + 2 * k });
    }
  }

  const rng = createRng(seed * 31 + 5);
  const palette: Record<string, number[]> = {
    urban: [0x8c8f99, 0xa7826a, 0x6f7d8c, 0xb9b3a5, 0x5d6470],
    military: [0x5f6b4c, 0x6e7458, 0x4c5640, 0x7a7a68],
    industrial: [0x8a6a52, 0x707780, 0x9c8f78, 0x5c6168],
    coastal: [0xe8dcc2, 0x9fc3d1, 0xd8b98a, 0xf0efe8],
    rural: [0xa0522d, 0xc8a16a, 0x8b5a3c, 0xd9cfb8],
  };
  const buildings: Building[] = [];
  const roadNear = (x: number, z: number, m: number) => roads.some(r => segDist(x, z, r.a, r.b).d < r.width / 2 + m);
  for (const p of pois) {
    let placed = 0, tries = 0;
    const tall = p.kind === 'urban' ? 14 : p.kind === 'industrial' ? 9 : 6;
    while (placed < p.buildings && tries++ < 400) {
      const ang = rng() * Math.PI * 2, rad = Math.sqrt(rng()) * p.radius * 0.85;
      const x = p.x + Math.cos(ang) * rad, z = p.z + Math.sin(ang) * rad;
      const w = (8 + rng() * 10) * k, d = (8 + rng() * 10) * k;
      const h = 4 + rng() * tall;
      if (roadNear(x, z, Math.max(w, d) / 2 + 2)) continue;
      if (polyDist(x, z, river) < riverHalfWidth * 3 + Math.max(w, d)) continue;
      if (buildings.some(o => Math.abs(o.x - x) < (o.w + w) / 2 + 5 && Math.abs(o.z - z) < (o.d + d) / 2 + 5)) continue;
      const y = Math.min(heightAt(x - w / 2, z - d / 2), heightAt(x + w / 2, z + d / 2), heightAt(x, z));
      if (y < 1) continue;
      const colors = palette[p.kind];
      buildings.push({ poi: p.id, x, z, w, d, h, y, color: colors[Math.floor(rng() * colors.length)] });
      placed++;
    }
  }

  function bridgeY(x: number, z: number): number | null {
    for (const b of bridges) {
      const rx = x - b.x, rz = z - b.z;
      const along = rx * b.dirX + rz * b.dirZ, across = -rx * b.dirZ + rz * b.dirX;
      if (Math.abs(along) <= b.length / 2 && Math.abs(across) <= b.width / 2) return b.y;
    }
    return null;
  }

  function surfaceAt(x: number, z: number, fromY = Infinity): number {
    let y = heightAt(x, z);
    const by = bridgeY(x, z);
    if (by !== null && by <= fromY + 0.6) y = Math.max(y, by);
    for (const b of buildings) {
      if (Math.abs(x - b.x) <= b.w / 2 && Math.abs(z - b.z) <= b.d / 2) {
        const top = b.y + b.h;
        if (top <= fromY + 0.6) y = Math.max(y, top);
      }
    }
    return y;
  }

  function treeSpots(count: number) {
    const r = createRng(seed * 97 + 13);
    const out: { x: number; z: number; y: number; scale: number }[] = [];
    let tries = 0;
    while (out.length < count && tries++ < count * 20) {
      const x = (r() * 2 - 1) * half, z = (r() * 2 - 1) * half;
      const y = heightAt(x, z);
      if (y < 2) continue;
      if (pois.some(p => Math.hypot(x - p.x, z - p.z) < p.radius * 1.1)) continue;
      if (roadNear(x, z, 3)) continue;
      if (polyDist(x, z, river) < riverHalfWidth * 3) continue;
      out.push({ x, z, y, scale: 0.7 + r() * 0.8 });
    }
    return out;
  }

  return {
    config, size, half, pois, river, riverHalfWidth, roads, bridges, buildings,
    heightAt, surfaceAt,
    riverDistance: (x, z) => polyDist(x, z, river),
    isLand: (x, z) => heightAt(x, z) > SEA_LEVEL + 0.5,
    treeSpots,
  };
}
