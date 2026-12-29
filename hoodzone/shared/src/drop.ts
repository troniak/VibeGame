/**
 * Phase 3 plane drop for Kestrel Isle: the transport plane's route, freefall and parachute physics.
 * Deterministic and THREE-free: the server simulates every drop with this, and client prediction replays it.
 *
 * Yaw: 0 = north (-z), clockwise toward east (+x). Pitch: + looks up.
 *
 * Note on the import cycle: movement.ts imports stepAir from here, and this module imports constants and
 * helpers from movement.ts. Those imports are only ever read inside functions (never at module-evaluation
 * time), so the cycle is safe whichever module loads first.
 */
import { dcos, dexp, dhypot, dsin } from './detmath';
import type { PropColliders } from './colliders';
import type { Island } from './island';
import { islandSolids } from './solids';
import {
  createMoveState, MAX_STEP_DT, PLAYER_RADIUS, pushCircleOutOfRect, STAND_EYE, STAND_HEIGHT, STEP_HEIGHT, SWIM_FEET,
} from './movement';
import { BTN, type MoveState, type PlaneRoute, type PlayerInput, type Vec3 } from './protocol';
import { createRng } from './rng';

// ---------- Tuning ----------

/** Plane / rider feet height above sea level (m). */
export const PLANE_ALTITUDE = 450;
/** Plane ground speed (m/s). */
export const PLANE_SPEED = 32;
/** Freefall vertical speed when level (m/s) and when diving straight down. */
export const FREEFALL_MIN_FALL = 18;
export const FREEFALL_MAX_FALL = 55;
/** Freefall horizontal glide speed when level (m/s); diving keeps only a little of it. */
export const FREEFALL_GLIDE_SPEED = 22;
/** Parachute sink rate and horizontal glide speed (m/s). */
export const CHUTE_FALL = 6;
export const CHUTE_GLIDE_SPEED = 11;
/** Space below this height (above ground) does nothing, and the chute no longer auto-opens. */
export const MIN_DEPLOY_HEIGHT = 25;
/** Freefall becomes parachute automatically at this height above ground. */
export const AUTO_DEPLOY_HEIGHT = 90;
/** Gulag winners come back under a parachute from this height above ground. */
export const REDEPLOY_HEIGHT = 160;
/**
 * Space only opens the chute after this much freefall (s, MoveState.airTime since eject), so the Space press
 * that jumped from the plane doesn't open it straight away. airTime advances by input.dt in stepAir, so client
 * prediction and the server agree exactly.
 */
export const MIN_FREEFALL_BEFORE_DEPLOY = 0.4;

/** Endpoints sit this far from the island centre (× half), beyond any land. */
const ROUTE_REACH = 1.2;
/** Largest offset of the chord from the island centre (× half). */
const ROUTE_MAX_OFFSET = 0.38;
/** A route is accepted once it crosses at least this much land (× half); else the best candidate is used. */
const ROUTE_MIN_LAND = 1.1;
const ROUTE_CANDIDATES = 16;
/** Sample spacing along the route when measuring land (m). */
const ROUTE_SAMPLE = 4;
/** Auto-eject this many seconds before the last land on the route. */
const EJECT_MARGIN = 1.5;

/** How far below the plane a jumper appears (m), and how much of the plane's speed they keep. */
const EJECT_DROP = 3;
const EJECT_CARRY = 0.35;
/** Diving pitch factor: how much of the glide speed survives a straight-down dive. */
const DIVE_GLIDE_KEEP = 0.2;
/** Velocity smoothing rates (1/s). */
const FREEFALL_H_RATE = 1.6;
const FREEFALL_V_RATE = 1.8;
const CHUTE_H_RATE = 1.4;
/** Chute opening shock: how fast the fall speed bleeds off to CHUTE_FALL. */
const CHUTE_V_RATE = 2.5;
/** Looking down under the chute sinks a little faster (× CHUTE_FALL). */
const CHUTE_DIVE_EXTRA = 0.6;

const HALF_PI = Math.PI / 2;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const damp = (current: number, target: number, rate: number, dt: number) => target + (current - target) * dexp(-rate * dt);

// ---------- Plane route ----------

/** Route times (seconds from A) of the first and last land under a straight A→B line. */
function landSpan(island: Island, ax: number, az: number, bx: number, bz: number, speed: number) {
  const len = dhypot(bx - ax, bz - az);
  const n = Math.max(2, Math.ceil(len / ROUTE_SAMPLE));
  let first = -1, last = -1, land = 0;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    if (island.isLand(ax + (bx - ax) * f, az + (bz - az) * f)) {
      if (first < 0) first = i;
      last = i;
      land++;
    }
  }
  const step = len / n;
  return {
    landMetres: land * step,
    first: first < 0 ? null : (first * step) / speed,
    last: last < 0 ? null : (last * step) / speed,
  };
}

/**
 * Yaw (PlayerInput convention: 0 = north / -z, clockwise toward +x) of the direction (cos ang, sin ang):
 * sin(yaw) = cos(ang) and -cos(yaw) = sin(ang) give yaw = ang + π/2, wrapped to (-π, π].
 */
function yawOfAngle(ang: number): number {
  const y = ang + Math.PI / 2;
  return y > Math.PI ? y - 2 * Math.PI : y;
}

/** A random straight chord across the island (seeded) that crosses plenty of land. */
export function planPlaneRoute(island: Island, seed: number): PlaneRoute {
  const half = island.half;
  const rng = createRng((seed ^ 0x9e3779b1) >>> 0);
  const reach = half * ROUTE_REACH;
  let best: { ax: number; az: number; bx: number; bz: number; ang: number; land: ReturnType<typeof landSpan> } | null = null;
  for (let k = 0; k < ROUTE_CANDIDATES; k++) {
    const ang = rng() * Math.PI * 2;
    const off = (rng() * 2 - 1) * ROUTE_MAX_OFFSET * half;
    const dx = dcos(ang), dz = dsin(ang);
    // Chord centre, offset perpendicular to the direction so the endpoints stay `reach` from the centre line.
    const cx = -dz * off, cz = dx * off;
    const ax = cx - dx * reach, az = cz - dz * reach;
    const bx = cx + dx * reach, bz = cz + dz * reach;
    const land = landSpan(island, ax, az, bx, bz, PLANE_SPEED);
    if (land.first === null) continue;
    if (!best || land.landMetres > best.land.landMetres) best = { ax, az, bx, bz, ang, land };
    if (land.landMetres >= ROUTE_MIN_LAND * half) { best = { ax, az, bx, bz, ang, land }; break; }
  }
  const duration = (2 * reach) / PLANE_SPEED;
  if (!best) {
    // No land anywhere (degenerate island): fly west → east and open the doors over the middle.
    return {
      ax: -reach, az: 0, bx: reach, bz: 0, altitude: PLANE_ALTITUDE, speed: PLANE_SPEED, duration,
      doorsOpen: duration * 0.25, ejectAt: duration * 0.75, yaw: Math.PI / 2,
    };
  }
  const { ax, az, bx, bz, ang, land } = best;
  const doorsOpen = land.first!;
  const ejectAt = Math.max(doorsOpen + 1, land.last! - EJECT_MARGIN);
  return {
    ax, az, bx, bz,
    altitude: PLANE_ALTITUDE,
    speed: PLANE_SPEED,
    duration,
    doorsOpen,
    ejectAt: Math.min(ejectAt, duration),
    yaw: yawOfAngle(ang),
  };
}

/** Plane position (feet height of riders) and heading at route time t, clamped to [0, duration]. */
export function planeAt(route: PlaneRoute, t: number): Vec3 & { yaw: number } {
  const f = route.duration > 0 ? clamp(Number.isFinite(t) ? t : 0, 0, route.duration) / route.duration : 0;
  return {
    x: route.ax + (route.bx - route.ax) * f,
    y: route.altitude,
    z: route.az + (route.bz - route.az) * f,
    yaw: route.yaw,
  };
}

// ---------- Move states ----------

/** A rider aboard the plane at route time t (air 'plane'; the match keeps it at planeAt every tick). */
export function createPlaneMove(island: Island, route: PlaneRoute, t: number): MoveState {
  const p = planeAt(route, t);
  const s = createMoveState(island, p.x, p.z, p.yaw);
  s.y = p.y;
  s.peakY = p.y;
  s.takeoffY = p.y;
  s.grounded = false;
  s.swimming = false;
  s.air = 'plane';
  return s;
}

/** Plane → freefall just below the plane, inheriting a little of its forward speed. */
export function eject(s: MoveState, route: PlaneRoute): void {
  const fx = dsin(route.yaw), fz = -dcos(route.yaw);
  s.air = 'freefall';
  s.y -= EJECT_DROP;
  s.vx = fx * route.speed * EJECT_CARRY;
  s.vz = fz * route.speed * EJECT_CARRY;
  s.vy = -FREEFALL_MIN_FALL * 0.25;
  s.grounded = false;
  s.swimming = false;
  s.crouching = false;
  s.cover = null;
  s.leanX = s.leanZ = 0;
  s.sprinting = false;
  s.vault = null;
  s.airTime = 0;
  s.peakY = s.y;
  s.takeoffY = s.y;
}

/** A Gulag winner coming back under an open parachute REDEPLOY_HEIGHT above the ground at (x, z). */
export function createRedeployMove(island: Island, x: number, z: number, yaw: number): MoveState {
  const s = createMoveState(island, x, z, yaw);
  s.y = landingHeight(island, x, z, Infinity) + REDEPLOY_HEIGHT;
  s.peakY = s.y;
  s.takeoffY = s.y;
  s.vy = -CHUTE_FALL;
  s.grounded = false;
  s.swimming = false;
  s.air = 'parachute';
  return s;
}

/** Height the feet would land at (walkable surface below fromY, or the swimming height over water). */
function landingHeight(island: Island, x: number, z: number, fromY: number): number {
  return Math.max(island.surfaceAt(x, z, fromY), SWIM_FEET);
}

/** Feet height above whatever is directly below (ground, roof, bridge deck or water). */
export function heightAboveGround(island: Island, s: MoveState): number {
  return s.y - landingHeight(island, s.x, s.z, s.y);
}

// ---------- Air physics ----------

/**
 * Advance one input in freefall or under the parachute. Mutates `s`. Returns whether the player landed
 * (air becomes null; no fall damage) or the parachute opened on this step. No-op for other air phases.
 */
export function stepAir(island: Island, s: MoveState, input: PlayerInput, props: PropColliders | null = null): { landed: boolean; deployed: boolean } {
  const result = { landed: false, deployed: false };
  if (s.air !== 'freefall' && s.air !== 'parachute') return result;
  const dt = clamp(Number.isFinite(input.dt) ? input.dt : 0, 0, MAX_STEP_DT);
  const btn = input.buttons | 0;
  const held = (b: number) => (btn & b) !== 0;

  s.yaw = input.yaw;
  s.pitch = input.pitch;
  s.crouching = false;
  s.cover = null;
  s.leanX = s.leanZ = 0;
  s.sprinting = false;
  s.eyeHeight = STAND_EYE;

  // --- Deploy (Space after a short freefall, or automatically low down; never once too low to open) ---
  if (s.air === 'freefall') {
    const h = heightAboveGround(island, s);
    const manual = held(BTN.jump) && s.airTime >= MIN_FREEFALL_BEFORE_DEPLOY - 1e-9;
    if (h > MIN_DEPLOY_HEIGHT && (manual || h <= AUTO_DEPLOY_HEIGHT)) {
      s.air = 'parachute';
      result.deployed = true;
    }
  }

  // --- Wish direction (yaw-relative, horizontal) ---
  let fwd = 0, side = 0;
  if (held(BTN.forward)) fwd += 1;
  if (held(BTN.back)) fwd -= 1;
  if (held(BTN.right)) side += 1;
  if (held(BTN.left)) side -= 1;
  const sinY = dsin(s.yaw), cosY = dcos(s.yaw);
  let wx = sinY * fwd + cosY * side;
  let wz = -cosY * fwd + sinY * side;
  const wl = dhypot(wx, wz);
  if (wl > 0) { wx /= wl; wz /= wl; }

  // 0 = level (or looking up), 1 = looking straight down.
  const dive = clamp(-(Number.isFinite(s.pitch) ? s.pitch : 0) / HALF_PI, 0, 1);

  let glide: number, fall: number, hRate: number, vRate: number;
  if (s.air === 'freefall') {
    glide = FREEFALL_GLIDE_SPEED * (1 - (1 - DIVE_GLIDE_KEEP) * dive);
    fall = FREEFALL_MIN_FALL + (FREEFALL_MAX_FALL - FREEFALL_MIN_FALL) * dive;
    hRate = FREEFALL_H_RATE;
    vRate = FREEFALL_V_RATE;
  } else {
    glide = CHUTE_GLIDE_SPEED;
    fall = CHUTE_FALL * (1 + CHUTE_DIVE_EXTRA * dive);
    hRate = CHUTE_H_RATE;
    vRate = CHUTE_V_RATE;
  }
  s.vx = damp(s.vx, wx * glide, hRate, dt);
  s.vz = damp(s.vz, wz * glide, hRate, dt);
  s.vy = damp(s.vy, -fall, vRate, dt);

  let nx = s.x + s.vx * dt;
  let nz = s.z + s.vz * dt;
  let ny = s.y + s.vy * dt;

  // Building walls (same rule as stepMove): slide along whatever the body overlaps vertically.
  const solids = islandSolids(island);
  for (let iter = 0; iter < 2; iter++) {
    const p = solids.push(nx, nz, PLAYER_RADIUS, s.y + STEP_HEIGHT, s.y + STAND_HEIGHT);
    nx += p.x; nz += p.z;
  }

  // Island bounds (same as stepMove).
  const lim = island.half - 1;
  nx = clamp(nx, -lim, lim);
  nz = clamp(nz, -lim, lim);

  // --- Landing ---
  const from = Math.max(s.y, ny);
  const surface = Math.max(island.surfaceAt(nx, nz, from), props ? props.topAt(nx, nz, from + STEP_HEIGHT) : -Infinity);
  const water = surface < SWIM_FEET + 0.4;
  const ground = Math.max(surface, SWIM_FEET);
  if (ny <= ground) {
    s.x = nx; s.y = ground; s.z = nz;
    s.vx = 0; s.vy = 0; s.vz = 0;
    s.air = null;
    s.grounded = true;
    s.swimming = water;
    s.airTime = 0;
    s.peakY = ground;
    s.takeoffY = ground;
    s.vault = null;
    s.jumpBuffer = 0;
    result.landed = true;
    return result;
  }

  s.x = nx; s.y = ny; s.z = nz;
  s.grounded = false;
  s.swimming = false;
  s.airTime += dt;
  s.peakY = ny;
  s.takeoffY = ny;
  return result;
}
