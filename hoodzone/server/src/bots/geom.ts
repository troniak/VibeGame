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

// Scratch buffers for cornerAround (single-threaded; avoids per-tick allocations for every blocked bot).
const N = 6;
const NX = new Float64Array(N), NZ = new Float64Array(N), PD = new Float64Array(N * N), PN = new Int8Array(N * N);

/** Does the segment a→b pass through the rectangle (half sizes hw, hd around cx, cz)? Slab test. */
export function segmentHitsRect(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, hw: number, hd: number): boolean {
  let t0 = 0, t1 = 1;
  for (let axis = 0; axis < 2; axis++) {
    const p = axis === 0 ? ax - cx : az - cz;
    const d = axis === 0 ? bx - ax : bz - az;
    const hi = axis === 0 ? hw : hd, lo = -hi;
    if (Math.abs(d) < 1e-9) {
      if (p <= lo || p >= hi) return false;
      continue;
    }
    let ta = (lo - p) / d, tb = (hi - p) / d;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 >= t1) return false;
  }
  return true;
}

/**
 * Waypoint around a tall building that blocks the straight walk from (x, z) toward (gx, gz) within the next
 * `lookAhead` metres: the corner (footprint grown by `clearance`) reachable in a straight line that gives the
 * shortest path to the goal. Null when nothing blocks. Local steering alone only slides along a wall, and a bot
 * whose goal was right behind the middle of a long building jittered there until a random detour freed it.
 */
export function cornerAround(
  island: Island, x: number, z: number, gx: number, gz: number, feetY: number, lookAhead: number, clearance: number,
): { x: number; z: number } | null {
  const dist = Math.hypot(gx - x, gz - z);
  if (dist < 1e-6) return null;
  const k = Math.min(1, lookAhead / dist);
  const ex = x + (gx - x) * k, ez = z + (gz - z) * k;
  let block: Building | null = null, blockD = Infinity;
  for (const b of island.buildings) {
    if (b.y + b.h <= feetY + 0.6) continue;
    // The goal sits on/inside this footprint (e.g. a roof): let steering and vaulting handle it.
    if (Math.abs(gx - b.x) <= b.w / 2 && Math.abs(gz - b.z) <= b.d / 2) continue;
    if (!segmentHitsRect(x, z, ex, ez, b.x, b.z, b.w / 2, b.d / 2)) continue;
    const d = Math.hypot(b.x - x, b.z - z);
    if (d < blockD) { blockD = d; block = b; }
  }
  if (!block) return null;
  // Shortest path around the rectangle: nodes 0 = bot, 1..4 = corners grown by `clearance`, 5 = goal; an edge
  // exists where the straight segment misses the footprint. Floyd–Warshall on 6 nodes, then take the first hop.
  const hw = block.w / 2 + clearance, hd = block.d / 2 + clearance;
  const nx = NX, nz = NZ, dist2 = PD, next = PN;
  nx[0] = x; nz[0] = z; nx[5] = gx; nz[5] = gz;
  for (let i = 0; i < 4; i++) { nx[i + 1] = block.x + (i & 1 ? hw : -hw); nz[i + 1] = block.z + (i & 2 ? hd : -hd); }
  dist2.fill(Infinity);
  next.fill(-1);
  for (let i = 0; i < N; i++) {
    dist2[i * N + i] = 0; next[i * N + i] = i;
    for (let j = i + 1; j < N; j++) {
      if (segmentHitsRect(nx[i], nz[i], nx[j], nz[j], block.x, block.z, block.w / 2, block.d / 2)) continue;
      const d = Math.hypot(nx[j] - nx[i], nz[j] - nz[i]);
      dist2[i * N + j] = dist2[j * N + i] = d;
      next[i * N + j] = j; next[j * N + i] = i;
    }
  }
  for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const d = dist2[i * N + k] + dist2[k * N + j];
    if (d < dist2[i * N + j]) { dist2[i * N + j] = d; next[i * N + j] = next[i * N + k]; }
  }
  // First hop that is not (nearly) where the bot already stands.
  let hop = next[5];
  let guard = 0;
  while (hop > 0 && hop < 5 && Math.hypot(nx[hop] - x, nz[hop] - z) < 0.75 && guard++ < 4) hop = next[hop * N + 5];
  if (hop <= 0 || hop >= 5) return null;
  return { x: nx[hop], z: nz[hop] };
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

/**
 * Is (x, z) a bad place to walk: outside the bounds, the deep sea, or inside a tall building?
 * Deep water in the river channel is swimmable (slow, but the only way across away from a bridge), so it only
 * counts as blocked when `avoidRiver` is set. Treating the river as a wall left bots that ended up in it, or
 * whose goal lay across it, bouncing between the banks forever.
 */
export function blockedAt(island: Island, x: number, z: number, feetY: number, edge: number, avoidRiver = false): boolean {
  if (Math.abs(x) > island.half - edge || Math.abs(z) > island.half - edge) return true;
  if (island.heightAt(x, z) < -1.2 && island.surfaceAt(x, z) < -1.2) {
    if (avoidRiver || island.riverDistance(x, z) > island.riverHalfWidth * 3) return true;
  }
  return blockingBuilding(island, x, z, feetY, 0.6) !== null;
}

const STEER_OFFSETS = [0, 25, 50, 75, 100, 125, 150];
const STEER_PROBES = [1.5, 3, 5];

/**
 * Pick a heading near `wantYaw` that is clear for the next few metres (sampled at 1.5, 3 and 5 m),
 * trying alternating offsets up to ±150°. Returns the wanted heading if nothing is clear.
 */
export function steer(island: Island, x: number, z: number, feetY: number, wantYaw: number, edge: number, prefer: 1 | -1): number {
  for (const o of STEER_OFFSETS) {
    for (let k = 0; k < (o === 0 ? 1 : 2); k++) {
      const s = k === 0 ? prefer : -prefer;
      const yaw = wantYaw + s * o * DEG;
      const dx = Math.sin(yaw), dz = -Math.cos(yaw);
      let clear = true;
      for (const r of STEER_PROBES) {
        if (blockedAt(island, x + dx * r, z + dz * r, feetY, edge)) { clear = false; break; }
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
