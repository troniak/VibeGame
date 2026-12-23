/** Deterministic loot placement and rarity rolls for Kestrel Isle. */
import type { Island } from './island';
import { dcos, dsin } from './detmath';
import { createRng } from './rng';
import { islandSolids } from './solids';
import type { Spot } from './structures';
import { PROP_SIZE } from './worldProps';
import { AMMO_BOX, AMMO_NAMES, RARITY_IDS, WEAPONS, WEAPON_IDS, type AmmoType, type RarityId, type WeaponId } from './weapons';

export type LootItem =
  | { kind: 'weapon'; weapon: WeaponId; rarity: RarityId }
  | { kind: 'ammo'; ammo: AmmoType; amount: number }
  | { kind: 'plate'; amount: number }
  | { kind: 'medkit'; amount: number };

export interface FloorLoot { id: number; x: number; y: number; z: number; item: LootItem }

export type ContainerKind = 'crate' | 'cache';
export interface LootContainer { id: number; kind: ContainerKind; x: number; y: number; z: number; contents: LootItem[] }

export interface TargetSpawn { id: number; poi: string; x: number; y: number; z: number; moving: boolean }

export interface LootLayout { floor: FloorLoot[]; containers: LootContainer[]; targets: TargetSpawn[] }

/** Rarity weights by source. Index matches RARITY_IDS (worn → mythic). */
export const RARITY_WEIGHTS: Record<'floor0' | 'floor1' | 'floor2' | 'crate' | 'cache', number[]> = {
  floor0: [55, 28, 12, 4, 1],
  floor1: [42, 32, 17, 7, 2],
  floor2: [30, 32, 22, 12, 4],
  crate: [20, 35, 27, 13, 5],
  cache: [0, 10, 35, 35, 20],
};

function pickWeighted<T>(items: T[], weights: number[], r: () => number): T {
  const total = weights.reduce((a, b) => a + b, 0);
  let x = r() * total;
  for (let i = 0; i < items.length; i++) { x -= weights[i]; if (x < 0) return items[i]; }
  return items[items.length - 1];
}

export function rollRarity(table: keyof typeof RARITY_WEIGHTS, r: () => number): RarityId {
  return pickWeighted(RARITY_IDS, RARITY_WEIGHTS[table], r);
}

export function rollWeapon(r: () => number): WeaponId {
  return pickWeighted(WEAPON_IDS, WEAPON_IDS.map(id => WEAPONS[id].lootWeight), r);
}

/** One weapon plus a matching ammo box. */
function weaponDrop(table: keyof typeof RARITY_WEIGHTS, r: () => number): LootItem[] {
  const weapon = rollWeapon(r);
  const ammo = WEAPONS[weapon].ammo;
  return [{ kind: 'weapon', weapon, rarity: rollRarity(table, r) }, { kind: 'ammo', ammo, amount: AMMO_BOX[ammo] }];
}

function supplyDrop(r: () => number): LootItem {
  const x = r();
  if (x < 0.45) {
    const ammo = pickWeighted<AmmoType>(['light', 'medium', 'heavy', 'shells', 'longshot'], [30, 30, 15, 15, 10], r);
    return { kind: 'ammo', ammo, amount: AMMO_BOX[ammo] };
  }
  if (x < 0.8) return { kind: 'plate', amount: 1 };
  return { kind: 'medkit', amount: 1 };
}

export function generateLoot(island: Island): LootLayout {
  const r = createRng(island.config.seed * 53 + 1);
  const floor: FloorLoot[] = [], containers: LootContainer[] = [], targets: TargetSpawn[] = [];
  let id = 1;
  const place = (x: number, z: number) => ({ x, z, y: island.surfaceAt(x, z, island.heightAt(x, z) + 0.5) });

  const solids = islandSolids(island);
  /** Share of floor drops and crates that go inside buildings, over all their floors. */
  const INDOOR_FLOOR = 0.65, INDOOR_CRATE = 0.4;

  for (const poi of island.pois) {
    const table = (`floor${poi.lootTier}`) as 'floor0' | 'floor1' | 'floor2';
    const ring = (min: number) => {
      const a = r() * Math.PI * 2, d = min + Math.sqrt(r()) * (poi.radius * 0.95 - min);
      return { x: poi.x + dcos(a) * d, z: poi.z + dsin(a) * d };
    };
    const insideBuilding = (x: number, z: number) => island.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + 1 && Math.abs(z - b.z) < b.d / 2 + 1)
      || (island.props ?? []).some(p => { const s = PROP_SIZE[p.kind], m = (s.l + s.d) / 2 + 0.6; return Math.abs(x - p.x) < m && Math.abs(z - p.z) < m; });
    const spot = () => { for (let i = 0; i < 20; i++) { const s = ring(4); if (!insideBuilding(s.x, s.z) && island.isLand(s.x, s.z)) return s; } return null; };

    // Indoor places, dealt out building by building so loot is spread over the POI and up the stairs.
    const rooms = (island.structures ?? []).filter(st => st.building.poi === poi.id).map(st => {
      const left = [...st.spots];
      for (let i = left.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [left[i], left[j]] = [left[j], left[i]]; }
      return { st, left };
    });
    let nextRoom = 0;
    const indoor = (): (Spot & { cx: number }) | null => {
      for (let i = 0; i < rooms.length; i++) {
        const room = rooms[nextRoom++ % rooms.length], at = room.left.pop();
        if (at) return { ...at, cx: room.st.building.x };
      }
      return null;
    };
    const drop = (items: LootItem[], at: Spot, dx: number) => items.forEach((item, j) => {
      const x = at.x + dx * j;
      const clear = !solids.blocks(x, at.z, 0.2, at.y + 0.1, at.y + 1);
      floor.push({ id: id++, x: clear ? x : at.x, y: at.y, z: at.z, item });
    });

    const floorCount = 6 + poi.lootTier * 5 + Math.floor(poi.buildings / 2);
    for (let i = 0; i < floorCount; i++) {
      const room = r() < INDOOR_FLOOR ? indoor() : null;
      const s = room ?? spot(); if (!s) continue;
      const items = r() < 0.55 ? weaponDrop(table, r) : [supplyDrop(r)];
      if (room) drop(items, room, room.x > room.cx ? -0.7 : 0.7);
      else items.forEach((item, j) => floor.push({ id: id++, ...place(s.x + j * 0.8, s.z), item }));
    }
    // A drop in every walk-through container of the POI.
    for (const p of island.props ?? []) {
      if (p.kind !== 'container-open' || Math.abs(p.x - poi.x) > poi.radius || Math.abs(p.z - poi.z) > poi.radius) continue;
      drop(r() < 0.6 ? weaponDrop(table, r) : [supplyDrop(r)], { x: p.x, y: p.y + 0.12, z: p.z }, 0.7 * Math.abs(dcos(p.yaw)));
    }
    const crateCount = 2 + poi.lootTier * 2;
    for (let i = 0; i < crateCount; i++) {
      const room = r() < INDOOR_CRATE ? indoor() : null;
      const s = room ?? spot(); if (!s) continue;
      containers.push({ id: id++, kind: 'crate', ...(room ? { x: room.x, y: room.y, z: room.z } : place(s.x, s.z)), contents: [...weaponDrop('crate', r), supplyDrop(r), supplyDrop(r)] });
    }
    if (poi.kind === 'military') {
      for (let i = 0; i < 2; i++) {
        const room = indoor();
        const s = room ?? spot(); if (!s) continue;
        containers.push({ id: id++, kind: 'cache', ...(room ? { x: room.x, y: room.y, z: room.z } : place(s.x, s.z)), contents: [...weaponDrop('cache', r), { kind: 'plate', amount: 2 }, { kind: 'medkit', amount: 1 }] });
      }
    }
    const targetCount = 2 + poi.lootTier;
    for (let i = 0; i < targetCount; i++) {
      const s = spot(); if (!s) continue;
      targets.push({ id: id++, poi: poi.id, ...place(s.x, s.z), moving: r() < 0.5 });
    }
  }
  return { floor, containers, targets };
}

export function describeItem(item: LootItem): string {
  switch (item.kind) {
    case 'weapon': return `${item.rarity[0].toUpperCase()}${item.rarity.slice(1)} ${WEAPONS[item.weapon].name}`;
    case 'ammo': {
      // AMMO_NAMES are plural ("Shells", "Light rounds"); drop the trailing "s" for a single round.
      const name = AMMO_NAMES[item.ammo].toLowerCase();
      return `${item.amount} ${item.amount === 1 ? name.replace(/s$/, '') : name}`;
    }
    case 'plate': return item.amount > 1 ? `${item.amount} armor plates` : 'Armor plate';
    case 'medkit': return item.amount > 1 ? `${item.amount} medkits` : 'Medkit';
  }
}
