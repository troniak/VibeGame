/**
 * Outdoor props that give each POI cover and identity: shipping containers, parked vehicles, jersey barriers,
 * walls and fences. Deterministic and THREE-free. Each prop is one or more yaw-rotated boxes (propBoxes), used
 * both for collision (colliders.ts) and to size the rendered models.
 */
import { dcos, dsin } from './detmath';
import type { Building, Road, Vec2 } from './island';
import type { Poi } from './island';
import { createRng } from './rng';

export type WorldPropKind =
  | 'container' | 'container-open' | 'sedan' | 'van' | 'jersey'
  | 'wall-concrete' | 'wall-brick' | 'wall-stone' | 'fence-wood' | 'fence-chain' | 'ammo-stack';

/** `yaw` is THREE's rotation.y; the long axis is local x. `y` is the ground (or the container below). */
export interface WorldProp { kind: WorldPropKind; x: number; y: number; z: number; yaw: number; color: number }

/** Overall size: length (x), height, depth (z). */
export const PROP_SIZE: Record<WorldPropKind, { l: number; h: number; d: number }> = {
  container: { l: 6.1, h: 2.6, d: 2.44 },
  'container-open': { l: 6.1, h: 2.6, d: 2.44 },
  sedan: { l: 4.4, h: 1.42, d: 1.8 },
  van: { l: 5, h: 2.1, d: 2 },
  jersey: { l: 3, h: 0.85, d: 0.5 },
  'wall-concrete': { l: 5, h: 2.6, d: 0.3 },
  'wall-brick': { l: 5, h: 1.2, d: 0.3 },
  'wall-stone': { l: 5, h: 1, d: 0.5 },
  'fence-wood': { l: 5, h: 1.2, d: 0.14 },
  'fence-chain': { l: 5, h: 2.3, d: 0.1 },
  'ammo-stack': { l: 1.5, h: 0.95, d: 0.9 },
};

export const CONTAINER_COLORS = [0xa63a2c, 0x2f5f9a, 0x3f7a4c, 0xb8792a, 0x8f4a2c];
export const CAR_COLORS = [0x2f5f9a, 0xc9b48c, 0xa82e26, 0xe6e6e2, 0x3b4046];

export interface PropBox { x: number; z: number; w: number; d: number; y0: number; y1: number; standable: boolean }

/** Collision boxes in the prop's local frame (y relative to prop.y). */
export function propBoxes(kind: WorldPropKind): PropBox[] {
  const { l, h, d } = PROP_SIZE[kind];
  const whole = (standable = true, top = h): PropBox[] => [{ x: 0, z: 0, w: l, d, y0: -0.4, y1: top, standable }];
  switch (kind) {
    case 'container-open': return [ // walk-through: floor, two long walls, roof
      { x: 0, z: 0, w: l, d, y0: -0.4, y1: 0.12, standable: true },
      { x: 0, z: d / 2 - 0.05, w: l, d: 0.1, y0: 0.12, y1: h, standable: false },
      { x: 0, z: -d / 2 + 0.05, w: l, d: 0.1, y0: 0.12, y1: h, standable: false },
      { x: 0, z: 0, w: l, d, y0: h - 0.1, y1: h, standable: true },
    ];
    case 'sedan': return [
      { x: 0, z: 0, w: l, d, y0: -0.2, y1: 0.85, standable: true },
      { x: -0.25, z: 0, w: 2.1, d: d - 0.2, y0: 0.85, y1: h, standable: true },
    ];
    case 'van': return [
      { x: -0.45, z: 0, w: l - 0.9, d, y0: -0.2, y1: h, standable: true },
      { x: l / 2 - 0.45, z: 0, w: 0.9, d, y0: -0.2, y1: 1.1, standable: true },
    ];
    case 'fence-wood': case 'fence-chain': case 'wall-concrete': return whole(false);
    default: return whole();
  }
}

export interface PropContext {
  seed: number; scale: number; half: number; pois: Poi[]; roads: Road[]; buildings: Building[];
  heightAt(x: number, z: number): number;
  roadNear(x: number, z: number, m: number): boolean;
  riverDistance(x: number, z: number): number;
  riverHalfWidth: number;
}

export function generateWorldProps(c: PropContext): WorldProp[] {
  const rng = createRng(c.seed * 71 + 29);
  const out: WorldProp[] = [];
  const reach = (k: WorldPropKind) => Math.sqrt(PROP_SIZE[k].l * PROP_SIZE[k].l + PROP_SIZE[k].d * PROP_SIZE[k].d) / 2;
  const free = (x: number, z: number, r: number, gap: number): boolean => {
    if (Math.abs(x) > c.half - 8 || Math.abs(z) > c.half - 8 || c.heightAt(x, z) < 1.6) return false;
    if (c.riverDistance(x, z) < c.riverHalfWidth * 2.6 + r) return false;
    if (c.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + r + 1.6 && Math.abs(z - b.z) < b.d / 2 + r + 1.6)) return false;
    return !out.some(p => { const dx = p.x - x, dz = p.z - z, m = r + reach(p.kind) + gap; return dx * dx + dz * dz < m * m; });
  };
  const level = (x: number, z: number, r: number) => {
    const h = c.heightAt(x, z);
    return Math.max(Math.abs(c.heightAt(x + r, z) - h), Math.abs(c.heightAt(x - r, z) - h), Math.abs(c.heightAt(x, z + r) - h), Math.abs(c.heightAt(x, z - r) - h));
  };
  const put = (kind: WorldPropKind, x: number, z: number, yaw: number, color: number, opts: { gap?: number; road?: number; slope?: number } = {}): boolean => {
    const r = reach(kind);
    if (!free(x, z, r, opts.gap ?? 1.4) || c.roadNear(x, z, opts.road ?? r + 0.5) || level(x, z, r) > (opts.slope ?? 0.5)) return false;
    out.push({ kind, x, y: c.heightAt(x, z), z, yaw, color });
    return true;
  };
  const pick = <T>(a: T[]): T => a[Math.min(a.length - 1, Math.floor(rng() * a.length))];
  const QUARTER = Math.PI / 2;

  for (const p of c.pois) {
    const around = (rMin: number, rMax: number): Vec2 => {
      const a = rng() * Math.PI * 2, r = (rMin + (rMax - rMin) * rng()) * p.radius;
      return { x: p.x + dcos(a) * r, z: p.z + dsin(a) * r };
    };
    const scatter = (n: number, rMin: number, rMax: number, fn: (at: Vec2) => boolean) => {
      for (let i = 0, tries = 0; i < n && tries < n * 14; tries++) if (fn(around(rMin, rMax))) i++;
    };
    const yard = p.kind === 'industrial' || p.id === 'hawkfield';
    // Containers: rows with some stacked and some open ones.
    const boxes = p.id === 'tidewater' ? 12 : yard ? 8 : p.kind === 'military' ? 3 : 0;
    let nth = 0;
    scatter(boxes, 0.1, 0.92, at => {
      const open = nth % 3 === 1, yaw = Math.floor(rng() * 2) * QUARTER;
      if (!put(open ? 'container-open' : 'container', at.x, at.z, yaw, pick(CONTAINER_COLORS), { gap: 2 })) return false;
      nth++;
      const base = out[out.length - 1];
      if (!open && rng() < 0.4) out.push({ ...base, y: base.y + PROP_SIZE.container.h, color: pick(CONTAINER_COLORS) });
      return true;
    });
    // Parked vehicles in lots and yards.
    scatter(p.kind === 'urban' ? 7 : p.kind === 'rural' ? 2 : 3, 0.15, 0.9, at =>
      put(rng() < 0.7 ? 'sedan' : 'van', at.x, at.z, Math.floor(rng() * 4) * QUARTER, pick(CAR_COLORS)));
    if (p.kind === 'military') scatter(4, 0.15, 0.8, at => put('ammo-stack', at.x, at.z, rng() * Math.PI, 0x55603f));
    // Perimeter: segments around the edge, leaving gaps at roads, water and slopes, and every fourth slot open.
    const edge: WorldPropKind = p.kind === 'military' ? 'wall-concrete' : p.kind === 'industrial' ? 'fence-chain'
      : p.kind === 'urban' ? 'wall-brick' : p.kind === 'coastal' ? 'wall-stone' : 'fence-wood';
    const R = p.radius * 0.98, slots = Math.max(8, Math.floor((Math.PI * 2 * R) / 5.3));
    for (let i = 0; i < slots; i++) {
      if (i % 4 === 3 || (p.kind !== 'military' && i % 8 > 4)) continue;
      const a = (i / slots) * Math.PI * 2;
      put(edge, p.x + dcos(a) * R, p.z + dsin(a) * R, QUARTER - a, 0xffffff, { gap: -0.9, road: 2.2, slope: 1 });
    }
  }
  // Along the roads: parked cars near POIs and jersey barriers at the approaches.
  for (const road of c.roads) {
    const dx = road.b.x - road.a.x, dz = road.b.z - road.a.z, len = Math.sqrt(dx * dx + dz * dz) || 1;
    const ux = dx / len, uz = dz / len;
    // rotation.y that turns local +x onto (ux, uz); atan2 is not allowed in shared code, so snap from the vector.
    const yaw = yawOf(ux, uz);
    for (let s = 22; s < len - 22; s += 26 + rng() * 34) {
      const side = rng() < 0.5 ? -1 : 1, off = road.width / 2 + 1.5;
      const x = road.a.x + ux * s - uz * off * side, z = road.a.z + uz * s + ux * off * side;
      const r = rng();
      if (r < 0.5) put(r < 0.36 ? 'sedan' : 'van', x, z, yaw + (rng() < 0.5 ? Math.PI : 0), pick(CAR_COLORS), { road: 0.55, slope: 0.7 });
      else if (r < 0.75) put('jersey', x, z, yaw, 0xffffff, { road: 0.4, slope: 0.6 });
    }
  }
  return out;
}

/** Angle whose rotation.y maps local +x to (ux, uz) = (cos, -sin), by bisection over detmath (exact on every engine). */
function yawOf(ux: number, uz: number): number {
  let lo = 0, hi = Math.PI;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (dcos(mid) > ux) lo = mid; else hi = mid; }
  const a = (lo + hi) / 2;
  return uz > 0 ? -a : a;
}
