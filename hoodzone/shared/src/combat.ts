/**
 * Authoritative combat helpers (THREE-free): player hitboxes, lag-compensation history, ray tests against
 * hitboxes and Kestrel Isle (terrain, bridges, buildings), pellet cones, spread and armor-first damage.
 * Mirrors the Phase 1 client rules in client/src/game/weapons.ts.
 */
import type { PropColliders } from './colliders';
import type { Island } from './island';
import { islandSolids } from './solids';
import { MAX_REWIND_MS, TICK_RATE, type Hitbox, type RayHit, type Vec3 } from './protocol';
import type { WeaponDef } from './weapons';
import { dcos, dhypot3, dsin } from './detmath';

const DEG = Math.PI / 180;

// ---------- Hitbox geometry (metres above the feet) ----------
export const HITBOX = {
  radius: 0.4,
  /** Standing: body capsule up to the shoulders, head sphere on top (overall ~1.8 m). */
  standBodyTop: 1.4,
  standHeadY: 1.6,
  /** Crouching: overall ~1.25 m. */
  crouchBodyTop: 0.88,
  crouchHeadY: 1.08,
  headRadius: 0.22,
  /** Downed (lying): low shape about 0.6 m tall, no head. Hitbox carries no yaw, so it is a round footprint. */
  downedHeight: 0.6,
  downedRadius: 0.7,
} as const;

/** Lag compensation history: the hitbox set of each recent tick, in a ring buffer. */
export class HitboxHistory {
  private readonly ticks: number[];
  private readonly sets: Hitbox[][];
  private head = -1;
  private count = 0;

  constructor(private readonly maxTicks: number) {
    const n = Math.max(1, Math.floor(maxTicks));
    this.ticks = new Array<number>(n).fill(0);
    this.sets = new Array<Hitbox[]>(n).fill([]);
  }

  record(tick: number, boxes: Hitbox[]): void {
    const copy = boxes.map(b => ({ ...b }));
    const n = this.ticks.length;
    if (this.count > 0 && this.ticks[this.head] === tick) {
      this.sets[this.head] = copy;
      return;
    }
    this.head = (this.head + 1) % n;
    this.ticks[this.head] = tick;
    this.sets[this.head] = copy;
    this.count = Math.min(n, this.count + 1);
  }

  /** The nearest recorded set at or before `tick`; the oldest set when `tick` predates the history. */
  at(tick: number): Hitbox[] {
    if (this.count === 0) return [];
    const n = this.ticks.length;
    let best = -1;
    let oldest = this.head;
    for (let i = 0; i < this.count; i++) {
      const idx = (this.head - i + n) % n;
      oldest = idx;
      if (this.ticks[idx] <= tick && (best < 0 || this.ticks[idx] > this.ticks[best])) best = idx;
    }
    return this.sets[best >= 0 ? best : oldest];
  }
}

// ---------- Primitive ray tests (dir must be unit length) ----------

function raySphere(o: Vec3, d: Vec3, cx: number, cy: number, cz: number, r: number): number | null {
  const ox = o.x - cx, oy = o.y - cy, oz = o.z - cz;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const c = ox * ox + oy * oy + oz * oz - r * r;
  if (c <= 0) return 0;
  if (b > 0) return null;
  const disc = b * b - c;
  if (disc < 0) return null;
  return -b - Math.sqrt(disc);
}

/** Vertical infinite cylinder (axis through cx,cz) restricted to y in [y0, y1]; side wall only. */
function rayCylinderSide(o: Vec3, d: Vec3, cx: number, cz: number, r: number, y0: number, y1: number): number | null {
  const ox = o.x - cx, oz = o.z - cz;
  const a = d.x * d.x + d.z * d.z;
  const c = ox * ox + oz * oz - r * r;
  if (c <= 0) {
    // Origin inside the infinite cylinder.
    return o.y >= y0 && o.y <= y1 ? 0 : null;
  }
  if (a < 1e-12) return null;
  const b = ox * d.x + oz * d.z;
  const disc = b * b - a * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / a;
  if (t < 0) return null;
  const y = o.y + d.y * t;
  return y >= y0 && y <= y1 ? t : null;
}

/** Upright capsule: segment (cx, y0, cz)–(cx, y1, cz) swept by r. */
function rayCapsule(o: Vec3, d: Vec3, cx: number, cz: number, y0: number, y1: number, r: number): number | null {
  let best: number | null = rayCylinderSide(o, d, cx, cz, r, y0, y1);
  for (const cy of [y0, y1]) {
    const t = raySphere(o, d, cx, cy, cz, r);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

/** Capsule around the segment a-b with radius r. */
function rayTiltedCapsule(
  o: Vec3, d: Vec3, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number,
): number | null {
  const ux = bx - ax, uy = by - ay, uz = bz - az, px = o.x - ax, py = o.y - ay, pz = o.z - az;
  const uu = ux * ux + uy * uy + uz * uz, ud = ux * d.x + uy * d.y + uz * d.z, up = ux * px + uy * py + uz * pz;
  let best: number | null = null;
  const a = uu - ud * ud, b = uu * (d.x * px + d.y * py + d.z * pz) - up * ud;
  const c = uu * (px * px + py * py + pz * pz) - up * up - r * r * uu;
  const disc = b * b - a * c;
  if (a > 1e-12 && disc >= 0) {
    const t = c <= 0 ? 0 : (-b - Math.sqrt(disc)) / a, along = up + t * ud;
    if (t >= 0 && along >= 0 && along <= uu) best = t;
  }
  for (const t of [raySphere(o, d, ax, ay, az, r), raySphere(o, d, bx, by, bz, r)]) {
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

/** Upright cylinder with flat caps from y0 to y1. */
function rayCylinder(o: Vec3, d: Vec3, cx: number, cz: number, r: number, y0: number, y1: number): number | null {
  let best = rayCylinderSide(o, d, cx, cz, r, y0, y1);
  if (Math.abs(d.y) > 1e-12) {
    for (const cy of [y0, y1]) {
      const t = (cy - o.y) / d.y;
      if (t < 0 || (best !== null && t >= best)) continue;
      const px = o.x + d.x * t - cx, pz = o.z + d.z * t - cz;
      if (px * px + pz * pz <= r * r) best = t;
    }
  }
  return best;
}

/** Nearest hit of one hitbox: { t, headshot } or null. */
function rayHitbox(o: Vec3, d: Vec3, box: Hitbox): { t: number; head: boolean } | null {
  const R = HITBOX.radius;
  if (box.downed) {
    const t = rayCylinder(o, d, box.x, box.z, HITBOX.downedRadius, box.y, box.y + HITBOX.downedHeight);
    return t === null ? null : { t, head: false };
  }
  const bodyTop = box.crouching ? HITBOX.crouchBodyTop : HITBOX.standBodyTop;
  const headY = box.crouching ? HITBOX.crouchHeadY : HITBOX.standHeadY;
  const leanX = box.leanX ?? 0, leanZ = box.leanZ ?? 0;
  let body: number | null, head: number | null;
  if (leanX === 0 && leanZ === 0) {
    body = rayCapsule(o, d, box.x, box.z, box.y + R, box.y + bodyTop - R, R);
    head = raySphere(o, d, box.x, box.y + headY, box.z, HITBOX.headRadius);
  } else {
    // The whole body tilts about the feet, exactly as RemotePlayers draws it.
    const l = Math.sqrt(headY * headY + leanX * leanX + leanZ * leanZ);
    const ux = leanX / l, uy = headY / l, uz = leanZ / l, top = bodyTop - R;
    body = rayTiltedCapsule(o, d, box.x + ux * R, box.y + uy * R, box.z + uz * R, box.x + ux * top, box.y + uy * top, box.z + uz * top, R);
    head = raySphere(o, d, box.x + ux * headY, box.y + uy * headY, box.z + uz * headY, HITBOX.headRadius);
  }
  if (head !== null && (body === null || head < body)) return { t: head, head: true };
  return body === null ? null : { t: body, head: false };
}

/** Nearest hitbox along a unit ray within maxRange, skipping ignoreId (the shooter). */
export function raycastHitboxes(origin: Vec3, dir: Vec3, maxRange: number, boxes: Hitbox[], ignoreId?: string): RayHit | null {
  let best: RayHit | null = null;
  for (const box of boxes) {
    if (box.id === ignoreId) continue;
    const h = rayHitbox(origin, dir, box);
    if (!h || h.t > maxRange || (best && h.t >= best.distance)) continue;
    best = {
      id: box.id,
      distance: h.t,
      headshot: h.head,
      point: { x: origin.x + dir.x * h.t, y: origin.y + dir.y * h.t, z: origin.z + dir.z * h.t },
    };
  }
  return best;
}

// ---------- World ----------

const TERRAIN_STEP = 1;
const TERRAIN_CEILING = 80;
const WATER_LEVEL = 0;

/** March the ray over the walkable surface (terrain, bridge decks, water plane), then refine by bisection. */
function rayTerrain(island: Island, o: Vec3, d: Vec3, maxT: number): number | null {
  // Buildings are hit exactly through their solids, so march the bare ground where the island offers it.
  const ground = island.groundAt ?? island.surfaceAt;
  const below = (t: number) => {
    const y = o.y + d.y * t;
    // fromY = y: decks above the ray are passed under.
    return y <= Math.max(ground(o.x + d.x * t, o.z + d.z * t, y), WATER_LEVEL);
  };
  if (below(0)) return 0;
  let prev = 0;
  for (let t = TERRAIN_STEP; ; t += TERRAIN_STEP) {
    const tt = Math.min(t, maxT);
    if (below(tt)) {
      let lo = prev, hi = tt;
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        if (below(mid)) hi = mid; else lo = mid;
      }
      return hi;
    }
    if (d.y >= 0 && o.y + d.y * tt > TERRAIN_CEILING) return null;
    if (tt >= maxT) return null;
    prev = tt;
  }
}

/**
 * Distance to the first terrain / water / bridge / building / prop (tree trunk, rock, crate) hit along a
 * unit ray, or null within maxRange. Pass the match's PropColliders so props block shots and sight lines.
 */
export function raycastWorld(island: Island, origin: Vec3, dir: Vec3, maxRange: number, props: PropColliders | null = null): number | null {
  let best = rayTerrain(island, origin, dir, maxRange);
  const s = islandSolids(island).raycast(origin, dir, best ?? maxRange);
  if (s !== null && (best === null || s < best)) best = s;
  if (props) {
    const t = props.raycast(origin, dir, best ?? maxRange);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

// ---------- Shots ----------

/** Look direction for yaw/pitch (yaw 0 = north/-z, clockwise toward +x; pitch + looks up). */
export function lookDirection(yaw: number, pitch: number): Vec3 {
  const cp = dcos(pitch);
  return { x: dsin(yaw) * cp, y: dsin(pitch), z: -dcos(yaw) * cp };
}

function sampleCone(dir: Vec3, halfAngle: number, r1: number, r2: number): Vec3 {
  if (halfAngle <= 0) return { x: dir.x, y: dir.y, z: dir.z };
  const cosT = 1 - r1 * (1 - dcos(halfAngle));
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
  const phi = r2 * Math.PI * 2;
  const helper = Math.abs(dir.y) < 0.99 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  let ux = helper.y * dir.z - helper.z * dir.y;
  let uy = helper.z * dir.x - helper.x * dir.z;
  let uz = helper.x * dir.y - helper.y * dir.x;
  const ul = dhypot3(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const vx = dir.y * uz - dir.z * uy, vy = dir.z * ux - dir.x * uz, vz = dir.x * uy - dir.y * ux;
  const a = dcos(phi) * sinT, b = dsin(phi) * sinT;
  const x = dir.x * cosT + ux * a + vx * b;
  const y = dir.y * cosT + uy * a + vy * b;
  const z = dir.z * cosT + uz * a + vz * b;
  const l = dhypot3(x, y, z) || 1;
  return { x: x / l, y: y / l, z: z / l };
}

/** One unit direction per pellet, uniform over the cone of half-angle spreadDeg around the look direction. */
export function shotDirections(weapon: WeaponDef, yaw: number, pitch: number, spreadDeg: number, rng: () => number): Vec3[] {
  const fwd = lookDirection(yaw, pitch);
  const half = Math.max(0, spreadDeg) * DEG;
  const out: Vec3[] = [];
  for (let i = 0; i < weapon.pellets; i++) out.push(sampleCone(fwd, half, rng(), rng()));
  return out;
}

/** Moving fast or airborne widens the cone (client: Player.movingFast = speed > 5 || !grounded). */
export const MOVING_SPREAD_SCALE = 1.3;

/** Cone half-angle (degrees): hip or ADS base, plus bloom (ADS keeps 60% of it), ×1.3 when moving fast or airborne. */
export function currentSpread(weapon: WeaponDef, ads: boolean, bloom: number, moving: boolean, airborne: boolean): number {
  const adsT = ads ? 1 : 0;
  const base = weapon.hipSpread + (weapon.adsSpread - weapon.hipSpread) * adsT;
  let cone = base + Math.max(0, bloom) * (1 - 0.4 * adsT);
  if (moving || airborne) cone *= MOVING_SPREAD_SCALE;
  return cone;
}

// ---------- Damage ----------

/** Armor absorbs first, the rest goes to HP (floored at 0). */
export function applyDamage(
  v: { hp: number; armor: number },
  amount: number,
): { hp: number; armor: number; armorBroke: boolean; toArmor: number; toHp: number } {
  const dmg = Math.max(0, amount);
  const armorBefore = Math.max(0, v.armor);
  const toArmor = Math.min(armorBefore, dmg);
  const armor = armorBefore - toArmor;
  const toHp = Math.min(Math.max(0, v.hp), dmg - toArmor);
  return { hp: Math.max(0, v.hp - toHp), armor, armorBroke: armorBefore > 0 && armor <= 0, toArmor, toHp };
}

/** Furthest lag-compensation rewind, in ticks (floor, so never more than MAX_REWIND_MS). */
export const MAX_REWIND_TICKS = Math.floor((MAX_REWIND_MS / 1000) * TICK_RATE);

/** The tick to rewind hitboxes to: viewTick clamped to [currentTick - MAX_REWIND_TICKS, currentTick]. */
export function clampViewTick(currentTick: number, viewTick: number): number {
  if (!Number.isFinite(viewTick)) return currentTick;
  return Math.max(currentTick - MAX_REWIND_TICKS, Math.min(currentTick, Math.floor(viewTick)));
}
