/**
 * Small geometry and steering helpers for bot brains. Pure functions; no THREE.
 * Yaw convention (protocol.ts): 0 = north (-z), clockwise toward +x. Pitch: + looks up.
 */
import type { Building, Island } from '../../../shared/src/island';
import { BTN } from '../../../shared/src/protocol';

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

/** Yaw that faces from (x, z) toward (tx, tz). */
export function yawTo(x: number, z: number, tx: number, tz: number): number {
  return Math.atan2(tx - x, -(tz - z));
}

/** Pitch that looks from an eye at height ey toward a point at height ty, dist metres away horizontally. */
export function pitchTo(ey: number, ty: number, dist: number): number {
  return Math.atan2(ty - ey, Math.max(0.01, dist));
}

/** Unit forward vector for a yaw. */
export function yawDir(yaw: number): { x: number; z: number } {
  return { x: Math.sin(yaw), z: -Math.cos(yaw) };
}

/** Signed shortest difference b - a, in (-PI, PI]. */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d <= -Math.PI) d += TAU;
  return d;
}

export function wrapAngle(a: number): number {
  const w = a % TAU;
  return w < 0 ? w + TAU : w;
}

/** Turn `from` toward `to` by at most maxStep radians. */
export function turnToward(from: number, to: number, maxStep: number): number {
  const d = angleDiff(from, to);
  if (Math.abs(d) <= maxStep) return wrapAngle(to);
  return wrapAngle(from + Math.sign(d) * maxStep);
}

/** Standard normal sample from a uniform rng (Box-Muller). */
export function gaussian(rng: () => number): number {
  const u = Math.max(1e-9, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
}

/**
 * WASD buttons that move roughly along world heading `moveYaw` while the camera faces `lookYaw`
 * (8 directions). Movement wish: forward = yawDir(look), right = (cos look, sin look).
 */
export function moveButtons(lookYaw: number, moveYaw: number): number {
  const rel = angleDiff(lookYaw, moveYaw);
  const sector = Math.round(rel / (Math.PI / 4)); // -4..4
  switch (sector) {
    case 0: return BTN.forward;
    case 1: return BTN.forward | BTN.right;
    case 2: return BTN.right;
    case 3: return BTN.back | BTN.right;
    case -1: return BTN.forward | BTN.left;
    case -2: return BTN.left;
    case -3: return BTN.back | BTN.left;
    default: return BTN.back;
  }
}

/** Buildings whose footprint (grown by margin) contains (x, z) and whose top is too high to step onto from feetY. */
export function blockingBuilding(island: Island, x: number, z: number, feetY: number, margin: number): Building | null {
  for (const b of island.buildings) {
    if (Math.abs(x - b.x) <= b.w / 2 + margin && Math.abs(z - b.z) <= b.d / 2 + margin) {
      if (b.y + b.h > feetY + 0.6) return b;
    }
  }
  return null;
}

/** Nearest building (by footprint edge distance) within maxDist, or null. */
export function nearestBuilding(island: Island, x: number, z: number, maxDist: number): Building | null {
  let best: Building | null = null, bestD = maxDist;
  for (const b of island.buildings) {
    const dx = Math.max(0, Math.abs(x - b.x) - b.w / 2);
    const dz = Math.max(0, Math.abs(z - b.z) - b.d / 2);
    const d = Math.hypot(dx, dz);
    if (d < bestD) { bestD = d; best = b; }
  }
  return best;
}

/** A spot just outside the building edge on the far side from (fromX, fromZ): cover from that point. */
export function coverSpot(b: Building, fromX: number, fromZ: number): { x: number; z: number } {
  let dx = b.x - fromX, dz = b.z - fromZ;
  const len = Math.hypot(dx, dz) || 1;
  dx /= len; dz /= len;
  // Scale the direction so it reaches the footprint edge, then step 1.2 m beyond.
  const tx = Math.abs(dx) > 1e-6 ? (b.w / 2) / Math.abs(dx) : Infinity;
  const tz = Math.abs(dz) > 1e-6 ? (b.d / 2) / Math.abs(dz) : Infinity;
  const t = Math.min(tx, tz) + 1.2;
  return { x: b.x + dx * t, z: b.z + dz * t };
}

/** Is (x, z) a bad place to walk: outside the bounds, deep water, or inside a tall building? */
export function blockedAt(island: Island, x: number, z: number, feetY: number, edge: number): boolean {
  if (Math.abs(x) > island.half - edge || Math.abs(z) > island.half - edge) return true;
  if (island.heightAt(x, z) < -1.2 && island.surfaceAt(x, z) < -1.2) return true;
  return blockingBuilding(island, x, z, feetY, 0.6) !== null;
}

/**
 * Pick a heading near `wantYaw` that is clear for the next few metres (sampled at 1.5, 3 and 5 m),
 * trying alternating offsets up to ±150°. Returns the wanted heading if nothing is clear.
 */
export function steer(island: Island, x: number, z: number, feetY: number, wantYaw: number, edge: number, prefer: 1 | -1): number {
  const offsets = [0, 25, 50, 75, 100, 125, 150];
  for (const o of offsets) {
    for (const s of o === 0 ? [1] : [prefer, -prefer]) {
      const yaw = wantYaw + s * o * DEG;
      const d = yawDir(yaw);
      let clear = true;
      for (const r of [1.5, 3, 5]) {
        if (blockedAt(island, x + d.x * r, z + d.z * r, feetY, edge)) { clear = false; break; }
      }
      if (clear) return wrapAngle(yaw);
    }
  }
  return wrapAngle(wantYaw);
}

/** Clamp a point to stay inside the island square with a margin. */
export function clampToIsland(island: Island, x: number, z: number, margin: number): { x: number; z: number } {
  const lim = island.half - margin;
  return { x: Math.max(-lim, Math.min(lim, x)), z: Math.max(-lim, Math.min(lim, z)) };
}
