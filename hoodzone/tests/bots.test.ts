import { describe, expect, it } from 'vitest';
import { createBotBrain } from '../server/src/bots/BotBrain';
import { angleDiff, blockedAt, yawTo } from '../server/src/bots/geom';
import type { BotSeenPlayer, BotSelf, BotView } from '../server/src/contracts';
import { createIsland } from '../shared/src/island';
import type { FloorLoot, LootContainer } from '../shared/src/loot';
import { BTN, TICK_SECONDS, type MoveState, type PlayerInput, type StormView } from '../shared/src/protocol';
import { createRng } from '../shared/src/rng';
import { createPlaneMove, planPlaneRoute } from '../shared/src/drop';
import { createGulagArena } from '../shared/src/gulag';
import { createMoveState } from '../shared/src/movement';

const island = createIsland();

/** An open patch of land (no buildings, no water, away from the edge) near (x, z). */
function openSpot(x0: number, z0: number): { x: number; z: number } {
  for (let r = 0; r < 300; r += 5) {
    for (let a = 0; a < 16; a++) {
      const x = x0 + Math.cos(a / 16 * Math.PI * 2) * r, z = z0 + Math.sin(a / 16 * Math.PI * 2) * r;
      if (!island.isLand(x, z) || island.heightAt(x, z) < 1) continue;
      let ok = true;
      for (let dx = -40; dx <= 40 && ok; dx += 4) for (let dz = -40; dz <= 40 && ok; dz += 4) {
        if (blockedAt(island, x + dx, z + dz, island.heightAt(x, z), 20)) ok = false;
      }
      if (ok) return { x, z };
    }
  }
  throw new Error('no open spot');
}

const SPOT = openSpot(0, 120);

function move(x: number, z: number, yaw = 0): MoveState {
  const y = island.surfaceAt(x, z);
  return {
    x, y, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: true, swimming: false, crouching: false, sprinting: false,
    eyeHeight: 1.65, airTime: 0, peakY: y, takeoffY: y, jumpBuffer: 0, sprintLock: 0, gunDelay: 0, queuedShot: false,
    cover: null, coverHeld: false, leanX: 0, leanZ: 0, vault: null, air: null,
  };
}

function self(x: number, z: number, over: Partial<BotSelf> = {}, yaw = 0): BotSelf {
  return {
    id: 'bot-a', team: 1, move: move(x, z, yaw),
    vitals: { hp: 100, armor: 150, plates: 0, medkits: 0, life: 'alive', downedHp: 100, channel: null, revivedBy: null, selfReviveUsed: false },
    weapon: 'ranger', rarity: 'solid', ammoInMag: 30, reserve: 200,
    slots: [{ weapon: 'ranger', rarity: 'solid' }, { weapon: 'pocket', rarity: 'worn' }],
    ...over,
  };
}

function bigStorm(x: number, z: number): StormView {
  return { circle: 0, closing: false, x, z, radius: 2000, nextX: x, nextZ: z, nextRadius: 1500, phaseRemaining: 120, damagePerSecond: 1 };
}

function view(tick: number, s: BotSelf, over: Partial<BotView> = {}): BotView {
  return {
    tick, time: tick * TICK_SECONDS, dt: TICK_SECONDS, island, self: s, players: [], loot: [], containers: [],
    storm: bigStorm(s.move.x, s.move.z), downedTeammates: [], zone: 'island', plane: null, ...over,
  };
}

/** Very small kinematic stand-in for movement.ts: WASD relative to yaw, 5 m/s (7 sprinting), feet on the surface. */
function applyMove(m: MoveState, inp: PlayerInput): void {
  let fwd = 0, side = 0;
  if (inp.buttons & BTN.forward) fwd += 1;
  if (inp.buttons & BTN.back) fwd -= 1;
  if (inp.buttons & BTN.right) side += 1;
  if (inp.buttons & BTN.left) side -= 1;
  const s = Math.sin(inp.yaw), c = Math.cos(inp.yaw);
  let wx = s * fwd + c * side, wz = -c * fwd + s * side;
  const l = Math.hypot(wx, wz);
  if (l > 0) { wx /= l; wz /= l; }
  const speed = inp.buttons & BTN.sprint ? 7 : 5;
  const nx = m.x + wx * speed * inp.dt, nz = m.z + wz * speed * inp.dt;
  if (!blockedAt(island, nx, nz, m.y, 2)) { m.x = nx; m.z = nz; }
  m.vx = wx * speed; m.vz = wz * speed;
  m.y = island.surfaceAt(m.x, m.z, m.y + 0.5);
  m.yaw = inp.yaw; m.pitch = inp.pitch;
}

function enemy(id: string, x: number, z: number, team = 2, life: 'alive' | 'downed' = 'alive'): BotSeenPlayer {
  return { id, team, x, y: island.surfaceAt(x, z), z, life, visible: true };
}

describe('bot brain', () => {
  it('in the plane: waits for the doors, then jumps once near its chosen POI', () => {
    const route = planPlaneRoute(island, 5);
    for (const seed of [1, 2, 3]) {
      const b = createBotBrain('bot-a', seed);
      const s = self(0, 0);
      s.move = createPlaneMove(island, route, 0);
      let jumpedAt = -1;
      for (let tick = 0; tick * TICK_SECONDS <= route.duration && jumpedAt < 0; tick++) {
        const t = tick * TICK_SECONDS;
        const inp = b.think(view(tick, s, { plane: { route, t } }));
        if (inp.buttons & BTN.jump) jumpedAt = t;
      }
      expect(jumpedAt).toBeGreaterThanOrEqual(route.doorsOpen);
      expect(jumpedAt).toBeLessThanOrEqual(route.ejectAt);
      expect(b.debug().state).toBe('plane');
    }
  });

  it('skydiving: steers toward its drop POI and dives when above it', () => {
    const b = createBotBrain('bot-a', 4);
    const route = planPlaneRoute(island, 5);
    const s = self(0, 0);
    s.move = createPlaneMove(island, route, route.doorsOpen + 2);
    b.think(view(0, s, { plane: { route, t: route.doorsOpen + 2 } }));
    const poi = island.pois.find(p => p.id === b.debug().poi)!;
    expect(poi).toBeTruthy();
    s.move.air = 'freefall';
    const far = b.think(view(1, s));
    expect(far.buttons & BTN.forward).toBeTruthy();
    expect(b.debug().state).toBe('skydive');
    s.move.x = poi.x; s.move.z = poi.z;
    let pitch = 0;
    for (let t = 2; t < 40; t++) pitch = b.think(view(t, s)).pitch;
    expect(pitch).toBeLessThan(-1.2);
  });

  it('in the Gulag: ignores loot and the storm and fights the visible opponent', () => {
    const arena = createGulagArena();
    const b = createBotBrain('bot-a', 21, 0.8);
    const s = self(0, 0, { weapon: 'ferret', rarity: 'solid', ammoInMag: 25, reserve: 75, slots: [{ weapon: 'ferret', rarity: 'solid' }, null] });
    s.move = createMoveState(arena, -8, -12, Math.PI / 2);
    const foeY = arena.surfaceAt(8, -12);
    const foe: BotSeenPlayer = { id: 'g', team: 9, x: 8, y: foeY, z: -12, life: 'alive', visible: true };
    const storm: StormView = { ...bigStorm(500, 500), radius: 10, nextRadius: 5 };
    const loot: FloorLoot[] = [{ id: 1, x: -7, y: foeY, z: -12, item: { kind: 'plate', amount: 2 } }];
    let fired = false;
    for (let t = 0; t < 60; t++) {
      const inp = b.think(view(t, s, { island: arena, zone: 'gulag', players: [foe], storm, loot }));
      if (inp.buttons & BTN.fire) fired = true;
      expect(inp.buttons & BTN.interact).toBe(0);
    }
    expect(fired).toBe(true);
    expect(b.debug().state).toBe('duel');
    // Out of sight: closes in instead of wandering.
    const hidden = { ...foe, visible: false };
    const inp = b.think(view(61, s, { island: arena, zone: 'gulag', players: [hidden], storm }));
    expect(inp.buttons & (BTN.forward | BTN.left | BTN.right | BTN.back)).toBeTruthy();
  });

  it('is deterministic per seed', () => {
    const run = (seed: number) => {
      const b = createBotBrain('bot-a', seed);
      const s = self(SPOT.x, SPOT.z);
      const out: PlayerInput[] = [];
      for (let t = 0; t < 300; t++) {
        const inp = b.think(view(t, s, t > 100 && t < 200 ? { players: [enemy('e', SPOT.x + 15, SPOT.z - 10)] } : {}));
        applyMove(s.move, inp);
        out.push(inp);
      }
      return out;
    };
    expect(run(42)).toEqual(run(42));
    expect(run(42)).not.toEqual(run(43));
  });

  it('heads toward a POI', () => {
    const b = createBotBrain('bot-a', 7, 0.6);
    const s = self(SPOT.x, SPOT.z);
    b.think(view(0, s));
    const poiId = b.debug().poi;
    expect(poiId).not.toBeNull();
    const poi = island.pois.find(p => p.id === poiId)!;
    const d0 = Math.hypot(poi.x - s.move.x, poi.z - s.move.z);
    for (let t = 1; t < 30 * 20; t++) applyMove(s.move, b.think(view(t, s)));
    const d1 = Math.hypot(poi.x - s.move.x, poi.z - s.move.z);
    expect(d1).toBeLessThan(Math.max(poi.radius, d0 - 60));
  });

  it('walks to loot and presses interact near it, looking at it', () => {
    const b = createBotBrain('bot-a', 3, 0.5);
    const s = self(SPOT.x, SPOT.z, { vitals: { ...self(0, 0).vitals, plates: 2 } });
    const lx = SPOT.x + 8, lz = SPOT.z + 6;
    const loot: FloorLoot[] = [{ id: 11, x: lx, y: island.surfaceAt(lx, lz), z: lz, item: { kind: 'plate', amount: 2 } }];
    let pressedNear = false;
    for (let t = 0; t < 30 * 6 && !pressedNear; t++) {
      const inp = b.think(view(t, s, { loot }));
      applyMove(s.move, inp);
      const d = Math.hypot(lx - s.move.x, lz - s.move.z);
      if (inp.buttons & BTN.interact) {
        expect(d).toBeLessThan(2.1);
        expect(Math.abs(angleDiff(inp.yaw, yawTo(s.move.x, s.move.z, lx, lz)))).toBeLessThan(30 * Math.PI / 180);
        pressedNear = true;
      }
    }
    expect(pressedNear).toBe(true);
  });

  it('opens an unopened container', () => {
    const b = createBotBrain('bot-a', 4, 0.5);
    const s = self(SPOT.x, SPOT.z);
    const cx = SPOT.x - 6, cz = SPOT.z + 3;
    const containers: LootContainer[] = [{ id: 2, kind: 'crate', x: cx, y: island.surfaceAt(cx, cz), z: cz, contents: [] }];
    let pressed = false;
    for (let t = 0; t < 30 * 6 && !pressed; t++) {
      const inp = b.think(view(t, s, { containers }));
      applyMove(s.move, inp);
      if (inp.buttons & BTN.interact) pressed = true;
    }
    expect(pressed).toBe(true);
  });

  it('turns toward and fires at a visible enemy only after the reaction delay', () => {
    const b = createBotBrain('bot-a', 9, 0.7);
    const s = self(SPOT.x, SPOT.z, {}, Math.PI / 2); // facing east
    const e = enemy('e1', SPOT.x, SPOT.z - 20); // due north
    let firstFire = -1;
    let lastYaw = 0;
    for (let t = 0; t < 60; t++) {
      const inp = b.think(view(t, s, { players: [e] }));
      if (inp.buttons & BTN.fire && firstFire < 0) firstFire = t;
      if (firstFire >= 0 && firstFire === t) lastYaw = inp.yaw;
    }
    expect(firstFire).toBeGreaterThan(0);
    expect(firstFire * TICK_SECONDS).toBeGreaterThanOrEqual(0.25);
    const want = yawTo(s.move.x, s.move.z, e.x, e.z);
    expect(Math.abs(angleDiff(lastYaw, want))).toBeLessThan(15 * Math.PI / 180);
    expect(b.debug().state).toBe('fight');
  });

  it('presses and releases for semi-auto weapons', () => {
    const b = createBotBrain('bot-a', 10, 0.8);
    const s = self(SPOT.x, SPOT.z, { weapon: 'pocket', rarity: 'worn', ammoInMag: 15, reserve: 45 });
    const e = enemy('e1', SPOT.x + 3, SPOT.z - 12);
    const fires: boolean[] = [];
    for (let t = 0; t < 90; t++) fires.push(!!(b.think(view(t, s, { players: [e] })).buttons & BTN.fire));
    expect(fires.filter(Boolean).length).toBeGreaterThan(2);
    for (let i = 1; i < fires.length; i++) expect(fires[i] && fires[i - 1]).toBe(false);
  });

  it('does not shoot teammates', () => {
    const b = createBotBrain('bot-a', 5, 0.9);
    const s = self(SPOT.x, SPOT.z);
    const mate = enemy('m1', SPOT.x + 5, SPOT.z - 10, 1);
    for (let t = 0; t < 120; t++) {
      const inp = b.think(view(t, s, { players: [mate] }));
      expect(inp.buttons & BTN.fire).toBe(0);
    }
  });

  it('holds fire when a teammate is in the line of fire', () => {
    const b = createBotBrain('bot-a', 6, 0.9);
    const s = self(SPOT.x, SPOT.z);
    const mate = enemy('m1', SPOT.x, SPOT.z - 8, 1);
    const foe = enemy('e1', SPOT.x, SPOT.z - 25, 2);
    for (let t = 0; t < 90; t++) {
      const inp = b.think(view(t, s, { players: [mate, foe] }));
      expect(inp.buttons & BTN.fire).toBe(0);
    }
  });

  it('heads into the safe zone when in the storm', () => {
    const b = createBotBrain('bot-a', 8, 0.5);
    const s = self(SPOT.x, SPOT.z);
    const cx = SPOT.x + 150, cz = SPOT.z;
    const storm: StormView = { circle: 2, closing: true, x: cx, z: cz, radius: 60, nextX: cx, nextZ: cz, nextRadius: 40, phaseRemaining: 30, damagePerSecond: 2 };
    const d0 = Math.hypot(cx - s.move.x, cz - s.move.z);
    let sprinted = false;
    for (let t = 0; t < 30 * 8; t++) {
      const inp = b.think(view(t, s, { storm }));
      if (inp.buttons & BTN.sprint) sprinted = true;
      applyMove(s.move, inp);
    }
    expect(b.debug().state === 'storm' || Math.hypot(cx - s.move.x, cz - s.move.z) < 60).toBe(true);
    expect(Math.hypot(cx - s.move.x, cz - s.move.z)).toBeLessThan(d0 - 30);
    expect(sprinted).toBe(true);
  });

  it('plates when safe and not with an enemy in view', () => {
    const b = createBotBrain('bot-a', 12, 0.5);
    const s = self(SPOT.x, SPOT.z, { vitals: { ...self(0, 0).vitals, armor: 50, plates: 3 } });
    const inp = b.think(view(150, s));
    expect(inp.buttons & BTN.plate).toBeTruthy();

    const b2 = createBotBrain('bot-b', 12, 0.5);
    const e = enemy('e1', SPOT.x, SPOT.z - 200, 2); // visible, in front (bot faces north), but out of range
    expect(b2.think(view(150, s, { players: [e] })).buttons & BTN.plate).toBe(0);
    // Still none 2 s after the enemy is gone; plating again after 3 s.
    expect(b2.think(view(150 + 60, s)).buttons & BTN.plate).toBe(0);
    expect(b2.think(view(150 + 100, s)).buttons & BTN.plate).toBeTruthy();
  });

  it('uses a medkit when hurt and safe', () => {
    const b = createBotBrain('bot-a', 13, 0.5);
    const s = self(SPOT.x, SPOT.z, { vitals: { ...self(0, 0).vitals, hp: 40, medkits: 1, armor: 0, plates: 2 } });
    expect(b.think(view(200, s)).buttons & BTN.medkit).toBeTruthy();
  });

  it('revives a downed teammate', () => {
    const b = createBotBrain('bot-a', 14, 0.5);
    const s = self(SPOT.x, SPOT.z);
    const mate = enemy('m1', SPOT.x + 10, SPOT.z + 4, 1, 'downed');
    let held = 0;
    for (let t = 0; t < 30 * 6; t++) {
      const inp = b.think(view(t, s, { players: [mate], downedTeammates: ['m1'] }));
      applyMove(s.move, inp);
      if (inp.buttons & BTN.interact) {
        held++;
        expect(Math.hypot(mate.x - s.move.x, mate.z - s.move.z)).toBeLessThan(2.2);
      }
    }
    expect(held).toBeGreaterThan(30);
    expect(b.debug().state).toBe('revive');
  });

  it('uses a medkit on a downed teammate when it has one', () => {
    const b = createBotBrain('bot-a', 14, 0.5);
    const s = self(SPOT.x, SPOT.z, { vitals: { ...self(0, 0).vitals, medkits: 1 } });
    const mate = enemy('m1', SPOT.x + 1, SPOT.z, 1, 'downed');
    const seen = [0, 1].map(t => b.think(view(t, s, { players: [mate], downedTeammates: ['m1'] })).buttons);
    expect(seen.filter(x => x & BTN.medkit)).toHaveLength(1); // a press, not a hold
    expect(seen.some(x => x & BTN.interact)).toBe(false);
  });

  it('tries a medkit on itself once while bleeding out', () => {
    const b = createBotBrain('bot-a', 14, 0.5);
    const s = self(SPOT.x, SPOT.z, { vitals: { ...self(0, 0).vitals, hp: 0, life: 'downed', medkits: 1 } });
    expect(b.think(view(2, s)).buttons & BTN.medkit).toBeTruthy();
    expect(b.think(view(3, s)).buttons & BTN.medkit).toBe(0);
    s.vitals.selfReviveUsed = true;
    expect(b.think(view(4, s)).buttons & BTN.medkit).toBe(0);
  });

  it('finishes off a downed enemy when nobody else is visible', () => {
    const b = createBotBrain('bot-a', 15, 0.8);
    const s = self(SPOT.x, SPOT.z);
    const foe = enemy('e1', SPOT.x + 6, SPOT.z - 6, 2, 'downed');
    let fired = false;
    for (let t = 0; t < 60; t++) if (b.think(view(t, s, { players: [foe] })).buttons & BTN.fire) fired = true;
    expect(fired).toBe(true);
  });

  it('seq increases and outputs echo dt / viewTick', () => {
    const b = createBotBrain('bot-a', 16);
    const s = self(SPOT.x, SPOT.z);
    let last = 0;
    for (let t = 0; t < 50; t++) {
      const inp = b.think(view(t, s));
      expect(inp.seq).toBeGreaterThan(last);
      expect(inp.dt).toBe(TICK_SECONDS);
      expect(inp.viewTick).toBe(t);
      last = inp.seq;
    }
  });

  it('produces no NaN over 2000 random-ish ticks', () => {
    const r = createRng(99);
    const b = createBotBrain('bot-a', 17);
    const s = self(SPOT.x, SPOT.z);
    for (let t = 0; t < 2000; t++) {
      const players: BotSeenPlayer[] = [];
      if (r() < 0.4) players.push({ ...enemy('e1', s.move.x + (r() - 0.5) * 80, s.move.z + (r() - 0.5) * 80), visible: r() < 0.8, life: r() < 0.2 ? 'downed' : 'alive' });
      if (r() < 0.2) players.push(enemy('m1', s.move.x + (r() - 0.5) * 20, s.move.z + (r() - 0.5) * 20, 1, r() < 0.5 ? 'downed' : 'alive'));
      s.ammoInMag = Math.floor(r() * 31);
      s.reserve = r() < 0.1 ? 0 : 100;
      s.vitals.hp = 10 + Math.floor(r() * 90);
      s.vitals.armor = Math.floor(r() * 150);
      s.vitals.plates = Math.floor(r() * 4);
      s.vitals.life = r() < 0.02 ? 'downed' : 'alive';
      const cx = s.move.x + (r() - 0.5) * 400, cz = s.move.z + (r() - 0.5) * 400;
      const storm: StormView = { circle: 3, closing: r() < 0.5, x: cx, z: cz, radius: 50 + r() * 200, nextX: cx, nextZ: cz, nextRadius: 30 + r() * 50, phaseRemaining: r() * 60, damagePerSecond: 3 };
      const lx = s.move.x + (r() - 0.5) * 30, lz = s.move.z + (r() - 0.5) * 30;
      const loot: FloorLoot[] = r() < 0.5 ? [{ id: t, x: lx, y: island.surfaceAt(lx, lz), z: lz, item: { kind: 'weapon', weapon: 'heron', rarity: 'elite' } }] : [];
      const downed = players.filter(p => p.team === 1 && p.life === 'downed').map(p => p.id);
      const inp = b.think(view(t, s, { players, loot, storm, downedTeammates: downed }));
      for (const v of [inp.yaw, inp.pitch, inp.dt, inp.seq, inp.buttons]) expect(Number.isFinite(v)).toBe(true);
      expect(inp.slot === 0 || inp.slot === 1).toBe(true);
      applyMove(s.move, inp);
      for (const v of [s.move.x, s.move.y, s.move.z]) expect(Number.isFinite(v)).toBe(true);
    }
  });
});
