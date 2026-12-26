/** Phase 3 server rules: plane drop, stats, and the Gulag (stub bot brains, staged positions). */
import { describe, expect, it } from 'vitest';
import { Match } from '../server/src/match/Match';
import type { BotBrain, BotView, MatchOutput, MatchPlayerSpec } from '../server/src/contracts';
import {
  BTN, DEFAULT_LOBBY_CONFIG, TICK_RATE, TICK_SECONDS,
  type LobbyConfig, type MatchEvent, type PlayerInput, type Snapshot, type StormPlan,
} from '../shared/src/protocol';
import { createMoveState, eyePosition } from '../shared/src/movement';
import { raycastWorld } from '../shared/src/combat';
import { GULAG_BOT_WAIT, GULAG_COUNTDOWN, GULAG_RESULT_SECONDS, GULAG_ROUND_SECONDS, GULAG_SPAWNS, gulagOpen } from '../shared/src/gulag';
import type { Island } from '../shared/src/island';

const SEED = 11;

const idleBot = (id: string): BotBrain => ({
  id,
  think: (v: BotView): PlayerInput => ({ seq: v.tick, dt: v.dt, buttons: 0, yaw: v.self.move.yaw, pitch: 0, slot: 0, viewTick: v.tick }),
});

const human = (id: string, team: number): MatchPlayerSpec => ({ id, name: id.toUpperCase(), team, bot: false });

function makeMatch(opts: { players: MatchPlayerSpec[]; config?: Partial<LobbyConfig>; seed?: number; bot?: (id: string, seed: number) => BotBrain }) {
  let now = 0;
  const match = new Match({
    matchId: 'p3',
    config: { ...DEFAULT_LOBBY_CONFIG, ...opts.config },
    players: opts.players,
    seed: opts.seed ?? SEED,
    clock: { now: () => now },
    createBot: opts.bot ?? idleBot,
  });
  const snaps = new Map<string, Snapshot[]>();
  let lastOut: MatchOutput = { snapshots: [], results: null };
  const step = () => {
    now += 1000 / TICK_RATE;
    const out = match.step();
    for (const { playerId, snap } of out.snapshots) {
      if (!snaps.has(playerId)) snaps.set(playerId, []);
      snaps.get(playerId)!.push(snap);
    }
    if (out.results) lastOut = out;
    return out;
  };
  const events = (id: string): MatchEvent[] => (snaps.get(id) ?? []).flatMap(s => s.events);
  const last = (id: string) => snaps.get(id)!.at(-1)!;
  return { match, step, snaps, events, last, results: () => lastOut.results };
}
type M = ReturnType<typeof makeMatch>;

function inputs() {
  const seqs = new Map<string, number>();
  return (id: string, buttons: number, yaw = 0, pitch = 0, viewTick = 0): PlayerInput => {
    const seq = (seqs.get(id) ?? 0) + 1;
    seqs.set(id, seq);
    return { seq, dt: TICK_SECONDS, buttons, yaw, pitch, slot: 0, viewTick };
  };
}

function teleport(match: Match, id: string, x: number, z: number, yaw = 0) {
  match.inspect(id)!.move = createMoveState(match.island, x, z, yaw);
}

const clear = (island: Island, x: number, z: number) =>
  island.isLand(x, z) && island.heightAt(x, z) > 0.5 &&
  !island.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + 3 && Math.abs(z - b.z) < b.d / 2 + 3);

function openSpot(island: Island, skip = 0): { x: number; z: number } {
  let found = 0;
  for (let x = -300; x <= 300; x += 10) for (let z = -300; z <= 300; z += 10) {
    const pts = [[x, z], [x, z - 8], [x + 2.5, z - 8]];
    if (!pts.every(([px, pz]) => clear(island, px, pz))) continue;
    if (Math.abs(island.heightAt(x, z) - island.heightAt(x, z - 8)) > 1) continue;
    const eye = eyePosition(createMoveState(island, x, z));
    const ty = island.surfaceAt(x, z - 8) + 1.0;
    const d = Math.hypot(0, ty - eye.y, 8);
    if (raycastWorld(island, eye, { x: 0, y: (ty - eye.y) / d, z: -8 / d }, d) !== null) continue;
    if (found++ >= skip) return { x, z };
  }
  throw new Error('no open spot');
}

/** Land everyone (the plane start is tested separately), spread out. */
function landAll(m: M, ids: string[]) {
  ids.forEach((id, i) => {
    const s = openSpot(m.match.island, 3 + i * 7);
    teleport(m.match, id, s.x + 40, s.z + 40);
    const p = m.match.inspect(id)!;
    p.move = createMoveState(m.match.island, s.x, s.z + 30 + i * 3);
  });
}

function aimAt(match: Match, from: string, to: { x: number; y: number; z: number }) {
  const eye = eyePosition(match.inspect(from)!.move);
  const dx = to.x - eye.x, dy = to.y + 1.0 - eye.y, dz = to.z - eye.z;
  return { yaw: Math.atan2(dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

function shoot(m: M, next: ReturnType<typeof inputs>, shooter: string, target: { x: number; y: number; z: number }) {
  const { yaw, pitch } = aimAt(m.match, shooter, target);
  for (let i = 0; i < 6; i++) {
    m.match.pushInputs(shooter, [next(shooter, BTN.ads, yaw, pitch, m.match.tick)]);
    m.step();
  }
  m.match.pushInputs(shooter, [next(shooter, BTN.ads | BTN.fire, yaw, pitch, m.match.tick)]);
  return m.step();
}

/** a kills victim on the island (victim at 1 hp, 0 armor, 8 m in front of a). */
function kill(m: M, next: ReturnType<typeof inputs>, a: string, victim: string, spot = openSpot(m.match.island)) {
  teleport(m.match, a, spot.x, spot.z);
  teleport(m.match, victim, spot.x, spot.z - 8);
  const v = m.match.inspect(victim)!.vitals;
  v.hp = 1; v.armor = 0;
  shoot(m, next, a, m.match.inspect(victim)!.move);
  expect(v.life).toBe('downed');
  // Skip the bleed-out.
  v.downedHp = 0.01;
  const out = m.step();
  // Eliminated (or already through to a Gulag round, which resets vitals on the same tick).
  expect(m.events(a).some(e => e.type === 'kill' && e.victim === victim)).toBe(true);
  return out;
}

const stepFor = (m: M, seconds: number) => { for (let i = 0; i < Math.round(seconds * TICK_RATE); i++) m.step(); };

describe('plane drop', () => {
  it('everyone starts aboard the plane, invisible and out of the storm', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1), { id: 'bot', name: 'Bot', team: 2, bot: true }] });
    const start = m.match.startFor('a');
    expect(start.plane).toEqual(m.match.plane);
    for (const id of ['a', 'b', 'bot']) expect(m.match.inspect(id)!.move.air).toBe('plane');
    m.step();
    const s = m.last('a');
    expect(s.entities).toEqual([]);
    expect(s.planeT).toBeCloseTo(TICK_SECONDS, 6);
    expect(s.self.zone).toBe('island');
    expect(s.self.gulag).toBeNull();
    expect(s.self.damageDealt).toBe(0);
    expect(s.self.move.y).toBeCloseTo(m.match.plane.altitude, 3);
  });

  it('Space before doorsOpen is ignored; after it the player jumps; the rest are ejected at ejectAt', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const route = m.match.plane;
    expect(route.doorsOpen).toBeGreaterThan(2 * TICK_SECONDS);
    const next = inputs();
    m.match.pushInputs('a', [next('a', BTN.jump)]);
    m.step();
    expect(m.match.inspect('a')!.move.air).toBe('plane');
    // Riders move with the plane.
    const x0 = m.match.inspect('a')!.move.x, z0 = m.match.inspect('a')!.move.z;
    while (m.match.tick * TICK_SECONDS < route.doorsOpen) {
      m.match.pushInputs('a', [next('a', 0)]);
      m.step();
    }
    expect(Math.hypot(m.match.inspect('a')!.move.x - x0, m.match.inspect('a')!.move.z - z0)).toBeGreaterThan(10);
    m.match.pushInputs('a', [next('a', BTN.jump)]);
    m.step();
    expect(m.match.inspect('a')!.move.air).toBe('freefall');
    expect(m.match.inspect('b')!.move.air).toBe('plane');
    // b (no input) sees a falling; a doesn't see b in the plane.
    m.step();
    expect(m.last('b').entities.find(e => e.id === 'a')?.air).toBe('freefall');
    expect(m.last('a').entities.find(e => e.id === 'b')).toBeUndefined();
    while (m.match.tick * TICK_SECONDS < route.ejectAt) m.step();
    m.step();
    expect(m.match.inspect('b')!.move.air).toBe('freefall');
    while (m.match.tick * TICK_SECONDS <= route.duration) m.step();
    m.step();
    expect(m.last('b').planeT).toBeNull();
  });

  it('nobody fires while airborne; landing is soft and re-enables weapons', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const route = m.match.plane;
    const next = inputs();
    while (m.match.tick * TICK_SECONDS < route.doorsOpen + 1) { m.match.pushInputs('a', [next('a', 0)]); m.step(); }
    m.match.pushInputs('a', [next('a', BTN.jump)]);
    m.step();
    const a = m.match.inspect('a')!;
    const mag = a.arsenal.slots[0]!.ammoInMag;
    expect(a.arsenal.slots[0]!.weapon).toBe('pocket');
    let landedAt = -1;
    for (let i = 0; i < 120 * TICK_RATE && landedAt < 0; i++) {
      // Dive and spam fire / reload / plate.
      const b = (i % 2 ? BTN.fire : 0) | BTN.forward | (i % 10 === 0 ? BTN.reload | BTN.plate | BTN.medkit : 0);
      m.match.pushInputs('a', [next('a', b, 0, -1.4)]);
      m.step();
      if (a.move.air !== null) {
        expect(a.arsenal.slots[0]!.ammoInMag).toBe(mag);
        expect(a.vitals.channel).toBeNull();
      } else landedAt = i;
    }
    expect(landedAt).toBeGreaterThan(0);
    expect(m.events('b').some(e => e.type === 'shot')).toBe(false);
    expect(a.vitals.hp).toBe(100);
    expect(a.move.grounded || a.move.swimming).toBe(true);
    // On the ground the sidearm works again.
    m.match.pushInputs('a', [next('a', 0)]);
    m.step();
    m.match.pushInputs('a', [next('a', BTN.fire)]);
    m.step();
    expect(a.arsenal.slots[0]!.ammoInMag).toBe(mag - 1);
  });

  it('bots jump out at different times, spread over the island and land', () => {
    const players: MatchPlayerSpec[] = [human('h', 0)];
    for (let i = 0; i < 12; i++) players.push({ id: `bot${i}`, name: `Bot ${i}`, team: 1 + i, bot: true });
    // Real bot brains.
    return import('../server/src/bots/BotBrain').then(({ createBotBrain }) => {
      const m = makeMatch({ players, bot: createBotBrain });
      m.match.disconnect('h');
      const jumped = new Map<string, number>();
      for (let i = 0; i < 90 * TICK_RATE; i++) {
        m.step();
        for (let k = 0; k < 12; k++) {
          const id = `bot${k}`;
          if (!jumped.has(id) && m.match.inspect(id)!.move.air !== 'plane') jumped.set(id, m.match.tick);
        }
      }
      const times = [...jumped.values()];
      expect(times.length).toBe(12);
      expect(new Set(times).size).toBeGreaterThan(4);
      expect(Math.min(...times) * TICK_SECONDS).toBeGreaterThanOrEqual(m.match.plane.doorsOpen);
      const landed = players.slice(1).map(p => m.match.inspect(p.id)!).filter(p => p.move.air === null);
      expect(landed.length).toBeGreaterThanOrEqual(10);
      const xs = landed.map(p => p.move.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(80);
    });
  }, 60_000);
});

describe('stats', () => {
  it('damageDealt counts hp + armor removed from enemies; survivalSeconds = final elimination or match end', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1), human('c', 2)] });
    landAll(m, ['a', 'b', 'c']);
    const next = inputs();
    const s = openSpot(m.match.island);
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'b', s.x, s.z - 8);
    m.match.inspect('b')!.vitals.armor = 50;
    shoot(m, next, 'a', m.match.inspect('b')!.move);
    const b = m.match.inspect('b')!;
    const removed = 150 - (b.vitals.hp + b.vitals.armor);
    expect(removed).toBeGreaterThan(0);
    expect(m.last('a').self.damageDealt).toBe(Math.round(removed));
    expect(m.last('b').self.damageDealt).toBe(0);
    kill(m, next, 'a', 'b', s);
    const tB = m.match.tick * TICK_SECONDS;
    kill(m, next, 'a', 'c', s);
    const tEnd = m.match.tick * TICK_SECONDS;
    expect(m.match.finished).toBe(true);
    const res = new Map(m.results()!.map(r => [r.playerId, r.result]));
    expect(res.get('a')!.damageDealt).toBe(Math.round(removed + 1 + 1));
    expect(res.get('b')!.survivalSeconds).toBeCloseTo(tB, 1);
    expect(res.get('c')!.survivalSeconds).toBeCloseTo(tEnd, 1);
    expect(res.get('a')!.survivalSeconds).toBeCloseTo(tEnd, 1);
    expect(res.get('b')!.placement).toBe(3);
  });
});

describe('Gulag', () => {
  const five = () => [human('a', 0), human('b', 1), human('c', 2), human('d', 3), human('e', 4)];

  it('off: a full elimination is final (Phase 2 behaviour)', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1), human('c', 2)], config: { gulag: false } });
    landAll(m, ['a', 'b', 'c']);
    kill(m, inputs(), 'a', 'b');
    const b = m.match.inspect('b')!;
    expect(b.gulag).toBeNull();
    expect(b.zone).toBe('island');
    expect(m.last('b').gulagOpen).toBe(false);
    expect(m.last('b').teamsAlive).toBe(2);
  });

  it('pairs two eliminated humans, isolates the arena, and the winner redeploys under a parachute', () => {
    const m = makeMatch({ players: five(), config: { gulag: true } });
    landAll(m, ['a', 'b', 'c', 'd', 'e']);
    const next = inputs();
    expect(m.match.gulagArena).not.toBeNull();
    kill(m, next, 'a', 'b');
    const b = m.match.inspect('b')!, c = m.match.inspect('c')!;
    m.step();
    expect(m.last('b').self.gulag?.state).toBe('queued');
    expect(m.last('b').self.zone).toBe('gulag');
    expect(m.last('b').gulagOpen).toBe(true);
    expect(m.last('a').teamsAlive).toBe(5); // b's team is still in
    expect(m.events('a').some(e => e.type === 'kill' && e.victim === 'b')).toBe(true);
    kill(m, next, 'a', 'c');
    m.step();
    // Paired at once (human vs human): countdown in the arena, mirror spawns, identical loadouts.
    expect(m.last('b').self.gulag).toMatchObject({ state: 'countdown', opponentId: 'c', opponentName: 'C' });
    expect(m.last('c').self.gulag?.opponentId).toBe('b');
    expect(b.zone).toBe('gulag');
    expect(Math.abs(b.move.x - GULAG_SPAWNS[0].x) + Math.abs(c.move.x - GULAG_SPAWNS[1].x)).toBeLessThan(0.01);
    expect(b.arsenal.slots[0]).toEqual(c.arsenal.slots[0]);
    expect(b.arsenal.slots[0]!.weapon).not.toBe('pocket');
    expect(b.arsenal.slots[1]).toBeNull();
    expect(b.arsenal.ammo).toEqual(c.arsenal.ammo);
    expect(b.vitals).toMatchObject({ hp: 100, armor: 0, plates: 0, medkits: 0, life: 'alive' });
    expect(m.last('b').entities.map(e => e.id)).toEqual(['c']);
    expect(m.last('a').entities.some(e => e.id === 'b' || e.id === 'c')).toBe(false);

    // Frozen during the countdown.
    const bx = b.move.x;
    for (let i = 0; i < 10; i++) { m.match.pushInputs('b', [next('b', BTN.forward, Math.PI / 2)]); m.step(); }
    expect(b.move.x).toBe(bx);
    stepFor(m, GULAG_COUNTDOWN);
    expect(m.last('b').self.gulag?.state).toBe('fighting');

    // Zone isolation: an island player at the very same coordinates can't hit an arena fighter...
    const arena = m.match.gulagArena!;
    b.move = createMoveState(arena, 0, -12, 0);
    c.move = createMoveState(arena, 0, -4, 0);
    const d = m.match.inspect('d')!;
    d.move = createMoveState(arena, 1.5, -12, 0);
    m.step();
    shoot(m, next, 'd', c.move);
    expect(c.vitals.hp).toBe(100);
    expect(m.events('d').some(e => e.type === 'hit')).toBe(false);
    expect(m.last('b').events.some(e => e.type === 'shot' && e.id === 'd')).toBe(false);
    // ...while the opponent in the same round can.
    c.vitals.hp = 30;
    shoot(m, next, 'b', c.move);
    expect(c.vitals.hp).toBeLessThan(30);
    c.vitals.hp = 1;
    shoot(m, next, 'b', c.move);
    expect(m.last('b').self.gulag?.state).toBe('won');
    expect(m.last('c').self.gulag?.state).toBe('lost');
    expect(m.events('a').some(e => e.type === 'gulag' && e.winner === 'b' && e.loser === 'c')).toBe(true);
    expect(m.match.inspect('b')!.kills).toBe(0); // Gulag kills don't count toward match kills
    expect(m.last('b').self.damageDealt).toBeGreaterThan(29);

    const kit = b.arsenal.slots[0]!.weapon;
    stepFor(m, GULAG_RESULT_SECONDS + 0.1);
    expect(b.zone).toBe('island');
    expect(b.gulag).toBeNull();
    expect(b.move.air).toBe('parachute');
    expect(b.arsenal.slots[0]!.weapon).toBe(kit);
    const storm = m.last('b').storm;
    expect(Math.hypot(b.move.x - storm.x, b.move.z - storm.z)).toBeLessThanOrEqual(storm.radius);
    expect(m.match.island.isLand(b.move.x, b.move.z)).toBe(true);
    expect(c.zone).toBe('island');
    expect(c.gulag).toBeNull();
    expect(c.vitals.life).toBe('dead');
    expect(m.last('a').teamsAlive).toBe(4);

    // No second trip.
    landAll(m, ['b']);
    kill(m, next, 'a', 'b');
    m.step();
    expect(b.gulag).toBeNull();
    expect(m.last('a').teamsAlive).toBe(3);
  });

  it('island loot changes missed in the Gulag arrive on the first island snapshot after leaving it', () => {
    const m = makeMatch({ players: five(), config: { gulag: true } });
    landAll(m, ['a', 'b', 'c', 'd', 'e']);
    const next = inputs();
    kill(m, next, 'a', 'b');
    kill(m, next, 'a', 'c');
    m.step();
    expect(m.match.inspect('b')!.zone).toBe('gulag');
    const inGulagFrom = m.snaps.get('b')!.length;
    // d picks up floor loot and opens a container while b and c are in the arena.
    const item = [...m.match.loot.floor.values()].find(f => f.item.kind !== 'weapon'
      && !m.match.island.buildings.some(b => Math.abs(f.x - b.x) < b.w / 2 + 2 && Math.abs(f.z - b.z) < b.d / 2 + 2))!;
    teleport(m.match, 'd', item.x, item.z + 1.2, 0);
    m.step();
    m.match.pushInputs('d', [next('d', BTN.interact, 0, -0.6)]);
    m.step();
    expect(m.match.loot.floor.has(item.id)).toBe(false);
    const box = [...m.match.loot.containers.values()][0];
    teleport(m.match, 'd', box.x, box.z + 1.5, 0);
    m.step();
    m.match.pushInputs('d', [next('d', 0)]);
    m.step();
    m.match.pushInputs('d', [next('d', BTN.interact, 0, -0.5)]);
    m.step();
    expect(m.match.loot.containers.has(box.id)).toBe(false);
    // b beats c.
    stepFor(m, GULAG_COUNTDOWN + 0.1);
    m.match.inspect('c')!.vitals.hp = 1;
    m.match.inspect('c')!.move = createMoveState(m.match.gulagArena!, 0, -4, 0);
    m.match.inspect('b')!.move = createMoveState(m.match.gulagArena!, 0, -12, 0);
    m.step();
    shoot(m, next, 'b', m.match.inspect('c')!.move);
    stepFor(m, GULAG_RESULT_SECONDS + 0.1);
    for (const id of ['b', 'c']) {
      const list = m.snaps.get(id)!.slice(inGulagFrom);
      const firstBack = list.findIndex(sn => sn.self.zone === 'island');
      expect(firstBack).toBeGreaterThan(0);
      // Nothing while in the arena...
      for (const sn of list.slice(0, firstBack)) {
        expect(sn.lootAdded.length + sn.lootRemoved.length + sn.containersOpened.length).toBe(0);
      }
      // ...then everything at once.
      const back = list[firstBack];
      expect(back.lootRemoved).toContain(item.id);
      expect(back.containersOpened).toContain(box.id);
      expect(back.lootAdded.length).toBeGreaterThanOrEqual(box.contents.length);
    }
  });

  it('a lone queued human gets a bot after GULAG_BOT_WAIT; the bot counts for nothing and is removed', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1), human('c', 2)], config: { gulag: true } });
    landAll(m, ['a', 'b', 'c']);
    kill(m, inputs(), 'a', 'b');
    const t0 = m.match.tick;
    while ((m.match.tick - t0) * TICK_SECONDS < GULAG_BOT_WAIT - 0.2) m.step();
    expect(m.last('b').self.gulag?.state).toBe('queued');
    expect(m.last('b').self.gulag!.seconds).toBeLessThan(1);
    stepFor(m, 0.5);
    const g = m.last('b').self.gulag!;
    expect(g.state).toBe('countdown');
    expect(g.opponentId).toBe('gulag-bot-1');
    const bot = m.match.inspect('gulag-bot-1')!;
    expect(bot.zone).toBe('gulag');
    expect(bot.arsenal.slots[0]).toEqual(m.match.inspect('b')!.arsenal.slots[0]);
    expect(m.last('a').alive).toBe(3);
    expect(m.last('a').teamsAlive).toBe(3);
    // Nobody fights: equal hp + armor and no damage → both lose at the timeout.
    stepFor(m, GULAG_COUNTDOWN + GULAG_ROUND_SECONDS + 0.2);
    expect(m.last('b').self.gulag?.state).toBe('lost');
    expect(m.events('a').some(e => e.type === 'gulag' && e.winner === null && e.loser === 'b')).toBe(true);
    stepFor(m, GULAG_RESULT_SECONDS + 0.1);
    expect(m.match.inspect('gulag-bot-1')).toBeUndefined();
    expect(m.last('b').self.gulag).toBeNull();
    expect(m.last('a').teamsAlive).toBe(2);
    expect(m.match.finished).toBe(false);
  });

  it('closes when Circle 3 starts shrinking: the queue is flushed, a running round finishes', () => {
    const m = makeMatch({ players: five(), config: { gulag: true, stormSpeed: 'blitz' } });
    landAll(m, ['a', 'b', 'c', 'd', 'e']);
    let close = 0;
    while (gulagOpen({ speed: 'blitz' } as StormPlan, close)) close += TICK_SECONDS;
    const keepAlive = () => {
      for (const id of ['a', 'b', 'c', 'd', 'e']) {
        const p = m.match.inspect(id)!;
        if (p.vitals.life === 'alive' && p.zone === 'island') p.vitals.hp = 100;
      }
    };
    const until = (sec: number) => { while (m.match.tick * TICK_SECONDS < sec) { keepAlive(); m.step(); } };
    const next = inputs();
    // d goes in early enough to get a bot round that spans the close.
    until(close - GULAG_BOT_WAIT - 4);
    kill(m, next, 'a', 'd');
    // b is still queued alone when it closes.
    until(close - 3);
    kill(m, next, 'a', 'b');
    m.step();
    expect(m.last('b').self.gulag?.state).toBe('queued');
    until(close + 0.1);
    m.step();
    expect(m.last('b').gulagOpen).toBe(false);
    expect(m.last('b').self.gulag?.state).toBe('lost');
    expect(m.events('b').some(e => e.type === 'toast' && /closed/.test(e.text))).toBe(true);
    expect(m.last('d').self.gulag?.state).toBe('fighting');
    // After the close, eliminations are final.
    kill(m, next, 'a', 'c');
    m.step();
    expect(m.match.inspect('c')!.gulag).toBeNull();
    // The banner ends and b spectates as eliminated.
    stepFor(m, GULAG_RESULT_SECONDS + 0.1);
    expect(m.last('b').self.gulag).toBeNull();
    expect(m.last('b').self.zone).toBe('island');
    // d's round still runs to its end.
    expect(m.match.inspect('d')!.gulag).not.toBeNull();
  });

  it('the match ends when ≤ 1 team is left on the island; Gulag players are placed with their team', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1), human('c', 2)], config: { gulag: true } });
    landAll(m, ['a', 'b', 'c']);
    const next = inputs();
    kill(m, next, 'a', 'b');
    expect(m.match.finished).toBe(false);
    const out = kill(m, next, 'a', 'c');
    expect(m.match.finished).toBe(true);
    const res = new Map(out.results!.map(r => [r.playerId, r.result]));
    expect(res.get('a')!.placement).toBe(1);
    expect(res.get('a')!.winners).toEqual(['a']);
    expect([res.get('b')!.placement, res.get('c')!.placement].sort()).toEqual([2, 3]);
    expect(res.get('a')!.kills).toBe(2);
    expect(res.get('b')!.survivalSeconds).toBeCloseTo(m.match.tick * TICK_SECONDS, 1);
  });

  it('bots never go to the Gulag; Duos: downed is not enough', () => {
    const m = makeMatch({
      players: [human('a', 0), human('b', 1), human('c', 1), { id: 'bot', name: 'Bot', team: 2, bot: true }, human('e', 3)],
      config: { gulag: true, mode: 'duos' },
    });
    landAll(m, ['a', 'b', 'c', 'bot', 'e']);
    const next = inputs();
    kill(m, next, 'a', 'bot');
    expect(m.match.inspect('bot')!.gulag).toBeNull();
    // b (teammate c is up) is only downed.
    const s = openSpot(m.match.island);
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'b', s.x, s.z - 8);
    m.match.inspect('b')!.vitals.hp = 1;
    m.match.inspect('b')!.vitals.armor = 0;
    shoot(m, next, 'a', m.match.inspect('b')!.move);
    expect(m.match.inspect('b')!.vitals.life).toBe('downed');
    expect(m.match.inspect('b')!.gulag).toBeNull();
    stepFor(m, 31);
    expect(m.match.inspect('b')!.vitals.life).toBe('dead');
    expect(m.match.inspect('b')!.gulag).not.toBeNull();
  });
});

describe('stalled inputs in the air', () => {
  /** Steps until the doors are open, then a and b press Space on the same tick. */
  function jumpTogether(m: M, next: ReturnType<typeof inputs>) {
    while (m.match.tick * TICK_SECONDS < m.match.plane.doorsOpen + 0.5) {
      m.match.pushInputs('a', [next('a', 0)]);
      m.match.pushInputs('b', [next('b', 0)]);
      m.step();
    }
    m.match.pushInputs('a', [next('a', BTN.jump)]);
    m.match.pushInputs('b', [next('b', BTN.jump)]);
    m.step();
    expect(m.match.inspect('a')!.move.air).toBe('freefall');
    expect(m.match.inspect('b')!.move.air).toBe('freefall');
  }

  it('a connected human whose inputs stop keeps falling and lands softly', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const next = inputs();
    jumpTogether(m, next);
    const a = m.match.inspect('a')!;
    const y0 = a.move.y;
    // a goes silent (still connected): no inputs at all.
    for (let i = 0; i < 2 * TICK_RATE; i++) { m.match.pushInputs('b', [next('b', 0)]); m.step(); }
    expect(a.connected).toBe(true);
    expect(y0 - a.move.y).toBeGreaterThan(20);
    let ticks = 0;
    while (a.move.air !== null && ticks++ < 120 * TICK_RATE) m.step();
    expect(a.move.air).toBeNull();
    expect(a.vitals.hp).toBe(100);
  });

  it('a delayed backlog of inputs does not make a stalled player fall twice', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const next = inputs();
    jumpTogether(m, next);
    const a = m.match.inspect('a')!, b = m.match.inspect('b')!;
    // a sends every tick; b's inputs are created on time but held up for 30 ticks, then arrive at once.
    const held: PlayerInput[] = [];
    for (let i = 0; i < 30; i++) {
      m.match.pushInputs('a', [next('a', 0)]);
      held.push(next('b', 0));
      m.step();
    }
    const stalledY = b.move.y;
    expect(m.match.inspect('a')!.move.y).toBeLessThan(stalledY + 0.01); // b kept falling meanwhile (idle steps)
    expect(stalledY).toBeLessThan(m.match.plane.altitude - 10);
    for (let i = 0; i < 4; i++) {
      m.match.pushInputs('a', [next('a', 0)]);
      if (i === 0) m.match.pushInputs('b', held.splice(0));
      m.match.pushInputs('b', [next('b', 0)]);
      m.step();
    }
    expect(b.ack).toBe(a.ack);
    expect(b.airIdleDebt).toBe(0);
    expect(Math.abs(a.move.y - b.move.y)).toBeLessThan(1);
    // And a hidden tab (inputs simply stop, then resume live) is not frozen afterwards.
    for (let i = 0; i < 20; i++) { m.match.pushInputs('a', [next('a', 0)]); m.step(); }
    const y1 = b.move.y;
    m.match.pushInputs('b', [next('b', 0)]);
    m.step();
    expect(b.move.y).toBeLessThan(y1 - 0.2);
  });
});
