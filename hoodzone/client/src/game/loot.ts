/**
 * Floor loot and containers: models with rarity rings, bob/spin, a spatial grid for cheap interaction
 * queries, opening crates/caches, picking items up and dropping swapped weapons.
 */
import * as THREE from 'three';
import type { Island } from '../../../shared/src/island';
import { describeItem, type LootContainer, type LootItem, type LootLayout } from '../../../shared/src/loot';
import { AMMO_NAMES, RARITIES } from '../../../shared/src/weapons';
import type { AssetKey, AssetManagerApi } from '../types';
import { capitalize } from './math';
import { type Inventory, type WeaponSlot, weaponName } from './weapons';

const CELL = 8;
const REACH = 2.5;
const SHOW_DIST = 140;
const ANIMATE_DIST = 60;

export interface LiveItem {
  type: 'item';
  id: number;
  item: LootItem;
  /** Loaded rounds for a dropped weapon (undefined = full magazine). */
  magAmmo?: number;
  x: number; y: number; z: number;
  obj: THREE.Object3D;
  /** The spinning/bobbing part (the ring stays on the ground). */
  spinner: THREE.Object3D;
}

export interface LiveContainer {
  type: 'container';
  id: number;
  data: LootContainer;
  x: number; y: number; z: number;
  obj: THREE.Object3D;
  opened: boolean;
}

export type Interactable = LiveItem | LiveContainer;

/** Nice prompt name for an item, e.g. "Tuned Ranger R4", "40 medium rounds", "Armor plate". */
export function itemLabel(item: LootItem): string {
  switch (item.kind) {
    case 'weapon': return weaponName(item.weapon, item.rarity);
    case 'ammo': return `${item.amount} ${AMMO_NAMES[item.ammo].toLowerCase()}`;
    default: return capitalize(describeItem(item));
  }
}

export class LootManager {
  private readonly root = new THREE.Group();
  private readonly grid = new Map<number, Interactable[]>();
  private readonly items = new Set<LiveItem>();
  private readonly containers: LiveContainer[] = [];
  private nextId = 1_000_000;
  private time = 0;
  private cullTimer = 0;
  private readonly ringGeo = new THREE.RingGeometry(0.32, 0.46, 28).rotateX(-Math.PI / 2);
  private readonly beamGeo = new THREE.CylinderGeometry(0.035, 0.06, 2.6, 8, 1, true).translate(0, 1.3, 0);
  private readonly ringMats = new Map<string, THREE.MeshBasicMaterial>();
  private readonly beamMats = new Map<string, THREE.MeshBasicMaterial>();

  constructor(scene: THREE.Scene, private readonly assets: AssetManagerApi, private readonly island: Island, layout: LootLayout) {
    this.root.name = 'loot';
    scene.add(this.root);
    for (const f of layout.floor) this.spawn({ ...f.item }, f.x, f.y, f.z, undefined, f.id);
    for (const c of layout.containers) this.addContainer(c);
  }

  // ---------- Spatial grid ----------

  private key(x: number, z: number): number {
    return (Math.floor(x / CELL) + 4096) * 8192 + (Math.floor(z / CELL) + 4096);
  }

  private gridAdd(e: Interactable): void {
    const k = this.key(e.x, e.z);
    let cell = this.grid.get(k);
    if (!cell) this.grid.set(k, (cell = []));
    cell.push(e);
  }

  private gridRemove(e: Interactable): void {
    const cell = this.grid.get(this.key(e.x, e.z));
    if (!cell) return;
    const i = cell.indexOf(e);
    if (i >= 0) cell.splice(i, 1);
  }

  private near(x: number, z: number, out: Interactable[]): Interactable[] {
    out.length = 0;
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const cell = this.grid.get((cx + i + 4096) * 8192 + (cz + j + 4096));
      if (cell) out.push(...cell);
    }
    return out;
  }

  // ---------- Spawning ----------

  private ringMat(color: number, tierOpacity: number): THREE.MeshBasicMaterial {
    const k = `${color}:${tierOpacity}`;
    let m = this.ringMats.get(k);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: tierOpacity, depthWrite: false, side: THREE.DoubleSide });
      this.ringMats.set(k, m);
    }
    return m;
  }

  private beamMat(color: number, opacity: number): THREE.MeshBasicMaterial {
    const k = `${color}:${opacity}`;
    let m = this.beamMats.get(k);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      this.beamMats.set(k, m);
    }
    return m;
  }

  private modelKey(item: LootItem): AssetKey {
    switch (item.kind) {
      case 'weapon': return `weapon:${item.weapon}`;
      case 'ammo': return `ammo:${item.ammo}`;
      case 'plate': return 'plate';
      case 'medkit': return 'medkit';
    }
  }

  /** Put an item on the floor at (x, y, z). */
  spawn(item: LootItem, x: number, y: number, z: number, magAmmo?: number, id = this.nextId++): LiveItem {
    const obj = new THREE.Group();
    obj.position.set(x, y, z);
    const spinner = new THREE.Group();
    const model = this.assets.create(this.modelKey(item));
    spinner.add(model);
    obj.add(spinner);

    if (item.kind === 'weapon') {
      const color = this.assets.rarityColor(item.rarity);
      const tier = RARITIES[item.rarity].tier;
      const ring = new THREE.Mesh(this.ringGeo, this.ringMat(color, 0.85));
      ring.position.y = 0.03;
      ring.renderOrder = 1;
      obj.add(ring);
      const beam = new THREE.Mesh(this.beamGeo, this.beamMat(color, 0.12 + tier * 0.06));
      beam.renderOrder = 2;
      obj.add(beam);
      spinner.position.y = 0.45;
    } else {
      const ring = new THREE.Mesh(this.ringGeo, this.ringMat(0xe8eef2, 0.35));
      ring.scale.setScalar(0.7);
      ring.position.y = 0.03;
      obj.add(ring);
      spinner.position.y = 0.3;
    }
    this.root.add(obj);
    const live: LiveItem = { type: 'item', id, item, magAmmo, x, y, z, obj, spinner };
    this.items.add(live);
    this.gridAdd(live);
    return live;
  }

  private addContainer(c: LootContainer): void {
    const obj = this.assets.create(c.kind);
    obj.position.set(c.x, c.y, c.z);
    obj.rotation.y = (c.id * 2.399) % (Math.PI * 2);
    this.root.add(obj);
    const live: LiveContainer = { type: 'container', id: c.id, data: c, x: c.x, y: c.y, z: c.z, obj, opened: false };
    this.containers.push(live);
    this.gridAdd(live);
  }

  /** Scatter items in a small fan around a point (container spill, kill rewards). */
  scatter(items: LootItem[], x: number, y: number, z: number, startAngle = Math.random() * Math.PI * 2): void {
    items.forEach((item, i) => {
      const a = startAngle + i * (Math.PI * 2 / Math.max(3, items.length)) ;
      const r = 1.1 + (i % 2) * 0.4;
      let px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const lim = this.island.half - 1;
      px = Math.max(-lim, Math.min(lim, px));
      pz = Math.max(-lim, Math.min(lim, pz));
      const py = Math.max(this.island.surfaceAt(px, pz, y + 0.5), 0);
      this.spawn(item, px, py, pz);
    });
  }

  private removeItem(live: LiveItem): void {
    this.items.delete(live);
    this.gridRemove(live);
    this.root.remove(live.obj);
  }

  // ---------- Interaction ----------

  private readonly scratch: Interactable[] = [];
  private readonly tmp = new THREE.Vector3();

  /**
   * The interactable the player means: within reach of the feet and roughly in front of the view,
   * preferring whatever is closest to the crosshair.
   */
  findInteraction(eye: THREE.Vector3, forward: THREE.Vector3, feet: THREE.Vector3): Interactable | null {
    let best: Interactable | null = null;
    let bestScore = Infinity;
    for (const e of this.near(feet.x, feet.z, this.scratch)) {
      if (e.type === 'container' && e.opened) continue;
      const dx = e.x - feet.x, dz = e.z - feet.z;
      const horiz = Math.hypot(dx, dz);
      if (horiz > REACH || Math.abs(e.y - feet.y) > 2.2) continue;
      // Direction from the eye to the item's centre.
      const cy = e.y + (e.type === 'container' ? 0.45 : 0.35);
      const v = this.tmp.set(e.x - eye.x, cy - eye.y, e.z - eye.z);
      const len = v.length() || 1;
      const dot = v.dot(forward) / len;
      // Items right at our feet count even when looking ahead.
      if (dot < 0.35 && horiz > 0.8) continue;
      const score = (1 - dot) * 4 + horiz * 0.35;
      if (score < bestScore) { bestScore = score; best = e; }
    }
    return best;
  }

  promptFor(e: Interactable): string {
    if (e.type === 'container') return `[F] Open ${e.data.kind === 'cache' ? 'military cache' : 'supply crate'}`;
    return `[F] Pick up ${itemLabel(e.item)}`;
  }

  /**
   * Use an interactable. Returns toast messages. Weapons swapped out are dropped where the player stands.
   */
  interact(e: Interactable, inv: Inventory, feet: THREE.Vector3): string[] {
    if (e.type === 'container') {
      this.open(e);
      return [];
    }
    const r = inv.give(e.item, e.magAmmo);
    if (r.taken > 0) {
      if (e.item.kind === 'weapon' || r.taken >= e.item.amount) this.removeItem(e);
      else e.item.amount -= r.taken;
    }
    if (r.dropped) this.dropWeapon(r.dropped, feet);
    return [r.message];
  }

  // ---------- Server-driven loot (online matches) ----------

  /** Remove a floor item by id (picked up on the server). */
  removeById(id: number): void {
    for (const it of this.items) if (it.id === id) { this.removeItem(it); return; }
  }

  /** Show a container as opened. Online, the server spills its contents as separate floor loot. */
  openById(id: number, spill = false): void {
    const c = this.containers.find(k => k.id === id);
    if (c) this.open(c, spill);
  }

  private open(c: LiveContainer, spill = true): void {
    if (c.opened) return;
    c.opened = true;
    this.gridRemove(c);
    const open = this.assets.create(c.data.kind === 'cache' ? 'cache-open' : 'crate-open');
    open.position.copy(c.obj.position);
    open.rotation.copy(c.obj.rotation);
    this.root.remove(c.obj);
    this.root.add(open);
    c.obj = open;
    if (spill) this.scatter(c.data.contents.map(i => ({ ...i })), c.x, c.y, c.z, c.obj.rotation.y);
  }

  /** Drop a weapon (keeping its loaded rounds) on the ground at the player's feet. */
  dropWeapon(slot: WeaponSlot, feet: THREE.Vector3): void {
    const a = Math.random() * Math.PI * 2;
    const x = feet.x + Math.cos(a) * 0.6, z = feet.z + Math.sin(a) * 0.6;
    const y = Math.max(this.island.surfaceAt(x, z, feet.y + 0.5), 0);
    this.spawn({ kind: 'weapon', weapon: slot.weapon, rarity: slot.rarity }, x, y, z, slot.ammoInMag);
  }

  /** Show or hide every loot model (hidden while the player is in the Gulag arena). */
  setVisible(v: boolean): void {
    this.root.visible = v;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  /** Remove everything from the scene and free the shared ring/beam resources. */
  dispose(): void {
    this.root.removeFromParent();
    this.root.clear();
    this.items.clear();
    this.containers.length = 0;
    this.grid.clear();
    this.ringGeo.dispose();
    this.beamGeo.dispose();
    for (const m of this.ringMats.values()) m.dispose();
    for (const m of this.beamMats.values()) m.dispose();
    this.ringMats.clear();
    this.beamMats.clear();
  }

  // ---------- Per frame ----------

  update(dt: number, player: THREE.Vector3): void {
    this.time += dt;
    this.cullTimer -= dt;
    const recull = this.cullTimer <= 0;
    if (recull) this.cullTimer = 0.3;
    const show2 = SHOW_DIST * SHOW_DIST, anim2 = ANIMATE_DIST * ANIMATE_DIST;
    for (const it of this.items) {
      const dx = it.x - player.x, dz = it.z - player.z;
      const d2 = dx * dx + dz * dz;
      if (recull) it.obj.visible = d2 < show2;
      if (d2 < anim2) {
        it.spinner.rotation.y += dt * 0.9;
        const base = it.item.kind === 'weapon' ? 0.45 : 0.3;
        it.spinner.position.y = base + Math.sin(this.time * 2 + it.id) * 0.06;
      }
    }
    if (recull) {
      for (const c of this.containers) {
        const dx = c.x - player.x, dz = c.z - player.z;
        c.obj.visible = dx * dx + dz * dz < show2 * 1.5;
      }
    }
  }
}
