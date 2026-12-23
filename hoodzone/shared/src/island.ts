/**
 * Deterministic Kestrel Isle generation: heightmap, river, roads, bridges, buildings and tree spots.
 * Everything comes from (seed, size), so the client and a future server build the same island.
 * Only exactly specified float ops are used (detmath instead of Math.sin/cos/hypot), so every JS
 * engine builds it bit for bit; tests/golden.test.ts pins the output.
 */
import { POIS, ROAD_LINKS, RIVER_POINTS, type PoiDef } from './map';
import { dcos, dhypot, dsin } from './detmath';
import { clamp, createRng, fbm, lerp } from './rng';
import { islandSolids } from './solids';
import {
  ARCHETYPE_COLORS, ARCHETYPE_SIZE, POI_ARCHETYPES, archetypeHeight, buildStructure,
  type Archetype, type Face, type Structure,
} from './structures';
import { generateWorldProps, type WorldProp } from './worldProps';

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

/**
 * A bridge deck: a rectangle centred at (x,z), long along `dir` (unit vector). The deck is not flat:
 * `profile` holds its walking-surface height at `profile.length` evenly spaced stations from end A
 * (along = -length/2) to end B (along = +length/2). Ends sit just above the bank terrain (`yA`, `yB`)
 * and the middle keeps clearance over the water. `y` is the highest point of the deck.
 * Use `bridgeDeckY` to read the height at a position along the deck.
 */
export interface Bridge {
  x: number; z: number; y: number; dirX: number; dirZ: number; length: number; width: number;
  yA: number; yB: number; profile: number[];
}

/** Bridge deck clearance over open water, the lip above bank terrain at each end and the max ramp grade. */
export const BRIDGE_CLEARANCE = 1.8;
export const BRIDGE_END_LIP = 0.12;
export const BRIDGE_MAX_GRADE = 0.3;

/** Deck height at signed distance `along` from the bridge centre (clamped to the deck ends). */
export function bridgeDeckY(b: Bridge, along: number): number {
  const p = b.profile, last = p.length - 1;
  if (last <= 0) return p[0] ?? b.y;
  const f = clamp((along / b.length + 0.5) * last, 0, last);
  const i = Math.min(last - 1, Math.floor(f));
  return lerp(p[i], p[i + 1], f - i);
}

/** Smallest / largest supported island size in metres. */
export const MIN_ISLAND_SIZE = 200;
export const MAX_ISLAND_SIZE = 4000;
/** Height returned for positions that cannot be sampled (non-finite input): open ocean floor. */
const OCEAN_FLOOR = -14;

/**
 * A building's axis-aligned footprint and overall height. With `arch` it is an enterable structure (walls,
 * floors, stairs: see structures.ts and Island.structures); without, a solid box you can stand on (Gulag cover).
 */
export interface Building {
  poi: string; x: number; z: number; w: number; d: number; h: number; y: number; color: number;
  arch?: Archetype; face?: Face; floors?: number; variant?: number;
}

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
  /** Enterable interiors, one per building (absent: buildings are solid boxes). */
  structures?: Structure[];
  /** Outdoor cover: containers, vehicles, walls (absent = none). Collision comes from colliders.ts. */
  props?: WorldProp[];
  /** Terrain and bridge decks only, no buildings (absent: use surfaceAt). */
  groundAt?(x: number, z: number, fromY?: number): number;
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
  return { d: dhypot(px - x, pz - z), t };
}

function polyDist(px: number, pz: number, pts: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) best = Math.min(best, segDist(px, pz, pts[i], pts[i + 1]).d);
  return best;
}

/** Segment intersection. `uClosedEnd` = false makes the second segment half-open ([0,1)) so a polyline
 * hit exactly at a shared vertex is counted once. */
function segIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2, uClosedEnd = true): Vec2 | null {
  const r = { x: b.x - a.x, z: b.z - a.z }, s = { x: d.x - c.x, z: d.z - c.z };
  const den = r.x * s.z - r.z * s.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * s.z - (c.z - a.z) * s.x) / den;
  const u = ((c.x - a.x) * r.z - (c.z - a.z) * r.x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1 || (!uClosedEnd && u >= 1)) return null;
  return { x: a.x + r.x * t, z: a.z + r.z * t };
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

export function createIsland(config: IslandConfig = DEFAULT_ISLAND): Island {
  if (!Number.isFinite(config.size) || config.size <= 0) throw new RangeError(`island size must be a positive number, got ${config.size}`);
  const size = clamp(config.size, MIN_ISLAND_SIZE, MAX_ISLAND_SIZE);
  // One normalised unsigned 32-bit integer seed feeds every stream (terrain hash and RNGs alike).
  const seed = Number.isFinite(config.seed) ? Math.trunc(config.seed) >>> 0 : 0; // same as rng.ts seedU32
  config = { seed, size };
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
    const dist = dhypot(nx, nz) + warp;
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
      const d = dhypot(x - p.x, z - p.z);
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
    if (!Number.isFinite(x) || !Number.isFinite(z)) return OCEAN_FLOOR;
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
  /** Ground counted as dry bank where a deck may end. */
  const BANK_Y = 1.0;
  const DS = 0.5;
  const BANK_LOOK = 1.5, BANK_RISE = 0.25;
  const maxReach = 160 * k;
  const insideBridge = (b: Bridge, x: number, z: number, pad = 0) => {
    const rx = x - b.x, rz = z - b.z;
    const along = rx * b.dirX + rz * b.dirZ, across = -rx * b.dirZ + rz * b.dirX;
    return Math.abs(along) <= b.length / 2 + pad && Math.abs(across) <= b.width / 2 + pad;
  };
  for (const road of roads) {
    const len = dhypot(road.b.x - road.a.x, road.b.z - road.a.z);
    const dirX = (road.b.x - road.a.x) / len, dirZ = (road.b.z - road.a.z) / len;
    const width = road.width + 2 * k;
    for (let i = 0; i < river.length - 1; i++) {
      const hit = segIntersect(road.a, road.b, river[i], river[i + 1], i === river.length - 2);
      if (!hit) continue;
      // A second hit inside an existing deck (e.g. the road meanders across the same water) is the same bridge.
      if (bridges.some(b => insideBridge(b, hit.x, hit.z))) continue;
      const hAt = (s: number) => heightAt(hit.x + dirX * s, hit.z + dirZ * s);
      // Walk outward along the road until dry bank, so the span always covers the full wet width
      // (which grows as 1/sin(angle) for shallow crossings).
      const findBank = (sign: number) => {
        let s = riverHalfWidth * 0.5;
        while (s < maxReach && hAt(sign * s) < BANK_Y) s += DS;
        return s + DS; // a little past the waterline
      };
      let a = -findBank(-1), b = findBank(1);
      let profile: number[] = [];
      // Deck profile: clearance over water, lip above the ground, slope-limited; extend the ends
      // until the deck meets the bank within the lip.
      for (let iter = 0; iter < 400; iter++) {
        const nSeg = Math.max(2, Math.ceil((b - a) / 0.5));
        const ds = (b - a) / nSeg;
        const req: number[] = [];
        for (let j = 0; j <= nSeg; j++) {
          const g = hAt(a + j * ds);
          req.push(g < 0.3 ? Math.max(g + BRIDGE_END_LIP, BRIDGE_CLEARANCE) : g + BRIDGE_END_LIP);
        }
        profile = req.slice();
        const drop = BRIDGE_MAX_GRADE * ds;
        for (let j = 1; j <= nSeg; j++) profile[j] = Math.max(profile[j], profile[j - 1] - drop);
        for (let j = nSeg - 1; j >= 0; j--) profile[j] = Math.max(profile[j], profile[j + 1] - drop);
        // An end is done when the deck sits on the bank and the ground just beyond is no steeper
        // than a walkable ramp; otherwise keep extending so the deck ramps up over the steep bank.
        const steep = (s: number, out: number) => hAt(s + out * BANK_LOOK) - hAt(s) > BANK_RISE * BANK_LOOK;
        const okA = profile[0] - req[0] < 0.05 && !steep(a, -1);
        const okB = profile[nSeg] - req[nSeg] < 0.05 && !steep(b, 1);
        if ((okA && okB) || b - a > 2 * maxReach) break;
        if (!okA) a -= 0.5;
        if (!okB) b += 0.5;
      }
      const length = b - a, mid = (a + b) / 2;
      bridges.push({
        x: hit.x + dirX * mid, z: hit.z + dirZ * mid, y: Math.max(...profile), dirX, dirZ, length, width,
        yA: profile[0], yB: profile[profile.length - 1], profile,
      });
    }
  }

  const rng = createRng(seed * 31 + 5);
  const buildings: Building[] = [];
  const roadNear = (x: number, z: number, m: number) => roads.some(r => segDist(x, z, r.a, r.b).d < r.width / 2 + m);
  // Ground under a building is flattened to its floor out to `apron`, so terrain never pokes through.
  const apron = step * 1.05, lotGap = Math.max(5, apron * 2 + 0.6);
  for (const p of pois) {
    const plan = POI_ARCHETYPES[p.id] ?? ['shop'];
    for (let n = 0; n < p.buildings; n++) {
      const arch = plan[n % plan.length], dim = ARCHETYPE_SIZE[arch];
      const floors = dim.floors[0] + Math.floor(rng() * (dim.floors[1] - dim.floors[0] + 1));
      const colors = ARCHETYPE_COLORS[arch], color = colors[Math.floor(rng() * colors.length)];
      const variant = Math.floor(rng() * 1000);
      for (let tries = 0; tries < 90; tries++) {
        const ang = rng() * Math.PI * 2, rad = Math.sqrt(rng()) * p.radius * 0.88;
        const x = p.x + dcos(ang) * rad, z = p.z + dsin(ang) * rad;
        // The front faces the middle of the POI.
        const face: Face = Math.abs(p.x - x) > Math.abs(p.z - z) ? (p.x > x ? 1 : 3) : (p.z > z ? 0 : 2);
        const w = face % 2 ? dim.d : dim.w, d = face % 2 ? dim.w : dim.d;
        if (roadNear(x, z, Math.max(w, d) / 2 + 2)) continue;
        if (polyDist(x, z, river) < riverHalfWidth * 3 + Math.max(w, d)) continue;
        if (buildings.some(o => Math.abs(o.x - x) < (o.w + w) / 2 + lotGap && Math.abs(o.z - z) < (o.d + d) / 2 + lotGap)) continue;
        let lo = Infinity, hi = -Infinity;
        for (const fx of [-0.6, 0, 0.6]) for (const fz of [-0.6, 0, 0.6]) {
          const g = heightAt(x + fx * w, z + fz * d);
          lo = Math.min(lo, g); hi = Math.max(hi, g);
        }
        if (lo < 1.2 || hi - lo > 3.5) continue;
        buildings.push({ poi: p.id, x, z, w, d, h: archetypeHeight(arch, floors), y: (lo + hi) / 2, color, arch, face, floors, variant });
        break;
      }
    }
  }
  // Flatten the lots: level under each footprint and its apron, easing back to the hillside over 7 m.
  const EASE = 7;
  const natural = grid.slice();
  const lotY = new Float64Array(n * n), lotW = new Float64Array(n * n), lotD = new Float64Array(n * n).fill(Infinity);
  for (const b of buildings) {
    const m = apron + EASE;
    const i0 = Math.max(0, Math.floor((b.x - b.w / 2 - m + half) / step)), i1 = Math.min(n - 1, Math.ceil((b.x + b.w / 2 + m + half) / step));
    const j0 = Math.max(0, Math.floor((b.z - b.d / 2 - m + half) / step)), j1 = Math.min(n - 1, Math.ceil((b.z + b.d / 2 + m + half) / step));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = Math.max(0, Math.abs(-half + i * step - b.x) - b.w / 2), dz = Math.max(0, Math.abs(-half + j * step - b.z) - b.d / 2);
      const dist = Math.max(dx, dz) <= apron ? 0 : dhypot(dx, dz);
      if (dist > m) continue;
      const q = j * n + i, w = dist === 0 ? 1e9 : 1 / (dist * dist);
      lotY[q] += b.y * w; lotW[q] += w; lotD[q] = Math.min(lotD[q], dist);
    }
  }
  for (let q = 0; q < grid.length; q++) {
    if (lotW[q] > 0) grid[q] = lerp(lotY[q] / lotW[q], natural[q], smoothstep(apron, apron + EASE, lotD[q]));
  }
  // Heights are stored as float32: sit each building on exactly what heightAt returns.
  for (const b of buildings) b.y = heightAt(b.x, b.z);
  const structures = buildings.map(buildStructure);
  const solids = islandSolids({ buildings, structures });
  const props = generateWorldProps({
    seed, scale: k, half, pois, roads, buildings, heightAt, roadNear, riverHalfWidth, riverDistance: (x, z) => polyDist(x, z, river),
  });

  function bridgeY(x: number, z: number): number | null {
    let best: number | null = null;
    for (const b of bridges) {
      const rx = x - b.x, rz = z - b.z;
      const along = rx * b.dirX + rz * b.dirZ, across = -rx * b.dirZ + rz * b.dirX;
      if (Math.abs(along) <= b.length / 2 && Math.abs(across) <= b.width / 2) {
        const y = bridgeDeckY(b, along);
        if (best === null || y > best) best = y;
      }
    }
    return best;
  }

  function groundAt(x: number, z: number, fromY = Infinity): number {
    const y = heightAt(x, z);
    const by = bridgeY(x, z);
    return by !== null && by <= fromY + 0.6 ? Math.max(y, by) : y;
  }

  function surfaceAt(x: number, z: number, fromY = Infinity): number {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return OCEAN_FLOOR;
    if (Number.isNaN(fromY)) fromY = Infinity;
    return Math.max(groundAt(x, z, fromY), solids.topAt(x, z, fromY + 0.6));
  }

  function treeSpots(count: number) {
    const r = createRng(seed * 97 + 13);
    const out: { x: number; z: number; y: number; scale: number }[] = [];
    let tries = 0;
    while (out.length < count && tries++ < count * 20) {
      const x = (r() * 2 - 1) * half, z = (r() * 2 - 1) * half;
      const y = heightAt(x, z);
      if (y < 2) continue;
      if (pois.some(p => dhypot(x - p.x, z - p.z) < p.radius * 1.1)) continue;
      if (roadNear(x, z, 3)) continue;
      if (polyDist(x, z, river) < riverHalfWidth * 3) continue;
      if (props.some(p => Math.abs(p.x - x) < 5 && Math.abs(p.z - z) < 5)) continue;
      out.push({ x, z, y, scale: 0.7 + r() * 0.8 });
    }
    return out;
  }

  return {
    config, size, half, pois, river, riverHalfWidth, roads, bridges, buildings, structures, props,
    heightAt, surfaceAt, groundAt,
    riverDistance: (x, z) => polyDist(x, z, river),
    isLand: (x, z) => heightAt(x, z) > SEA_LEVEL + 0.5,
    treeSpots,
  };
}
