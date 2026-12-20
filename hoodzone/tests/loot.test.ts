import { describe, expect, it } from 'vitest';
import { createIsland, DEFAULT_ISLAND } from '../shared/src/island';
import { describeItem, generateLoot, RARITY_WEIGHTS, rollRarity, rollWeapon, type LootItem } from '../shared/src/loot';
import { createRng } from '../shared/src/rng';
import { AMMO_BOX, AMMO_NAMES, RARITY_IDS, WEAPONS, WEAPON_IDS, type AmmoType } from '../shared/src/weapons';

const island = createIsland(DEFAULT_ISLAND);
const loot = generateLoot(island);

function near(poi: { x: number; z: number; radius: number }, p: { x: number; z: number }) {
  return Math.hypot(p.x - poi.x, p.z - poi.z) <= poi.radius + 2;
}

describe('generateLoot', () => {
  it('is deterministic', () => {
    expect(generateLoot(createIsland(DEFAULT_ISLAND))).toEqual(loot);
  });

  it('ids are unique', () => {
    const ids = [...loot.floor, ...loot.containers, ...loot.targets].map(e => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(island.pois.map(p => [p.id, p] as const))('%s has floor loot, crates and targets', (_id, poi) => {
    expect(loot.floor.filter(f => near(poi, f)).length).toBeGreaterThan(0);
    expect(loot.containers.filter(c => c.kind === 'crate' && near(poi, c)).length).toBeGreaterThan(0);
    expect(loot.targets.filter(t => t.poi === poi.id).length).toBeGreaterThan(0);
  });

  it('military POIs have caches', () => {
    const mil = island.pois.filter(p => p.kind === 'military');
    expect(mil.length).toBeGreaterThan(0);
    for (const p of mil) expect(loot.containers.filter(c => c.kind === 'cache' && near(p, c)).length, p.id).toBeGreaterThan(0);
  });

  it('caches never contain worn weapons', () => {
    const caches = loot.containers.filter(c => c.kind === 'cache');
    expect(caches.length).toBeGreaterThan(0);
    for (const c of caches) for (const it of c.contents) if (it.kind === 'weapon') expect(it.rarity).not.toBe('worn');
  });

  it('every weapon item has a matching ammo box', () => {
    const check = (items: LootItem[]) => {
      for (const w of items) {
        if (w.kind !== 'weapon') continue;
        expect(items.some(a => a.kind === 'ammo' && a.ammo === WEAPONS[w.weapon].ammo && a.amount > 0)).toBe(true);
      }
    };
    for (const c of loot.containers) check(c.contents);
    // Floor drops place the matching ammo immediately after the weapon.
    for (let i = 0; i < loot.floor.length; i++) {
      const it = loot.floor[i].item;
      if (it.kind !== 'weapon') continue;
      const next = loot.floor[i + 1];
      expect(next).toBeDefined();
      expect(next.id).toBe(loot.floor[i].id + 1);
      expect(next.item).toMatchObject({ kind: 'ammo', ammo: WEAPONS[it.weapon].ammo });
    }
  });

  it('loot sits at or above ground, on land', () => {
    for (const e of [...loot.floor, ...loot.containers, ...loot.targets]) {
      expect(e.y).toBeGreaterThanOrEqual(island.heightAt(e.x, e.z) - 1e-6);
      expect(island.heightAt(e.x, e.z)).toBeGreaterThan(0);
    }
    for (const e of [...loot.containers, ...loot.targets]) expect(island.isLand(e.x, e.z)).toBe(true);
  });
});

describe('rollRarity', () => {
  it.each(Object.keys(RARITY_WEIGHTS) as (keyof typeof RARITY_WEIGHTS)[])('%s distribution matches weights', table => {
    const r = createRng(99);
    const N = 20000;
    const counts = new Map(RARITY_IDS.map(id => [id, 0]));
    for (let i = 0; i < N; i++) { const id = rollRarity(table, r); counts.set(id, counts.get(id)! + 1); }
    const w = RARITY_WEIGHTS[table];
    const total = w.reduce((a, b) => a + b, 0);
    RARITY_IDS.forEach((id, i) => {
      expect(Math.abs(counts.get(id)! / N - w[i] / total)).toBeLessThan(0.02);
      if (w[i] === 0) expect(counts.get(id)).toBe(0);
    });
  });
});

describe('rollWeapon distribution', () => {
  it('matches lootWeight proportions over many rolls', () => {
    const r = createRng(2024);
    const n = 60000;
    const counts = Object.fromEntries(WEAPON_IDS.map(id => [id, 0])) as Record<string, number>;
    for (let i = 0; i < n; i++) counts[rollWeapon(r)]++;
    const total = WEAPON_IDS.reduce((t, id) => t + WEAPONS[id].lootWeight, 0);
    for (const id of WEAPON_IDS) {
      expect(counts[id] / n, id).toBeCloseTo(WEAPONS[id].lootWeight / total, 1);
      expect(counts[id], id).toBeGreaterThan(0);
    }
  });

  it('picks by cumulative weight at the extremes', () => {
    expect(rollWeapon(() => 0)).toBe(WEAPON_IDS[0]);
    expect(rollWeapon(() => 0.999999)).toBe(WEAPON_IDS[WEAPON_IDS.length - 1]);
  });
});

describe('describeItem ammo', () => {
  it.each([
    ['light', 45, '45 light rounds'],
    ['medium', 40, '40 medium rounds'],
    ['heavy', 18, '18 heavy rounds'],
    ['shells', 10, '10 shells'],
    ['longshot', 6, '6 longshot rounds'],
  ] as [AmmoType, number, string][])('%s x%d → %s', (ammo, amount, text) => {
    expect(describeItem({ kind: 'ammo', ammo, amount })).toBe(text);
  });

  it('uses AMMO_NAMES for every ammo type and never doubles a noun', () => {
    for (const ammo of Object.keys(AMMO_NAMES) as AmmoType[]) {
      const s = describeItem({ kind: 'ammo', ammo, amount: AMMO_BOX[ammo] });
      expect(s).toBe(`${AMMO_BOX[ammo]} ${AMMO_NAMES[ammo].toLowerCase()}`);
      expect(s).not.toMatch(/shells rounds|rounds rounds/);
    }
  });

  it('singular for one round', () => {
    expect(describeItem({ kind: 'ammo', ammo: 'shells', amount: 1 })).toBe('1 shell');
    expect(describeItem({ kind: 'ammo', ammo: 'light', amount: 1 })).toBe('1 light round');
  });
});
