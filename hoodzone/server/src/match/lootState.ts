/**
 * Authoritative floor loot and containers for one match: a spatial grid for cheap range queries, fresh ids
 * for anything spilled or dropped, and per-human delta buffers (added / removed / opened since that human's
 * last snapshot). The initial layout is generateLoot(createIsland(...)), which every client builds too.
 */
import type { Island } from '../../../shared/src/island';
import type { FloorLoot, LootContainer, LootItem, LootLayout } from '../../../shared/src/loot';

const CELL = 8;
/** Same id space as client/src/game/loot.ts so spawned ids never collide with generated ones. */
const FIRST_SPAWN_ID = 1_000_000;

export interface LootDelta { added: FloorLoot[]; removed: number[]; opened: number[] }

const cellKey = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);

export class LootState {
  readonly floor = new Map<number, FloorLoot>();
  /** Unopened containers only. */
  readonly containers = new Map<number, LootContainer>();
  readonly opened: number[] = [];
  private readonly floorGrid = new Map<number, FloorLoot[]>();
  private readonly containerGrid = new Map<number, LootContainer[]>();
  private readonly deltas = new Map<string, LootDelta>();
  private nextId = FIRST_SPAWN_ID;

  constructor(private readonly island: Island, layout: LootLayout) {
    for (const f of layout.floor) this.insertFloor({ ...f, item: { ...f.item } });
    for (const c of layout.containers) {
      const copy = { ...c, contents: c.contents.map(i => ({ ...i })) };
      this.containers.set(c.id, copy);
      this.gridPush(this.containerGrid, copy);
    }
  }

  // ---------- Delta tracking ----------

  track(playerId: string): void { this.deltas.set(playerId, { added: [], removed: [], opened: [] }); }

  /** Returns and resets this human's pending changes. */
  take(playerId: string): LootDelta {
    const d = this.deltas.get(playerId);
    if (!d) return { added: [], removed: [], opened: [] };
    this.deltas.set(playerId, { added: [], removed: [], opened: [] });
    return d;
  }

  /** Discard pending changes (e.g. for a disconnected human). */
  clear(playerId: string): void {
    const d = this.deltas.get(playerId);
    if (d) { d.added.length = 0; d.removed.length = 0; d.opened.length = 0; }
  }

  // ---------- Mutations ----------

  /** Put a new item on the floor (fresh id). */
  add(item: LootItem, x: number, y: number, z: number): FloorLoot {
    const f: FloorLoot = { id: this.nextId++, x, y, z, item };
    this.insertFloor(f);
    for (const d of this.deltas.values()) d.added.push(f);
    return f;
  }

  remove(id: number): void {
    const f = this.floor.get(id);
    if (!f) return;
    this.floor.delete(id);
    const cell = this.floorGrid.get(this.keyOf(f.x, f.z));
    if (cell) { const i = cell.indexOf(f); if (i >= 0) cell.splice(i, 1); }
    for (const d of this.deltas.values()) {
      const i = d.added.indexOf(f);
      if (i >= 0) d.added.splice(i, 1); // added and removed before the human heard about it
      else d.removed.push(id);
    }
  }

  /** Opens a container and spills its contents in a small fan around it (like LootManager.scatter). */
  open(id: number, startAngle: number): FloorLoot[] {
    const c = this.containers.get(id);
    if (!c) return [];
    this.containers.delete(id);
    const cell = this.containerGrid.get(this.keyOf(c.x, c.z));
    if (cell) { const i = cell.indexOf(c); if (i >= 0) cell.splice(i, 1); }
    this.opened.push(id);
    for (const d of this.deltas.values()) d.opened.push(id);
    return this.scatter(c.contents.map(i => ({ ...i })), c.x, c.y, c.z, startAngle);
  }

  scatter(items: LootItem[], x: number, y: number, z: number, startAngle: number): FloorLoot[] {
    const out: FloorLoot[] = [];
    const lim = this.island.half - 1;
    items.forEach((item, i) => {
      const a = startAngle + i * (Math.PI * 2 / Math.max(3, items.length));
      const r = 1.1 + (i % 2) * 0.4;
      const px = Math.max(-lim, Math.min(lim, x + Math.cos(a) * r));
      const pz = Math.max(-lim, Math.min(lim, z + Math.sin(a) * r));
      const py = Math.max(this.island.surfaceAt(px, pz, y + 0.5), 0);
      out.push(this.add(item, px, py, pz));
    });
    return out;
  }

  // ---------- Queries ----------

  floorNear(x: number, z: number, radius: number, out: FloorLoot[] = []): FloorLoot[] {
    return this.near(this.floorGrid, x, z, radius, out);
  }

  containersNear(x: number, z: number, radius: number, out: LootContainer[] = []): LootContainer[] {
    return this.near(this.containerGrid, x, z, radius, out);
  }

  // ---------- Internals ----------

  private keyOf(x: number, z: number): number { return cellKey(Math.floor(x / CELL), Math.floor(z / CELL)); }

  private insertFloor(f: FloorLoot): void {
    this.floor.set(f.id, f);
    this.gridPush(this.floorGrid, f);
  }

  private gridPush<T extends { x: number; z: number }>(grid: Map<number, T[]>, e: T): void {
    const k = this.keyOf(e.x, e.z);
    let cell = grid.get(k);
    if (!cell) grid.set(k, (cell = []));
    cell.push(e);
  }

  private near<T extends { x: number; z: number }>(grid: Map<number, T[]>, x: number, z: number, radius: number, out: T[]): T[] {
    out.length = 0;
    const r2 = radius * radius;
    const x0 = Math.floor((x - radius) / CELL), x1 = Math.floor((x + radius) / CELL);
    const z0 = Math.floor((z - radius) / CELL), z1 = Math.floor((z + radius) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const cell = grid.get(cellKey(cx, cz));
      if (!cell) continue;
      for (const e of cell) {
        const dx = e.x - x, dz = e.z - z;
        if (dx * dx + dz * dz <= r2) out.push(e);
      }
    }
    return out;
  }
}
