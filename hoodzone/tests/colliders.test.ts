import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildPropColliders, CRATE_SIZE, PropColliders, PROP_TREE_MAX } from '../shared/src/colliders';
import { createIsland } from '../shared/src/island';
import { generateLoot } from '../shared/src/loot';
import { makeSim } from './weapon-sim';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe('PropColliders queries', () => {
  it('grid queries return the nearby props only, across cell borders', () => {
    const c = new PropColliders(200);
    c.addCylinder('tree', 1, 0, 0, 0.3, 0, 3);
    c.addCylinder('tree', 2, 15.9, 0, 0.3, 0, 3);    // just inside the next 16 m cell
    c.addBox('crate', 3, 100, 100, 1, 1, 0, 1);
    c.addDome('rock', 4, -150, 1, -150, 2, 1);
    const near = c.query(8, 0, 9).map(p => p.id).sort();
    expect(near).toEqual([1, 2]);
    expect(c.query(100, 100, 1).map(p => p.id)).toEqual([3]);
    expect(c.query(-150, -150, 1).map(p => p.id)).toEqual([4]);
    // A prop spanning a cell edge is reported once.
    const big = new PropColliders(200);
    big.addBox('box', 9, 16, 16, 10, 10, 0, 1);
    expect(big.query(16, 16, 8).length).toBe(1);
  });

  it('pushes a body out of a tree trunk, only within its height band', () => {
    const c = new PropColliders(200);
    c.addCylinder('tree', 1, 0, 0, 0.25, 0, 3);
    const p = c.overlapCircle(0.4, 0, 0.35, 0.6, 1.8);
    expect(p.hit).toBe(true);
    expect(0.4 + p.x).toBeCloseTo(0.6, 6);
    expect(p.z).toBeCloseTo(0, 6);
    expect(c.overlapCircle(1, 0, 0.35, 0.6, 1.8).hit).toBe(false);
    expect(c.overlapCircle(0.4, 0, 0.35, 3.1, 5).hit).toBe(false);   // above the trunk
  });

  it('pushes out of a rotated crate along its face', () => {
    const c = new PropColliders(200);
    c.addBox('crate', 1, 0, 0, 2, 1, 0, 1, Math.PI / 2);   // rotated 90°: 1 m along x, 2 m along z
    const p = c.overlapCircle(0.7, 0.5, 0.35, 0.1, 1.8);
    expect(p.hit).toBe(true);
    expect(0.7 + p.x).toBeCloseTo(0.85, 6);
    expect(c.overlapCircle(0.7, 1.5, 0.3, 0.1, 1.8).hit).toBe(false);
  });

  it('standing on a crate: topAt returns its lid inside the footprint only, respecting maxY', () => {
    const c = new PropColliders(200);
    c.addBox('crate', 1, 0, 0, CRATE_SIZE.w, CRATE_SIZE.d, -0.3, CRATE_SIZE.h, 0.3);
    c.addCylinder('tree', 2, 3, 0, 0.3, 0, 3);
    expect(c.topAt(0, 0)).toBeCloseTo(CRATE_SIZE.h, 6);
    expect(c.topAt(2, 0)).toBe(-Infinity);
    expect(c.topAt(0, 0, 0.5)).toBe(-Infinity);
    expect(c.topAt(3, 0)).toBe(-Infinity);   // trunks are not standable
  });

  it('rocks are domes: highest at the centre, lower toward the rim', () => {
    const c = new PropColliders(200);
    c.addDome('rock', 1, 0, 0, 0, 2, 1);
    expect(c.topAt(0, 0)).toBeCloseTo(1, 6);
    expect(c.topAt(1.6, 0)).toBeCloseTo(0.6, 6);
    expect(c.topAt(2.1, 0)).toBe(-Infinity);
    // Body band above most of the dome sees a narrower slice.
    expect(c.overlapCircle(1.8, 0, 0.3, 0.8, 2).hit).toBe(false);
    expect(c.overlapCircle(1.8, 0, 0.3, 0, 2).hit).toBe(true);
  });

  it('raycast hits the crate before a dummy behind it, and the nearest of several props', () => {
    const c = new PropColliders(500);
    c.addBox('crate', 7, 0, -10, 1, 1, 0, 1);
    c.addCylinder('tree', 1, 0, -40, 0.3, 0, 3);
    const t = c.raycast(v(0, 0.5, 0), v(0, 0, -1), 300);
    expect(t).toBeCloseTo(9.5, 6);
    expect(c.lastHitKind).toBe('crate');
    expect(c.lastHitId).toBe(7);
    expect(c.raycast(v(0, 0.5, 0), v(0, 0, -1), 9)).toBeNull();    // beyond maxDist
    expect(c.raycast(v(0, 2, 0), v(0, 0, -1), 300)).toBeCloseTo(39.7, 6);  // over the crate, into the trunk
    expect(c.raycast(v(0, 4, 0), v(0, 0, -1), 300)).toBeNull();    // over both
    // Long diagonal ray across many cells.
    const d = v(1, 0, 1).normalize();
    c.addDome('rock', 3, 200, 1, 200, 2, 1);
    expect(c.raycast(v(-200, 1, -200), d, 1000)).toBeCloseTo(Math.hypot(400, 400) - 2, 4);
    // Shooting down onto a crate lid.
    expect(c.raycast(v(0, 5, -10), v(0, -1, 0), 10)).toBeCloseTo(4, 6);
  });

  it('removed containers stop colliding', () => {
    const c = new PropColliders(200);
    c.addBox('crate', 42, 0, 0, 1, 1, 0, 1);
    expect(c.remove(42)).toBe(true);
    expect(c.topAt(0, 0)).toBe(-Infinity);
    expect(c.raycast(v(0, 0.5, 5), v(0, 0, -1), 10)).toBeNull();
    expect(c.remove(999)).toBe(false);
  });
});

describe('buildPropColliders on the real island', () => {
  const island = createIsland();
  const loot = generateLoot(island);
  const props = buildPropColliders(island, loot.containers);

  it('has a collider per tree, rock and container', () => {
    const kinds = { tree: 0, rock: 0, crate: 0, cache: 0 } as Record<string, number>;
    for (const p of props.props) kinds[p.kind]++;
    expect(kinds.tree).toBe(Math.min(PROP_TREE_MAX, island.treeSpots(PROP_TREE_MAX).length));
    expect(kinds.rock).toBeGreaterThan(0);
    expect(kinds.crate).toBe(loot.containers.filter(c => c.kind === 'crate').length);
    expect(kinds.cache).toBe(loot.containers.filter(c => c.kind === 'cache').length);
  });

  it('every crate is standable at its centre at lid height', () => {
    for (const c of loot.containers) expect(props.topAt(c.x, c.z)).toBeGreaterThanOrEqual(c.y + 0.4);
  });

  it('setTreeLimit disables trees past the limit', () => {
    const t = props.props.find(p => p.kind === 'tree' && p.id === 2000)!;
    props.setTreeLimit(800);
    expect(t.enabled).toBe(false);
    props.setTreeLimit(PROP_TREE_MAX);
    expect(t.enabled).toBe(true);
  });
});

describe('weapons: props block shots', () => {
  function fakeTargets(at: number) {
    const state = { damaged: 0, lastMax: 0 };
    const dummy = {};
    return {
      state,
      raycast(o: THREE.Vector3, d: THREE.Vector3, maxDist: number) {
        state.lastMax = maxDist;
        return maxDist >= at ? { dummy, distance: at, head: false, point: o.clone().addScaledVector(d, at) } : null;
      },
      damage() { state.damaged++; return 'body'; },
    };
  }

  async function shoot(colliders: PropColliders | null) {
    const targets = fakeTargets(20);
    const s = await makeSim({ targets, colliders, cameraY: 1.5 });
    s.inv.slots[0] = { weapon: s.inv.slots[0]!.weapon, rarity: 'worn', ammoInMag: 50 };
    s.inv.version++;
    s.step(0.5);
    s.press('Mouse0');
    s.step(0.2);
    return targets.state;
  }

  it('a shot at a dummy behind a crate hits the crate, not the dummy', async () => {
    const c = new PropColliders(500);
    c.addBox('crate', 1, 0, -10, 6, 1, -2, 5);   // wide enough for any hip spread at 10 m
    const blocked = await shoot(c);
    expect(blocked.damaged).toBe(0);
    expect(blocked.lastMax).toBeGreaterThanOrEqual(9.5 - 1e-6);
    expect(blocked.lastMax).toBeLessThan(9.6); // stopped at the crate face (cone spread lengthens it a little)
    const open = await shoot(null);
    expect(open.damaged).toBeGreaterThan(0);
  });
});

describe('prop colliders are shared (server + client prediction)', () => {
  it('shared/src/colliders.ts imports nothing from the client or three', async () => {
    const { readFileSync } = await import('node:fs');
    const code = readFileSync(new URL('../shared/src/colliders.ts', import.meta.url), 'utf8');
    expect(code).not.toMatch(/from '(three|\.\.\/.*client)/);
  });

  it('builds the identical set every time for the same island and loot', () => {
    const island = createIsland({ seed: 9, size: 1000 });
    const loot = generateLoot(island);
    const a = buildPropColliders(island, loot.containers);
    const b = buildPropColliders(island, loot.containers);
    expect(a.count).toBe(b.count);
    for (let i = 0; i < a.count; i += 97) {
      const p = a.props[i], q = b.props[i];
      expect([q.kind, q.x, q.z, q.y0, q.y1, q.r, q.cos, q.sin]).toEqual([p.kind, p.x, p.z, p.y0, p.y1, p.r, p.cos, p.sin]);
    }
  });
});
