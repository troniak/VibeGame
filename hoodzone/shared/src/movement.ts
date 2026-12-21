/**
 * Deterministic, THREE-free player movement for Kestrel Isle: walk / sprint / crouch / jump / vault / swim.
 * The authoritative server steps every player with this, and client prediction replays the same code,
 * so it must stay a pure function of (island, state, input, options).
 *
 * A faithful port of client/src/game/player.ts. Position is the feet.
 * Yaw: 0 = facing north (-z), increasing clockwise toward east (+x). Pitch: + looks up.
 */
import { stepAir } from './drop';
import type { Building, Island } from './island';
import { BTN, DOWNED_SPEED_SCALE } from './protocol';
import type { MoveOptions, MoveState, PlayerInput, Vec3 } from './protocol';

export const PLAYER_RADIUS = 0.35;
/** Body heights (feet to top of head) used for wall overlap and hitboxes. */
export const STAND_HEIGHT = 1.8;
export const CROUCH_HEIGHT = 1.25;
/** Eye heights above the feet. */
export const STAND_EYE = 1.65;
export const CROUCH_EYE = 1.1;
/** Step-up allowance; matches island.surfaceAt's 0.6 m. */
export const STEP_HEIGHT = 0.6;

export const WALK_SPEED = 4.6;
export const SPRINT_SPEED = 7.2;
export const CROUCH_SPEED = 2.4;
export const SWIM_SPEED = 2.6;
/** Speed multiplier while aiming down sights (not applied when swimming). */
export const ADS_SPEED_SCALE = 0.7;

export const GRAVITY = 22;
export const JUMP_SPEED = 6.6;
/** Jumps and vaults are still allowed this long after leaving the ground. */
export const COYOTE_TIME = 0.12;
/** Highest ledge (above the feet) that a vault can climb. */
export const VAULT_MAX = 1.6;
export const VAULT_TIME = 0.42;
/** Feet height while swimming (eye sits ~0.65 m above the water). */
export const SWIM_FEET = -1;
/** Largest input dt the simulation accepts (seconds). */
export const MAX_STEP_DT = 0.05;

const GROUND_CONTROL = 14;
const AIR_CONTROL = 2.5;
const EYE_RATE = 14;
const SNAP_DOWN = 0.45;

// ---------- Pure helpers (copied from client/src/game/math.ts so shared/ has no client imports) ----------

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function damp(current: number, target: number, rate: number, dt: number): number {
  return target + (current - target) * Math.exp(-rate * dt);
}

const smoothstep01 = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/** Fall damage (HP) for a drop height in metres; nothing up to `safe` metres. */
export function fallDamage(drop: number, safe = 8, perMetre = 6): number {
  return drop <= safe ? 0 : Math.round((drop - safe) * perMetre);
}

/** Push a circle (cx, cz, r) out of an axis-aligned rectangle; null when they do not overlap. */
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
  const left = cx - minX, right = maxX - cx, top = cz - minZ, bottom = maxZ - cz;
  const m = Math.min(left, right, top, bottom);
  if (m === left) return { x: minX - r, z: cz };
  if (m === right) return { x: maxX + r, z: cz };
  if (m === top) return { x: cx, z: minZ - r };
  return { x: cx, z: maxZ + r };
}

// ---------- API ----------

/** A player standing still on the walkable surface at (x, z). */
export function createMoveState(island: Island, x: number, z: number, yaw = 0): MoveState {
  const ground = island.surfaceAt(x, z, island.heightAt(x, z) + 1);
  const y = Math.max(ground, SWIM_FEET);
  return {
    x, y, z,
    vx: 0, vy: 0, vz: 0,
    yaw, pitch: 0,
    grounded: true,
    swimming: ground < SWIM_FEET + 0.4,
    crouching: false,
    sprinting: false,
    eyeHeight: STAND_EYE,
    airTime: 0,
    peakY: y,
    vault: null,
    air: null,
  };
}

export function eyePosition(s: MoveState): Vec3 {
  return { x: s.x, y: s.y + s.eyeHeight, z: s.z };
}

/** True when the caller's speed scale marks the player as downed (crawling, no jump / sprint / vault). */
export function isDownedScale(speedScale: number): boolean {
  return speedScale <= DOWNED_SPEED_SCALE;
}

/** Advance one input. Mutates `s`. Returns HP lost to a hard landing this step. */
export function stepMove(island: Island, s: MoveState, input: PlayerInput, opts: MoveOptions): { fallDamage: number } {
  // Phase 3: aboard the plane the match places the player; in the air drop.ts owns the physics.
  if (s.air === 'plane') return { fallDamage: 0 };
  if (s.air === 'freefall' || s.air === 'parachute') {
    stepAir(island, s, input);
    return { fallDamage: 0 };
  }
  const dt = clamp(Number.isFinite(input.dt) ? input.dt : 0, 0, MAX_STEP_DT);
  const btn = input.buttons | 0;
  const held = (b: number) => (btn & b) !== 0;
  const downed = isDownedScale(opts.speedScale);

  s.yaw = input.yaw;
  s.pitch = input.pitch;

  // --- Wish direction (yaw-relative, horizontal) ---
  let fwd = 0, side = 0;
  if (held(BTN.forward)) fwd += 1;
  if (held(BTN.back)) fwd -= 1;
  if (held(BTN.right)) side += 1;
  if (held(BTN.left)) side -= 1;
  const sinY = Math.sin(s.yaw), cosY = Math.cos(s.yaw);
  let wx = sinY * fwd + cosY * side;
  let wz = -cosY * fwd + sinY * side;
  const wl = Math.hypot(wx, wz);
  if (wl > 0) { wx /= wl; wz /= wl; }

  s.crouching = !s.swimming && (downed || held(BTN.crouch));
  s.sprinting = !downed && held(BTN.sprint) && fwd > 0 && !opts.ads && opts.canSprint && !s.crouching;

  let speed = s.swimming ? SWIM_SPEED : s.crouching ? CROUCH_SPEED : s.sprinting ? SPRINT_SPEED : WALK_SPEED;
  if (opts.ads && !s.swimming) speed *= ADS_SPEED_SCALE;
  speed *= Math.max(0, opts.speedScale);

  s.eyeHeight = damp(s.eyeHeight, s.crouching ? CROUCH_EYE : STAND_EYE, EYE_RATE, dt);

  const result = { fallDamage: 0 };

  // --- Vault in progress owns the position ---
  if (s.vault) {
    stepVault(s, dt);
    return result;
  }

  // --- Horizontal velocity: snappy on the ground / in water, limited air control ---
  const control = s.grounded || s.swimming ? GROUND_CONTROL : AIR_CONTROL;
  s.vx = damp(s.vx, wx * speed, control, dt);
  s.vz = damp(s.vz, wz * speed, control, dt);

  // --- Jump / vault ---
  if (!downed && held(BTN.jump) && (s.grounded || s.airTime < COYOTE_TIME || s.swimming)) {
    const vaulted = wl > 0 && tryVault(island.buildings, s, wx, wz);
    if (!vaulted && !s.swimming) {
      s.vy = JUMP_SPEED;
      s.grounded = false;
      s.airTime = 1;
    }
    if (s.vault) return result;
  }

  // --- Integrate ---
  if (!s.grounded) s.vy -= GRAVITY * dt;
  let nx = s.x + s.vx * dt;
  let nz = s.z + s.vz * dt;
  let ny = s.y + s.vy * dt;

  // Walls: buildings whose roof is out of step reach and that overlap the body vertically.
  const height = s.crouching ? CROUCH_HEIGHT : STAND_HEIGHT;
  const walls = island.buildings;
  for (let iter = 0; iter < 2; iter++) {
    for (const b of walls) {
      const top = b.y + b.h;
      if (top <= s.y + STEP_HEIGHT || b.y >= s.y + height) continue;
      if (Math.abs(nx - b.x) > b.w / 2 + PLAYER_RADIUS + 1 || Math.abs(nz - b.z) > b.d / 2 + PLAYER_RADIUS + 1) continue;
      const p = pushCircleOutOfRect(nx, nz, PLAYER_RADIUS, b.x - b.w / 2, b.z - b.d / 2, b.x + b.w / 2, b.z + b.d / 2);
      if (p) { nx = p.x; nz = p.z; }
    }
  }

  // Island bounds.
  const lim = island.half - 1;
  nx = clamp(nx, -lim, lim);
  nz = clamp(nz, -lim, lim);

  // Ground (terrain, bridge decks, roofs within step reach).
  const fromY = Math.max(s.y, ny);
  let ground = island.surfaceAt(nx, nz, fromY);
  const water = ground < SWIM_FEET + 0.4;
  if (water) ground = Math.max(ground, SWIM_FEET);

  if (ny <= ground) {
    if (!s.grounded && !water) result.fallDamage = fallDamage(s.peakY - ground);
    ny = ground;
    s.vy = 0;
    s.grounded = true;
  } else if (s.grounded && ny - ground < SNAP_DOWN && s.vy <= 0) {
    ny = ground;
    s.vy = 0;
  } else {
    if (s.grounded) s.peakY = s.y;
    s.grounded = false;
  }
  // Swimming only once the feet reach the water (player.ts set this from the surface alone, which left a
  // player who walked off a high ledge over water hovering at the ledge height).
  s.swimming = water && ny <= ground;
  if (s.swimming) { s.grounded = true; s.peakY = ny; }

  if (s.grounded) { s.airTime = 0; s.peakY = ny; }
  else { s.airTime += dt; s.peakY = Math.max(s.peakY, ny); }

  s.x = nx; s.y = ny; s.z = nz;
  return result;
}

/** Jump while moving into a building whose roof is <= VAULT_MAX above the feet climbs onto it. */
function tryVault(walls: Building[], s: MoveState, dx: number, dz: number): boolean {
  const probeX = s.x + dx * (PLAYER_RADIUS + 0.45);
  const probeZ = s.z + dz * (PLAYER_RADIUS + 0.45);
  let best: Building | null = null;
  for (const b of walls) {
    const top = b.y + b.h;
    const rise = top - s.y;
    if (rise <= STEP_HEIGHT * 0.5 || rise > VAULT_MAX) continue;
    if (Math.abs(probeX - b.x) <= b.w / 2 + PLAYER_RADIUS && Math.abs(probeZ - b.z) <= b.d / 2 + PLAYER_RADIUS) {
      if (!best || top > best.y + best.h) best = b;
    }
  }
  if (!best) return false;
  const top = best.y + best.h;
  const tx = clamp(s.x + dx * (PLAYER_RADIUS + 0.9), best.x - best.w / 2 + PLAYER_RADIUS, best.x + best.w / 2 - PLAYER_RADIUS);
  const tz = clamp(s.z + dz * (PLAYER_RADIUS + 0.9), best.z - best.d / 2 + PLAYER_RADIUS, best.z + best.d / 2 - PLAYER_RADIUS);
  for (const b of walls) {
    if (b === best) continue;
    if (b.y + b.h > top + STEP_HEIGHT && Math.abs(tx - b.x) < b.w / 2 + PLAYER_RADIUS && Math.abs(tz - b.z) < b.d / 2 + PLAYER_RADIUS) return false;
  }
  s.vault = { t: 0, fromX: s.x, fromY: s.y, fromZ: s.z, toX: tx, toY: top, toZ: tz };
  s.vx = 0; s.vy = 0; s.vz = 0;
  return true;
}

function stepVault(s: MoveState, dt: number): void {
  const v = s.vault!;
  v.t += dt / VAULT_TIME;
  const up = smoothstep01(v.t / 0.6);
  const across = smoothstep01((v.t - 0.3) / 0.7);
  s.x = v.fromX + (v.toX - v.fromX) * across;
  s.y = v.fromY + (v.toY + 0.02 - v.fromY) * up;
  s.z = v.fromZ + (v.toZ - v.fromZ) * across;
  if (v.t >= 1) {
    s.x = v.toX; s.y = v.toY; s.z = v.toZ;
    s.vault = null;
    s.grounded = true;
    s.peakY = s.y;
  }
}
