import { describe, expect, it } from 'vitest';
import {
  HitboxHistory, MAX_REWIND_TICKS, applyDamage, clampViewTick, currentSpread, lookDirection,
  raycastHitboxes, raycastWorld, shotDirections,
} from '../shared/src/combat';
import { createIsland, DEFAULT_ISLAND } from '../shared/src/island';
import { MAX_REWIND_MS, TICK_RATE, type Hitbox, type Vec3 } from '../shared/src/protocol';
import { createRng } from '../shared/src/rng';
import { WEAPONS } from '../shared/src/weapons';

const box = (id: string, over: Partial<Hitbox> = {}): Hitbox => ({ id, x: 0, y: 0, z: -10, crouching: false, downed: false, ...over });
const NORTH: Vec3 = { x: 0, y: 0, z: -1 };
const at = (y: number): Vec3 => ({ x: 0, y, z: 0 });

describe('raycastHitboxes', () => {
  it('scores a headshot at head height and a body shot at chest height', () => {
    const head = raycastHitboxes(at(1.6), NORTH, 100, [box('a')]);
    expect(head?.id).toBe('a');
    expect(head?.headshot).toBe(true);
    expect(head!.distance).toBeCloseTo(10 - 0.22, 5);
    expect(head!.point.z).toBeCloseTo(-9.78, 5);

    const body = raycastHitboxes(at(1.0), NORTH, 100, [box('a')]);
    expect(body?.headshot).toBe(false);
    expect(body!.distance).toBeCloseTo(9.6, 5);
  });

  it('misses above the head, beside the body and beyond range', () => {
    expect(raycastHitboxes(at(2.0), NORTH, 100, [box('a')])).toBeNull();
    expect(raycastHitboxes({ x: 0.6, y: 1, z: 0 }, NORTH, 100, [box('a')])).toBeNull();
    expect(raycastHitboxes(at(1.0), NORTH, 5, [box('a')])).toBeNull();
    expect(raycastHitboxes(at(1.0), { x: 0, y: 0, z: 1 }, 100, [box('a')])).toBeNull();
  });

  it('crouching lowers the head', () => {
    const crouched = box('a', { crouching: true });
    expect(raycastHitboxes(at(1.6), NORTH, 100, [crouched])).toBeNull();
    const head = raycastHitboxes(at(1.08), NORTH, 100, [crouched]);
    expect(head?.headshot).toBe(true);
    expect(raycastHitboxes(at(0.6), NORTH, 100, [crouched])?.headshot).toBe(false);
  });

  it('downed players are low and cannot be headshot', () => {
    const downed = box('a', { downed: true });
    expect(raycastHitboxes(at(1.0), NORTH, 100, [downed])).toBeNull();
    const low = raycastHitboxes(at(0.3), NORTH, 100, [downed]);
    expect(low?.id).toBe('a');
    expect(low?.headshot).toBe(false);
    // Shooting straight down onto them.
    const top = raycastHitboxes({ x: 0, y: 3, z: -10 }, { x: 0, y: -1, z: 0 }, 100, [downed]);
    expect(top?.headshot).toBe(false);
    expect(top!.distance).toBeCloseTo(2.4, 5);
  });

  it('returns the nearest of two targets and honours ignoreId', () => {
    const near = box('near', { z: -5 });
    const far = box('far', { z: -20 });
    expect(raycastHitboxes(at(1), NORTH, 100, [far, near])?.id).toBe('near');
    expect(raycastHitboxes(at(1), NORTH, 100, [far, near], 'near')?.id).toBe('far');
    // The shooter's own hitbox around the origin is skipped.
    expect(raycastHitboxes(at(1), NORTH, 100, [box('me', { z: 0 }), far], 'me')?.id).toBe('far');
  });
});

describe('HitboxHistory', () => {
  it('returns the nearest set at or before a tick, clamped to the oldest', () => {
    const h = new HitboxHistory(4);
    expect(h.at(5)).toEqual([]);
    for (let t = 10; t <= 20; t += 2) h.record(t, [box('a', { x: t })]);
    // Kept: 14, 16, 18, 20.
    expect(h.at(20)[0].x).toBe(20);
    expect(h.at(99)[0].x).toBe(20);
    expect(h.at(17)[0].x).toBe(16);
    expect(h.at(14)[0].x).toBe(14);
    expect(h.at(11)[0].x).toBe(14);
  });

  it('stores copies, and re-recording a tick replaces it', () => {
    const h = new HitboxHistory(3);
    const b = box('a');
    h.record(1, [b]);
    b.x = 50;
    expect(h.at(1)[0].x).toBe(0);
    h.record(1, [box('a', { x: 7 })]);
    expect(h.at(1)[0].x).toBe(7);
  });
});

describe('clampViewTick', () => {
  it('rewinds at most MAX_REWIND_MS', () => {
    expect(MAX_REWIND_TICKS).toBeLessThanOrEqual((MAX_REWIND_MS / 1000) * TICK_RATE);
    expect(MAX_REWIND_TICKS).toBe(7);
    expect(clampViewTick(100, 97)).toBe(97);
    expect(clampViewTick(100, 10)).toBe(100 - MAX_REWIND_TICKS);
    expect(clampViewTick(100, 150)).toBe(100);
    expect(clampViewTick(100, Number.NaN)).toBe(100);
  });
});

describe('raycastWorld', () => {
  const island = createIsland(DEFAULT_ISLAND);

  it('hits the wall of a building', () => {
    // Just above the ground: every outside wall is solid there except in a doorway.
    const b = island.structures!.find(s => s.building.arch === 'apartment')!.building;
    const y = b.y + 0.4;
    const origin = { x: b.x - b.w / 2 - 6, y, z: b.z - b.d / 2 + 1 };
    const t = raycastWorld(island, origin, { x: 1, y: 0, z: 0 }, 100);
    expect(t).not.toBeNull();
    expect(t!).toBeLessThanOrEqual(6 + 1e-6);
    expect(t!).toBeGreaterThan(5.9);
  });

  it('hits the ground looking down and nothing looking at the sky', () => {
    const x = island.pois[0].x, z = island.pois[0].z;
    const ground = island.surfaceAt(x, z);
    const down = raycastWorld(island, { x, y: ground + 10, z }, { x: 0, y: -1, z: 0 }, 100);
    expect(down).not.toBeNull();
    expect(down!).toBeCloseTo(10, 1);
    expect(raycastWorld(island, { x, y: ground + 10, z }, { x: 0, y: 1, z: 0 }, 500)).toBeNull();
    expect(raycastWorld(island, { x, y: ground + 10, z }, { x: 0, y: -1, z: 0 }, 5)).toBeNull();
  });
});

describe('shotDirections', () => {
  it('uses the client yaw/pitch convention', () => {
    const n = lookDirection(0, 0);
    expect(n.z).toBeCloseTo(-1);
    const e = lookDirection(Math.PI / 2, 0);
    expect(e.x).toBeCloseTo(1);
    expect(lookDirection(0, 0.5).y).toBeGreaterThan(0);
  });

  it('gives one unit vector per pellet inside the cone', () => {
    const rng = createRng(3);
    const yaw = 0.7, pitch = -0.2, spread = 5;
    const fwd = lookDirection(yaw, pitch);
    for (const id of ['thumper', 'ranger'] as const) {
      const dirs = shotDirections(WEAPONS[id], yaw, pitch, spread, rng);
      expect(dirs).toHaveLength(WEAPONS[id].pellets);
      for (const d of dirs) {
        expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 9);
        const ang = Math.acos(Math.min(1, d.x * fwd.x + d.y * fwd.y + d.z * fwd.z)) * 180 / Math.PI;
        expect(ang).toBeLessThanOrEqual(spread + 1e-6);
      }
    }
    expect(WEAPONS.thumper.pellets).toBe(9);
  });

  it('zero spread shoots straight ahead', () => {
    const [d] = shotDirections(WEAPONS.heron, 1, 0.3, 0, Math.random);
    const f = lookDirection(1, 0.3);
    expect(d.x).toBeCloseTo(f.x);
    expect(d.y).toBeCloseTo(f.y);
    expect(d.z).toBeCloseTo(f.z);
  });
});

describe('currentSpread', () => {
  it('mirrors the client hip/ADS/bloom/movement rules', () => {
    const w = WEAPONS.ranger;
    expect(currentSpread(w, false, 0, false, false)).toBeCloseTo(w.hipSpread);
    expect(currentSpread(w, true, 0, false, false)).toBeCloseTo(w.adsSpread);
    expect(currentSpread(w, false, 2, false, false)).toBeCloseTo(w.hipSpread + 2);
    expect(currentSpread(w, true, 2, false, false)).toBeCloseTo(w.adsSpread + 1.2);
    expect(currentSpread(w, false, 0, true, false)).toBeCloseTo(w.hipSpread * 1.3);
    expect(currentSpread(w, false, 0, false, true)).toBeCloseTo(w.hipSpread * 1.3);
    expect(currentSpread(w, false, 0, true, true)).toBeCloseTo(w.hipSpread * 1.3);
  });
});

describe('applyDamage', () => {
  it('armor absorbs first', () => {
    const r = applyDamage({ hp: 100, armor: 50 }, 30);
    expect(r).toEqual({ hp: 100, armor: 20, armorBroke: false, toArmor: 30, toHp: 0 });
  });

  it('armor breaks and the rest goes to hp', () => {
    const r = applyDamage({ hp: 100, armor: 20 }, 50);
    expect(r).toEqual({ hp: 70, armor: 0, armorBroke: true, toArmor: 20, toHp: 30 });
  });

  it('no armor: all to hp, floored at 0', () => {
    expect(applyDamage({ hp: 40, armor: 0 }, 25)).toEqual({ hp: 15, armor: 0, armorBroke: false, toArmor: 0, toHp: 25 });
    expect(applyDamage({ hp: 10, armor: 0 }, 50)).toEqual({ hp: 0, armor: 0, armorBroke: false, toArmor: 0, toHp: 10 });
  });
});
