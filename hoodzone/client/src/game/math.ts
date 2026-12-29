/**
 * Small pure helpers for the game layer (no THREE dependency, so they are easy to unit-test).
 * Vectors are plain {x,y,z} objects; THREE.Vector3 satisfies the shape.
 */
import type { HitKind } from '../types';

export interface Vec3 { x: number; y: number; z: number }

export interface Aabb { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }

export const DEG = Math.PI / 180;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Frame-rate independent exponential approach of `current` toward `target`. */
export function damp(current: number, target: number, rate: number, dt: number): number {
  return target + (current - target) * Math.exp(-rate * dt);
}

export const smoothstep01 = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/**
 * Ray vs axis-aligned box (slab method). Returns the entry distance t ≥ 0 (0 when the origin is inside),
 * or null when the ray misses or the hit is beyond maxT.
 */
export function rayAabb(o: Vec3, d: Vec3, box: Aabb, maxT = Infinity): number | null {
  // Unrolled slab test: no per-call allocation (this runs per building per pellet).
  let tMin = 0, tMax = maxT;
  let t1: number, t2: number, tmp: number;

  if (Math.abs(d.x) < 1e-12) {
    if (o.x < box.minX || o.x > box.maxX) return null;
  } else {
    t1 = (box.minX - o.x) / d.x; t2 = (box.maxX - o.x) / d.x;
    if (t1 > t2) { tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (Math.abs(d.y) < 1e-12) {
    if (o.y < box.minY || o.y > box.maxY) return null;
  } else {
    t1 = (box.minY - o.y) / d.y; t2 = (box.maxY - o.y) / d.y;
    if (t1 > t2) { tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (Math.abs(d.z) < 1e-12) {
    if (o.z < box.minZ || o.z > box.maxZ) return null;
  } else {
    t1 = (box.minZ - o.z) / d.z; t2 = (box.maxZ - o.z) / d.z;
    if (t1 > t2) { tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }
  return tMin;
}

/**
 * A random unit direction inside a cone of half-angle `halfAngle` (radians) around unit vector `dir`,
 * distributed uniformly over the cone's solid angle. r1/r2 are uniform randoms in [0,1).
 */
export function sampleCone(dir: Vec3, halfAngle: number, r1: number, r2: number): Vec3 {
  if (halfAngle <= 0) return { x: dir.x, y: dir.y, z: dir.z };
  const cosT = 1 - r1 * (1 - Math.cos(halfAngle));
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
  const phi = r2 * Math.PI * 2;
  // Orthonormal basis (u, v) perpendicular to dir.
  // u = helper × dir, with helper = +Y (or +X when dir is near-vertical); expanded to avoid allocating.
  const upHelper = Math.abs(dir.y) < 0.99;
  let ux = upHelper ? dir.z : 0;
  let uy = upHelper ? 0 : -dir.z;
  let uz = upHelper ? -dir.x : dir.y;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const vx = dir.y * uz - dir.z * uy, vy = dir.z * ux - dir.x * uz, vz = dir.x * uy - dir.y * ux;
  const a = Math.cos(phi) * sinT, b = Math.sin(phi) * sinT;
  return {
    x: dir.x * cosT + ux * a + vx * b,
    y: dir.y * cosT + uy * a + vy * b,
    z: dir.z * cosT + uz * a + vz * b,
  };
}

/** Angle in radians between two unit vectors. */
export function angleBetween(a: Vec3, b: Vec3): number {
  return Math.acos(clamp(a.x * b.x + a.y * b.y + a.z * b.z, -1, 1));
}

/**
 * March a ray against a heightfield (with an optional flat water plane) in `step` metre steps, then refine
 * by bisection. Returns the hit distance or null.
 */
export function rayHeightfield(
  heightAt: (x: number, z: number) => number,
  o: Vec3, d: Vec3, maxT: number,
  opts: { step?: number; waterLevel?: number; ceiling?: number } = {},
): number | null {
  const step = opts.step ?? 1;
  const water = opts.waterLevel ?? -Infinity;
  const ceiling = opts.ceiling ?? Infinity;
  const below = (t: number) => {
    const y = o.y + d.y * t;
    return y <= Math.max(heightAt(o.x + d.x * t, o.z + d.z * t), water);
  };
  if (below(0)) return 0;
  let prev = 0;
  for (let t = step; ; t += step) {
    const tt = Math.min(t, maxT);
    if (below(tt)) {
      let lo = prev, hi = tt;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        if (below(mid)) hi = mid; else lo = mid;
      }
      return hi;
    }
    // Climbing above every possible terrain height: nothing more to hit.
    if (d.y >= 0 && o.y + d.y * tt > ceiling) return null;
    if (tt >= maxT) return null;
    prev = tt;
  }
}

/**
 * Push a circle (player footprint) out of an axis-aligned rectangle in the XZ plane.
 * Returns the corrected centre, or null when there is no overlap.
 */
export function pushCircleOutOfRect(
  cx: number, cz: number, r: number,
  minX: number, minZ: number, maxX: number, maxZ: number,
): { x: number; z: number } | null {
  const px = clamp(cx, minX, maxX), pz = clamp(cz, minZ, maxZ);
  const dx = cx - px, dz = cz - pz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return null;
  if (d2 > 1e-10) {
    const d = Math.sqrt(d2);
    return { x: px + (dx / d) * r, z: pz + (dz / d) * r };
  }
  // Centre is inside the rectangle: leave by the nearest side.
  const left = cx - minX, right = maxX - cx, top = cz - minZ, bottom = maxZ - cz;
  const m = Math.min(left, right, top, bottom);
  if (m === left) return { x: minX - r, z: cz };
  if (m === right) return { x: maxX + r, z: cz };
  if (m === top) return { x: cx, z: minZ - r };
  return { x: cx, z: maxZ + r };
}

/** Apply damage to an HP + armor pool: armor absorbs first. Returns the new pool and the hit feedback kind. */
export function applyArmorDamage(hp: number, armor: number, damage: number, head: boolean): { hp: number; armor: number; kind: HitKind } {
  let kind: HitKind;
  let rest = damage;
  if (armor > 0) {
    const absorbed = Math.min(armor, rest);
    armor -= absorbed;
    rest -= absorbed;
    kind = armor <= 0 ? 'armor-break' : 'armor';
  } else {
    kind = head ? 'head' : 'body';
  }
  hp = Math.max(0, hp - rest);
  if (hp <= 0) kind = 'kill';
  return { hp, armor: Math.max(0, armor), kind };
}

const HIT_PRIORITY: Record<HitKind, number> = { body: 1, armor: 2, head: 3, 'armor-break': 4, kill: 5 };

/** Pick the more significant hit kind (for aggregating shotgun pellets into one marker). */
export function strongerHit(a: HitKind | null, b: HitKind): HitKind {
  return a === null || HIT_PRIORITY[b] > HIT_PRIORITY[a] ? b : a;
}

/** Fall damage (HP) for a drop height in metres; nothing up to `safe` metres. */
export function fallDamage(drop: number, safe = 8, perMetre = 6): number {
  return drop <= safe ? 0 : Math.round((drop - safe) * perMetre);
}

/** "light rounds" → "Light rounds"; "tuned ranger r4" style strings keep their existing caps. */
export function capitalize(s: string): string {
  return s.length ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Camera roll (rotation.z, radians) while leaning out of cover: the head tilts toward the side it leans to. */
export function leanRoll(leanX: number, leanZ: number, yaw: number): number {
  return -0.15 * (leanX * Math.cos(yaw) + leanZ * Math.sin(yaw));
}
