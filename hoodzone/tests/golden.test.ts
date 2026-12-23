import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createIsland, type Island } from '../shared/src/island';
import { islandSolids } from '../shared/src/solids';
import { generateLoot, type LootItem } from '../shared/src/loot';

/**
 * Golden hashes of the full world generation. Generation uses only exactly specified float ops
 * (see shared/src/detmath.ts), so every JS engine must produce these exact bits. A mismatch means
 * the output changed: if that was intended (new generation rules), re-record the hashes; if not,
 * something non-deterministic (e.g. Math.sin / Math.hypot) crept back into shared/.
 */

/** Serialises numbers (as little-endian float64 bits) and strings into one FNV-1a 32-bit hash. */
class Hasher {
  private h = 0x811c9dc5;
  private readonly dv = new DataView(new ArrayBuffer(8));
  private byte(b: number) { this.h = Math.imul(this.h ^ b, 0x01000193) >>> 0; }
  num(v: number) {
    this.dv.setFloat64(0, v, true);
    for (let i = 0; i < 8; i++) this.byte(this.dv.getUint8(i));
  }
  nums(vs: ArrayLike<number>) { for (let i = 0; i < vs.length; i++) this.num(vs[i]); this.num(vs.length); }
  str(s: string) { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); this.byte(c & 0xff); this.byte(c >>> 8); } this.byte(0); }
  hex() { return this.h.toString(16).padStart(8, '0'); }
}

function hashItem(h: Hasher, it: LootItem) {
  h.str(it.kind);
  if (it.kind === 'weapon') { h.str(it.weapon); h.str(it.rarity); }
  else if (it.kind === 'ammo') { h.str(it.ammo); h.num(it.amount); }
  else h.num(it.amount);
}

function goldenHashes(island: Island): Record<string, string> {
  const out: Record<string, string> = {};

  // Heights: heightAt on every grid node (step = 2 m * size/1000), which reads the cached grid exactly.
  let h = new Hasher();
  const step = 2 * (island.size / 1000), n = Math.round(island.size / step) + 1;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h.num(island.heightAt(-island.half + i * step, -island.half + j * step));
  out.heights = h.hex();

  h = new Hasher();
  for (const p of island.pois) { h.str(p.id); h.num(p.x); h.num(p.z); h.num(p.radius); h.num(p.baseY); }
  for (const r of island.roads) { h.str(r.from); h.str(r.to); h.num(r.a.x); h.num(r.a.z); h.num(r.b.x); h.num(r.b.z); h.num(r.width); }
  out.layout = h.hex();

  h = new Hasher();
  for (const b of island.buildings) { h.str(b.poi); h.nums([b.x, b.z, b.w, b.d, b.h, b.y, b.color]); }
  h.num(island.buildings.length);
  out.buildings = h.hex();

  h = new Hasher();
  for (const b of island.bridges) { h.nums([b.x, b.z, b.y, b.dirX, b.dirZ, b.length, b.width, b.yA, b.yB]); h.nums(b.profile); }
  h.num(island.bridges.length);
  out.bridges = h.hex();

  h = new Hasher();
  const solids = islandSolids(island).solids;
  for (const s of solids) { h.nums([s.minX, s.maxX, s.minY, s.maxY, s.minZ, s.maxZ, s.slope ?? 0, s.thick ?? 0]); h.str(s.mat); }
  h.num(solids.length);
  out.solids = h.hex();

  h = new Hasher();
  for (const p of island.props!) { h.str(p.kind); h.nums([p.x, p.y, p.z, p.yaw, p.color]); }
  h.num(island.props!.length);
  out.props = h.hex();

  h = new Hasher();
  const trees = island.treeSpots(3420);
  for (const t of trees) h.nums([t.x, t.z, t.y, t.scale]);
  h.num(trees.length);
  out.trees = h.hex();

  h = new Hasher();
  const loot = generateLoot(island);
  for (const f of loot.floor) { h.nums([f.id, f.x, f.y, f.z]); hashItem(h, f.item); }
  for (const c of loot.containers) { h.nums([c.id, c.x, c.y, c.z]); h.str(c.kind); for (const it of c.contents) hashItem(h, it); h.num(c.contents.length); }
  for (const t of loot.targets) { h.nums([t.id, t.x, t.y, t.z, t.moving ? 1 : 0]); h.str(t.poi); }
  h.nums([loot.floor.length, loot.containers.length, loot.targets.length]);
  out.loot = h.hex();

  return out;
}

const GOLDEN: Record<string, Record<string, string>> = {
  '1/1000': { heights: '5713e32c', layout: '257fb1c3', buildings: '82f14d39', bridges: 'a39d85d9', solids: '9fd0dd5c', props: 'd45a0387', trees: 'eab51bc0', loot: 'cda036da' },
  '7/1000': { heights: 'e7a0c856', layout: 'e417cc23', buildings: '19327eaa', bridges: 'c8a0e083', solids: '84eb5fd1', props: '193915fd', trees: 'e172435c', loot: 'bd724162' },
  '42/1000': { heights: '36363195', layout: '7616d51d', buildings: '5dfb79a8', bridges: 'bc779a4a', solids: 'ebb67b1e', props: '4ddae06c', trees: 'ea0b62c7', loot: '8286a93c' },
  '1/1500': { heights: '40359b27', layout: '3e0de802', buildings: 'e802e5eb', bridges: 'fb4a315c', solids: 'f0200cc8', props: '97e32b61', trees: '85f88e9e', loot: '56dbfa53' },
  '7/1500': { heights: '69bc82b6', layout: 'bfc80086', buildings: 'f3d24663', bridges: '2fc2f8cf', solids: '0a966576', props: 'c2eb428e', trees: 'af54c7dd', loot: 'e1c3f855' },
  '42/1500': { heights: 'c36093e3', layout: 'f406f75c', buildings: 'bf7bc15a', bridges: 'd2c72912', solids: 'df4a9dec', props: 'f65def20', trees: '9c44e273', loot: 'ee7b96ad' },
};

describe('world generation golden hashes (cross-engine determinism)', () => {
  for (const size of [1000, 1500]) {
    for (const seed of [1, 7, 42]) {
      it(`seed ${seed}, size ${size}`, () => {
        expect(goldenHashes(createIsland({ seed, size }))).toEqual(GOLDEN[`${seed}/${size}`]);
      });
    }
  }
});

describe('shared/ uses only exactly specified Math', () => {
  // These are not required to be correctly rounded, so engines may differ by an ulp. Use detmath.
  const BANNED = /Math\.(sin|cos|tan|asin|acos|atan2?|sinh|cosh|tanh|asinh|acosh|atanh|exp|expm1|log|log1p|log2|log10|pow|cbrt|hypot)\s*\(|\*\*/;
  const dir = join(__dirname, '../shared/src');
  for (const file of readdirSync(dir).filter(f => f.endsWith('.ts') && f !== 'detmath.ts')) {
    it(file, () => {
      const code = readFileSync(join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      const hits = code.split('\n').map((l, i) => [i + 1, l] as const).filter(([, l]) => BANNED.test(l));
      expect(hits).toEqual([]);
    });
  }
});
