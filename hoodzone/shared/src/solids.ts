/**
 * Static building collision: axis-aligned boxes, optionally with a sloped top (stairs, ramps, pitched roofs),
 * in a uniform XZ grid. Movement (client and server), hitscan, bots and the renderer all read the same solids,
 * so what you see is what you collide with. THREE-free and deterministic; queries do not allocate.
 *
 * An Island without `structures` (the Gulag arena, test islands) gets one plain box per Building.
 */
import type { Building, Island } from './island';

export type SolidMat =
  | 'brick' | 'plaster' | 'concrete' | 'formwork' | 'siding' | 'log' | 'corrugated' | 'tile' | 'plank'
  | 'roof' | 'shingle' | 'metal' | 'glass' | 'frosted' | 'trim' | 'earth' | 'furniture' | 'sandbag';

/** Direction the top rises toward: 1 = +x, 2 = -x, 3 = +z, 4 = -z. */
export type SlopeDir = 1 | 2 | 3 | 4;

export interface Solid {
  minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number;
  mat: SolidMat;
  /** Sloped top: from minY at the low end to maxY at the high end. */
  slope?: SlopeDir;
  /** Sloped slab this thick (vertically) with open space below; omitted = filled down to minY. */
  thick?: number;
  tint?: number;
}

/** 0 at the low end of a slope, 1 at the high end (clamped). */
function slopeT(s: Solid, x: number, z: number): number {
  let t = 0;
  switch (s.slope) {
    case 1: t = (x - s.minX) / (s.maxX - s.minX); break;
    case 2: t = (s.maxX - x) / (s.maxX - s.minX); break;
    case 3: t = (z - s.minZ) / (s.maxZ - s.minZ); break;
    case 4: t = (s.maxZ - z) / (s.maxZ - s.minZ); break;
  }
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

export function solidTopAt(s: Solid, x: number, z: number): number {
  return s.slope ? s.minY + (s.maxY - s.minY) * slopeT(s, x, z) : s.maxY;
}

const lowY = (s: Solid) => (s.slope && s.thick !== undefined ? s.minY - s.thick : s.minY);

const CELL = 6;

interface Group { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; solids: Solid[] }

export class SolidSet {
  readonly solids: Solid[] = [];
  private readonly groups: Group[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly stamps: number[] = [];
  private seq = 0;
  private readonly out = { x: 0, z: 0, hit: false };
  /** The solid hit by the last successful raycast. */
  lastHit: Solid | null = null;

  /** Add one building's solids (raycasts cull per group). */
  addGroup(solids: Solid[]): void {
    if (!solids.length) return;
    const g: Group = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity, solids };
    for (const s of solids) {
      g.minX = Math.min(g.minX, s.minX); g.maxX = Math.max(g.maxX, s.maxX);
      g.minY = Math.min(g.minY, lowY(s)); g.maxY = Math.max(g.maxY, s.maxY);
      g.minZ = Math.min(g.minZ, s.minZ); g.maxZ = Math.max(g.maxZ, s.maxZ);
      const idx = this.solids.length;
      this.solids.push(s);
      this.stamps.push(0);
      for (let j = Math.floor(s.minZ / CELL); j <= Math.floor(s.maxZ / CELL); j++) {
        for (let i = Math.floor(s.minX / CELL); i <= Math.floor(s.maxX / CELL); i++) {
          const k = this.key(i, j);
          const c = this.cells.get(k);
          if (c) c.push(idx); else this.cells.set(k, [idx]);
        }
      }
    }
    this.groups.push(g);
  }

  private key(i: number, j: number): number { return (i + 4096) * 8192 + (j + 4096); }

  /** The solid giving the highest top under (x, z) that is no higher than maxY, or null. */
  standingOn(x: number, z: number, maxY: number): Solid | null {
    const cell = this.cells.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!cell) return null;
    let best = -Infinity, hit: Solid | null = null;
    for (let k = 0; k < cell.length; k++) {
      const s = this.solids[cell[k]];
      if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
      const t = solidTopAt(s, x, z);
      if (t <= maxY && t > best) { best = t; hit = s; }
    }
    return hit;
  }

  topAt(x: number, z: number, maxY = Infinity): number {
    const s = this.standingOn(x, z, maxY);
    return s ? solidTopAt(s, x, z) : -Infinity;
  }

  /**
   * Push a vertical body (circle at (x, z), spanning yMin..yMax) out of every solid it overlaps. Solids wholly
   * below yMin or above yMax are ignored; a slope only blocks where it is taller than yMin. Shared result object.
   */
  push(x: number, z: number, r: number, yMin: number, yMax: number): Readonly<{ x: number; z: number; hit: boolean }> {
    const out = this.out;
    out.x = 0; out.z = 0; out.hit = false;
    let cx = x, cz = z;
    const stamp = ++this.seq;
    const i0 = Math.floor((x - r) / CELL), i1 = Math.floor((x + r) / CELL);
    const j0 = Math.floor((z - r) / CELL), j1 = Math.floor((z + r) / CELL);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cell = this.cells.get(this.key(i, j));
      if (!cell) continue;
      for (let k = 0; k < cell.length; k++) {
        const idx = cell[k];
        if (this.stamps[idx] === stamp) continue;
        this.stamps[idx] = stamp;
        const s = this.solids[idx];
        if (s.maxY <= yMin || lowY(s) >= yMax) continue;
        let x0 = s.minX, x1 = s.maxX, z0 = s.minZ, z1 = s.maxZ;
        if (s.slope) {
          // Only the part of the slope that is inside the body's height band blocks.
          const H = s.maxY - s.minY;
          const a = Math.max(0, (yMin - s.minY) / H);
          const b = s.thick === undefined ? 1 : Math.min(1, (yMax - s.minY + s.thick) / H);
          if (a >= b) continue;
          const w = x1 - x0, d = z1 - z0;
          if (s.slope === 1) { x1 = x0 + w * b; x0 += w * a; }
          else if (s.slope === 2) { x0 = x1 - w * b; x1 -= w * a; }
          else if (s.slope === 3) { z1 = z0 + d * b; z0 += d * a; }
          else { z0 = z1 - d * b; z1 -= d * a; }
        }
        const px = cx < x0 ? x0 : cx > x1 ? x1 : cx, pz = cz < z0 ? z0 : cz > z1 ? z1 : cz;
        const dx = cx - px, dz = cz - pz, d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        out.hit = true;
        if (d2 > 1e-10) {
          const d = Math.sqrt(d2);
          cx = px + (dx / d) * r; cz = pz + (dz / d) * r;
        } else {
          const le = cx - x0, ri = x1 - cx, to = cz - z0, bo = z1 - cz, m = Math.min(le, ri, to, bo);
          if (m === le) cx = x0 - r; else if (m === ri) cx = x1 + r; else if (m === to) cz = z0 - r; else cz = z1 + r;
        }
      }
    }
    out.x = cx - x; out.z = cz - z;
    return out;
  }

  blocks(x: number, z: number, r: number, yMin: number, yMax: number): boolean {
    return this.push(x, z, r, yMin, yMax).hit;
  }

  /** Lowest underside at or above `fromY` over a circle at (x, z), or Infinity: the ceiling a jump bumps into. */
  ceilingAt(x: number, z: number, r: number, fromY: number): number {
    let best = Infinity;
    const i0 = Math.floor((x - r) / CELL), i1 = Math.floor((x + r) / CELL);
    const j0 = Math.floor((z - r) / CELL), j1 = Math.floor((z + r) / CELL);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cell = this.cells.get(this.key(i, j));
      if (!cell) continue;
      for (let k = 0; k < cell.length; k++) {
        const s = this.solids[cell[k]];
        const px = x < s.minX ? s.minX : x > s.maxX ? s.maxX : x, pz = z < s.minZ ? s.minZ : z > s.maxZ ? s.maxZ : z;
        const dx = x - px, dz = z - pz;
        if (dx * dx + dz * dz >= r * r) continue;
        const under = s.slope && s.thick !== undefined
          ? Math.min(solidTopAt(s, x - r, z - r), solidTopAt(s, x + r, z + r)) - s.thick : s.minY;
        if (under >= fromY && under < best) best = under;
      }
    }
    return best;
  }

  /**
   * Entry distance of the nearest solid along a unit ray, or null. Solids containing the origin are ignored,
   * and so is clear glass: what you can see through, you can shoot through (frosted panes stop both).
   */
  raycast(o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, maxT: number): number | null {
    let best = maxT;
    this.lastHit = null;
    const ix = 1 / (d.x || 1e-300), iy = 1 / (d.y || 1e-300), iz = 1 / (d.z || 1e-300);
    for (let g = 0; g < this.groups.length; g++) {
      const G = this.groups[g];
      if (boxEntry(o, ix, iy, iz, G.minX, G.minY, G.minZ, G.maxX, G.maxY, G.maxZ, best) < 0) continue;
      for (let k = 0; k < G.solids.length; k++) {
        const s = G.solids[k];
        if (s.mat === 'glass') continue;
        let t = boxEntry(o, ix, iy, iz, s.minX, lowY(s), s.minZ, s.maxX, s.maxY, s.maxZ, best);
        if (t < 0) continue;
        if (s.slope) t = slopeEntry(s, o, d, t, exitT);
        if (t > 0 && t < best) { best = t; this.lastHit = s; }
      }
    }
    return this.lastHit ? best : null;
  }
}

let exitT = 0;

/** Slab test: entry distance (0 when inside), or -1 for a miss. Leaves the exit distance in exitT. */
function boxEntry(
  o: { x: number; y: number; z: number }, ix: number, iy: number, iz: number,
  x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, maxT: number,
): number {
  let a = (x0 - o.x) * ix, b = (x1 - o.x) * ix;
  let lo = Math.min(a, b), hi = Math.max(a, b);
  a = (y0 - o.y) * iy; b = (y1 - o.y) * iy;
  lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
  a = (z0 - o.z) * iz; b = (z1 - o.z) * iz;
  lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
  if (hi < 0 || lo > hi || lo > maxT) return -1;
  exitT = hi;
  return lo > 0 ? lo : 0;
}

/** Clip a ray's [t0, t1] inside a sloped solid's bounds to its slanted top (and underside); -1 = miss. */
function slopeEntry(s: Solid, o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, t0: number, t1: number): number {
  const H = s.maxY - s.minY;
  const alongX = s.slope === 1 || s.slope === 2;
  const len = alongX ? s.maxX - s.minX : s.maxZ - s.minZ;
  const sign = s.slope === 1 || s.slope === 3 ? 1 : -1;
  const start = alongX ? (sign > 0 ? s.minX : s.maxX) : (sign > 0 ? s.minZ : s.maxZ);
  const oa = alongX ? o.x : o.z, da = alongX ? d.x : d.z;
  // Height above the slanted top: f(t) = f0 + f1 t. Inside while f <= 0 (and >= -thick).
  const k = (sign * H) / len;
  const f0 = o.y - s.minY - (oa - start) * k, f1 = d.y - da * k;
  const clip = (g0: number, g1: number): boolean => { // keep g0 + g1 t <= 0
    if (Math.abs(g1) < 1e-12) return g0 <= 0;
    const t = -g0 / g1;
    if (g1 > 0) t1 = Math.min(t1, t); else t0 = Math.max(t0, t);
    return t0 <= t1;
  };
  if (!clip(f0, f1)) return -1;
  if (s.thick !== undefined && !clip(-f0 - s.thick, -f1)) return -1;
  return t0;
}

const cache = new WeakMap<object, SolidSet>();

/** The island's building solids. Plain Buildings (no structures) are solid boxes with a 2 m foundation. */
export function islandSolids(island: Pick<Island, 'buildings' | 'structures'>): SolidSet {
  const key = island.structures ?? island.buildings;
  let set = cache.get(key);
  if (!set) {
    set = new SolidSet();
    if (island.structures) for (const st of island.structures) set.addGroup(st.solids);
    else for (const b of island.buildings) set.addGroup([boxOf(b)]);
    cache.set(key, set);
  }
  return set;
}

function boxOf(b: Building): Solid {
  return { minX: b.x - b.w / 2, maxX: b.x + b.w / 2, minY: b.y - 2, maxY: b.y + b.h, minZ: b.z - b.d / 2, maxZ: b.z + b.d / 2, mat: 'concrete' };
}
