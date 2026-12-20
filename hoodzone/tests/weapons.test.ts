import { describe, expect, it } from 'vitest';
import {
  AMMO_BOX, AMMO_CAP, RARITIES, RARITY_IDS, STARTING_WEAPON, WEAPONS, WEAPON_IDS,
  adsFovFor, damageAt, fireIntervalSeconds, magazineSize, recoilFor, type AmmoType,
} from '../shared/src/weapons';

describe('weapon table', () => {
  it('has exactly 7 weapons with matching ids', () => {
    expect(WEAPON_IDS).toHaveLength(7);
    for (const id of WEAPON_IDS) expect(WEAPONS[id].id).toBe(id);
  });

  it.each(WEAPON_IDS)('%s has sane, positive stats', id => {
    const w = WEAPONS[id];
    expect(w.name.length).toBeGreaterThan(0);
    for (const k of ['damage', 'pellets', 'rpm', 'mag', 'reloadSeconds', 'falloffStart', 'maxRange', 'minDamageScale', 'headshotMultiplier', 'hipSpread', 'adsSpread', 'recoil', 'adsFov', 'lootWeight'] as const) {
      expect(w[k], k).toBeGreaterThan(0);
    }
    expect(w.bloomPerShot).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(w.pellets)).toBe(true);
    expect(Number.isInteger(w.mag)).toBe(true);
    expect(w.maxRange).toBeGreaterThan(w.falloffStart);
    expect(w.minDamageScale).toBeLessThanOrEqual(1);
    expect(w.headshotMultiplier).toBeGreaterThanOrEqual(1);
    expect(w.adsSpread).toBeLessThanOrEqual(w.hipSpread);
    expect(w.adsFov).toBeLessThan(90);
  });

  it('starting weapon is a pistol', () => {
    expect(WEAPONS[STARTING_WEAPON].class).toBe('pistol');
  });
});

describe('damageAt', () => {
  it.each(WEAPON_IDS)('%s: full damage up to falloffStart', id => {
    const w = WEAPONS[id];
    for (const d of [0, 1, w.falloffStart / 2, w.falloffStart]) {
      expect(damageAt(w, 'worn', d)).toBeCloseTo(w.damage, 1);
    }
  });

  it.each(WEAPON_IDS)('%s: monotonic non-increasing with distance', id => {
    const w = WEAPONS[id];
    for (const r of RARITY_IDS) {
      let prev = Infinity;
      for (let d = 0; d <= w.maxRange * 1.2; d += w.maxRange / 200) {
        const dmg = damageAt(w, r, d);
        expect(dmg).toBeLessThanOrEqual(prev);
        prev = dmg;
      }
    }
  });

  it.each(WEAPON_IDS)('%s: minDamageScale x base at maxRange, 0 beyond', id => {
    const w = WEAPONS[id];
    for (const r of RARITY_IDS) {
      const base = w.damage * (1 + RARITIES[r].damageBonus);
      expect(Math.abs(damageAt(w, r, w.maxRange) - base * w.minDamageScale)).toBeLessThanOrEqual(0.051);
      expect(damageAt(w, r, w.maxRange + 0.01)).toBe(0);
      expect(damageAt(w, r, w.maxRange * 2)).toBe(0);
    }
  });

  it.each(WEAPON_IDS)('%s: headshot multiplier applied', id => {
    const w = WEAPONS[id];
    for (const d of [0, (w.falloffStart + w.maxRange) / 2]) {
      const body = w.damage * (1 + RARITIES.elite.damageBonus) * (d === 0 ? 1 : 1 - (1 - w.minDamageScale) * 0.5);
      expect(Math.abs(damageAt(w, 'elite', d, true) - body * w.headshotMultiplier)).toBeLessThanOrEqual(0.051);
      expect(damageAt(w, 'elite', d, true)).toBeGreaterThan(damageAt(w, 'elite', d, false));
    }
  });
});

describe('rarities', () => {
  it('tiers are ordered', () => {
    RARITY_IDS.forEach((r, i) => expect(RARITIES[r].tier).toBe(i));
  });

  it.each(WEAPON_IDS)('%s: each tier strictly increases damage and never worsens recoil/mag', id => {
    const w = WEAPONS[id];
    for (let i = 1; i < RARITY_IDS.length; i++) {
      const lo = RARITY_IDS[i - 1], hi = RARITY_IDS[i];
      expect(RARITIES[hi].damageBonus).toBeGreaterThan(RARITIES[lo].damageBonus);
      expect(damageAt(w, hi, 0)).toBeGreaterThan(damageAt(w, lo, 0));
      expect(recoilFor(w, hi)).toBeLessThanOrEqual(recoilFor(w, lo));
      expect(magazineSize(w, hi)).toBeGreaterThanOrEqual(magazineSize(w, lo));
    }
  });

  it('magazineSize rounds to the nearest integer', () => {
    for (const id of WEAPON_IDS) for (const r of RARITY_IDS) {
      const m = magazineSize(WEAPONS[id], r);
      expect(Number.isInteger(m)).toBe(true);
      expect(m).toBe(Math.round(WEAPONS[id].mag * (1 + RARITIES[r].magBonus)));
      expect(m).toBeGreaterThanOrEqual(WEAPONS[id].mag);
    }
    // 30 * 1.34 = 40.2 -> 40; 5 * 1.1 = 5.5 -> 6; 4 * 1.34 = 5.36 -> 5
    expect(magazineSize(WEAPONS.ranger, 'mythic')).toBe(40);
    expect(magazineSize(WEAPONS.thumper, 'tuned')).toBe(6);
    expect(magazineSize(WEAPONS.heron, 'mythic')).toBe(5);
    expect(magazineSize(WEAPONS.ranger, 'worn')).toBe(30);
  });
});

describe('fire rate and pellets', () => {
  it('fireIntervalSeconds = 60 / rpm', () => {
    for (const id of WEAPON_IDS) expect(fireIntervalSeconds(WEAPONS[id])).toBeCloseTo(60 / WEAPONS[id].rpm, 10);
  });

  it('only the shotgun fires multiple pellets', () => {
    for (const id of WEAPON_IDS) expect(WEAPONS[id].pellets > 1).toBe(WEAPONS[id].class === 'shotgun');
  });

  it('shotgun total pellet damage at point blank exceeds any single bullet', () => {
    const shotguns = WEAPON_IDS.filter(id => WEAPONS[id].class === 'shotgun');
    expect(shotguns.length).toBeGreaterThan(0);
    for (const s of shotguns) {
      const total = damageAt(WEAPONS[s], 'worn', 0) * WEAPONS[s].pellets;
      for (const id of WEAPON_IDS) {
        if (WEAPONS[id].pellets > 1) continue;
        expect(total).toBeGreaterThan(damageAt(WEAPONS[id], 'worn', 0));
      }
    }
  });
});

describe('falloff edge at max range', () => {
  it('Ranger keeps 70% at exactly 300 m, then drops to 0 just beyond', () => {
    const w = WEAPONS.ranger;
    expect(damageAt(w, 'worn', 300)).toBe(18.9);
    expect(damageAt(w, 'worn', 300.01)).toBe(0);
  });

  it.each(WEAPON_IDS)('%s: minDamageScale at maxRange, 0 beyond', id => {
    const w = WEAPONS[id];
    expect(damageAt(w, 'worn', w.maxRange)).toBeCloseTo(Math.round(w.damage * w.minDamageScale * 10) / 10, 6);
    expect(damageAt(w, 'worn', w.maxRange + 0.01)).toBe(0);
  });
});

describe('adsFovFor', () => {
  it.each(WEAPON_IDS)('%s: zooms further (lower FOV) with each rarity tier', id => {
    const w = WEAPONS[id];
    let prev = Infinity;
    for (const r of RARITY_IDS) {
      const fov = adsFovFor(w, r);
      expect(fov).toBeLessThanOrEqual(prev);
      expect(fov).toBeGreaterThan(0);
      prev = fov;
    }
    expect(adsFovFor(w, 'worn')).toBe(w.adsFov);
  });
});

describe('ammo tables', () => {
  it('one ammo box never exceeds the carry cap', () => {
    for (const a of Object.keys(AMMO_BOX) as AmmoType[]) {
      expect(AMMO_BOX[a], a).toBeGreaterThan(0);
      expect(AMMO_BOX[a], a).toBeLessThanOrEqual(AMMO_CAP[a]);
    }
  });
});
