/**
 * Taking cover: press the cover key next to a wall to hug it, sidle along it, and lean around its end or rise over
 * its top while aiming or firing. THREE-free and deterministic: the server, client prediction (movement.ts) and
 * offline practice (client/src/game/player.ts) all step this same code.
 *
 * A side peek moves the head and torso, not the feet: `leanX/leanZ` is the horizontal offset of the eye. Shots start
 * there, and combat.ts tilts the hitbox by it, so whatever can shoot from behind the wall can also be shot.
 */
import type { PropColliders } from './colliders';
import { dcos, dexp, dsin } from './detmath';
import type { SolidSet } from './solids';

/** -1 / 1: around the left / right end (as seen facing the wall). 2: over the top. 0: tucked in. */
export type CoverPeek = -1 | 0 | 1 | 2;

/** Never mutated: every step replaces it, so MoveState copies may share it. */
export interface CoverState {
  /** Horizontal unit normal, from the wall toward the player. */
  readonly nx: number; readonly nz: number;
  /** Body centre to the wall face (m). */
  readonly dist: number;
  /** Low enough to shoot over: the player ducks unless peeking. */
  readonly low: boolean;
  /** The peek that aiming or firing would make right now (0 = none, or looking away from the wall). */
  readonly can: CoverPeek;
  readonly peek: CoverPeek;
}

export interface CoverBody {
  cover: CoverState | null;
  /** The cover key was down last step (it acts once per press). */
  coverHeld: boolean;
  leanX: number; leanZ: number;
}

export interface CoverWorld { solids: SolidSet; props: PropColliders | null }

export interface CoverIntent {
  x: number; y: number; z: number; yaw: number; eyeHeight: number;
  /** Cover key held. */
  key: boolean;
  /** On foot, standing on something and not downed or vaulting. */
  allowed: boolean;
  jump: boolean;
  /** Aiming, firing, or only just stopped. */
  aim: boolean;
  /** Crouch key held: peek around the side at crouch height rather than over the top. */
  crouch: boolean;
  /** Unit wish direction, or 0, 0. */
  wx: number; wz: number;
}

/** After a peek starts the weapon takes this long to clear the wall before it can fire. */
export const PEEK_TO_FIRE = 0.18;
/** The farthest the eye leans sideways out of cover (m). */
export const MAX_LEAN = 0.65;

const RADIUS = 0.35;          // movement.ts PLAYER_RADIUS (importing it would be circular)
const STAND_EYE = 1.65;
const CROUCH_EYE = 1.1;
/** Walls are felt at this height, so anything taller (from a 0.85 m road barrier up) is cover. */
const PROBE_Y = 0.75;
/** A wall whose top is under this is low cover. */
const LOW_Y = 1.5;
const REACH = RADIUS + 0.65;
const PROBE_SIDE = 0.12;
/** Share of the measured change of direction taken per step. */
const TURN = 0.45;
const DIRECTIONS = 16;
/** Sidling stops this far before the end of the wall. */
const EDGE_STOP = 0.15;
/** Farthest wall end (m, sideways) that can be leaned around, and how far past it the eye goes. */
const EDGE_STEP = 0.1;
const EDGE_STEPS = 5;
const EDGE_CLEAR = 0.15;
/** Leaning past the end must open at least this much view. */
const VIEW_CLEAR = 1.2;
/** Looking less than this much toward the wall needs no peek. */
const FACING = 0.1;
/** Walking away from the wall more directly than this leaves cover. */
const LEAVE = 0.8;
const LEAN_RATE = 14;

const origin = { x: 0, y: 0, z: 0 };
const dir = { x: 0, y: 0, z: 0 };

/** Distance to the nearest building or prop along a horizontal ray; Infinity when clear. */
function ray(w: CoverWorld, x: number, y: number, z: number, dx: number, dz: number, max: number): number {
  origin.x = x; origin.y = y; origin.z = z;
  dir.x = dx; dir.y = 0; dir.z = dz;
  const a = w.solids.raycast(origin, dir, max);
  const b = w.props ? w.props.raycast(origin, dir, a ?? max) : null;
  return b ?? a ?? Infinity;
}

interface Wall { nx: number; nz: number; dist: number }

/** The wall face in front of the body along -n, with its exact normal; null when there is none in reach. */
function probe(w: CoverWorld, x: number, y: number, z: number, nx: number, nz: number): Wall | null {
  const h = y + PROBE_Y, tx = nz, tz = -nx;
  const mid = ray(w, x, h, z, -nx, -nz, REACH);
  if (mid === Infinity) return null;
  const a = ray(w, x - tx * PROBE_SIDE, h, z - tz * PROBE_SIDE, -nx, -nz, REACH);
  const b = ray(w, x + tx * PROBE_SIDE, h, z + tz * PROBE_SIDE, -nx, -nz, REACH);
  const d = b - a;
  // A big difference is the end of the wall or an inside corner, not its slant.
  if (!(Math.abs(d) < PROBE_SIDE * 2)) return { nx, nz, dist: mid };
  const mx = nx * PROBE_SIDE * 2 + tx * d, mz = nz * PROBE_SIDE * 2 + tz * d;
  const l = Math.sqrt(mx * mx + mz * mz);
  const ux = mx / l, uz = mz / l;
  return { nx: ux, nz: uz, dist: mid * (ux * nx + uz * nz) };
}

/**
 * Ease from the last normal to the measured one. Around a trunk the surface under the ray turns about twice as far as
 * the body needs to, so taking it whole overshoots further every step until the ray misses.
 */
function turnToward(was: CoverState, m: Wall | null): Wall | null {
  if (!m) return null;
  const x = was.nx + (m.nx - was.nx) * TURN, z = was.nz + (m.nz - was.nz) * TURN;
  const l = Math.sqrt(x * x + z * z);
  return { nx: x / l, nz: z / l, dist: m.dist };
}

/** The nearest wall in reach, preferring the one being looked at. */
function findWall(w: CoverWorld, i: CoverIntent): Wall | null {
  const lx = dsin(i.yaw), lz = -dcos(i.yaw);
  let best = Infinity, bx = 0, bz = 0;
  for (let k = 0; k < DIRECTIONS; k++) {
    const a = i.yaw + (k * 2 * Math.PI) / DIRECTIONS;
    const dx = dsin(a), dz = -dcos(a);
    const t = ray(w, i.x, i.y + PROBE_Y, i.z, dx, dz, REACH);
    if (t === Infinity) continue;
    const cost = t - 0.25 * (dx * lx + dz * lz);
    if (cost < best) { best = cost; bx = dx; bz = dz; }
  }
  return best === Infinity ? null : probe(w, i.x, i.y, i.z, -bx, -bz);
}

/** Lean (m) that clears the end of the wall on one side with a view along the look direction, or 0. */
function sideLean(w: CoverWorld, i: CoverIntent, c: Wall, side: -1 | 1, eye: number, lx: number, lz: number): number {
  const tx = c.nz * side, tz = -c.nx * side;
  for (let k = 1; k <= EDGE_STEPS; k++) {
    const o = k * EDGE_STEP;
    if (ray(w, i.x + tx * o, eye, i.z + tz * o, -c.nx, -c.nz, REACH) !== Infinity) continue;
    const lean = o + EDGE_CLEAR;
    // Never through a side wall, and not onto a view that is still blocked.
    if (ray(w, i.x, eye, i.z, tx, tz, lean + EDGE_CLEAR) !== Infinity) return 0;
    return ray(w, i.x + tx * lean, eye, i.z + tz * lean, lx, lz, VIEW_CLEAR) === Infinity ? lean : 0;
  }
  return 0;
}

/** Enter, follow and leave cover, and ease the lean. Returns true on the step a peek starts. */
export function stepCover(w: CoverWorld, b: CoverBody, i: CoverIntent, dt: number): boolean {
  const pressed = i.key && !b.coverHeld;
  b.coverHeld = i.key;
  const was = b.cover;
  let wall: Wall | null = null;
  if (i.allowed && !i.jump) {
    if (!was) wall = pressed ? findWall(w, i) : null;
    else if (!pressed && i.wx * was.nx + i.wz * was.nz < LEAVE) wall = turnToward(was, probe(w, i.x, i.y, i.z, was.nx, was.nz));
  }

  let tx = 0, tz = 0;
  if (!wall) b.cover = null;
  else {
    const low = ray(w, i.x, i.y + LOW_Y, i.z, -wall.nx, -wall.nz, REACH) === Infinity;
    const lx = dsin(i.yaw), lz = -dcos(i.yaw);
    let can: CoverPeek = 0, lean = 0;
    if (-(lx * wall.nx + lz * wall.nz) > FACING) {
      if (!low || i.crouch) {
        const eye = i.y + (low || i.crouch ? CROUCH_EYE : STAND_EYE);
        const right = sideLean(w, i, wall, 1, eye, lx, lz), left = sideLean(w, i, wall, -1, eye, lx, lz);
        // Both ends in reach (a tree, a pillar): stay on the side already used, else the shorter lean.
        if (right && left) can = was && (was.peek === 1 || was.peek === -1) ? was.peek : right <= left ? 1 : -1;
        else can = right ? 1 : left ? -1 : 0;
        lean = can === 1 ? right : can === -1 ? left : 0;
      }
      if (!can && low) can = 2;
    }
    const peek = i.aim ? can : 0;
    b.cover = { nx: wall.nx, nz: wall.nz, dist: wall.dist, low, can, peek };
    if (peek === 1 || peek === -1) { tx = wall.nz * peek * lean; tz = -wall.nx * peek * lean; }
  }

  if (tx !== 0 || tz !== 0 || b.leanX !== 0 || b.leanZ !== 0) {
    const k = dexp(-LEAN_RATE * dt);
    b.leanX = tx + (b.leanX - tx) * k;
    b.leanZ = tz + (b.leanZ - tz) * k;
    const l = Math.sqrt(b.leanX * b.leanX + b.leanZ * b.leanZ);
    if (l < 0.005) b.leanX = b.leanZ = 0;
    else {
      // The body can move while the lean eases out: keep the eye on this side of any wall.
      const free = ray(w, i.x, i.y + i.eyeHeight, i.z, b.leanX / l, b.leanZ / l, l + 0.1) - 0.1;
      if (free < l) { const s = Math.max(0, free) / l; b.leanX *= s; b.leanZ *= s; }
    }
  }
  return b.cover !== null && b.cover.peek !== 0 && (was === null || was.peek === 0);
}

/** Velocity in cover: along the wall at `speed`, never past its end, held against the face. */
export function coverVelocity(w: CoverWorld, c: CoverState, i: CoverIntent, speed: number): { x: number; z: number } {
  const tx = c.nz, tz = -c.nx;
  const along = i.wx * tx + i.wz * tz;
  let v = Math.abs(along) > 0.3 ? (along > 0 ? speed : -speed) : 0;
  if (v !== 0) {
    const o = v > 0 ? EDGE_STOP : -EDGE_STOP;
    if (ray(w, i.x + tx * o, i.y + PROBE_Y, i.z + tz * o, -c.nx, -c.nz, REACH) === Infinity) v = 0;
  }
  const pull = Math.min(3, Math.max(0, c.dist - RADIUS - 0.02) * 10);
  return { x: tx * v - c.nx * pull, z: tz * v - c.nz * pull };
}

/** HUD hint while in cover. */
export function coverPrompt(c: CoverState): string {
  if (c.peek === 0) {
    if (c.can === 2) return '[RMB] Peek over';
    if (c.can !== 0) return `[RMB] Peek ${c.can > 0 ? 'right' : 'left'}`;
  }
  return '[V] Leave cover';
}
