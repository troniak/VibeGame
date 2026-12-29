/**
 * Deterministic, THREE-free player movement for Kestrel Isle: walk / sprint / crouch / jump / vault / swim.
 * The authoritative server steps every player with this, and client prediction replays the same code,
 * so it must stay a pure function of (island, state, input, options).
 *
 * A faithful port of client/src/game/player.ts (ledge vault, mid-air mantle, slope-limited ground sticking,
 * prop colliders). Position is the feet. Props (trees, rocks, crates) come from shared/src/colliders.ts;
 * the server and client prediction must pass the same set.
 * Yaw: 0 = facing north (-z), increasing clockwise toward east (+x). Pitch: + looks up.
 */
import { stepAir } from './drop';
import type { PropColliders } from './colliders';
import { coverVelocity, PEEK_TO_FIRE, stepCover, type CoverIntent } from './cover';
import type { Island } from './island';
import { islandSolids, type SolidSet } from './solids';
import { BTN, DOWNED_SPEED_SCALE } from './protocol';
import type { MoveOptions, MoveState, PlayerInput, Vec3 } from './protocol';
import { dcos, dexp, dhypot, dsin } from './detmath';

export const PLAYER_RADIUS = 0.35;
/** Body heights (feet to top of head) used for wall overlap and hitboxes. */
export const STAND_HEIGHT = 1.8;
export const CROUCH_HEIGHT = 1.25;
/** Eye heights above the feet. */
export const STAND_EYE = 1.65;
export const CROUCH_EYE = 1.1;
/** Step-up allowance; matches island.surfaceAt's 0.6 m. */
export const STEP_HEIGHT = 0.6;
/** After a sprint the weapon takes this long to come up before it can fire. */
export const SPRINT_TO_FIRE = 0.15;
/** Sprinting resumes this long after the trigger is released (longer than SPRINT_TO_FIRE, so a quick tap still fires). */
export const FIRE_TO_SPRINT = 0.35;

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

/** Smaller rises are just walked / stepped over. */
const VAULT_MIN = STEP_HEIGHT * 0.5;
/** How far ahead of the feet a ledge edge can be grabbed. */
const VAULT_REACH = PLAYER_RADIUS + 0.5;
/** Seconds a jump stays "live" after release for a mid-air mantle. */
export const JUMP_BUFFER = 0.25;
/** Steepest downhill the controller stays glued to while walking: tan(50 deg) (frame-rate independent). */
const MAX_STICK_SLOPE = 1.19175359259421;
const STICK_EPS = 0.02;

const GROUND_CONTROL = 14;
const AIR_CONTROL = 2.5;
const EYE_RATE = 14;

// ---------- Pure helpers (copied from client/src/game/math.ts so shared/ has no client imports) ----------

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function damp(current: number, target: number, rate: number, dt: number): number {
  return target + (current - target) * dexp(-rate * dt);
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
    takeoffY: y,
    jumpBuffer: 0,
    sprintLock: 0,
    gunDelay: 0,
    queuedShot: false,
    cover: null,
    coverHeld: false,
    leanX: 0,
    leanZ: 0,
    vault: null,
    air: null,
  };
}

export function eyePosition(s: MoveState): Vec3 {
  return { x: s.x + s.leanX, y: s.y + s.eyeHeight, z: s.z + s.leanZ };
}

/**
 * The buttons as the weapon sees them after stepMove: no trigger while the weapon is still coming up from a sprint
 * or out of cover,
 * then a trigger pull even if a quick tap was released meanwhile. Server and client both fire from this.
 */
export function weaponButtons(s: MoveState, buttons: number): number {
  if (s.gunDelay > 0) return buttons & ~BTN.fire;
  return s.queuedShot ? buttons | BTN.fire : buttons;
}

/** True when the caller's speed scale marks the player as downed (crawling, no jump / sprint / vault). */
export function isDownedScale(speedScale: number): boolean {
  return speedScale <= DOWNED_SPEED_SCALE;
}

function countDown(t: number, dt: number): number {
  return t - dt > 1e-6 ? t - dt : 0;
}

/** Walkable height at (x, z): island surface (terrain, decks, roofs) or a standable prop top, both <= fromY + step. */
function surface(island: Island, props: PropColliders | null, x: number, z: number, fromY: number): number {
  const y = island.surfaceAt(x, z, fromY);
  if (!props) return y;
  const t = props.topAt(x, z, fromY + STEP_HEIGHT);
  return t > y ? t : y;
}

/** Lowest underside over the body at or above `fromY`: floors, roofs, container tops. */
function ceiling(solids: SolidSet, props: PropColliders | null, x: number, z: number, fromY: number): number {
  const r = PLAYER_RADIUS * 0.9, y = solids.ceilingAt(x, z, r, fromY);
  return props ? Math.min(y, props.ceilingAt(x, z, r, fromY)) : y;
}

/**
 * Advance one input. Mutates `s`. Returns HP lost to a hard landing this step.
 * `props`: static world props (trees, rocks, crates); null = buildings and terrain only.
 */
export function stepMove(
  island: Island, s: MoveState, input: PlayerInput, opts: MoveOptions, props: PropColliders | null = null,
): { fallDamage: number } {
  // Phase 3: aboard the plane the match places the player; in the air drop.ts owns the physics.
  if (s.air === 'plane') return { fallDamage: 0 };
  if (s.air === 'freefall' || s.air === 'parachute') {
    stepAir(island, s, input, props);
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
  const sinY = dsin(s.yaw), cosY = dcos(s.yaw);
  let wx = sinY * fwd + cosY * side;
  let wz = -cosY * fwd + sinY * side;
  const wl = dhypot(wx, wz);
  if (wl > 0) { wx /= wl; wz /= wl; }

  const solids = islandSolids(island);
  const fire = !downed && held(BTN.fire);

  // --- Cover: hug the wall, peek while aiming or firing (and for a moment after the last shot) ---
  const cw = { solids, props };
  const intent: CoverIntent = {
    x: s.x, y: s.y, z: s.z, yaw: s.yaw, eyeHeight: s.eyeHeight,
    key: held(BTN.cover), allowed: s.grounded && !s.swimming && !downed && !s.vault, jump: held(BTN.jump),
    aim: opts.ads || fire || s.queuedShot || s.sprintLock > 0, crouch: held(BTN.crouch), wx, wz,
  };
  if (stepCover(cw, s, intent, dt)) s.gunDelay = Math.max(s.gunDelay, PEEK_TO_FIRE);
  const ducked = s.cover?.low ? s.cover.peek !== 2 : held(BTN.crouch);

  // Stay crouched while something overhead leaves no room to stand.
  const lowRoof = s.crouching && ceiling(solids, props, s.x, s.z, s.y + CROUCH_HEIGHT - 0.05) < s.y + STAND_HEIGHT;
  s.crouching = !s.swimming && (downed || ducked || lowRoof);
  s.sprinting = !downed && held(BTN.sprint) && fwd > 0 && !opts.ads && opts.canSprint && !s.crouching && !s.cover;

  // --- Firing interrupts the sprint; it resumes by itself while the key stays held ---
  s.sprintLock = fire ? FIRE_TO_SPRINT : countDown(s.sprintLock, dt);
  if (s.sprintLock > 0) s.sprinting = false;
  if (s.gunDelay <= 0) s.queuedShot = false; // had its step
  s.gunDelay = s.sprinting ? SPRINT_TO_FIRE : countDown(s.gunDelay, dt);
  if (fire && s.gunDelay > 0) s.queuedShot = true;

  let speed = s.swimming ? SWIM_SPEED : s.crouching || s.cover ? CROUCH_SPEED : s.sprinting ? SPRINT_SPEED : WALK_SPEED;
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
  // A released ground walk must not coast over a ledge while packets catch up.
  // Jump takeoff, airborne steering, water and vault momentum keep their rules.
  if (dt > 0 && s.grounded && !s.swimming && wl === 0 && !held(BTN.jump)) s.vx = s.vz = 0;
  if (s.cover) {
    const v = coverVelocity(cw, s.cover, intent, speed);
    s.vx = v.x; s.vz = v.z;
  }

  // --- Jump / vault ---
  const jump = !downed && held(BTN.jump);
  s.jumpBuffer = jump ? JUMP_BUFFER : Math.max(0, s.jumpBuffer - dt);
  if (jump && (s.grounded || s.airTime < COYOTE_TIME || s.swimming)) {
    const vaulted = wl > 0 && tryVault(island, props, s, wx, wz, false);
    if (!vaulted && !s.swimming) {
      s.vy = JUMP_SPEED;
      s.grounded = false;
      s.airTime = 1;
    }
    if (s.vault) return result;
  } else if (!downed && !s.grounded && !s.swimming && wl > 0 && s.jumpBuffer > 0) {
    // Mid-air mantle: holding (or just having released) jump while pushing into a ledge.
    if (tryVault(island, props, s, wx, wz, true)) return result;
  }

  // --- Integrate ---
  if (!s.grounded) s.vy -= GRAVITY * dt;
  let nx = s.x + s.vx * dt;
  let nz = s.z + s.vz * dt;
  let ny = s.y + s.vy * dt;

  // Walls, doors' edges, furniture: building solids taller than a step that overlap the body vertically.
  const height = s.crouching ? CROUCH_HEIGHT : STAND_HEIGHT;
  for (let iter = 0; iter < 2; iter++) {
    const p = solids.push(nx, nz, PLAYER_RADIUS, s.y + STEP_HEIGHT, s.y + height);
    nx += p.x; nz += p.z;
    // Props taller than a step: tree trunks, crates, rocks. Slides like the building walls.
    if (props) {
      const push = props.overlapCircle(nx, nz, PLAYER_RADIUS, s.y + STEP_HEIGHT, s.y + height);
      nx += push.x; nz += push.z;
    }
  }

  // Island bounds.
  const lim = island.half - 1;
  nx = clamp(nx, -lim, lim);
  nz = clamp(nz, -lim, lim);

  // Ceilings: a jump stops where the head meets the floor above.
  if (ny > s.y) {
    const top = ceiling(solids, props, nx, nz, s.y + height - 0.05) - height;
    if (ny > top) { ny = Math.max(s.y, top); s.vy = Math.min(s.vy, 0); }
  }

  // Ground (terrain, bridge decks, floors and roofs within step reach).
  const fromY = Math.max(s.y, ny);
  let ground = surface(island, props, nx, nz, fromY);
  const water = ground < SWIM_FEET + 0.4;
  if (water) ground = Math.max(ground, SWIM_FEET);

  if (ny <= ground) {
    if (!s.grounded && !water) result.fallDamage = fallDamage(s.peakY - ground);
    ny = ground;
    s.vy = 0;
    s.grounded = true;
  } else if (s.grounded && s.vy <= 0
    && s.y - ground <= dhypot(nx - s.x, nz - s.z) * MAX_STICK_SLOPE + STICK_EPS) {
    // Stick to the ground when walking downhill: the allowed drop scales with the horizontal distance
    // covered this step, so it is a slope limit and independent of the frame rate (was a fixed 0.45 m).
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

  if (s.grounded) { s.airTime = 0; s.peakY = ny; s.takeoffY = ny; }
  else { s.airTime += dt; s.peakY = Math.max(s.peakY, ny); }

  s.x = nx; s.y = ny; s.z = nz;
  return result;
}

/**
 * Jump while moving into a ledge climbs onto it. Probes ahead for any walkable surface (terrain, bridge
 * deck, roof, standable prop) whose top is VAULT_MIN..VAULT_MAX above the feet; in the air the ledge may
 * be at most VAULT_MAX above the take-off height, so a jump helps timing, not reach. The landing spot
 * needs a roughly level top and standing headroom. Port of Player.tryVault.
 */
function tryVault(island: Island, props: PropColliders | null, s: MoveState, dx: number, dz: number, airborne: boolean): boolean {
  const solids = islandSolids(island);
  const feet = s.y;
  const takeoff = s.takeoffY;
  const maxTop = (airborne ? Math.min(feet, takeoff) : feet) + VAULT_MAX;
  const minTop = feet + (airborne ? 0.05 : VAULT_MIN);
  const height = s.crouching ? CROUCH_HEIGHT : STAND_HEIGHT;
  // Highest walkable surface at (x, z) that is no higher than maxTop (terrain always counts).
  const surf = (x: number, z: number) => surface(island, props, x, z, maxTop - STEP_HEIGHT);
  // A building wall (or prop: tree trunk, big rock) too tall to vault, beside the head and shoulders. Floors
  // and roofs overhead do not count here: the headroom checks below handle them.
  const bandTop = Math.max(feet + height, maxTop + 0.1);
  const blocked = (x: number, z: number) => solids.blocks(x, z, PLAYER_RADIUS * 0.5, maxTop + 0.01, bandTop)
    || (props !== null && props.blocksCircle(x, z, PLAYER_RADIUS * 0.5, maxTop + 0.01, bandTop));

  // 1. Find the ledge edge. (Integer step counts so every engine probes the same points.)
  let edgeD = -1, top = 0;
  for (let i = 0; ; i++) {
    const d = 0.1 + i * 0.05;
    if (d > VAULT_REACH + 1e-6) break;
    const x = s.x + dx * d, z = s.z + dz * d;
    if (blocked(x, z)) return false;
    const y = surf(x, z);
    if (y > maxTop) return false; // terrain rising past reach
    if (y >= minTop) { edgeD = d; top = y; break; }
  }
  if (edgeD < 0) return false;
  // A small prop (crate, cache, rock) is the ledge: its top may be shorter than the usual landing distance,
  // so the vault lands on the far end of the top instead of failing as a "thin wall".
  const propLedge = props !== null && props.topAt(s.x + dx * edgeD, s.z + dz * edgeD, maxTop) >= top - 1e-6;

  // 2. Landing spot a body-width past the edge; everything in between must be clear and level-ish.
  let landD = Math.max(edgeD + PLAYER_RADIUS + 0.15, PLAYER_RADIUS + 0.9);
  let landY = top;
  let lastOnTop = -1;
  for (let i = 0; ; i++) {
    const d = edgeD + i * 0.1;
    if (d > landD + 1e-6) break;
    const x = s.x + dx * d, z = s.z + dz * d;
    if (blocked(x, z)) return false;
    const y = surf(x, z);
    if (y > maxTop || y < top - STEP_HEIGHT) { // too high, or a thin wall / gap
      if (!propLedge || y > maxTop || lastOnTop < edgeD + 0.1) return false;
      landD = lastOnTop;
      break;
    }
    if (solids.blocks(x, z, PLAYER_RADIUS * 0.5, y + STEP_HEIGHT, y + height)) return false; // no headroom
    landY = y;
    lastOnTop = d;
  }
  const tx = s.x + dx * landD, tz = s.z + dz * landD;
  if (landY < minTop - 0.05) return false;

  // 3. Headroom above the landing spot: nothing walkable between the step and the head.
  const lim = island.half - 1;
  if (Math.abs(tx) > lim || Math.abs(tz) > lim) return false;
  if (surface(island, props, tx, tz, landY + height - STEP_HEIGHT) > landY + STEP_HEIGHT) return false;
  if (props && props.blocksCircle(tx, tz, PLAYER_RADIUS, landY + STEP_HEIGHT, landY + height)) return false;
  if (solids.blocks(tx, tz, PLAYER_RADIUS, landY + STEP_HEIGHT, landY + height)) return false;

  s.vault = { t: 0, fromX: s.x, fromY: s.y, fromZ: s.z, toX: tx, toY: landY, toZ: tz };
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
    s.takeoffY = s.y;
    s.airTime = 0;
    s.jumpBuffer = 0;
  }
}
