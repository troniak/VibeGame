import { describe, expect, it } from 'vitest';
import { bridgeDeckY, createIsland, DEFAULT_ISLAND, type Bridge, type Island, type Vec2 } from '../shared/src/island';
import { gridLabel, POIS } from '../shared/src/map';

const island = createIsland(DEFAULT_ISLAND);

function segIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const r = { x: b.x - a.x, z: b.z - a.z }, s = { x: d.x - c.x, z: d.z - c.z };
  const den = r.x * s.z - r.z * s.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * s.z - (c.z - a.z) * s.x) / den;
  const u = ((c.x - a.x) * r.z - (c.z - a.z) * r.x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a.x + r.x * t, z: a.z + r.z * t };
}

function samplePoints(isl: Island, n = 25): Vec2[] {
  const out: Vec2[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out.push({ x: -isl.half + (i + 0.5) * isl.size / n, z: -isl.half + (j + 0.5) * isl.size / n });
  return out;
}

describe('determinism', () => {
  it('same seed gives identical heights and buildings', () => {
    const other = createIsland({ seed: DEFAULT_ISLAND.seed, size: DEFAULT_ISLAND.size });
    for (const p of samplePoints(island)) expect(other.heightAt(p.x, p.z)).toBe(island.heightAt(p.x, p.z));
    expect(other.buildings).toEqual(island.buildings);
    expect(other.bridges).toEqual(island.bridges);
    expect(other.pois).toEqual(island.pois);
  });

  it('different seeds differ', () => {
    const other = createIsland({ seed: 1234, size: 1000 });
    const diffs = samplePoints(island).filter(p => other.heightAt(p.x, p.z) !== island.heightAt(p.x, p.z));
    expect(diffs.length).toBeGreaterThan(50);
    expect(other.buildings).not.toEqual(island.buildings);
  });
});

describe('POIs', () => {
  it('has 16 POIs with unique ids and names', () => {
    expect(island.pois).toHaveLength(16);
    expect(new Set(island.pois.map(p => p.id)).size).toBe(16);
    expect(new Set(island.pois.map(p => p.name)).size).toBe(16);
  });

  it.each(island.pois.map(p => [p.id, p] as const))('%s is on land', (_id, p) => {
    expect(island.heightAt(p.x, p.z)).toBeGreaterThan(1);
  });

  it('POIs are radius-separated', () => {
    const bad: string[] = [];
    for (let i = 0; i < island.pois.length; i++) for (let j = i + 1; j < island.pois.length; j++) {
      const a = island.pois[i], b = island.pois[j];
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d < (a.radius + b.radius) * 0.9) bad.push(`${a.id}-${b.id} ${d.toFixed(0)} < ${((a.radius + b.radius) * 0.9).toFixed(0)}`);
    }
    expect(bad).toEqual([]);
  });

  it('POIs keep clear of the river', () => {
    const bad = island.pois
      .filter(p => island.riverDistance(p.x, p.z) < island.riverHalfWidth * 2 + p.radius * 0.5)
      .map(p => `${p.id}: ${island.riverDistance(p.x, p.z).toFixed(1)}`);
    expect(bad).toEqual([]);
  });
});

describe('terrain', () => {
  it('island edges and corners are water', () => {
    const h = island.half - 1;
    for (const t of [-1, -0.5, 0, 0.5, 1]) {
      for (const [x, z] of [[t * h, -h], [t * h, h], [-h, t * h], [h, t * h]]) {
        expect(island.heightAt(x, z), `${x},${z}`).toBeLessThan(0);
      }
    }
  });

  it('river centre line is water except at bridges', () => {
    const bad: string[] = [];
    const { river, bridges } = island;
    for (let i = 0; i < river.length - 1; i++) {
      const a = river[i], b = river[i + 1];
      for (let s = 0; s <= 40; s++) {
        const x = a.x + (b.x - a.x) * s / 40, z = a.z + (b.z - a.z) * s / 40;
        if (Math.abs(x) > island.half || Math.abs(z) > island.half) continue;
        if (bridges.some(br => Math.hypot(x - br.x, z - br.z) < br.length / 2 + 2)) continue;
        const h = island.heightAt(x, z);
        if (h >= 0) bad.push(`${x.toFixed(0)},${z.toFixed(0)}: ${h.toFixed(2)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('every road crossing the river has a bridge above water', () => {
    let crossings = 0;
    for (const road of island.roads) {
      for (let i = 0; i < island.river.length - 1; i++) {
        const hit = segIntersect(road.a, road.b, island.river[i], island.river[i + 1]);
        if (!hit) continue;
        crossings++;
        const along = (b: Bridge) => (hit.x - b.x) * b.dirX + (hit.z - b.z) * b.dirZ;
        const across = (b: Bridge) => -(hit.x - b.x) * b.dirZ + (hit.z - b.z) * b.dirX;
        const br = island.bridges.find(b => Math.abs(along(b)) <= b.length / 2 && Math.abs(across(b)) < 1e-6);
        expect(br, `${road.from}-${road.to}`).toBeDefined();
        const deck = bridgeDeckY(br!, along(br!));
        expect(deck).toBeGreaterThan(0.5);
        expect(br!.length).toBeGreaterThan(island.riverHalfWidth * 2);
        expect(island.surfaceAt(hit.x, hit.z)).toBeCloseTo(deck, 6);
      }
    }
    expect(crossings).toBeGreaterThan(0);
    // A road through a river vertex hits both adjacent segments but gets one bridge.
    expect(island.bridges.length).toBeLessThanOrEqual(crossings);
    expect(island.bridges.length).toBeGreaterThan(0);
  });
});

describe('buildings', () => {
  it('sit on land', () => {
    for (const b of island.buildings) {
      expect(b.y).toBeGreaterThanOrEqual(1);
      expect(island.isLand(b.x, b.z)).toBe(true);
    }
  });

  it('do not overlap each other', () => {
    const bs = island.buildings;
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i], b = bs[j];
      const overlap = Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.z - b.z) < (a.d + b.d) / 2;
      expect(overlap, `${i}/${j}`).toBe(false);
    }
  });

  it('each POI got at least half its requested buildings', () => {
    const bad = island.pois
      .map(p => ({ id: p.id, want: p.buildings, got: island.buildings.filter(b => b.poi === p.id).length }))
      .filter(r => r.got < r.want / 2);
    expect(bad).toEqual([]);
  });

  it('surfaceAt returns the roof from above and the ground floor from below', () => {
    expect(island.buildings.length).toBeGreaterThan(0);
    for (const b of island.buildings) {
      if (b.arch === 'gas') continue; // open forecourt between the shop and the canopy
      const roof = island.surfaceAt(b.x, b.z);
      expect(roof).toBeGreaterThan(b.y + 2.4);
      expect(roof).toBeLessThanOrEqual(b.y + b.h + 1e-6);
      expect(island.surfaceAt(b.x, b.z, roof + 5)).toBeCloseTo(roof, 6);
      expect(island.groundAt!(b.x, b.z)).toBeCloseTo(island.heightAt(b.x, b.z), 6);
    }
  });

  it('stand on lots levelled to the building, so terrain never pokes through a floor', () => {
    for (const b of island.buildings) for (const fx of [-0.5, -0.25, 0, 0.25, 0.5]) for (const fz of [-0.5, -0.25, 0, 0.25, 0.5]) {
      expect(island.heightAt(b.x + fx * b.w, b.z + fz * b.d)).toBeCloseTo(b.y, 3);
    }
  });
});

describe('trees', () => {
  it('are deterministic, on land and outside POIs', () => {
    const a = island.treeSpots(300), b = createIsland(DEFAULT_ISLAND).treeSpots(300);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(200);
    for (const t of a) {
      expect(island.isLand(t.x, t.z)).toBe(true);
      expect(t.y).toBeGreaterThan(1);
      for (const p of island.pois) expect(Math.hypot(t.x - p.x, t.z - p.z)).toBeGreaterThanOrEqual(p.radius);
    }
  });
});

describe('size 1500', () => {
  const big = createIsland({ seed: 7, size: 1500 });
  it('scales POIs by 1.5', () => {
    expect(big.half).toBe(750);
    big.pois.forEach((p, i) => {
      expect(p.x).toBeCloseTo(POIS[i].x * 1.5, 6);
      expect(p.z).toBeCloseTo(POIS[i].z * 1.5, 6);
      expect(p.radius).toBeCloseTo(POIS[i].radius * 1.5, 6);
      expect(big.heightAt(p.x, p.z)).toBeGreaterThan(1);
    });
    expect(big.buildings.length).toBeGreaterThan(0);
    expect(big.heightAt(-749, -749)).toBeLessThan(0);
  });
});

describe('gridLabel', () => {
  it('maps corners and centre', () => {
    expect(gridLabel(-499, -499, 1000)).toBe('A1');
    expect(gridLabel(499, -499, 1000)).toBe('H1');
    expect(gridLabel(-499, 499, 1000)).toBe('A8');
    expect(gridLabel(499, 499, 1000)).toBe('H8');
    expect(gridLabel(1, 1, 1000)).toBe('E5');
    expect(gridLabel(-5000, 5000, 1000)).toBe('A8');
    expect(gridLabel(-749, -749, 1500)).toBe('A1');
    expect(gridLabel(749, 749, 1500)).toBe('H8');
  });
});

describe('seed normalisation', () => {
  const tiny = (seed: number) => createIsland({ seed, size: 200 });
  it('fractional seeds and seeds 2^32 apart give the same island as the integer seed', () => {
    const base = tiny(7);
    for (const s of [7.9, 7 + 2 ** 32]) {
      const other = tiny(s);
      expect(other.config.seed).toBe(7);
      expect(other.buildings).toEqual(base.buildings);
      for (const p of samplePoints(base, 8)) expect(other.heightAt(p.x, p.z)).toBe(base.heightAt(p.x, p.z));
    }
  });
  it('negative and non-finite seeds normalise to unsigned 32-bit integers', () => {
    expect(tiny(-1).config.seed).toBe(2 ** 32 - 1);
    expect(tiny(NaN).config.seed).toBe(0);
    expect(tiny(Infinity).config.seed).toBe(0);
    expect(tiny(NaN).buildings).toEqual(tiny(0).buildings);
  });
});

describe('input guards', () => {
  it('rejects non-positive or non-finite sizes', () => {
    for (const size of [0, -100, NaN, Infinity]) expect(() => createIsland({ seed: 1, size })).toThrow(RangeError);
  });
  it('clamps tiny sizes to a usable grid', () => {
    const isl = createIsland({ seed: 1, size: 5 });
    expect(isl.size).toBeGreaterThanOrEqual(200);
    expect(Number.isFinite(isl.heightAt(0, 0))).toBe(true);
  });
  it('heightAt and surfaceAt stay finite for non-finite input', () => {
    for (const [x, z] of [[NaN, 0], [0, NaN], [Infinity, 0], [0, -Infinity]]) {
      expect(Number.isFinite(island.heightAt(x, z))).toBe(true);
      expect(Number.isFinite(island.surfaceAt(x, z))).toBe(true);
      expect(Number.isFinite(island.surfaceAt(x, z, NaN))).toBe(true);
    }
    expect(Number.isFinite(island.surfaceAt(0, 0, NaN))).toBe(true);
  });
});
