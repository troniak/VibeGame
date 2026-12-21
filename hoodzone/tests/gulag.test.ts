import { describe, expect, it } from 'vitest';
import { lookDirection, raycastWorld } from '../shared/src/combat';
import {
  createGulagArena, GULAG_BOT_WAIT, GULAG_COUNTDOWN, GULAG_RESULT_SECONDS, GULAG_ROUND_SECONDS, GULAG_SPAWNS, GulagQueue,
  gulagLoadout, gulagOpen,
} from '../shared/src/gulag';
import { createMoveState, eyePosition, PLAYER_RADIUS, stepMove } from '../shared/src/movement';
import { BTN, type MoveOptions, type PlayerInput, type StormPlan } from '../shared/src/protocol';
import { createRng } from '../shared/src/rng';
import { STORM_CIRCLES, STORM_SPEED_SCALE, type StormSpeed } from '../shared/src/rules';
import { AMMO_CAP, magazineSize, RARITY_IDS, WEAPON_IDS, WEAPONS } from '../shared/src/weapons';

const DT = 1 / 30;
const OPTS: MoveOptions = { ads: false, speedScale: 1, canSprint: true };
const input = (buttons: number, yaw = 0, seq = 0): PlayerInput => ({ seq, dt: DT, buttons, yaw, pitch: 0, slot: 0, viewTick: 0 });

describe('constants', () => {
  it('match the contract', () => {
    expect(GULAG_BOT_WAIT).toBe(8);
    expect(GULAG_COUNTDOWN).toBe(3);
    expect(GULAG_ROUND_SECONDS).toBe(60);
    expect(GULAG_RESULT_SECONDS).toBe(3);
  });
});

describe('arena', () => {
  const arena = createGulagArena();

  it('is a complete flat Island', () => {
    expect(arena.config.seed).toBe(-1);
    expect(arena.config.size).toBe(arena.size);
    expect(arena.half).toBe(arena.size / 2);
    expect(arena.pois).toEqual([]);
    expect(arena.roads).toEqual([]);
    expect(arena.river).toEqual([]);
    expect(arena.bridges).toEqual([]);
    expect(arena.treeSpots(10)).toEqual([]);
    expect(arena.isLand(0, 0)).toBe(true);
    expect(arena.isLand(-20, 13)).toBe(true);
    expect(arena.riverDistance(0, 0)).toBeGreaterThan(1000);
    const floor = arena.heightAt(0, 0);
    expect(floor).toBeGreaterThanOrEqual(0);
    expect(arena.heightAt(20, -10)).toBe(floor);
    expect(arena.surfaceAt(-22, 5)).toBe(floor);
    // About 48 × 32 inside the walls.
    const xs = arena.buildings.map(b => b.x + b.w / 2), zs = arena.buildings.map(b => b.z + b.d / 2);
    expect(Math.max(...xs)).toBeGreaterThan(24);
    expect(Math.max(...xs)).toBeLessThan(arena.half - 1);
    expect(Math.max(...zs)).toBeGreaterThan(16);
  });

  it('is mirror-symmetric across x = 0 and z = 0', () => {
    const key = (x: number, z: number, w: number, d: number, h: number) => [x, z, w, d, h].map(v => v.toFixed(3)).join(',');
    const set = new Set(arena.buildings.map(b => key(b.x, b.z, b.w, b.d, b.h)));
    for (const b of arena.buildings) {
      expect(set.has(key(-b.x + 0, b.z, b.w, b.d, b.h))).toBe(true);
      expect(set.has(key(b.x, -b.z + 0, b.w, b.d, b.h))).toBe(true);
    }
    expect(arena.buildings.length).toBeGreaterThan(8);
  });

  it('spawns are mirror images facing each other, on the floor', () => {
    const [a, b] = GULAG_SPAWNS;
    expect(a.x).toBe(-b.x);
    expect(a.z).toBe(b.z);
    // Each faces the other: forward = (sin yaw, -cos yaw).
    expect(Math.sin(a.yaw) * (b.x - a.x)).toBeGreaterThan(0);
    expect(Math.sin(b.yaw) * (a.x - b.x)).toBeGreaterThan(0);
    expect(Math.abs(Math.cos(a.yaw))).toBeLessThan(1e-9);
    for (const s of GULAG_SPAWNS) {
      const m = createMoveState(arena, s.x, s.z, s.yaw);
      expect(m.y).toBe(arena.heightAt(s.x, s.z));
      expect(m.swimming).toBe(false);
      // Not inside any building.
      for (const bl of arena.buildings) {
        const inside = Math.abs(s.x - bl.x) < bl.w / 2 + PLAYER_RADIUS && Math.abs(s.z - bl.z) < bl.d / 2 + PLAYER_RADIUS;
        expect(inside).toBe(false);
      }
    }
  });

  it('cover breaks line of sight between the spawns', () => {
    const [a, b] = GULAG_SPAWNS;
    const ea = eyePosition(createMoveState(arena, a.x, a.z, a.yaw));
    const eb = eyePosition(createMoveState(arena, b.x, b.z, b.yaw));
    const dx = eb.x - ea.x, dy = eb.y - ea.y, dz = eb.z - ea.z, len = Math.hypot(dx, dy, dz);
    const hit = raycastWorld(arena, ea, { x: dx / len, y: dy / len, z: dz / len }, 200);
    expect(hit).not.toBeNull();
    expect(hit!).toBeLessThan(len);
    // Facing along the spawn yaw also hits cover first.
    expect(raycastWorld(arena, ea, lookDirection(a.yaw, 0), 200)!).toBeLessThan(len / 2);
  });

  it('rays are stopped by the perimeter walls', () => {
    const o = { x: 0, y: arena.heightAt(0, 0) + 1.65, z: -8 };
    const t = raycastWorld(arena, o, { x: 0, y: 0, z: -1 }, 200);
    expect(t).not.toBeNull();
    expect(t!).toBeLessThanOrEqual(8 + 0.001);
    // Open floor ray along a clear lane misses nothing until the wall.
    const t2 = raycastWorld(arena, { x: -23, y: o.y, z: -14 }, { x: 1, y: 0, z: 0 }, 200);
    expect(t2).not.toBeNull();
    expect(t2!).toBeGreaterThan(40);
  });

  it('players collide with cover and walls', () => {
    const [a] = GULAG_SPAWNS;
    const s = createMoveState(arena, a.x, a.z, a.yaw);
    for (let i = 0; i < 120; i++) stepMove(arena, s, input(BTN.forward, a.yaw, i), OPTS);
    // Blocked by the spawn shield ahead (the first block east of the spawn).
    const shield = arena.buildings
      .filter(b => b.x > a.x && Math.abs(b.z - a.z) < b.d / 2 && b.x - b.w / 2 > a.x)
      .sort((p, q) => p.x - q.x)[0];
    expect(shield).toBeDefined();
    expect(s.x).toBeLessThanOrEqual(shield.x - shield.w / 2 - PLAYER_RADIUS + 1e-6);
    expect(s.x).toBeGreaterThan(shield.x - shield.w / 2 - PLAYER_RADIUS - 0.1);

    // Walking north along an open lane stops at the perimeter wall.
    const t = createMoveState(arena, -23, 0, 0);
    for (let i = 0; i < 300; i++) stepMove(arena, t, input(BTN.forward | BTN.sprint, 0, i), OPTS);
    expect(t.z).toBeGreaterThan(-16);
    expect(t.z).toBeLessThan(-15);
  });
});

describe('gulagLoadout', () => {
  it('rolls a valid, deterministic loadout with sensible reserve ammo', () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 200; seed++) {
      const l = gulagLoadout(createRng(seed));
      expect(gulagLoadout(createRng(seed))).toEqual(l);
      expect(WEAPON_IDS).toContain(l.weapon);
      expect(RARITY_IDS).toContain(l.rarity);
      const def = WEAPONS[l.weapon];
      expect(l.ammo).toBeGreaterThanOrEqual(magazineSize(def, l.rarity));
      expect(l.ammo).toBeLessThanOrEqual(AMMO_CAP[def.ammo]);
      seen.add(l.weapon);
    }
    expect(seen.size).toBeGreaterThanOrEqual(5);
    // Edge rng values stay in range.
    expect(WEAPON_IDS).toContain(gulagLoadout(() => 0.9999999999).weapon);
    expect(WEAPON_IDS).toContain(gulagLoadout(() => 0).weapon);
  });
});

describe('gulagOpen', () => {
  const plan = (speed: StormSpeed): StormPlan => ({ speed, half: 500, centers: [], radii: [] });
  it('closes exactly when Circle 3 starts shrinking, for every storm speed', () => {
    for (const speed of Object.keys(STORM_SPEED_SCALE) as StormSpeed[]) {
      const k = STORM_SPEED_SCALE[speed];
      const c = STORM_CIRCLES;
      const shrink3 = (c[0].hold + c[0].shrink + c[1].hold + c[1].shrink + c[2].hold) * k;
      expect(gulagOpen(plan(speed), 0)).toBe(true);
      expect(gulagOpen(plan(speed), c[0].hold * k + 1)).toBe(true);
      expect(gulagOpen(plan(speed), shrink3 - 0.01)).toBe(true);
      expect(gulagOpen(plan(speed), shrink3 + 0.01)).toBe(false);
      expect(gulagOpen(plan(speed), shrink3 + 500)).toBe(false);
      expect(gulagOpen(plan(speed), 1e6)).toBe(false);
    }
  });
});

describe('GulagQueue', () => {
  it('pairs humans with humans, oldest first', () => {
    const q = new GulagQueue();
    q.add('a', true, 0);
    q.add('b', true, 1);
    q.add('c', true, 2);
    expect(q.take(2)).toEqual([{ a: 'a', b: 'b' }]);
    expect(q.has('a')).toBe(false);
    expect(q.has('c')).toBe(true);
    q.add('d', true, 3);
    q.add('e', true, 4);
    expect(q.take(4)).toEqual([{ a: 'c', b: 'd' }]);
    expect(q.has('e')).toBe(true);
  });

  it('a lone human gets a bot after GULAG_BOT_WAIT seconds', () => {
    const q = new GulagQueue();
    q.add('h', true, 10);
    expect(q.take(10)).toEqual([]);
    expect(q.take(10 + GULAG_BOT_WAIT - 0.01)).toEqual([]);
    expect(q.waitedFor('h', 15)).toBe(5);
    expect(q.take(10 + GULAG_BOT_WAIT)).toEqual([{ a: 'h', b: null }]);
    expect(q.has('h')).toBe(false);
    expect(q.waitedFor('h', 30)).toBe(0);
  });

  it('a human arriving in time is paired with the waiting human, not a bot', () => {
    const q = new GulagQueue();
    q.add('h1', true, 0);
    expect(q.take(5)).toEqual([]);
    q.add('h2', true, 7);
    expect(q.take(9)).toEqual([{ a: 'h1', b: 'h2' }]);
  });

  it('non-humans are only paired with humans, never with each other', () => {
    const q = new GulagQueue();
    q.add('bot1', false, 0);
    q.add('bot2', false, 0);
    expect(q.take(100)).toEqual([]);
    q.add('h', true, 50);
    expect(q.take(50)).toEqual([{ a: 'h', b: 'bot1' }]);
    expect(q.has('bot2')).toBe(true);
    // Humans pair with humans before a non-human.
    q.add('x', true, 60);
    q.add('y', true, 61);
    expect(q.take(61)).toEqual([{ a: 'x', b: 'y' }]);
  });

  it('add is idempotent, remove drops, clear returns everyone left', () => {
    const q = new GulagQueue();
    q.add('a', true, 0);
    q.add('a', true, 5);
    expect(q.waitedFor('a', 6)).toBe(6);
    q.add('b', true, 1);
    q.remove('a');
    expect(q.has('a')).toBe(false);
    q.add('c', false, 2);
    expect(q.clear().sort()).toEqual(['b', 'c']);
    expect(q.has('b')).toBe(false);
    expect(q.take(100)).toEqual([]);
  });
});
