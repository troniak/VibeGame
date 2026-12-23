/**
 * Static collision for world props: tree trunks, rocks, supply crates and military caches.
 *
 * THREE-free and deterministic (detmath only), so practice, online client prediction and the authoritative
 * server all build the identical set. Built once per island from the same deterministic data the renderer uses (island.treeSpots and the loot
 * layout's containers), with shapes sized to the procedural models (client/src/assets/procedural.ts) as
 * WorldView / LootManager place them. Colliders live in a uniform XZ grid so player and bullet queries only
 * touch nearby props. Every query is allocation-free.
 *
 * Shapes:
 *  - tree  : vertical cylinder around the trunk (not the canopy). Not standable.
 *  - rock  : ellipsoid ("dome"): standable, with a rounded top.
 *  - crate / cache / box : yaw-rotated box (OBB in XZ, flat in Y). World props are one or more boxes each.
 */
import { dcos, dsin } from './detmath';
import type { Island } from './island';
import type { LootContainer } from './loot';
import { hash2 } from './rng';
import { propBoxes } from './worldProps';

// Keep in sync with client/src/world/WorldView.ts (TREE_MAX, ROCK_COUNT, TREE_COUNT): WorldView draws the
// first TREE_MAX spots of island.treeSpots(TREE_MAX + ROCK_COUNT) as trees and the rest as rocks.
export const PROP_TREE_MAX = 3000;
export const PROP_ROCK_COUNT = 420;
/** Trees WorldView shows per quality (first N spots). Pass to setTreeLimit so hidden trees don't collide. */
export const PROP_TREE_COUNT = { low: 800, medium: 1800, high: 3000 } as const;

/** Crate model: 1.0 x 0.7 box, 0.7 tall + lid -> ~0.74 m top. */
export const CRATE_SIZE = { w: 1.04, d: 0.74, h: 0.74 };
/** Military cache model: 0.95 x 0.48 base, 0.3 + 0.14 lid -> ~0.44 m top (a step, not a wall). */
export const CACHE_SIZE = { w: 0.97, d: 0.5, h: 0.45 };

const CELL = 16;
const SHAPE_CYL = 0, SHAPE_BOX = 1, SHAPE_DOME = 2;

export type PropKind = 'tree' | 'rock' | 'crate' | 'cache' | 'box';

export type TreeSpecies = 'conifer' | 'broadleaf' | 'birch';
/** Species of tree spot `i`: conifers on high ground and in the mix below, broadleaves and birches elsewhere. */
export function treeSpecies(i: number, y: number, seed: number): TreeSpecies {
  if (y > 16) return 'conifer';
  const h = hash2(i, 77, seed);
  return h < 0.42 ? 'conifer' : h < 0.78 ? 'broadleaf' : 'birch';
}
/** Trunk collider per species (metres at scale 1). */
export const TRUNK: Record<TreeSpecies, { r: number; h: number }> = {
  conifer: { r: 0.22, h: 2.2 }, broadleaf: { r: 0.26, h: 2.6 }, birch: { r: 0.13, h: 4 },
};

export interface PropCollider {
  readonly index: number;
  readonly kind: PropKind;
  /** Loot container id for crates/caches, tree/rock spot index otherwise. */
  readonly id: number;
  readonly shape: number;
  readonly x: number;
  readonly z: number;
  /** Vertical extent. For domes: cy -/+ rv. */
  readonly y0: number;
  readonly y1: number;
  /** Cylinder radius, or dome horizontal radius. */
  readonly r: number;
  /** Box half extents (local x / z) and yaw (cos, sin). */
  readonly hw: number;
  readonly hd: number;
  readonly cos: number;
  readonly sin: number;
  /** Dome centre height and vertical radius. */
  readonly cy: number;
  readonly rv: number;
  readonly standable: boolean;
  enabled: boolean;
  /** Query stamp (dedupes props that span several grid cells). */
  stamp: number;
}

/** Cumulative push-out returned by overlapCircle. Shared and overwritten by the next call. */
export interface PushOut { x: number; z: number; hit: boolean }

export class PropColliders {
  readonly props: PropCollider[] = [];
  private readonly cells: number[][];
  private readonly n: number;
  private readonly origin: number;
  private stampSeq = 0;
  private readonly push: PushOut = { x: 0, z: 0, hit: false };
  private readonly byContainer = new Map<number, number>();
  /** Kind of the prop hit by the last successful raycast. */
  lastHitKind: PropKind | null = null;
  lastHitId = -1;

  /** `half`: half the island size; the grid covers [-half, half] on both axes (props outside are clamped in). */
  constructor(half: number) {
    this.origin = -half;
    this.n = Math.max(1, Math.ceil((half * 2) / CELL));
    this.cells = Array.from({ length: this.n * this.n }, () => []);
  }

  get count(): number { return this.props.length; }

  // ---------- Building ----------

  addCylinder(kind: PropKind, id: number, x: number, z: number, r: number, y0: number, y1: number, standable = false): PropCollider {
    return this.insert({ kind, id, shape: SHAPE_CYL, x, z, y0, y1, r, hw: r, hd: r, cos: 1, sin: 0, cy: 0, rv: 0, standable }, r, r);
  }

  /** Yaw-rotated box, `yaw` as THREE's rotation.y. `w` along local x, `d` along local z. */
  addBox(kind: PropKind, id: number, x: number, z: number, w: number, d: number, y0: number, y1: number, yaw = 0, standable = true): PropCollider {
    const cos = dcos(yaw), sin = dsin(yaw);
    const hw = w / 2, hd = d / 2;
    const ex = Math.abs(cos) * hw + Math.abs(sin) * hd, ez = Math.abs(sin) * hw + Math.abs(cos) * hd;
    return this.insert({ kind, id, shape: SHAPE_BOX, x, z, y0, y1, r: 0, hw, hd, cos, sin, cy: 0, rv: 0, standable }, ex, ez);
  }

  /** Ellipsoid centred at (x, cy, z) with horizontal radius rh and vertical radius rv. */
  addDome(kind: PropKind, id: number, x: number, cy: number, z: number, rh: number, rv: number, standable = true): PropCollider {
    return this.insert({ kind, id, shape: SHAPE_DOME, x, z, y0: cy - rv, y1: cy + rv, r: rh, hw: rh, hd: rh, cos: 1, sin: 0, cy, rv, standable }, rh, rh);
  }

  private insert(p: Omit<PropCollider, 'index' | 'enabled' | 'stamp'>, ex: number, ez: number): PropCollider {
    const c: PropCollider = { ...p, index: this.props.length, enabled: true, stamp: 0 };
    this.props.push(c);
    if (c.kind === 'crate' || c.kind === 'cache') this.byContainer.set(c.id, c.index);
    const i0 = this.cellOf(c.x - ex), i1 = this.cellOf(c.x + ex);
    const j0 = this.cellOf(c.z - ez), j1 = this.cellOf(c.z + ez);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.cells[j * this.n + i].push(c.index);
    return c;
  }

  /** Disable a loot container's collider (crates/caches, by container id). Returns whether one existed. */
  remove(containerId: number): boolean {
    const i = this.byContainer.get(containerId);
    if (i === undefined) return false;
    this.props[i].enabled = false;
    return true;
  }

  /** Trees with spot index >= n stop colliding (match the trees WorldView shows at the current quality). */
  setTreeLimit(n: number): void {
    for (const p of this.props) if (p.kind === 'tree') p.enabled = p.id < n;
  }

  // ---------- Queries ----------

  private cellOf(v: number): number {
    const c = Math.floor((v - this.origin) / CELL);
    return c < 0 ? 0 : c >= this.n ? this.n - 1 : c;
  }

  /** Every enabled prop whose cells overlap the XZ rectangle, once each. Not re-entrant. */
  private forEachNear(minX: number, minZ: number, maxX: number, maxZ: number, fn: (p: PropCollider) => void): void {
    const stamp = ++this.stampSeq;
    const i0 = this.cellOf(minX), i1 = this.cellOf(maxX), j0 = this.cellOf(minZ), j1 = this.cellOf(maxZ);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const cell = this.cells[j * this.n + i];
        for (let k = 0; k < cell.length; k++) {
          const p = this.props[cell[k]];
          if (p.stamp === stamp || !p.enabled) continue;
          p.stamp = stamp;
          fn(p);
        }
      }
    }
  }

  /** Props near (x, z) within `radius` (for tests and debugging; allocates). */
  query(x: number, z: number, radius: number): PropCollider[] {
    const out: PropCollider[] = [];
    this.forEachNear(x - radius, z - radius, x + radius, z + radius, p => { out.push(p); });
    return out;
  }

  /**
   * Push a vertical body (circle of `radius` at (x, z), spanning yMin..yMax) out of every prop it overlaps.
   * Props entirely below yMin (e.g. a step-height cache when yMin = feet + step) or above yMax are ignored.
   * Returns the cumulative XZ displacement in a shared object (overwritten by the next call).
   */
  overlapCircle(x: number, z: number, radius: number, yMin: number, yMax: number): Readonly<PushOut> {
    const out = this.push;
    out.x = 0; out.z = 0; out.hit = false;
    const stamp = ++this.stampSeq;
    const pad = radius;
    const i0 = this.cellOf(x - pad), i1 = this.cellOf(x + pad), j0 = this.cellOf(z - pad), j1 = this.cellOf(z + pad);
    let cx = x, cz = z;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const cell = this.cells[j * this.n + i];
        for (let k = 0; k < cell.length; k++) {
          const p = this.props[cell[k]];
          if (p.stamp === stamp || !p.enabled) continue;
          p.stamp = stamp;
          if (p.y1 <= yMin || p.y0 >= yMax) continue;
          if (p.shape === SHAPE_BOX) {
            const wx = cx - p.x, wz = cz - p.z;
            const lx = p.cos * wx - p.sin * wz, lz = p.sin * wx + p.cos * wz;
            const qx = lx < -p.hw ? -p.hw : lx > p.hw ? p.hw : lx;
            const qz = lz < -p.hd ? -p.hd : lz > p.hd ? p.hd : lz;
            let ddx = lx - qx, ddz = lz - qz;
            const d2 = ddx * ddx + ddz * ddz;
            if (d2 >= radius * radius) continue;
            let nlx: number, nlz: number;
            if (d2 > 1e-10) {
              const d = Math.sqrt(d2);
              nlx = qx + (ddx / d) * radius; nlz = qz + (ddz / d) * radius;
            } else {
              // Centre inside the box: leave by the nearest side.
              const ex = p.hw - Math.abs(lx), ez = p.hd - Math.abs(lz);
              if (ex < ez) { nlx = (lx < 0 ? -1 : 1) * (p.hw + radius); nlz = lz; }
              else { nlx = lx; nlz = (lz < 0 ? -1 : 1) * (p.hd + radius); }
            }
            ddx = nlx - lx; ddz = nlz - lz;
            cx += p.cos * ddx + p.sin * ddz;
            cz += -p.sin * ddx + p.cos * ddz;
            out.hit = true;
          } else {
            let r = p.r;
            if (p.shape === SHAPE_DOME) {
              // Widest slice of the ellipsoid inside the body's height band.
              const dy = p.cy < yMin ? yMin - p.cy : p.cy > yMax ? p.cy - yMax : 0;
              const f = 1 - (dy / p.rv) * (dy / p.rv);
              if (f <= 0) continue;
              r *= Math.sqrt(f);
            }
            const R = r + radius;
            const ddx = cx - p.x, ddz = cz - p.z;
            const d2 = ddx * ddx + ddz * ddz;
            if (d2 >= R * R) continue;
            if (d2 > 1e-10) {
              const d = Math.sqrt(d2), s = (R - d) / d;
              cx += ddx * s; cz += ddz * s;
            } else {
              cx += R;
            }
            out.hit = true;
          }
        }
      }
    }
    out.x = cx - x; out.z = cz - z;
    return out;
  }

  /** Whether a body circle overlaps any prop in the height band (same rules as overlapCircle). */
  blocksCircle(x: number, z: number, radius: number, yMin: number, yMax: number): boolean {
    return this.overlapCircle(x, z, radius, yMin, yMax).hit;
  }

  /** Highest standable prop top under the point (x, z) that is no higher than maxY, or -Infinity. */
  topAt(x: number, z: number, maxY = Infinity): number {
    let best = -Infinity;
    const cell = this.cells[this.cellOf(z) * this.n + this.cellOf(x)];
    for (let k = 0; k < cell.length; k++) {
      const p = this.props[cell[k]];
      if (!p.enabled || !p.standable || p.y1 <= best) continue;
      let top: number;
      if (p.shape === SHAPE_BOX) {
        const wx = x - p.x, wz = z - p.z;
        const lx = p.cos * wx - p.sin * wz, lz = p.sin * wx + p.cos * wz;
        if (lx < -p.hw || lx > p.hw || lz < -p.hd || lz > p.hd) continue;
        top = p.y1;
      } else {
        const dx = x - p.x, dz = z - p.z;
        const q = (dx * dx + dz * dz) / (p.r * p.r);
        if (q >= 1) continue;
        top = p.shape === SHAPE_DOME ? p.cy + p.rv * Math.sqrt(1 - q) : p.y1;
      }
      if (top <= maxY && top > best) best = top;
    }
    return best;
  }

  /** Lowest underside at or above `fromY` of a box over a circle at (x, z), or Infinity (open container roofs). */
  ceilingAt(x: number, z: number, radius: number, fromY: number): number {
    let best = Infinity;
    const cell = this.cells[this.cellOf(z) * this.n + this.cellOf(x)];
    for (let k = 0; k < cell.length; k++) {
      const p = this.props[cell[k]];
      if (!p.enabled || p.shape !== SHAPE_BOX || p.y0 < fromY || p.y0 >= best) continue;
      const wx = x - p.x, wz = z - p.z;
      const lx = p.cos * wx - p.sin * wz, lz = p.sin * wx + p.cos * wz;
      if (Math.abs(lx) < p.hw + radius && Math.abs(lz) < p.hd + radius) best = p.y0;
    }
    return best;
  }

  /**
   * Nearest prop hit along a ray (dir need not be unit length; distances are in units of |dir|), within
   * maxDist, or null. Props the origin is inside are ignored. Walks the grid cells along the ray (DDA).
   */
  raycast(o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, maxDist: number): number | null {
    this.lastHitKind = null;
    this.lastHitId = -1;
    const stamp = ++this.stampSeq;
    const g0 = this.origin, g1 = this.origin + this.n * CELL;
    // Clip the ray to the grid square.
    let t0 = 0, t1 = maxDist;
    if (Math.abs(d.x) < 1e-12) { if (o.x < g0 || o.x > g1) return null; }
    else {
      let a = (g0 - o.x) / d.x, b = (g1 - o.x) / d.x;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a; if (b < t1) t1 = b;
    }
    if (Math.abs(d.z) < 1e-12) { if (o.z < g0 || o.z > g1) return null; }
    else {
      let a = (g0 - o.z) / d.z, b = (g1 - o.z) / d.z;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a; if (b < t1) t1 = b;
    }
    if (t0 > t1) return null;

    const sx = o.x + d.x * t0, sz = o.z + d.z * t0;
    let ix = this.cellOf(sx), iz = this.cellOf(sz);
    const stepX = d.x > 0 ? 1 : -1, stepZ = d.z > 0 ? 1 : -1;
    const tDX = Math.abs(d.x) < 1e-12 ? Infinity : CELL / Math.abs(d.x);
    const tDZ = Math.abs(d.z) < 1e-12 ? Infinity : CELL / Math.abs(d.z);
    let tMX = Math.abs(d.x) < 1e-12 ? Infinity : (g0 + (ix + (d.x > 0 ? 1 : 0)) * CELL - o.x) / d.x;
    let tMZ = Math.abs(d.z) < 1e-12 ? Infinity : (g0 + (iz + (d.z > 0 ? 1 : 0)) * CELL - o.z) / d.z;

    let best = maxDist;
    let hit: PropCollider | null = null;
    for (let guard = 0; guard < this.n * 2 + 2; guard++) {
      const cell = this.cells[iz * this.n + ix];
      for (let k = 0; k < cell.length; k++) {
        const p = this.props[cell[k]];
        if (p.stamp === stamp || !p.enabled) continue;
        p.stamp = stamp;
        const t = rayProp(p, o, d, best);
        if (t !== null && t < best) { best = t; hit = p; }
      }
      const tExit = tMX < tMZ ? tMX : tMZ;
      if ((hit && best <= tExit) || tExit > t1) break;
      if (tMX < tMZ) { ix += stepX; tMX += tDX; if (ix < 0 || ix >= this.n) break; }
      else { iz += stepZ; tMZ += tDZ; if (iz < 0 || iz >= this.n) break; }
    }
    if (!hit) return null;
    this.lastHitKind = hit.kind;
    this.lastHitId = hit.id;
    return best;
  }
}

/** Entry distance of a ray into one prop (null if missed, beyond maxT, or the origin is inside). */
function rayProp(p: PropCollider, o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, maxT: number): number | null {
  const ox = o.x - p.x, oz = o.z - p.z;
  if (p.shape === SHAPE_DOME) {
    const ix = 1 / p.r, iy = 1 / p.rv;
    const px = ox * ix, py = (o.y - p.cy) * iy, pz = oz * ix;
    const dx = d.x * ix, dy = d.y * iy, dz = d.z * ix;
    const a = dx * dx + dy * dy + dz * dz;
    const b = px * dx + py * dy + pz * dz;
    const c = px * px + py * py + pz * pz - 1;
    if (c <= 0) return null; // inside
    const disc = b * b - a * c;
    if (disc < 0 || a < 1e-18) return null;
    const t = (-b - Math.sqrt(disc)) / a;
    return t >= 0 && t <= maxT ? t : null;
  }
  // Vertical slab first (shared by cylinders and boxes).
  let tMin = -Infinity, tMax = Infinity;
  if (Math.abs(d.y) < 1e-12) { if (o.y < p.y0 || o.y > p.y1) return null; }
  else {
    let a = (p.y0 - o.y) / d.y, b = (p.y1 - o.y) / d.y;
    if (a > b) { const t = a; a = b; b = t; }
    tMin = a; tMax = b;
  }
  if (p.shape === SHAPE_CYL) {
    const a = d.x * d.x + d.z * d.z;
    const c = ox * ox + oz * oz - p.r * p.r;
    if (a < 1e-18) { if (c > 0) return null; }
    else {
      const b = ox * d.x + oz * d.z;
      const disc = b * b - a * c;
      if (disc < 0) return null;
      const s = Math.sqrt(disc);
      const e0 = (-b - s) / a, e1 = (-b + s) / a;
      if (e0 > tMin) tMin = e0;
      if (e1 < tMax) tMax = e1;
    }
  } else {
    const lx = p.cos * ox - p.sin * oz, lz = p.sin * ox + p.cos * oz;
    const ldx = p.cos * d.x - p.sin * d.z, ldz = p.sin * d.x + p.cos * d.z;
    if (Math.abs(ldx) < 1e-12) { if (lx < -p.hw || lx > p.hw) return null; }
    else {
      let a = (-p.hw - lx) / ldx, b = (p.hw - lx) / ldx;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > tMin) tMin = a; if (b < tMax) tMax = b;
    }
    if (Math.abs(ldz) < 1e-12) { if (lz < -p.hd || lz > p.hd) return null; }
    else {
      let a = (-p.hd - lz) / ldz, b = (p.hd - lz) / ldz;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > tMin) tMin = a; if (b < tMax) tMax = b;
    }
  }
  if (tMin > tMax || tMin < 0 || tMin > maxT) return null; // miss, inside, or too far
  return tMin;
}

export interface BuildPropOptions {
  /** Tree spots that collide (default PROP_TREE_MAX: every tree WorldView can show). */
  treeLimit?: number;
}

/** Build the prop collider set for an island and its loot containers (call once per match). */
export function buildPropColliders(island: Island, containers: readonly LootContainer[] = [], opts: BuildPropOptions = {}): PropColliders {
  const set = new PropColliders(island.half);
  const seed = island.config.seed;
  const spots = island.treeSpots(PROP_TREE_MAX + PROP_ROCK_COUNT);
  const trees = Math.min(PROP_TREE_MAX, spots.length);
  for (let i = 0; i < trees; i++) {
    const t = spots[i];
    // WorldView: base at y - 0.25, species and trunk as TRUNK. Sunk 0.5 m below the base for sloped ground.
    const trunk = TRUNK[treeSpecies(i, t.y, seed)];
    const base = t.y - 0.25;
    set.addCylinder('tree', i, t.x, t.z, trunk.r * t.scale, base - 0.5, base + trunk.h * t.scale, false);
  }
  for (let i = trees; i < spots.length; i++) {
    const r = spots[i], ri = i - trees;
    // WorldView: y - 0.3, scale 0.6..2.3. Model: dodecahedron r 0.9 scaled (1.25, 0.85, 1), y squashed 0.8,
    // centred 0.45 up -> horizontal radius ~1.0 (slightly under for no invisible walls), vertical ~0.61.
    const s = 0.6 + hash2(ri, 41, seed) * 1.7;
    const base = r.y - 0.3;
    set.addDome('rock', ri, r.x, base + 0.45 * s, r.z, 0.95 * s, 0.61 * s, true);
  }
  for (const c of containers) {
    // LootManager: obj at (x, y, z), rotation.y = (id * 2.399) % 2π. Sunk 0.3 m for sloped ground.
    const size = c.kind === 'cache' ? CACHE_SIZE : CRATE_SIZE;
    set.addBox(c.kind, c.id, c.x, c.z, size.w, size.d, c.y - 0.3, c.y + size.h, (c.id * 2.399) % (Math.PI * 2), true);
  }
  // Containers, vehicles, walls and fences (worldProps.ts): `id` is the prop's index in island.props.
  island.props?.forEach((p, i) => {
    const cos = dcos(p.yaw), sin = dsin(p.yaw);
    for (const b of propBoxes(p.kind)) {
      set.addBox('box', i, p.x + cos * b.x + sin * b.z, p.z - sin * b.x + cos * b.z, b.w, b.d, p.y + b.y0, p.y + b.y1, p.yaw, b.standable);
    }
  });
  if (opts.treeLimit !== undefined) set.setTreeLimit(opts.treeLimit);
  return set;
}
