import { describe, expect, it } from 'vitest';
import { BRIDGE_CLEARANCE, bridgeDeckY, createIsland, SEA_LEVEL, type Bridge, type Island } from '../shared/src/island';

const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);
const SIZES = [1000, 1500];
const STEP = 0.6;

const islands: Island[] = [];
for (const size of SIZES) for (const seed of SEEDS) islands.push(createIsland({ seed, size }));

const label = (isl: Island, i: number) => `seed ${isl.config.seed} size ${isl.size} bridge ${i}`;
const point = (b: Bridge, along: number) => ({ x: b.x + b.dirX * along, z: b.z + b.dirZ * along });

describe('bridge decks', () => {
  it('meet the bank terrain within step height at both ends', () => {
    const bad: string[] = [];
    let worst = 0;
    for (const isl of islands) isl.bridges.forEach((b, i) => {
      for (const sign of [-1, 1]) {
        const deck = bridgeDeckY(b, sign * b.length / 2);
        for (const past of [0.25, 1]) {
          const p = point(b, sign * (b.length / 2 + past));
          const gap = Math.abs(deck - isl.heightAt(p.x, p.z));
          worst = Math.max(worst, gap);
          if (gap > STEP) bad.push(`${label(isl, i)} end ${sign}: ${gap.toFixed(2)} m`);
        }
      }
      expect(b.yA).toBeCloseTo(bridgeDeckY(b, -b.length / 2), 9);
      expect(b.yB).toBeCloseTo(bridgeDeckY(b, b.length / 2), 9);
    });
    expect(bad).toEqual([]);
    expect(worst).toBeLessThan(0.35);
  });

  it('can be walked across from either bank along the centreline without a step > 0.6 m', () => {
    const bad: string[] = [];
    for (const isl of islands) isl.bridges.forEach((b, i) => {
      for (const dir of [1, -1]) {
        const start = point(b, -dir * (b.length / 2 + 4));
        let y = isl.heightAt(start.x, start.z);
        let onDeck = 0;
        for (let s = -b.length / 2 - 4; s <= b.length / 2 + 4; s += 0.25) {
          const p = point(b, dir * s);
          const next = isl.surfaceAt(p.x, p.z, y);
          if (next - y > STEP) { bad.push(`${label(isl, i)} dir ${dir} at ${s.toFixed(1)}: +${(next - y).toFixed(2)}`); break; }
          if (Math.abs(s) < b.length / 2 - 0.5 && Math.abs(next - bridgeDeckY(b, dir * s)) < 1e-6) onDeck++;
          y = next;
        }
        if (onDeck === 0) bad.push(`${label(isl, i)} dir ${dir}: never on deck`);
        // Walker must actually have stayed on the deck over the river (not fallen in).
        if (y < SEA_LEVEL) bad.push(`${label(isl, i)} dir ${dir}: ended in water`);
      }
    });
    expect(bad).toEqual([]);
  });

  it('stays above water, with clearance over the river', () => {
    const bad: string[] = [];
    for (const isl of islands) isl.bridges.forEach((b, i) => {
      for (let s = -b.length / 2; s <= b.length / 2; s += 0.5) {
        const p = point(b, s);
        const ground = isl.heightAt(p.x, p.z);
        const deck = bridgeDeckY(b, s);
        if (deck <= SEA_LEVEL + 0.5) bad.push(`${label(isl, i)} at ${s.toFixed(1)}: deck ${deck.toFixed(2)}`);
        if (ground < SEA_LEVEL - 0.5 && deck < BRIDGE_CLEARANCE - 1e-6) bad.push(`${label(isl, i)} at ${s.toFixed(1)}: low over water ${deck.toFixed(2)}`);
        if (deck < ground - 1e-6 && ground < 0.5) bad.push(`${label(isl, i)} at ${s.toFixed(1)}: under ground`);
      }
      // Never ends in water.
      for (const sign of [-1, 1]) {
        const p = point(b, sign * b.length / 2);
        if (isl.heightAt(p.x, p.z) <= SEA_LEVEL) bad.push(`${label(isl, i)} end ${sign} in water`);
      }
      // River centre line under the bridge is covered: the crossing point is on the deck.
      expect(b.y).toBe(Math.max(...b.profile));
    });
    expect(bad).toEqual([]);
  });

  it('decks have walkable grades', () => {
    for (const isl of islands) for (const b of isl.bridges) {
      const ds = b.length / (b.profile.length - 1);
      for (let j = 1; j < b.profile.length; j++) expect(Math.abs(b.profile[j] - b.profile[j - 1]) / ds).toBeLessThan(0.6);
    }
  });

  it('no two bridges overlap', () => {
    for (const isl of islands) {
      for (let i = 0; i < isl.bridges.length; i++) for (let j = i + 1; j < isl.bridges.length; j++) {
        const a = isl.bridges[i], b = isl.bridges[j];
        const same = Math.abs(a.dirX * b.dirZ - a.dirZ * b.dirX) < 1e-6 && Math.hypot(a.x - b.x, a.z - b.z) < (a.length + b.length) / 2;
        expect(same, `${label(isl, i)} vs ${j}`).toBe(false);
      }
    }
  });
});

// Shares the 80 islands built above (building them is the slow part of this suite).
describe('buildings across seeds and sizes', () => {
  it('no corner or edge hangs over lower ground', () => {
    const bad: string[] = [];
    for (const isl of islands) for (const b of isl.buildings) {
      for (const fx of [-0.5, 0, 0.5]) for (const fz of [-0.5, 0, 0.5]) {
        const g = isl.heightAt(b.x + fx * b.w, b.z + fz * b.d);
        if (g < b.y - 0.05) bad.push(`seed ${isl.config.seed} size ${isl.size} ${b.poi}: ${(b.y - g).toFixed(2)} m gap`);
      }
    }
    expect(bad).toEqual([]);
  });
});
