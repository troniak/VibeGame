/**
 * Walking inside buildings: a small navigation grid per structure (ground, floors, stairs, roof), built the
 * first time a bot needs it, and distance fields that lead to an indoor spot or back outside.
 */
import type { Island } from '../../../shared/src/island';
import { PLAYER_RADIUS, STAND_HEIGHT, STEP_HEIGHT } from '../../../shared/src/movement';
import { islandSolids, solidTopAt, type SolidSet } from '../../../shared/src/solids';
import type { Structure } from '../../../shared/src/structures';

const CELL = 0.5;
/** Grid margin around the footprint; nodes at least OUTSIDE metres from it count as outdoors. */
/** Roof parapets are exactly one step high: the slack keeps rounding from deciding whether they can be stepped onto. */
const STEP_UP = STEP_HEIGHT + 0.02;
const MARGIN = 2, OUTSIDE = 0.9;
const CLEAR_R = PLAYER_RADIUS + 0.03;
/** Bots will drop off a ledge this high (no fall damage below 8 m). */
const MAX_DROP = 7.5;
const MAX_FIELDS = 12;

export interface Waypoint { x: number; z: number }

export class BuildingNav {
  private readonly x: number[] = [];
  private readonly y: number[] = [];
  private readonly z: number[] = [];
  private readonly outside: number[] = [];
  private readonly isOutside: boolean[] = [];
  /** Node ids per grid cell. */
  private readonly cells: number[][];
  private readonly nx: number;
  private readonly nz: number;
  private readonly x0: number;
  private readonly z0: number;
  /** Incoming edges: for each node, the nodes that can step to it, with costs. */
  private readonly from: { n: number; cost: number }[][] = [];
  private readonly fields = new Map<number, Float32Array>();

  private readonly solids: SolidSet;

  constructor(island: Island, readonly structure: Structure) {
    const b = structure.building, solids = islandSolids(island);
    this.solids = solids;
    this.x0 = b.x - b.w / 2 - MARGIN; this.z0 = b.z - b.d / 2 - MARGIN;
    this.nx = Math.ceil((b.w + MARGIN * 2) / CELL) + 1; this.nz = Math.ceil((b.d + MARGIN * 2) / CELL) + 1;
    this.cells = Array.from({ length: this.nx * this.nz }, () => []);
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) {
      const x = this.x0 + i * CELL, z = this.z0 + j * CELL;
      const heights = [island.heightAt(x, z)];
      for (const s of structure.solids) {
        if (x >= s.minX && x <= s.maxX && z >= s.minZ && z <= s.maxZ) heights.push(solidTopAt(s, x, z));
      }
      heights.sort((p, q) => p - q);
      const edge = Math.max(Math.abs(x - b.x) - b.w / 2, Math.abs(z - b.z) - b.d / 2);
      heights.forEach((y, k) => {
        // Only surfaces you actually end up standing on: nothing within a step above, room for the body.
        // (Without the slack, nodes ended up inside parapets and bots pushed at them forever.)
        if (k + 1 < heights.length && heights[k + 1] - y <= STEP_UP) return;
        if (solids.blocks(x, z, CLEAR_R, y + STEP_HEIGHT, y + STAND_HEIGHT)) return;
        const n = this.x.length;
        this.x.push(x); this.y.push(y); this.z.push(z);
        const out = edge >= OUTSIDE && k === 0;
        this.isOutside.push(out);
        if (out) this.outside.push(n);
        this.cells[j * this.nx + i].push(n);
      });
    }
    this.link(solids);
  }

  get size(): number { return this.x.length; }

  private link(solids: SolidSet): void {
    for (let n = 0; n < this.x.length; n++) this.from.push([]);
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) {
      for (const a of this.cells[j * this.nx + i]) {
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const ii = i + di, jj = j + dj;
          if ((!di && !dj) || ii < 0 || jj < 0 || ii >= this.nx || jj >= this.nz) continue;
          const len = di && dj ? CELL * 1.415 : CELL;
          // Highest surface in reach from a's height is where a step that way ends up.
          let to = -1;
          for (const c of this.cells[jj * this.nx + ii]) if (this.y[c] <= this.y[a] + STEP_UP) to = c;
          if (to < 0) continue;
          const drop = this.y[a] - this.y[to];
          if (drop > STEP_HEIGHT) {
            if (drop > MAX_DROP || di * dj !== 0) continue;
            if (solids.blocks(this.x[to], this.z[to], CLEAR_R, this.y[a] + 0.1, this.y[a] + STAND_HEIGHT)) continue;
            // A ramp or floor in between catches the fall (there is no node on it where the body would not quite fit).
            if (solids.topAt(this.x[to], this.z[to], this.y[a] + STEP_UP) > this.y[to] + 0.1) continue;
            this.from[to].push({ n: a, cost: len + 3 + drop });
          } else if (drop > -0.12 || this.canClimb(a, to)) this.from[to].push({ n: a, cost: len });
        }
      }
    }
  }

  /**
   * Climbing from node a to a neighbour, collided the way movement does it: at each point the body stands on what is
   * under its centre, and anything more than a step above that within its radius blocks it. Rules out getting on or
   * off a flight sideways where the next tread is still too high.
   */
  private canClimb(a: number, to: number): boolean {
    let y = this.y[a];
    const dx = this.x[to] - this.x[a], dz = this.z[to] - this.z[a];
    for (let k = 1; k <= 5; k++) {
      const x = this.x[a] + (dx * k) / 5, z = this.z[a] + (dz * k) / 5;
      if (this.solids.blocks(x, z, CLEAR_R, y + STEP_UP, y + STAND_HEIGHT)) return false;
      const top = this.solids.topAt(x, z, y + STEP_UP);
      if (top > y || top > y - STEP_HEIGHT) y = top;
    }
    return Math.abs(y - this.y[to]) < 0.1;
  }

  /** Can a body walk the short straight line from (x, y, z) to node `n` without a wall or rail in the way? */
  private clear(x: number, y: number, z: number, n: number, radius: number): boolean {
    for (let k = 1; k <= 4; k++) {
      const t = k / 4, yy = y + (this.y[n] - y) * t;
      if (this.solids.blocks(x + (this.x[n] - x) * t, z + (this.z[n] - z) * t, radius, yy + STEP_HEIGHT + 0.05, yy + STAND_HEIGHT)) return false;
    }
    return true;
  }

  /**
   * Nearest node to a point, within `reach` metres horizontally and a step or so vertically; -1 if none.
   * `walkable`: only nodes that can be walked to from the point (not the near side of a wall).
   */
  nodeAt(x: number, y: number, z: number, reach = 1, walkable = false): number {
    const ci = Math.round((x - this.x0) / CELL), cj = Math.round((z - this.z0) / CELL), k = Math.ceil(reach / CELL);
    let best = -1, bestD = Infinity;
    for (let j = Math.max(0, cj - k); j <= Math.min(this.nz - 1, cj + k); j++) {
      for (let i = Math.max(0, ci - k); i <= Math.min(this.nx - 1, ci + k); i++) {
        for (const n of this.cells[j * this.nx + i]) {
          const dy = Math.abs(this.y[n] - y);
          if (dy > 1.1) continue;
          const d = Math.hypot(this.x[n] - x, this.z[n] - z) + dy * 0.7;
          if (d < bestD && (!walkable || this.clear(x, y, z, n, 0.2))) { bestD = d; best = n; }
        }
      }
    }
    return best;
  }

  /** Walking distance from every node to `goal` (a node id, or -1 for "anywhere outside"). Cached. */
  field(goal: number): Float32Array {
    const hit = this.fields.get(goal);
    if (hit) return hit;
    const dist = new Float32Array(this.x.length).fill(Infinity);
    // Binary heap of (cost, node) pairs.
    const heap: [number, number][] = [];
    const push = (c: number, n: number) => {
      let i = heap.push([c, n]) - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
    };
    const pop = (): [number, number] => {
      const top = heap[0], last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ;) {
          let m = i; const l = i * 2 + 1, r = l + 1;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
        }
      }
      return top;
    };
    for (const n of goal < 0 ? this.outside : [goal]) { dist[n] = 0; push(0, n); }
    while (heap.length) {
      const [c, n] = pop();
      if (c > dist[n] + 1e-4) continue;
      for (const e of this.from[n]) {
        const d = c + e.cost;
        if (d < dist[e.n] - 1e-4) { dist[e.n] = d; push(d, e.n); }
      }
    }
    if (this.fields.size >= MAX_FIELDS) {
      for (const k of this.fields.keys()) if (k >= 0) { this.fields.delete(k); break; }
    }
    this.fields.set(goal, dist);
    return dist;
  }

  /** The point two steps down the field from (x, y, z), or null when there is no way (or already there). */
  hop(field: Float32Array, x: number, y: number, z: number): Waypoint | null {
    let n = this.nodeAt(x, y, z, 1, true);
    if (n < 0 || !Number.isFinite(field[n])) return null;
    for (let step = 0; step < 2 && field[n] > 0; step++) {
      const ci = Math.round((this.x[n] - this.x0) / CELL), cj = Math.round((this.z[n] - this.z0) / CELL);
      let best = -1, bestD = field[n];
      for (let j = Math.max(0, cj - 1); j <= Math.min(this.nz - 1, cj + 1); j++) {
        for (let i = Math.max(0, ci - 1); i <= Math.min(this.nx - 1, ci + 1); i++) {
          for (const c of this.cells[j * this.nx + i]) {
            if (c === n || field[c] >= bestD || !this.from[c].some(e => e.n === n)) continue;
            best = c; bestD = field[c];
          }
        }
      }
      if (best < 0) break;
      if (this.y[n] - this.y[best] > STEP_HEIGHT) {
        // Dropping off a ledge: aim past the landing spot. That spot is right below the lip, so a bot stopping just
        // short of it, still upstairs, counted as having arrived and stood there for the rest of the match.
        if (step > 0) break;
        const dx = this.x[best] - this.x[n], dz = this.z[best] - this.z[n], len = Math.hypot(dx, dz) || 1;
        return { x: this.x[best] + (dx / len) * CELL, z: this.z[best] + (dz / len) * CELL };
      }
      if (step > 0 && !this.clear(x, y, z, best, PLAYER_RADIUS * 0.9)) break;
      n = best;
    }
    return { x: this.x[n], z: this.z[n] };
  }

  /** The outdoor node that starts the shortest way in for someone at (x, z), or null when there is no way in. */
  approach(field: Float32Array, x: number, z: number): Waypoint | null {
    let best = -1, bestD = Infinity;
    for (const n of this.outside) {
      const d = field[n] + Math.hypot(this.x[n] - x, this.z[n] - z);
      if (d < bestD) { bestD = d; best = n; }
    }
    return best < 0 ? null : { x: this.x[best], z: this.z[best] };
  }
}

const navs = new WeakMap<Structure, BuildingNav>();
export function navOf(island: Island, s: Structure): BuildingNav {
  let n = navs.get(s);
  if (!n) navs.set(s, (n = new BuildingNav(island, s)));
  return n;
}

/** The structure whose footprint (grown by `margin`) contains (x, z). */
export function structureAt(island: Island, x: number, z: number, margin = 0): Structure | null {
  for (const s of island.structures ?? []) {
    const b = s.building;
    if (Math.abs(x - b.x) <= b.w / 2 + margin && Math.abs(z - b.z) <= b.d / 2 + margin) return s;
  }
  return null;
}

export type InteriorStep =
  /** Walk straight at this nearby point: indoors, on stairs, or through a doorway. */
  | { kind: 'hop'; at: Waypoint }
  /** Still outside: head for this point next to the way in. */
  | { kind: 'approach'; at: Waypoint };

/**
 * How buildings affect walking from (x, y, z) to (gx, gy, gz), or null when they do not (plain outdoor walking).
 * `gy` undefined = the ground floor if the goal is inside a building.
 */
export function interiorStep(
  island: Island, x: number, y: number, z: number, gx: number, gy: number | undefined, gz: number,
): InteriorStep | null {
  if (!island.structures) return null;
  const goalIn = structureAt(island, gx, gz);
  const near = structureAt(island, x, z, MARGIN - CELL);
  if (goalIn) {
    const nav = navOf(island, goalIn);
    const goal = nav.nodeAt(gx, gy ?? goalIn.building.y + 0.12, gz, 2);
    if (goal >= 0) {
      const field = nav.field(goal);
      if (near === goalIn) {
        const at = nav.hop(field, x, y, z);
        if (at) return { kind: 'hop', at };
      } else if (!structureAt(island, x, z, 0.4)) {
        const at = nav.approach(field, x, z);
        return at && { kind: 'approach', at };
      }
    }
  }
  // Somewhere else to be: leave the building we are in (or on) first.
  const inside = structureAt(island, x, z, 0.4);
  if (!inside || inside === goalIn) return null;
  const nav = navOf(island, inside), at = nav.hop(nav.field(-1), x, y, z);
  return at && { kind: 'hop', at };
}
