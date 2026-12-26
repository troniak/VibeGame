/** Match rules regressions: input time budget, channel cancellation, vault fire block, storm vs armor, rewind cap. */
import { describe, expect, it } from 'vitest';
import { Match } from '../server/src/match/Match';
import type { BotBrain, BotView, MatchPlayerSpec } from '../server/src/contracts';
import {
  BTN, DEFAULT_LOBBY_CONFIG, MAX_REWIND_MS, TICK_RATE, TICK_SECONDS,
  type LobbyConfig, type PlayerInput,
} from '../shared/src/protocol';
import { createMoveState, eyePosition } from '../shared/src/movement';
import { raycastWorld } from '../shared/src/combat';
import { HEALTH } from '../shared/src/rules';
import type { Island } from '../shared/src/island';
import type { PropColliders } from '../shared/src/colliders';

const idleBot = (id: string): BotBrain => ({
  id,
  think: (v: BotView): PlayerInput => ({ seq: v.tick, dt: v.dt, buttons: 0, yaw: v.self.move.yaw, pitch: 0, slot: 0, viewTick: v.tick }),
});

const human = (id: string, team: number): MatchPlayerSpec => ({ id, name: id.toUpperCase(), team, bot: false });

function makeMatch(players: MatchPlayerSpec[], config: Partial<LobbyConfig> = {}) {
  const match = new Match({
    matchId: 'rules', config: { ...DEFAULT_LOBBY_CONFIG, ...config }, players, seed: 11,
    clock: { now: () => 0 }, createBot: idleBot,
  });
  // Phase 3: everyone starts aboard the plane. These rules are about players on foot, so land them first
  // (side by side at an open spot; tests that need other positions teleport afterwards).
  const spot = openSpot(match.island, match.props);
  players.forEach((p, i) => { match.inspect(p.id)!.move = createMoveState(match.island, spot.x + 3 * i, spot.z, 0); });
  return match;
}

function inputs() {
  const seqs = new Map<string, number>();
  return (id: string, buttons: number, o: Partial<PlayerInput> = {}): PlayerInput => {
    const seq = (seqs.get(id) ?? 0) + 1;
    seqs.set(id, seq);
    return { seq, dt: TICK_SECONDS, buttons, yaw: 0, pitch: 0, slot: 0, viewTick: 0, ...o };
  };
}

function teleport(match: Match, id: string, x: number, z: number) {
  match.inspect(id)!.move = createMoveState(match.island, x, z, 0);
}

const clear = (island: Island, x: number, z: number) =>
  island.isLand(x, z) && island.heightAt(x, z) > 0.5 &&
  !island.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + 3 && Math.abs(z - b.z) < b.d / 2 + 3);

function openSpot(island: Island, props: PropColliders | null = null): { x: number; z: number } {
  for (let x = -300; x <= 300; x += 10) for (let z = -300; z <= 300; z += 10) {
    const pts = [[x, z], [x, z - 8], [x + 2.5, z - 8]];
    if (!pts.every(([px, pz]) => clear(island, px, pz))) continue;
    if (Math.abs(island.heightAt(x, z) - island.heightAt(x, z - 8)) > 1) continue;
    const eye = eyePosition(createMoveState(island, x, z));
    const ok = [[x, z - 8], [x + 2.5, z - 8]].every(([px, pz]) => {
      const ty = island.surfaceAt(px, pz) + 1.0;
      const d = Math.hypot(px - x, ty - eye.y, pz - z);
      return raycastWorld(island, eye, { x: (px - x) / d, y: (ty - eye.y) / d, z: (pz - z) / d }, d, props) === null;
    });
    if (ok) return { x, z };
  }
  throw new Error('no open spot');
}

function aimAt(match: Match, from: string, to: { x: number; y: number; z: number }) {
  const eye = eyePosition(match.inspect(from)!.move);
  const dx = to.x - eye.x, dy = to.y + 1.0 - eye.y, dz = to.z - eye.z;
  return { yaw: Math.atan2(dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

describe('Match: input time budget', () => {
  it('a client flooding inputs cannot fire or move faster than real time', () => {
    const match = makeMatch([human('a', 0), human('b', 1)]);
    const next = inputs();
    const a = match.inspect('a')!;
    const start = { x: a.move.x, z: a.move.z };
    // 1 s of real time, but 10 inputs of 0.05 s each per tick (15 s of claimed time), alternating fire.
    for (let t = 0; t < TICK_RATE; t++) {
      const batch: PlayerInput[] = [];
      for (let i = 0; i < 10; i++) batch.push(next('a', BTN.forward | (i % 2 === 0 ? BTN.fire : 0), { dt: 0.05, pitch: 0.4 }));
      match.pushInputs('a', batch);
      match.step();
    }
    const used = 15 - a.arsenal.slots[0]!.ammoInMag;
    // Pocket P9: 450 rpm = 7.5 shots/s; at most ~1.25 s of simulated time (1 s + the banked half budget).
    expect(used).toBeGreaterThan(3);
    expect(used).toBeLessThanOrEqual(11);
    // Walking ~5 m/s for at most ~1.25 s.
    expect(Math.hypot(a.move.x - start.x, a.move.z - start.z)).toBeLessThan(10);
  });

  it('an honest client (one input per tick) is never clipped', () => {
    const match = makeMatch([human('a', 0), human('b', 1)]);
    const next = inputs();
    for (let t = 0; t < 10; t++) {
      match.pushInputs('a', [next('a', BTN.forward)]);
      match.step();
      expect(match.inspect('a')!.queue.length).toBe(0);
    }
    // A plate channel advanced by full dt every tick completes on time.
    const a = match.inspect('a')!;
    a.vitals.plates = 1;
    const ticks = Math.ceil(HEALTH.plateSeconds * TICK_RATE) + 1;
    for (let t = 0; t < ticks; t++) {
      match.pushInputs('a', [next('a', t === 0 ? BTN.plate : 0)]);
      match.step();
    }
    expect(a.vitals.armor).toBe(HEALTH.plateArmor);
  });
});

describe('Match: channels', () => {
  function staged() {
    const match = makeMatch([human('a', 0), human('b', 1)]);
    const next = inputs();
    const a = match.inspect('a')!;
    a.vitals.plates = 3;
    a.vitals.medkits = 1;
    match.step();
    return { match, next, a };
  }

  it('pressing medkit at full health does not cancel a plate in progress', () => {
    const { match, next, a } = staged();
    match.pushInputs('a', [next('a', BTN.plate)]);
    match.step();
    expect(a.vitals.channel?.kind).toBe('plate');
    match.pushInputs('a', [next('a', BTN.plate | BTN.medkit)]);
    match.step();
    expect(a.vitals.channel?.kind).toBe('plate');
    expect(a.vitals.channel!.t).toBeGreaterThan(TICK_SECONDS * 1.5);
  });

  it('a usable medkit still replaces a plate in progress', () => {
    const { match, next, a } = staged();
    a.vitals.hp = 40;
    match.pushInputs('a', [next('a', BTN.plate)]);
    match.step();
    match.pushInputs('a', [next('a', BTN.medkit)]);
    match.step();
    expect(a.vitals.channel?.kind).toBe('medkit');
  });

  it('swapping weapons cancels a plate', () => {
    const { match, next, a } = staged();
    a.arsenal.slots[1] = { weapon: 'ferret', rarity: 'worn', ammoInMag: 35 };
    match.pushInputs('a', [next('a', BTN.plate)]);
    match.step();
    expect(a.vitals.channel?.kind).toBe('plate');
    match.pushInputs('a', [next('a', 0, { slot: 1 })]);
    match.step();
    expect(a.arsenal.active).toBe(1);
    expect(a.vitals.channel).toBeNull();
    expect(a.vitals.plates).toBe(3);
  });

  it('a heal stops a reload, and a reload press stops a heal', () => {
    const { match, next, a } = staged();
    a.arsenal.slots[0]!.ammoInMag = 5;
    match.pushInputs('a', [next('a', BTN.reload)]);
    match.step();
    expect(a.arsenal.reloading).toBeGreaterThan(0);
    match.pushInputs('a', [next('a', BTN.plate)]);
    match.step();
    expect(a.vitals.channel?.kind).toBe('plate');
    expect(a.arsenal.reloading).toBe(0);
    match.pushInputs('a', [next('a', BTN.reload)]);
    match.step();
    expect(a.vitals.channel).toBeNull();
    expect(a.arsenal.reloading).toBeGreaterThan(0);
  });

  it('an automatic reload (empty magazine) waits for the plate to finish', () => {
    const { match, next, a } = staged();
    a.arsenal.slots[0]!.ammoInMag = 0;
    match.pushInputs('a', [next('a', BTN.plate)]);
    match.step();
    // While the plate runs (it started one tick ago), no reload.
    while (a.vitals.channel) {
      expect(a.arsenal.reloading).toBe(0);
      match.pushInputs('a', [next('a', 0)]);
      match.step();
    }
    expect(a.vitals.armor).toBe(HEALTH.plateArmor);
    match.pushInputs('a', [next('a', 0)]);
    match.step();
    expect(a.arsenal.reloading).toBeGreaterThan(0);
  });

  it('an empty auto weapon held through a plate neither reloads nor cancels it; a fresh trigger pull does', () => {
    const { match, next, a } = staged();
    a.arsenal.slots[0] = { weapon: 'ferret', rarity: 'worn', ammoInMag: 0 };
    a.arsenal.ammo.light = 60;
    // Spraying ran the magazine dry (the auto-reload started), then a plate while still holding the trigger.
    match.pushInputs('a', [next('a', BTN.fire)]);
    match.step();
    expect(a.arsenal.reloading).toBeGreaterThan(0);
    match.pushInputs('a', [next('a', BTN.plate | BTN.fire)]);
    match.step();
    expect(a.vitals.channel?.kind).toBe('plate');
    expect(a.arsenal.reloading).toBe(0);
    for (let i = 0; i < 5; i++) {
      match.pushInputs('a', [next('a', BTN.fire)]);
      match.step();
      expect(a.vitals.channel?.kind).toBe('plate');
      expect(a.arsenal.reloading).toBe(0);
    }
    // Release, then pull again: a deliberate reload wins over the heal (main's WeaponSystem: the trigger reloads).
    match.pushInputs('a', [next('a', 0)]);
    match.step();
    match.pushInputs('a', [next('a', BTN.fire)]);
    match.step();
    expect(a.vitals.channel).toBeNull();
    expect(a.arsenal.reloading).toBeGreaterThan(0);
    expect(a.vitals.plates).toBe(3);
  });
});

describe('Match: combat rules', () => {
  it('cannot fire while vaulting', () => {
    const match = makeMatch([human('a', 0), human('b', 1)]);
    const next = inputs();
    const a = match.inspect('a')!;
    match.step();
    const m = a.move;
    m.vault = { t: 0, fromX: m.x, fromY: m.y, fromZ: m.z, toX: m.x, toY: m.y, toZ: m.z };
    match.pushInputs('a', [next('a', BTN.fire)]);
    match.step();
    expect(a.arsenal.slots[0]!.ammoInMag).toBe(15);
  });

  it('storm damage is HP-only: armor is untouched', () => {
    const match = makeMatch([human('a', 0), human('b', 1)], { stormSpeed: 'blitz' });
    const half = match.island.half;
    teleport(match, 'a', half * 0.92, half * 0.92);
    const a = match.inspect('a')!;
    a.vitals.armor = 150;
    for (let i = 0; i < 400 * TICK_RATE && a.vitals.hp >= 100; i++) match.step();
    expect(a.vitals.hp).toBeLessThan(100);
    expect(a.vitals.armor).toBe(150);
  });

  it('Solo: 0 HP downs, and shooting a downed player finishes them', () => {
    const match = makeMatch([human('a', 0), human('b', 1), human('c', 2)]);
    const s = openSpot(match.island, match.props);
    teleport(match, 'a', s.x, s.z);
    teleport(match, 'b', s.x, s.z - 8);
    match.step();
    match.inspect('b')!.vitals.hp = 1;
    const next = inputs();
    const aim = aimAt(match, 'a', match.inspect('b')!.move);
    match.pushInputs('a', [next('a', BTN.ads | BTN.fire, { ...aim, viewTick: match.tick })]);
    match.step();
    const b = match.inspect('b')!;
    expect(b.vitals.life).toBe('downed');
    b.vitals.downedHp = 1;
    // Low shape: aim near the ground.
    const low = aimAt(match, 'a', { x: b.move.x, y: b.move.y - 0.7, z: b.move.z });
    for (let i = 0; i < 6; i++) { match.pushInputs('a', [next('a', BTN.ads, { ...low, viewTick: match.tick })]); match.step(); }
    b.vitals.downedHp = 1;
    match.pushInputs('a', [next('a', BTN.ads | BTN.fire, { ...low, viewTick: match.tick })]);
    match.step();
    expect(b.vitals.life).toBe('dead');
    expect(match.inspect('a')!.kills).toBe(1);
  });

  it('lag compensation never rewinds past MAX_REWIND_MS', () => {
    const match = makeMatch([human('a', 0), human('b', 1)]);
    const s = openSpot(match.island, match.props);
    teleport(match, 'a', s.x, s.z);
    teleport(match, 'b', s.x, s.z - 8);
    match.step();
    const oldPos = { ...match.inspect('b')!.move };
    const oldTick = match.tick;
    teleport(match, 'b', s.x + 2.5, s.z - 8);
    const maxTicks = Math.floor((MAX_REWIND_MS / 1000) * TICK_RATE);
    for (let i = 0; i < maxTicks + 3; i++) match.step();
    const next = inputs();
    const aim = aimAt(match, 'a', oldPos);
    // Claims to be viewing the old tick (b at the old spot), which is now beyond the rewind window.
    match.pushInputs('a', [next('a', BTN.ads | BTN.fire, { ...aim, viewTick: oldTick })]);
    match.step();
    expect(match.inspect('b')!.vitals.hp).toBe(100);
  });
});
