/**
 * Building archetypes for Kestrel Isle: every named building is an enterable structure made of Solids
 * (walls with door and window openings, floors with stairwells, ramps, pitched roofs, furniture).
 * Deterministic and THREE-free: the server, client prediction, bots and the renderer share the result.
 *
 * Layouts are authored in a local frame (front = +z, origin at the footprint centre, y = 0 at the ground)
 * and turned in quarter turns so the front faces `building.face`. Stairs are ramps: a flight climbs one
 * storey along the back wall, alternating between two lanes so every floor has a clear stairwell.
 */
import type { PoiKind } from './map';
import type { Building } from './island';
import { hash2 } from './rng';
import type { SlopeDir, Solid, SolidMat } from './solids';

export type Archetype = 'apartment' | 'office' | 'shop' | 'gas' | 'barn' | 'bunker' | 'cabin' | 'warehouse' | 'tower';
export const ARCHETYPES: readonly Archetype[] = ['apartment', 'office', 'shop', 'gas', 'barn', 'bunker', 'cabin', 'warehouse', 'tower'];
/** Side the front faces: 0 = +z, 1 = +x, 2 = -z, 3 = -x. */
export type Face = 0 | 1 | 2 | 3;

/** What each POI is built from, in placement order (cycled up to PoiDef.buildings). */
export const POI_ARCHETYPES: Record<string, Archetype[]> = {
  hollis: ['office', 'apartment', 'gas', 'apartment', 'shop', 'office', 'shop', 'apartment', 'tower', 'shop'],
  neon: ['office', 'gas', 'apartment', 'shop', 'apartment', 'shop', 'office', 'shop'],
  redoubt: ['bunker', 'tower', 'warehouse', 'bunker', 'tower', 'shop'],
  signal: ['tower', 'bunker', 'cabin', 'bunker', 'tower'],
  hawkfield: ['warehouse', 'tower', 'bunker', 'warehouse', 'gas', 'shop'],
  tidewater: ['warehouse', 'warehouse', 'tower', 'shop'],
  copper: ['warehouse', 'shop', 'tower', 'warehouse'],
  smelter: ['warehouse', 'tower', 'shop', 'warehouse'],
  granite: ['warehouse', 'cabin', 'tower', 'shop'],
  beacon: ['tower', 'cabin', 'shop'],
  orchard: ['barn', 'cabin', 'tower', 'cabin'],
  saddleback: ['barn', 'cabin', 'tower', 'barn'],
  cedar: ['cabin', 'barn', 'cabin', 'tower', 'cabin'],
  willow: ['gas', 'cabin', 'barn', 'cabin', 'shop'],
  gristmill: ['barn', 'cabin', 'tower', 'cabin'],
  sunset: ['shop', 'gas', 'cabin', 'tower', 'shop'],
};

/** Local footprint (width across the front, depth), storey height and floor range per archetype. */
export const ARCHETYPE_SIZE: Record<Archetype, { w: number; d: number; floorH: number; floors: [number, number] }> = {
  apartment: { w: 13, d: 12, floorH: 3.2, floors: [3, 4] },
  office: { w: 14, d: 13, floorH: 3.4, floors: [3, 4] },
  shop: { w: 10.5, d: 9.5, floorH: 3.2, floors: [2, 2] },
  gas: { w: 16, d: 14, floorH: 3.3, floors: [1, 1] },
  barn: { w: 12, d: 15, floorH: 3.4, floors: [2, 2] },
  bunker: { w: 14, d: 12, floorH: 3.4, floors: [1, 1] },
  cabin: { w: 9, d: 10.2, floorH: 2.8, floors: [1, 1] },
  warehouse: { w: 16, d: 13, floorH: 3.2, floors: [2, 2] },
  tower: { w: 7, d: 7, floorH: 3.2, floors: [3, 4] },
};

/** Height of the top of the structure above the ground. */
export function archetypeHeight(a: Archetype, floors: number): number {
  switch (a) {
    case 'gas': return 4.4;
    case 'barn': return 8;
    case 'cabin': return 5;
    default: return floors * ARCHETYPE_SIZE[a].floorH + FLOOR;
  }
}

/** Finished ground floor height above the flattened lot. */
export const FLOOR = 0.12;
const SLAB = 0.22;
const LANE = 1.35;

export type OpeningKind = 'door' | 'rollup' | 'window' | 'open';

/** A wall opening in world space, for frames, trims and shutters. `axis` is the wall's long axis. */
export interface Opening { kind: OpeningKind; axis: 'x' | 'z'; x: number; z: number; w: number; y0: number; y1: number; t: number; nx: number; nz: number }

export interface Spot { x: number; y: number; z: number }
/** A sign panel or other named mount on an outside wall: centre, outward normal, size. */
export interface Mount { kind: 'sign' | 'poster' | 'balcony' | 'ac'; x: number; y: number; z: number; nx: number; nz: number; w: number; h: number }

export interface Structure {
  building: Building;
  solids: Solid[];
  openings: Opening[];
  /** Clear indoor places for loot, spread over the floors. */
  spots: Spot[];
  /** Ceiling light panels (centre, just under the ceiling). */
  lights: Spot[];
  mounts: Mount[];
}

interface Cut { a: number; w: number; y0: number; y1: number; kind: OpeningKind; glass?: 'glass' | 'frosted' }

class Builder {
  readonly solids: Solid[] = [];
  readonly openings: Opening[] = [];
  readonly spots: Spot[] = [];
  readonly lights: Spot[] = [];
  readonly mounts: Mount[] = [];
  constructor(private readonly b: Building, private readonly face: Face) {}

  private pt(x: number, z: number): [number, number] {
    switch (this.face) {
      case 1: return [this.b.x + z, this.b.z - x];
      case 2: return [this.b.x - x, this.b.z - z];
      case 3: return [this.b.x - z, this.b.z + x];
      default: return [this.b.x + x, this.b.z + z];
    }
  }

  private dir(x: number, z: number): [number, number] {
    const [px, pz] = this.pt(x, z);
    return [px - this.b.x, pz - this.b.z];
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, mat: SolidMat, tint?: number): Solid {
    const [ax, az] = this.pt(x0, z0), [bx, bz] = this.pt(x1, z1);
    const s: Solid = {
      minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minY: this.b.y + y0, maxY: this.b.y + y1,
      minZ: Math.min(az, bz), maxZ: Math.max(az, bz), mat,
    };
    if (tint !== undefined) s.tint = tint;
    this.solids.push(s);
    return s;
  }

  /** Sloped top rising from y0 to y1 toward local (dx, dz). `thick`: a slab instead of a filled wedge. */
  ramp(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, dx: number, dz: number, mat: SolidMat, thick?: number, tint?: number): void {
    const s = this.box(x0, x1, y0, y1, z0, z1, mat, tint);
    const [wx, wz] = this.dir(dx, dz);
    s.slope = (wx > 0.5 ? 1 : wx < -0.5 ? 2 : wz > 0.5 ? 3 : 4) as SlopeDir;
    if (thick !== undefined) s.thick = thick;
  }

  /** A wall along local x ('x', at z = pos) or z ('z', at x = pos), from a0 to a1, with rectangular openings. */
  wall(axis: 'x' | 'z', pos: number, a0: number, a1: number, y0: number, y1: number, t: number, mat: SolidMat, cuts: Cut[] = [], tint?: number, out = 0): void {
    const put = (p: number, q: number, lo: number, hi: number, m: SolidMat, th = t, tn = tint) => {
      if (q - p < 0.01 || hi - lo < 0.01) return;
      if (axis === 'x') this.box(p, q, lo, hi, pos - th / 2, pos + th / 2, m, tn);
      else this.box(pos - th / 2, pos + th / 2, lo, hi, p, q, m, tn);
    };
    const sorted = [...cuts].sort((p, q) => p.a - q.a);
    let at = a0;
    for (const c of sorted) {
      const l = c.a - c.w / 2, r = c.a + c.w / 2;
      put(at, l, y0, y1, mat);
      put(l, r, y0, c.y0, mat);
      put(l, r, c.y1, y1, mat);
      if (c.glass) put(l, r, c.y0, c.y1, c.glass, 0.06, undefined);
      const [x, z] = axis === 'x' ? this.pt(c.a, pos) : this.pt(pos, c.a);
      const [nx, nz] = axis === 'x' ? this.dir(0, out || 1) : this.dir(out || 1, 0);
      this.openings.push({ kind: c.kind, axis: Math.abs(nz) > 0.5 ? 'x' : 'z', x, z, w: c.w, y0: this.b.y + c.y0, y1: this.b.y + c.y1, t, nx, nz });
      at = r;
    }
    put(at, a1, y0, y1, mat);
  }

  /** A horizontal slab with its top at y and an optional rectangular hole. */
  slab(x0: number, x1: number, z0: number, z1: number, y: number, t: number, mat: SolidMat, hole: [number, number, number, number] | null = null, tint?: number): void {
    if (!hole) { this.box(x0, x1, y - t, y, z0, z1, mat, tint); return; }
    const [hx0, hx1, hz0, hz1] = hole;
    const put = (a: number, b: number, c: number, d: number) => { if (b - a > 0.02 && d - c > 0.02) this.box(a, b, y - t, y, c, d, mat, tint); };
    put(x0, x1, z0, hz0); put(x0, x1, hz1, z1); put(x0, hx0, hz0, hz1); put(hx1, x1, hz0, hz1);
  }

  spot(x: number, y: number, z: number): void { const [wx, wz] = this.pt(x, z); this.spots.push({ x: wx, y: this.b.y + y, z: wz }); }
  light(x: number, y: number, z: number): void { const [wx, wz] = this.pt(x, z); this.lights.push({ x: wx, y: this.b.y + y, z: wz }); }
  mount(kind: Mount['kind'], x: number, y: number, z: number, nx: number, nz: number, w: number, h: number): void {
    const [wx, wz] = this.pt(x, z), [dx, dz] = this.dir(nx, nz);
    this.mounts.push({ kind, x: wx, y: this.b.y + y, z: wz, nx: dx, nz: dz, w, h });
  }
}

/** Evenly spaced window cuts along a wall, skipping any that would touch `avoid` spans. */
function windows(a0: number, a1: number, every: number, w: number, y0: number, y1: number, pick: (i: number) => Pick<Cut, 'kind' | 'glass'>, avoid: [number, number][] = []): Cut[] {
  const n = Math.max(1, Math.floor((a1 - a0) / every)), out: Cut[] = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + ((i + 0.5) * (a1 - a0)) / n;
    if (avoid.some(([p, q]) => a + w / 2 > p - 0.25 && a - w / 2 < q + 0.25)) continue;
    out.push({ a, w, y0, y1, ...pick(i) });
  }
  return out;
}

interface TowerStyle {
  wall: SolidMat; floor: SolidMat; t: number;
  /** Front door width. */
  doorW: number;
  window: { every: number; w: number; sill: number; head: number; glass: 'glass' | 'frosted'; openChance: number };
  partition: boolean; tint?: number;
}

/** Multi-storey block: shell, floors, alternating stair flights along the back wall and a walkable roof. */
function storeys(B: Builder, b: Building, lw: number, ld: number, fh: number, floors: number, st: TowerStyle): void {
  const hx = lw / 2, hz = ld / 2, t = st.t, ix = hx - t, iz = hz - t;
  const rnd = (i: number, j: number) => hash2(i + (b.variant ?? 0) * 31, j, 977);
  const run = Math.min(fh * 1.5, 2 * ix - 2.4), rx = run / 2;
  const laneZ = (n: number): [number, number] => (n % 2 === 0 ? [-iz, -iz + LANE] : [-iz + LANE, -iz + 2 * LANE]);
  B.slab(-hx, hx, -hz, hz, FLOOR, FLOOR + 1.5, 'concrete');
  B.box(-ix, ix, FLOOR - 0.01, FLOOR + 0.01, -iz, iz, st.floor);
  for (let f = 0; f < floors; f++) {
    const y0 = f * fh + FLOOR, y1 = y0 + fh, top = y1 - SLAB;
    const w = st.window;
    const glassy = (side: number) => (i: number): Pick<Cut, 'kind' | 'glass'> =>
      rnd(f * 16 + i, side) < (f === 0 ? w.openChance * 0.5 : w.openChance) ? { kind: 'open' } : { kind: 'window', glass: w.glass };
    // Low sills (0.5 m) on open windows can be stepped through; glazed ones sit at the style's sill height.
    const cuts = (side: number, a0: number, a1: number, avoid: [number, number][] = []) =>
      windows(a0, a1, w.every, w.w, y0 + w.sill, Math.min(top - 0.12, y0 + w.head), glassy(side), avoid)
        .map(c => (c.kind === 'open' ? { ...c, y0: y0 + 0.5, y1: Math.max(c.y1, y0 + 2.45) } : c));
    const front: Cut[] = cuts(1, -ix, ix, f === 0 ? [[-st.doorW / 2, st.doorW / 2]] : []);
    if (f === 0) front.push({ a: 0, w: st.doorW, y0, y1: y0 + 2.4, kind: 'door' });
    B.wall('x', hz - t / 2, -hx, hx, y0, y1, t, st.wall, front, st.tint, 1);
    // The stairs run along the back wall: its windows stay glazed and high.
    B.wall('x', -hz + t / 2, -hx, hx, y0, y1, t, st.wall,
      f % 2 === 1 || st.wall === 'glass' ? windows(-ix, ix, w.every * 1.5, w.w, y0 + 1.5, top - 0.15, () => ({ kind: 'window', glass: w.glass })) : [], st.tint, -1);
    const sideDoor: [number, number] = [iz - 2.6, iz - 1.2];
    const left = cuts(2, -iz + 2 * LANE, iz);
    const right = cuts(3, -iz + 2 * LANE, iz, f === 0 ? [sideDoor] : []);
    if (f === 0) right.push({ a: (sideDoor[0] + sideDoor[1]) / 2, w: 1.4, y0, y1: y0 + 2.3, kind: 'door' });
    B.wall('z', -hx + t / 2, -iz, iz, y0, y1, t, st.wall, left, st.tint, -1);
    B.wall('z', hx - t / 2, -iz, iz, y0, y1, t, st.wall, right, st.tint, 1);
    // Flight up to the next floor (or the roof), and the slab above with its stairwell.
    const [z0, z1] = laneZ(f);
    B.ramp(-rx, rx, y0, y1, z0, z1, f % 2 === 0 ? 1 : -1, 0, f === 0 ? 'concrete' : st.floor);
    const roof = f === floors - 1;
    B.slab(-ix, ix, -iz, iz, y1, SLAB, roof ? 'roof' : st.floor, [-rx, rx, z0, z1]);
    // Rail on the room side of the stairwell.
    B.box(-rx, rx, y1, y1 + 0.95, z1, z1 + 0.06, 'metal');
    if (st.partition && lw > 9) {
      const px = rnd(f, 7) < 0.5 ? -ix * 0.3 : ix * 0.3;
      B.wall('z', px, -iz + 2 * LANE + 1.6, iz, y0, top, 0.14, 'plaster', []);
      B.mount('poster', px + 0.08, y0 + 1.6, iz - 1.6, 1, 0, 0.8, 1.1);
    }
    // Furniture against the front wall, clear of doors and stairs.
    if (lw > 9) {
      B.box(-ix + 0.1, -ix + 0.65, y0, y0 + 1.7, iz - 4, iz - 2.6, 'furniture');
      B.box(ix - 2.4, ix - 1.0, y0, y0 + 0.75, iz - 4.6, iz - 3.8, 'furniture');
      B.spot(-ix * 0.62, y0, iz - 1.4); B.spot(ix * 0.62, y0, iz - 1.4);
      B.light(-ix * 0.55, top, iz * 0.35); B.light(ix * 0.55, top, iz * 0.35);
    } else {
      B.spot(-ix + 1.1, y0, iz - 0.9); B.light(0, top, iz * 0.4);
    }
  }
  // Parapet.
  const y = floors * fh + FLOOR;
  B.wall('x', hz - 0.1, -hx, hx, y, y + 0.9, 0.2, st.wall === 'glass' ? 'trim' : st.wall, [], st.tint);
  B.wall('x', -hz + 0.1, -hx, hx, y, y + 0.9, 0.2, st.wall === 'glass' ? 'trim' : st.wall, [], st.tint);
  B.wall('z', hx - 0.1, -hz + 0.2, hz - 0.2, y, y + 0.9, 0.2, st.wall === 'glass' ? 'trim' : st.wall, [], st.tint);
  B.wall('z', -hx + 0.1, -hz + 0.2, hz - 0.2, y, y + 0.9, 0.2, st.wall === 'glass' ? 'trim' : st.wall, [], st.tint);
  B.spot(ix * 0.5, y, iz * 0.5);
}

function apartment(B: Builder, b: Building): void {
  const { w, d, floorH } = ARCHETYPE_SIZE.apartment, floors = b.floors ?? 3;
  storeys(B, b, w, d, floorH, floors, {
    wall: 'brick', floor: 'plank', t: 0.3, doorW: 1.8, partition: true, tint: b.color,
    window: { every: 2.6, w: 1.25, sill: 0.85, head: 2.4, glass: 'glass', openChance: 0.35 },
  });
  for (let f = 1; f < floors; f++) for (const s of [-1, 1]) B.mount('balcony', s * w * 0.3, f * floorH + FLOOR, d / 2, 0, 1, 1.7, 1);
  for (let f = 0; f < floors; f++) B.mount('ac', -w / 2, f * floorH + 1, -1.2, -1, 0, 0.8, 0.55);
}

function office(B: Builder, b: Building): void {
  const { w, d, floorH } = ARCHETYPE_SIZE.office, floors = b.floors ?? 3;
  storeys(B, b, w, d, floorH, floors, {
    wall: 'trim', floor: 'tile', t: 0.2, doorW: 2.8, partition: true, tint: b.color,
    window: { every: 2.2, w: 1.95, sill: 0.35, head: 3.05, glass: (b.variant ?? 0) % 3 === 0 ? 'frosted' : 'glass', openChance: 0.14 },
  });
  B.mount('sign', 0, floors * floorH + 0.6, d / 2, 0, 1, 5, 1);
}

function shop(B: Builder, b: Building): void {
  const { w, d, floorH } = ARCHETYPE_SIZE.shop, floors = b.floors ?? 2;
  storeys(B, b, w, d, floorH, floors, {
    wall: 'plaster', floor: 'tile', t: 0.25, doorW: 1.6, partition: false, tint: b.color,
    window: { every: 3, w: 1.9, sill: 0.8, head: 2.4, glass: 'glass', openChance: 0.3 },
  });
  B.mount('sign', 0, floorH + 0.1, d / 2, 0, 1, 5.5, 0.9);
}

function tower(B: Builder, b: Building): void {
  const { w, d, floorH } = ARCHETYPE_SIZE.tower, floors = b.floors ?? 3;
  storeys(B, b, w, d, floorH, floors, {
    wall: 'formwork', floor: 'concrete', t: 0.25, doorW: 1.6, partition: false, tint: b.color,
    window: { every: 3, w: 1.3, sill: 0.9, head: 2.4, glass: 'glass', openChance: 0.7 },
  });
}

function warehouse(B: Builder, b: Building): void {
  const { w, d } = ARCHETYPE_SIZE.warehouse;
  const hx = w / 2, hz = d / 2, t = 0.22, ix = hx - t, iz = hz - t, y0 = FLOOR, M = 3.2 + FLOOR, H = 6.4 + FLOOR;
  B.slab(-hx, hx, -hz, hz, y0, y0 + 1.5, 'concrete');
  // Concrete wainscot below corrugated walls.
  const W = 1.1;
  const wall = (axis: 'x' | 'z', pos: number, a0: number, a1: number, cuts: Cut[], out: number) => {
    const low = cuts.filter(c => c.y0 < W), high = cuts.filter(c => c.y0 >= W);
    B.wall(axis, pos, a0, a1, y0, W, t, 'formwork', low.map(c => ({ ...c, y1: W })), undefined, out);
    B.openings.length -= low.length; // the upper part records each door once, at full height
    B.wall(axis, pos, a0, a1, W, H, t, 'corrugated', [...low.map(c => ({ ...c, y0: W })), ...high], b.color, out);
    for (const o of B.openings.slice(-cuts.length)) if (o.kind !== 'window' && o.y0 > b.y + 1) o.y0 = b.y + y0;
  };
  wall('x', hz - t / 2, -hx, hx, [
    { a: -3.6, w: 4, y0, y1: 3.9, kind: 'rollup' }, { a: 3.6, w: 4, y0, y1: 3.9, kind: 'rollup' },
  ], 1);
  wall('x', -hz + t / 2, -hx, hx, [
    { a: 5.4, w: 1.4, y0, y1: 2.5, kind: 'door' },
    { a: -4, w: 2.4, y0: M + 1.1, y1: M + 2.2, kind: 'window', glass: 'frosted' },
  ], -1);
  const strip = (a: number): Cut => ({ a, w: 2.2, y0: 4.6, y1: 5.6, kind: 'window', glass: 'frosted' });
  wall('z', -hx + t / 2, -iz, iz, [strip(-3.4), strip(0), strip(3.4)], -1);
  wall('z', hx - t / 2, -iz, iz, [strip(-3.4), strip(3.4), { a: 1.2, w: 1.4, y0, y1: 2.5, kind: 'door' }], 1);
  // Mezzanine along the back, a stair up the left wall and a second one through the roof.
  const edge = -iz + 4.2;
  B.slab(-ix, ix, -iz, edge, M, 0.18, 'metal');
  B.ramp(-ix, -ix + LANE, y0, M, edge, edge + 4.7, 0, -1, 'metal', 0.25);
  B.box(-ix + LANE + 0.1, ix, M, M + 0.95, edge - 0.06, edge, 'metal');
  B.ramp(-2.4, 2.4, M, H, -iz, -iz + LANE, 1, 0, 'metal', 0.25);
  B.slab(-ix, ix, -iz, iz, H, SLAB, 'roof', [-2.4, 2.4, -iz, -iz + LANE]);
  for (const s of [1, -1]) {
    B.wall('x', s * (hz - 0.1), -hx, hx, H, H + 0.6, 0.2, 'corrugated', [], b.color);
    B.wall('z', s * (hx - 0.1), -hz + 0.2, hz - 0.2, H, H + 0.6, 0.2, 'corrugated', [], b.color);
  }
  // Racking and pallets.
  B.box(ix - 1.2, ix - 0.2, y0, y0 + 2.2, 2.6, iz - 0.5, 'metal');
  B.box(-1.1, 1.1, y0, y0 + 1.15, 0.2, 1.5, 'furniture');
  B.spot(0, y0, 3.4); B.spot(-5, y0, 4.6); B.spot(4.6, y0, 0.2); B.spot(4.6, M, -iz + 2.4); B.spot(-4.6, M, -iz + 2.4); B.spot(4, H, 2);
  for (const x of [-4.5, 0, 4.5]) { B.light(x, H - SLAB, 2.2); B.light(x, M - 0.18, -iz + 2.2); }
  B.mount('sign', 0, 5.3, hz, 0, 1, 9, 1.5);
}

function gas(B: Builder, b: Building): void {
  const y0 = FLOOR, h = 3.3, t = 0.22;
  B.slab(-8, 8, -7, 7, y0, y0 + 1.5, 'concrete');
  // Shop.
  const x0 = -7, x1 = 4, z0 = -6.8, z1 = -0.6;
  B.box(x0 + t, x1 - t, y0 - 0.01, y0 + 0.01, z0 + t, z1 - t, 'tile');
  B.wall('x', z1 - t / 2, x0, x1, y0, h, t, 'plaster', [
    { a: -5, w: 2.6, y0: y0 + 0.7, y1: 2.6, kind: 'window', glass: 'glass' },
    { a: -2, w: 1.7, y0, y1: y0 + 2.4, kind: 'door' },
    { a: 1.3, w: 3, y0: y0 + 0.7, y1: 2.6, kind: 'window', glass: 'glass' },
  ], b.color, 1);
  B.wall('x', z0 + t / 2, x0, x1, y0, h, t, 'plaster', [{ a: 2.4, w: 1.4, y0, y1: y0 + 2.3, kind: 'door' }], b.color, -1);
  B.wall('z', x0 + t / 2, z0 + t, z1 - t, y0, h, t, 'plaster', [], b.color, -1);
  B.wall('z', x1 - t / 2, z0 + t, z1 - t, y0, h, t, 'plaster', [], b.color, 1);
  B.slab(x0, x1, z0, z1, h + SLAB, SLAB, 'roof');
  B.box(-6.6, -5.8, y0, y0 + 1.05, -5.6, -2.6, 'furniture'); // counter
  B.box(-3.4, -0.6, y0, y0 + 1.5, -4.3, -3.7, 'furniture');  // shelves
  B.spot(-4.6, y0, -5.4); B.spot(0.8, y0, -2.4); B.spot(0.6, y0, -5.4);
  B.light(-4, h, -3.6); B.light(0.8, h, -3.6);
  // Canopy, posts and pumps.
  B.box(-6, 6, 4, 4.4, 0.4, 6.4, 'trim', 0xe9e6dc);
  for (const x of [-4.6, 4.6]) for (const z of [1.4, 5.4]) B.box(x - 0.17, x + 0.17, y0, 4, z - 0.17, z + 0.17, 'metal');
  for (const x of [-2.4, 2.4]) {
    B.box(x - 0.6, x + 0.6, y0, y0 + 0.15, 2, 4.8, 'concrete');
    for (const z of [2.6, 4.2]) B.box(x - 0.35, x + 0.35, y0 + 0.15, y0 + 1.75, z - 0.25, z + 0.25, 'furniture', 0xc23b2e);
  }
  for (const x of [-3, 0, 3]) B.light(x, 4, 3.4);
  B.spot(6.8, y0, -3);
  B.box(7.1, 7.4, y0, 5.6, 5.9, 6.2, 'metal');
  B.mount('sign', 7.25, 4.9, 6.2, 0, 1, 1.5, 1.6);
  B.mount('sign', -1.5, 3.05, z1, 0, 1, 5, 0.6);
}

function barn(B: Builder, b: Building): void {
  const hx = 6, hz = 7.5, t = 0.2, ix = hx - t, iz = hz - t, y0 = FLOOR, E = 4, K = 6.4, R = 8, kx = 3.6, L = 3.4 + FLOOR;
  B.slab(-hx, hx, -hz, hz, y0, y0 + 1.5, 'plank');
  const door: Cut = { a: 0, w: 3.6, y0, y1: 3.4, kind: 'rollup' };
  B.wall('x', hz - t / 2, -hx, hx, y0, E, t, 'siding', [door], b.color, 1);
  B.wall('x', -hz + t / 2, -hx, hx, y0, E, t, 'siding', [{ ...door, w: 3, y1: 3.1 }], b.color, -1);
  for (const s of [-1, 1]) {
    B.wall('z', s * (hx - t / 2), -iz, iz, y0, E, t, 'siding',
      windows(-iz, iz, 4.5, 1.2, y0 + 1.1, y0 + 2.2, () => ({ kind: 'window', glass: 'glass' })), b.color, s);
  }
  // Gambrel gables: two wedges around a centre panel; the hayloft end has a door-sized opening.
  for (const s of [-1, 1]) {
    const z = s * (hz - t / 2);
    B.ramp(-hx, -kx, E, K, z - t / 2, z + t / 2, 1, 0, 'siding', undefined, b.color);
    B.ramp(kx, hx, E, K, z - t / 2, z + t / 2, -1, 0, 'siding', undefined, b.color);
    B.wall('x', z, -kx, kx, E, K, t, 'siding', s < 0 ? [{ a: 0, w: 1.6, y0: E, y1: E + 2, kind: 'open' }] : [], b.color, s);
    B.ramp(-kx, 0, K, R, z - t / 2, z + t / 2, 1, 0, 'siding', undefined, b.color);
    B.ramp(0, kx, K, R, z - t / 2, z + t / 2, -1, 0, 'siding', undefined, b.color);
  }
  const roof = 0x6b3b30;
  B.ramp(-hx, -kx, E, K, -hz, hz, 1, 0, 'shingle', 0.16, roof); B.ramp(kx, hx, E, K, -hz, hz, -1, 0, 'shingle', 0.16, roof);
  B.ramp(-kx, 0, K, R, -hz, hz, 1, 0, 'shingle', 0.16, roof); B.ramp(0, kx, K, R, -hz, hz, -1, 0, 'shingle', 0.16, roof);
  // Hayloft over the back half and the stair up to it.
  B.slab(-ix, ix, -iz, -0.6, L, 0.18, 'plank');
  B.ramp(2.1, 2.1 + LANE, y0, L, -0.6, 4.3, 0, -1, 'plank', 0.25);
  for (const x of [-3.4, 1.7]) B.box(x - 0.12, x + 0.12, y0, L - 0.18, -0.85, -0.61, 'log');
  B.box(-ix, -ix + 1.4, y0, y0 + 1.1, 2.4, 5, 'furniture', 0xd2b04c); // hay bales
  B.box(-2.4, -1, L, L + 0.9, -5.6, -4.2, 'furniture', 0xd2b04c);
  B.spot(-3.4, y0, 0.8); B.spot(-3.6, y0, -4.4); B.spot(1.4, L, -3); B.spot(-2.6, L, -2.4);
  B.light(0, L - 0.18, -4); B.light(-2, K, 3);
}

function cabin(B: Builder, b: Building): void {
  const hx = 4.5, z1 = 2.9, z0 = -5.1, t = 0.28, ix = hx - t, y0 = FLOOR, E = 2.8, R = 5, zc = (z0 + z1) / 2, front = 5.1;
  B.slab(-hx, hx, z0, front, y0, y0 + 1.5, 'plank');
  const pane = (a: number): Cut => ({ a, w: 1.2, y0: y0 + 0.9, y1: y0 + 2.1, kind: 'window', glass: 'glass' });
  B.wall('x', z1 - t / 2, -hx, hx, y0, E, t, 'log', [{ a: 0, w: 1.4, y0, y1: y0 + 2.3, kind: 'door' }, pane(-2.6), pane(2.6)], b.color, 1);
  B.wall('x', z0 + t / 2, -hx, hx, y0, E, t, 'log', [{ a: 2.4, w: 1.4, y0, y1: y0 + 2.3, kind: 'door' }, pane(-2.2)], b.color, -1);
  for (const s of [-1, 1]) {
    const x = s * (hx - t / 2);
    B.wall('z', x, z0 + t, z1 - t, y0, E, t, 'log', [{ a: zc, w: 1.6, y0: y0 + 0.5, y1: y0 + 2.5, kind: s > 0 ? 'open' : 'window', ...(s > 0 ? {} : { glass: 'glass' as const }) }], b.color, s);
    B.ramp(x - t / 2, x + t / 2, E, R - 0.1, z0, zc, 0, 1, 'log', undefined, b.color);
    B.ramp(x - t / 2, x + t / 2, E, R - 0.1, zc, z1, 0, -1, 'log', undefined, b.color);
  }
  B.ramp(-hx, hx, E, R, z0, zc, 0, 1, 'shingle', 0.16); B.ramp(-hx, hx, E, R, zc, z1, 0, -1, 'shingle', 0.16);
  // Porch.
  B.ramp(-hx, hx, 2.5, 2.8, z1, front, 0, -1, 'shingle', 0.12);
  for (const x of [-hx + 0.2, -1.4, 1.4, hx - 0.2]) B.box(x - 0.1, x + 0.1, y0, 2.4, front - 0.3, front - 0.1, 'log');
  for (const s of [-1, 1]) B.box(s > 0 ? 1.5 : -hx + 0.3, s > 0 ? hx - 0.3 : -1.5, y0, y0 + 0.9, front - 0.24, front - 0.16, 'log');
  B.box(-ix, -ix + 1.1, y0, y0 + 0.55, z0 + t, z0 + t + 2, 'furniture');
  B.box(1.6, 2.8, y0, y0 + 0.75, -0.2, 0.8, 'furniture');
  B.spot(-2.4, y0, 0.8); B.spot(0.6, y0, -3.2);
  B.light(0, E, zc);
  B.mount('poster', -ix + 0.01, y0 + 1.6, 1.6, 1, 0, 0.7, 0.9);
}

function bunker(B: Builder, b: Building): void {
  // Footprint 14 x 12: a 9.6 x 9.4 chamber, an earth berm up the left side to the roof, a blast wall in front.
  const x0 = -2.9, x1 = 6.9, z0 = -5.9, z1 = 3.6, t = 0.6, y0 = FLOOR, h = 3, H = 3.4 + FLOOR;
  B.slab(-7, 7, -6, 6, y0, y0 + 1.5, 'concrete');
  B.wall('x', z1 - t / 2, x0, x1, y0, H, t, 'formwork', [
    { a: 0.2, w: 2, y0, y1: y0 + 2.4, kind: 'door' }, { a: 4.2, w: 2.6, y0: y0 + 1.25, y1: y0 + 1.7, kind: 'open' },
  ], b.color, 1);
  B.wall('x', z0 + t / 2, x0, x1, y0, H, t, 'formwork', [{ a: 5, w: 1.5, y0, y1: y0 + 2.3, kind: 'door' }], b.color, -1);
  B.wall('z', x0 + t / 2, z0 + t, z1 - t, y0, H, t, 'formwork', [], b.color, -1);
  B.wall('z', x1 - t / 2, z0 + t, z1 - t, y0, H, t, 'formwork', [{ a: -1, w: 2.4, y0: y0 + 1.25, y1: y0 + 1.7, kind: 'open' }], b.color, 1);
  B.slab(x0 + t, x1 - t, z0 + t, z1 - t, H, H - h, 'formwork');
  // Inner blast door between the guard room and the vault.
  B.wall('x', -1.4, x0 + t, x1 - t, y0, h, 0.35, 'concrete', [{ a: -0.8, w: 1.5, y0, y1: y0 + 2.3, kind: 'door' }]);
  // Berm: walk up onto the roof.
  B.ramp(-7, x0, 0, H, z0, z1, 1, 0, 'earth');
  // Free-standing sloped blast wall in front of the entrance.
  B.box(-1.6, 2, y0, 2.3, 5.2, 5.5, 'formwork', b.color);
  B.ramp(-1.6, 2, y0, 2.1, 5.5, 6, 0, -1, 'formwork', undefined, b.color);
  for (const [a0, a1] of [[1, 6.6]]) B.box(a0, a1, H, H + 0.8, z1 - 0.6, z1 - 0.1, 'sandbag');
  B.box(6.2, 6.7, H, H + 0.8, -4, z1 - 0.6, 'sandbag');
  B.box(3.4, 5.4, y0, y0 + 0.8, 0.1, 0.9, 'furniture', 0x55603f);
  B.box(-2.2, -1, y0, y0 + 1.5, -5, -3.2, 'furniture', 0x55603f);
  B.spot(-1.2, y0, 1.4); B.spot(2, y0, -3.6); B.spot(5.2, y0, -3); B.spot(4, H, -2);
  B.light(1.8, h, 1); B.light(1.8, h, -3.6);
  B.mount('poster', 2.6, y0 + 1.6, -1.21, 0, 1, 1.1, 0.8);
}

const BUILD: Record<Archetype, (B: Builder, b: Building) => void> = { apartment, office, shop, gas, barn, bunker, cabin, warehouse, tower };

export function buildStructure(b: Building): Structure {
  const B = new Builder(b, b.face ?? 0);
  BUILD[b.arch ?? 'shop'](B, b);
  return { building: b, solids: B.solids, openings: B.openings, spots: B.spots, lights: B.lights, mounts: B.mounts };
}

/** Wall tints per archetype (multiplied with the surface texture). */
export const ARCHETYPE_COLORS: Record<Archetype, number[]> = {
  apartment: [0xb5604a, 0x9c5142, 0xc08a68, 0x8e6458],
  office: [0x8d99a6, 0x6f7d8c, 0xa9b2ba],
  shop: [0xd9cdb4, 0xb8c4c0, 0xd6b490, 0xc9c4bb, 0xa9b7c4],
  gas: [0xf0ece0, 0xd8e2e6, 0xe9d9b8],
  barn: [0xa5402f, 0x8f3a2b, 0x7c5a42],
  bunker: [0xa3a698, 0x949a86, 0x9b978c],
  cabin: [0xa97b50, 0x8f6540, 0xb98e60],
  warehouse: [0x7f98a8, 0xa9b0b2, 0x9a6a4c, 0x6f8a78],
  tower: [0xb9b4a8, 0xa8a79c, 0xc4bfb2],
};

/** Visual flavour of a tower: what sits on top. */
export type TowerFlavour = 'lighthouse' | 'comms' | 'water' | 'lookout';
export function towerFlavour(kind: PoiKind): TowerFlavour {
  return kind === 'coastal' ? 'lighthouse' : kind === 'military' ? 'comms' : kind === 'rural' ? 'water' : 'lookout';
}
