/**
 * Phase 3 Gulag: a small walled 1v1 arena that is an Island of its own (so movement, raycastWorld and
 * hitboxes work unchanged), the pairing queue, the shared random loadout and when the Gulag closes.
 * Deterministic and THREE-free.
 *
 * Layout (top view, x across, z down): a flat floor at y = 0 inside perimeter walls spanning
 * x ∈ [-24, 24], z ∈ [-16, 16]. Every cover block is mirrored across x = 0 and z = 0, and the two spawns
 * are mirror images across x = 0, facing each other, each behind a tall shield block.
 */
import type { Building, Island } from './island';
import type { StormPlan } from './protocol';
import { stormStateAt } from './rules';
import { AMMO_CAP, magazineSize, WEAPON_IDS, WEAPONS, type RarityId, type WeaponId } from './weapons';

export const GULAG_BOT_WAIT = 8;
export const GULAG_COUNTDOWN = 3;
export const GULAG_ROUND_SECONDS = 60;
export const GULAG_RESULT_SECONDS = 3;

/** Inner floor half-extents (m): the arena is 48 × 32. */
export const GULAG_HALF_X = 24;
export const GULAG_HALF_Z = 16;
/** Perimeter wall thickness and height, tall cover height and low (crouch / vault) cover height. */
export const GULAG_WALL_HEIGHT = 6;
const WALL_THICK = 1;
const TALL = 2.4;
const LOW = 1.2;
/** Floor height (above the WATER_LEVEL plane combat.ts uses, and well clear of swimming). */
export const GULAG_FLOOR_Y = 0.5;

/** Index into the circle list: the Gulag closes when this circle starts shrinking (Circle 3). */
export const GULAG_CLOSE_CIRCLE = 2;

export const GULAG_SPAWNS: [{ x: number; z: number; yaw: number }, { x: number; z: number; yaw: number }] = [
  // West side, facing east (+x): yaw π/2.
  { x: -19, z: 0, yaw: Math.PI / 2 },
  // East side, facing west (-x): yaw -π/2.
  { x: 19, z: 0, yaw: -Math.PI / 2 },
];

/** Cover in the +x / +z quadrant (or on an axis); mirrored into the others by createGulagArena. */
const COVER_QUADRANT: { x: number; z: number; w: number; d: number; h: number }[] = [
  // Spawn shields: break line of sight between the two spawns.
  { x: 15, z: 0, w: 1.2, d: 4, h: TALL },
  // Centre block.
  { x: 0, z: 0, w: 3, d: 3, h: TALL },
  // Low crates either side of the middle lane.
  { x: 7, z: 6, w: 2, d: 2, h: LOW },
  // Long walls near the side walls.
  { x: 10, z: 11, w: 5, d: 1, h: TALL },
  // Low cover on the centre line, north and south.
  { x: 0, z: 10, w: 1.2, d: 3, h: LOW },
  // Pillars flanking the spawn lanes.
  { x: 19, z: 8, w: 1.5, d: 1.5, h: TALL },
];

function arenaBuildings(): Building[] {
  const y = GULAG_FLOOR_Y;
  const out: Building[] = [];
  const color = 0x6b6f75;
  const add = (x: number, z: number, w: number, d: number, h: number, c = color) =>
    out.push({ poi: 'gulag', x, z, w, d, h, y, color: c });

  // Perimeter walls (corners overlap so there are no gaps).
  const wx = GULAG_HALF_X + WALL_THICK / 2, wz = GULAG_HALF_Z + WALL_THICK / 2;
  const fullW = 2 * (GULAG_HALF_X + WALL_THICK), fullD = 2 * (GULAG_HALF_Z + WALL_THICK);
  add(0, -wz, fullW, WALL_THICK, GULAG_WALL_HEIGHT, 0x4a4d52);
  add(0, wz, fullW, WALL_THICK, GULAG_WALL_HEIGHT, 0x4a4d52);
  add(-wx, 0, WALL_THICK, fullD, GULAG_WALL_HEIGHT, 0x4a4d52);
  add(wx, 0, WALL_THICK, fullD, GULAG_WALL_HEIGHT, 0x4a4d52);

  // Cover, mirrored across both axes (blocks on an axis are not duplicated).
  for (const c of COVER_QUADRANT) {
    const xs = c.x === 0 ? [0] : [c.x, -c.x];
    const zs = c.z === 0 ? [0] : [c.z, -c.z];
    for (const x of xs) for (const z of zs) add(x, z, c.w, c.d, c.h, c.h > LOW ? 0x8a7d6b : 0x7a6a55);
  }
  return out;
}

/** The Gulag arena as an Island: flat floor, perimeter walls and mirror-symmetric cover. */
export function createGulagArena(): Island {
  const buildings = arenaBuildings();
  // Movement clamps to half - 1; keep that just outside the perimeter walls so the walls do the work.
  const half = GULAG_HALF_X + WALL_THICK + 2;
  const size = half * 2;
  const heightAt = () => GULAG_FLOOR_Y;
  function surfaceAt(x: number, z: number, fromY = Infinity): number {
    let y = GULAG_FLOOR_Y;
    for (const b of buildings) {
      if (Math.abs(x - b.x) <= b.w / 2 && Math.abs(z - b.z) <= b.d / 2) {
        const top = b.y + b.h;
        if (top <= fromY + 0.6) y = Math.max(y, top);
      }
    }
    return y;
  }
  return {
    config: { seed: -1, size },
    size,
    half,
    pois: [],
    river: [],
    riverHalfWidth: 0,
    roads: [],
    bridges: [],
    buildings,
    heightAt,
    surfaceAt,
    riverDistance: () => 1e6,
    isLand: () => true,
    treeSpots: () => [],
  };
}

// ---------- Loadout ----------

/** Rarities a Gulag loadout can roll (no Worn, no Mythic). */
const GULAG_RARITIES: RarityId[] = ['solid', 'tuned', 'elite'];
/** Weapons a Gulag loadout can roll: everything but the Pocket P9 sidearm both fighters already know. */
const GULAG_WEAPONS: WeaponId[] = WEAPON_IDS.filter(id => id !== 'pocket');
/** Reserve ammo = this many magazines (capped by AMMO_CAP). */
const GULAG_RESERVE_MAGS = 3;

/** One random loadout shared by both fighters. ammo = reserve rounds of that weapon's ammo type. */
export function gulagLoadout(rng: () => number): { weapon: WeaponId; rarity: RarityId; ammo: number } {
  const weapon = GULAG_WEAPONS[Math.min(GULAG_WEAPONS.length - 1, Math.floor(rng() * GULAG_WEAPONS.length))];
  const rarity = GULAG_RARITIES[Math.min(GULAG_RARITIES.length - 1, Math.floor(rng() * GULAG_RARITIES.length))];
  const def = WEAPONS[weapon];
  const ammo = Math.min(AMMO_CAP[def.ammo], magazineSize(def, rarity) * GULAG_RESERVE_MAGS);
  return { weapon, rarity, ammo };
}

// ---------- Timing ----------

/** True until Circle 3 (index 2) starts shrinking. */
export function gulagOpen(plan: StormPlan, seconds: number): boolean {
  const st = stormStateAt(seconds, plan.speed);
  if (st.circle > GULAG_CLOSE_CIRCLE) return false;
  return !(st.circle === GULAG_CLOSE_CIRCLE && st.closing);
}

// ---------- Queue ----------

interface QueueEntry { id: string; human: boolean; time: number }

/** Players waiting for a Gulag opponent. */
export class GulagQueue {
  private entries: QueueEntry[] = [];

  add(id: string, human: boolean, time: number): void {
    if (this.has(id)) return;
    this.entries.push({ id, human, time });
  }

  remove(id: string): void {
    this.entries = this.entries.filter(e => e.id !== id);
  }

  has(id: string): boolean {
    return this.entries.some(e => e.id === id);
  }

  /**
   * Pairs to start now: humans with humans first (oldest first); a leftover human pairs with the oldest
   * queued non-human, or after waiting ≥ GULAG_BOT_WAIT gets { a: id, b: null } (null = create a bot).
   * Non-humans are never paired with each other.
   */
  take(time: number): { a: string; b: string | null }[] {
    const byAge = [...this.entries].sort((p, q) => p.time - q.time);
    const humans = byAge.filter(e => e.human);
    const others = byAge.filter(e => !e.human);
    const pairs: { a: string; b: string | null }[] = [];
    const taken = new Set<string>();
    let i = 0;
    for (; i + 1 < humans.length; i += 2) {
      pairs.push({ a: humans[i].id, b: humans[i + 1].id });
      taken.add(humans[i].id); taken.add(humans[i + 1].id);
    }
    if (i < humans.length) {
      const h = humans[i];
      const other = others[0];
      if (other) {
        pairs.push({ a: h.id, b: other.id });
        taken.add(h.id); taken.add(other.id);
      } else if (time - h.time >= GULAG_BOT_WAIT) {
        pairs.push({ a: h.id, b: null });
        taken.add(h.id);
      }
    }
    if (taken.size) this.entries = this.entries.filter(e => !taken.has(e.id));
    return pairs;
  }

  /** Seconds `id` has been queued (0 if not queued). */
  waitedFor(id: string, time: number): number {
    const e = this.entries.find(x => x.id === id);
    return e ? Math.max(0, time - e.time) : 0;
  }

  /** Empties the queue and returns everyone who was still in it (the Gulag closed). */
  clear(): string[] {
    const ids = this.entries.map(e => e.id);
    this.entries = [];
    return ids;
  }

  get size(): number {
    return this.entries.length;
  }
}
