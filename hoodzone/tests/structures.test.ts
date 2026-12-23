/** Enterable buildings and outdoor props (UND-8/9/10): every archetype exists, and every floor can really be walked to. */
import { describe, expect, it } from 'vitest';
import { interiorStep } from '../server/src/bots/interior';
import { buildPropColliders } from '../shared/src/colliders';
import { raycastWorld } from '../shared/src/combat';
import { createIsland, DEFAULT_ISLAND } from '../shared/src/island';
import { generateLoot } from '../shared/src/loot';
import { createMoveState, stepMove } from '../shared/src/movement';
import { BTN } from '../shared/src/protocol';
import { islandSolids, solidTopAt } from '../shared/src/solids';
import { ARCHETYPES, type Structure } from '../shared/src/structures';
import { CAR_COLORS, CONTAINER_COLORS, propBoxes } from '../shared/src/worldProps';

const island = createIsland(DEFAULT_ISLAND);
const structures = island.structures!;
const props = island.props!;
const FACE = [[0, 1], [1, 0], [0, -1], [-1, 0]] as const;

/** Walk from outside the front door to a spot with the real movement code, steered like a bot. */
function walkTo(s: Structure, spot: { x: number; y: number; z: number }): boolean {
  const b = s.building, [fx, fz] = FACE[b.face!];
  const st = createMoveState(island, b.x + fx * (b.w / 2 + 1.2), b.z + fz * (b.d / 2 + 1.2));
  for (let i = 0; i < 1500; i++) {
    if (Math.hypot(st.x - spot.x, st.z - spot.z) < 1 && Math.abs(st.y - spot.y) < 1) return true;
    const hop = interiorStep(island, st.x, st.y, st.z, spot.x, spot.y, spot.z);
    if (!hop) return false;
    const yaw = Math.atan2(hop.at.x - st.x, -(hop.at.z - st.z));
    stepMove(island, st, { seq: i, dt: 1 / 30, yaw, pitch: 0, buttons: BTN.forward, slot: 0, viewTick: 0 }, { ads: false, speedScale: 1, canSprint: true }, null);
  }
  return false;
}

describe('structures', () => {
  it('has every archetype on every seed', () => {
    for (const seed of [1, 7, 42]) {
      const found = new Set(createIsland({ seed, size: 1000 }).structures!.map(s => s.building.arch));
      expect([...ARCHETYPES].filter(a => !found.has(a))).toEqual([]);
    }
  });

  // One building of each shape (archetype and number of floors).
  const shapes = new Map(structures.map(s => [`${s.building.arch} (${s.building.floors} floors)`, s]));
  it.each([...shapes])('%s: every indoor spot can be walked to from outside', (_name, s) => {
    expect(s.spots.length).toBeGreaterThan(0);
    expect(s.spots.filter(p => !walkTo(s, p))).toEqual([]);
  });

  it.each([...shapes].filter(([, s]) => ['apartment', 'office', 'shop', 'tower'].includes(s.building.arch!)))('%s: the stairs lead out onto the roof', (_name, s) => {
    const b = s.building, set = islandSolids(island);
    let roof: { x: number; y: number; z: number } | null = null;
    for (let x = b.x - b.w / 2 + 1; x < b.x + b.w / 2 && !roof; x += 0.5) for (let z = b.z - b.d / 2 + 1; z < b.z + b.d / 2 - 1; z += 0.5) {
      const top = set.standingOn(x, z, Infinity);
      if (!top || top.slope || Math.abs(solidTopAt(top, x, z) - (b.y + b.h)) > 1.3) continue;
      const y = solidTopAt(top, x, z);
      if (!set.blocks(x, z, 0.4, y + 0.5, y + 1.75)) { roof = { x, y, z }; break; }
    }
    expect(roof).not.toBeNull();
    expect(walkTo(s, roof!)).toBe(true);
  });

  it('puts loot on upper floors as well as the ground', () => {
    const loot = generateLoot(island), solids = islandSolids(island);
    const indoors = loot.floor.filter(f => structures.some(s => Math.abs(f.x - s.building.x) < s.building.w / 2 && Math.abs(f.z - s.building.z) < s.building.d / 2));
    const upstairs = indoors.filter(f => f.y > island.heightAt(f.x, f.z) + 2);
    expect(indoors.length).toBeGreaterThan(100);
    expect(upstairs.length).toBeGreaterThan(30);
    // Everything rests on something.
    for (const f of indoors) expect(Math.abs(solids.topAt(f.x, f.z, f.y + 0.3) - f.y)).toBeLessThan(0.3);
  });

  it('clear glass lets shots through; walls stop them', () => {
    const set = islandSolids(island);
    const pane = set.solids.find(s => s.mat === 'glass' && s.maxX - s.minX < 0.2 && s.maxY - s.minY > 0.5)!;
    const o = { x: pane.minX - 0.3, y: (pane.minY + pane.maxY) / 2, z: (pane.minZ + pane.maxZ) / 2 };
    const hit = set.raycast(o, { x: 1, y: 0, z: 0 }, 0.6);
    expect(hit).toBeNull();
    expect(set.blocks((pane.minX + pane.maxX) / 2, o.z, 0.3, o.y, o.y + 0.2)).toBe(true); // but you cannot walk through it
  });
});

describe('world props', () => {
  it('has containers and cars in every colour, open containers with loot, walls and barriers', () => {
    const kinds = new Set(props.map(p => p.kind));
    for (const k of ['container', 'container-open', 'sedan', 'van', 'jersey', 'wall-concrete', 'wall-brick', 'wall-stone', 'fence-wood', 'fence-chain', 'ammo-stack'] as const) expect(kinds).toContain(k);
    expect(new Set(props.filter(p => p.kind.startsWith('container')).map(p => p.color))).toEqual(new Set(CONTAINER_COLORS));
    expect(new Set(props.filter(p => p.kind === 'sedan' || p.kind === 'van').map(p => p.color))).toEqual(new Set(CAR_COLORS));
    const loot = generateLoot(island);
    for (const c of props.filter(p => p.kind === 'container-open')) expect(loot.floor.some(f => Math.hypot(f.x - c.x, f.z - c.z) < 3)).toBe(true);
  });

  it('containers block shots and bodies; open ones can be walked through', () => {
    const colliders = buildPropColliders(island);
    const shut = props.find(p => p.kind === 'container')!, open = props.find(p => p.kind === 'container-open')!;
    const side = { x: Math.sin(shut.yaw), z: Math.cos(shut.yaw) };
    const o = { x: shut.x + side.x * 2.5, y: shut.y + 1.3, z: shut.z + side.z * 2.5 };
    const t = raycastWorld(island, o, { x: -side.x, y: 0, z: -side.z }, 5, colliders);
    expect(t).not.toBeNull();
    expect(t!).toBeLessThan(2);
    expect(colliders.blocksCircle(shut.x, shut.z, 0.35, shut.y + 0.5, shut.y + 1.7)).toBe(true);
    expect(colliders.blocksCircle(open.x, open.z, 0.35, open.y + 0.6, open.y + 1.8)).toBe(false);
    expect(propBoxes('container-open').length).toBeGreaterThan(2);
  });
});
