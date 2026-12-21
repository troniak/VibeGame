import { describe, expect, it } from 'vitest';
import { gridLabel } from '../shared/src/map';
import { createRng, fbm, hash2, valueNoise } from '../shared/src/rng';
import { stormDurationSeconds, stormStateAt, type StormSpeed } from '../shared/src/rules';
import { RARITY_IDS, WEAPONS, WEAPON_IDS, damageAt } from '../shared/src/weapons';

const START = { circle: 0, closing: false, radiusFraction: 1 };

describe('stormStateAt guards', () => {
  it.each([NaN, -1, -1e9, -Infinity, Infinity])('t=%s is treated as match start', t => {
    expect(stormStateAt(t, 'normal')).toEqual(START);
  });

  it('unknown speed falls back to normal', () => {
    const bogus = 'warp' as StormSpeed;
    expect(stormStateAt(0, bogus)).toEqual(START);
    expect(stormStateAt(200, bogus)).toEqual(stormStateAt(200, 'normal'));
    expect(stormDurationSeconds(bogus)).toBe(stormDurationSeconds('normal'));
    expect(stormStateAt(200, 'toString' as StormSpeed)).toEqual(stormStateAt(200, 'normal'));
  });
});

describe('gridLabel guards', () => {
  it.each([
    [NaN, 0, 1000], [0, NaN, 1000], [Infinity, 0, 1000], [0, -Infinity, 1000], [0, 0, NaN], [0, 0, 0],
  ])('gridLabel(%s, %s, %s) is a placeholder, not "undefined…"', (x, z, size) => {
    const s = gridLabel(x, z, size);
    expect(s).toBe('\u2014');
    expect(s).not.toMatch(/undefined|NaN/);
  });
});

describe('damageAt guards', () => {
  it.each(WEAPON_IDS)('%s: non-finite distance deals 0', id => {
    for (const r of RARITY_IDS) {
      expect(damageAt(WEAPONS[id], r, NaN)).toBe(0);
      expect(damageAt(WEAPONS[id], r, Infinity, true)).toBe(0);
      expect(damageAt(WEAPONS[id], r, -Infinity)).toBe(0);
    }
  });
});

describe('rng seeds', () => {
  it('NaN / Infinity seeds behave like seed 0', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      const a = createRng(bad), b = createRng(0);
      for (let i = 0; i < 5; i++) expect(a()).toBe(b());
      expect(hash2(3, 4, bad)).toBe(hash2(3, 4, 0));
    }
  });

  it('fractional seeds truncate the same way in createRng and hash2', () => {
    const a = createRng(7.9), b = createRng(7);
    for (let i = 0; i < 5; i++) expect(a()).toBe(b());
    expect(hash2(1, 2, 7.9)).toBe(hash2(1, 2, 7));
    expect(hash2(1, 2, -3.5)).toBe(hash2(1, 2, -3));
  });

  it('createRng stays in [0, 1)', () => {
    for (const seed of [0, 1, 42, 2 ** 31 - 1, 2 ** 32 - 1, -1]) {
      const r = createRng(seed);
      for (let i = 0; i < 5000; i++) {
        const v = r();
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(1);
      }
    }
  });

  it('hash2, valueNoise and fbm stay in [0, 1]', () => {
    const r = createRng(9);
    for (let i = 0; i < 5000; i++) {
      const x = (r() - 0.5) * 2000, y = (r() - 0.5) * 2000, seed = Math.floor(r() * 1e6);
      const h = hash2(Math.floor(x), Math.floor(y), seed);
      expect(h).toBeGreaterThanOrEqual(0); expect(h).toBeLessThan(1);
      const v = valueNoise(x, y, seed);
      expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1);
      const f = fbm(x * 0.01, y * 0.01, seed, 1 + (i % 6));
      expect(f).toBeGreaterThanOrEqual(0); expect(f).toBeLessThanOrEqual(1);
    }
  });
});
