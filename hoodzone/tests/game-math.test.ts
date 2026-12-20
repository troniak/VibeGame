import { describe, it, expect } from 'vitest';
import {
  angleBetween, applyArmorDamage, fallDamage, pushCircleOutOfRect, rayAabb, rayHeightfield, sampleCone, strongerHit,
} from '../client/src/game/math';

const box = { minX: -1, minY: 0, minZ: -1, maxX: 1, maxY: 2, maxZ: 1 };

describe('rayAabb', () => {
  it('hits a box in front', () => {
    expect(rayAabb({ x: 0, y: 1, z: 10 }, { x: 0, y: 0, z: -1 }, box)).toBeCloseTo(9);
  });
  it('misses a box to the side', () => {
    expect(rayAabb({ x: 5, y: 1, z: 10 }, { x: 0, y: 0, z: -1 }, box)).toBeNull();
  });
  it('respects maxT', () => {
    expect(rayAabb({ x: 0, y: 1, z: 10 }, { x: 0, y: 0, z: -1 }, box, 5)).toBeNull();
  });
  it('returns 0 from inside', () => {
    expect(rayAabb({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, box)).toBe(0);
  });
  it('ignores boxes behind the ray', () => {
    expect(rayAabb({ x: 0, y: 1, z: 10 }, { x: 0, y: 0, z: 1 }, box)).toBeNull();
  });
  it('hits along each axis and diagonally', () => {
    expect(rayAabb({ x: -5, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, box)).toBeCloseTo(4);
    expect(rayAabb({ x: 0, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }, box)).toBeCloseTo(8);
    const s = Math.SQRT1_2;
    expect(rayAabb({ x: -3, y: 1, z: -3 }, { x: s, y: 0, z: s }, box)).toBeCloseTo(2 * Math.SQRT2);
    // Grazes past the corner.
    expect(rayAabb({ x: -3, y: 1, z: 0 }, { x: s, y: 0, z: s }, box)).toBeNull();
  });
  it('misses when parallel to a slab and outside it', () => {
    expect(rayAabb({ x: 0, y: 5, z: 10 }, { x: 0, y: 0, z: -1 }, box)).toBeNull();
  });
});

describe('sampleCone', () => {
  it('stays within the half-angle and is unit length', () => {
    const dir = { x: 0, y: 0, z: -1 };
    const half = 5 * Math.PI / 180;
    for (let i = 0; i < 200; i++) {
      const v = sampleCone(dir, half, Math.random(), Math.random());
      expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(1, 6);
      expect(angleBetween(v, dir)).toBeLessThanOrEqual(half + 1e-6);
    }
  });
  it('returns the direction for a zero cone', () => {
    expect(sampleCone({ x: 0, y: 1, z: 0 }, 0, 0.5, 0.5)).toEqual({ x: 0, y: 1, z: 0 });
  });
  it('works for straight-up directions', () => {
    const v = sampleCone({ x: 0, y: 1, z: 0 }, 0.1, 1, 0.3);
    expect(angleBetween(v, { x: 0, y: 1, z: 0 })).toBeCloseTo(0.1, 5);
  });
});

describe('rayHeightfield', () => {
  const flat = () => 0;
  it('finds the ground below a sloped ray', () => {
    const t = rayHeightfield(flat, { x: 0, y: 10, z: 0 }, { x: Math.SQRT1_2, y: -Math.SQRT1_2, z: 0 }, 100);
    expect(t).not.toBeNull();
    expect(t!).toBeCloseTo(10 * Math.SQRT2, 1);
  });
  it('returns null for rays going up', () => {
    expect(rayHeightfield(flat, { x: 0, y: 2, z: 0 }, { x: 0, y: 1, z: 0 }, 100, { ceiling: 50 })).toBeNull();
  });
  it('stops at the water plane', () => {
    const t = rayHeightfield(() => -5, { x: 0, y: 4, z: 0 }, { x: 0, y: -1, z: 0 }, 100, { waterLevel: 0 });
    expect(t!).toBeCloseTo(4, 1);
  });
});

describe('pushCircleOutOfRect', () => {
  it('returns null when not overlapping', () => {
    expect(pushCircleOutOfRect(5, 0, 0.5, -1, -1, 1, 1)).toBeNull();
  });
  it('pushes out along the side normal (allows sliding)', () => {
    const p = pushCircleOutOfRect(1.2, 0.3, 0.5, -1, -1, 1, 1)!;
    expect(p.x).toBeCloseTo(1.5);
    expect(p.z).toBeCloseTo(0.3);
  });
  it('pushes out of the nearest side when inside', () => {
    const p = pushCircleOutOfRect(0.9, 0, 0.5, -1, -1, 1, 1)!;
    expect(p.x).toBeCloseTo(1.5);
  });
});

describe('applyArmorDamage', () => {
  it('armor absorbs first', () => {
    expect(applyArmorDamage(100, 100, 30, false)).toEqual({ hp: 100, armor: 70, kind: 'armor' });
  });
  it('reports armor-break and spills the rest to HP', () => {
    expect(applyArmorDamage(100, 20, 30, true)).toEqual({ hp: 90, armor: 0, kind: 'armor-break' });
  });
  it('reports head/body without armor', () => {
    expect(applyArmorDamage(100, 0, 30, true).kind).toBe('head');
    expect(applyArmorDamage(100, 0, 30, false).kind).toBe('body');
  });
  it('reports kill at 0 HP', () => {
    expect(applyArmorDamage(10, 0, 30, false)).toEqual({ hp: 0, armor: 0, kind: 'kill' });
  });
});

describe('misc', () => {
  it('strongerHit prefers kills and breaks', () => {
    expect(strongerHit(null, 'body')).toBe('body');
    expect(strongerHit('body', 'kill')).toBe('kill');
    expect(strongerHit('armor-break', 'armor')).toBe('armor-break');
  });
  it('fallDamage is zero for short drops', () => {
    expect(fallDamage(5)).toBe(0);
    expect(fallDamage(10)).toBe(12);
  });
});
