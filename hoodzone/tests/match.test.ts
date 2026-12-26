/** Authoritative Match on Kestrel Isle, with stub bot brains and staged positions. */
import { describe, expect, it } from 'vitest';
import { Match } from '../server/src/match/Match';
import type { BotBrain, BotView, MatchPlayerSpec } from '../server/src/contracts';
import {
  BTN, BLEED_OUT_SECONDS, DEFAULT_LOBBY_CONFIG, REVIVE_SECONDS, TICK_RATE, TICK_SECONDS,
  type LobbyConfig, type MatchEvent, type PlayerInput, type Snapshot,
} from '../shared/src/protocol';
import { createMoveState, eyePosition } from '../shared/src/movement';
import { raycastWorld } from '../shared/src/combat';
import { hit } from '../shared/src/survival';
import { HEALTH } from '../shared/src/rules';
import { createRng } from '../shared/src/rng';
import type { Island } from '../shared/src/island';
import { PropColliders } from '../shared/src/colliders';

const SEED = 7;

/** Stands still and never fires. */
const idleBot = (id: string): BotBrain => ({
  id,
  think: (v: BotView): PlayerInput => ({ seq: v.tick, dt: v.dt, buttons: 0, yaw: v.self.move.yaw, pitch: 0, slot: 0, viewTick: v.tick }),
});

/** Wanders deterministically from its seed and fires now and then. */
const wanderBot = (id: string, seed: number): BotBrain => {
  const r = createRng(seed);
  let yaw = r() * Math.PI * 2;
  return {
    id,
    think: (v: BotView): PlayerInput => {
      if (r() < 0.05) yaw += (r() - 0.5) * 2;
      let buttons = BTN.forward;
      if (r() < 0.3) buttons |= BTN.fire;
      return { seq: v.tick, dt: v.dt, buttons, yaw, pitch: 0, slot: 0, viewTick: v.tick };
    },
  };
};

/** Phase 3 matches start aboard the plane; these Phase 2 tests stage ground fights, so land everyone at once. */
function landEveryone(match: Match, ids: string[]) {
  const island = match.island;
  const spots: { x: number; z: number }[] = [];
  for (let x = -400; x <= 400 && spots.length < ids.length; x += 37) {
    for (let z = -400; z <= 400 && spots.length < ids.length; z += 41) {
      if (clear(island, x, z) && spots.every(s => Math.hypot(s.x - x, s.z - z) > 60)) spots.push({ x, z });
    }
  }
  ids.forEach((id, i) => teleport(match, id, spots[i % spots.length].x, spots[i % spots.length].z));
}

function makeMatch(opts: { players: MatchPlayerSpec[]; config?: Partial<LobbyConfig>; seed?: number; bot?: (id: string, seed: number) => BotBrain }) {
  let now = 0;
  const match = new Match({
    matchId: 'test',
    config: { ...DEFAULT_LOBBY_CONFIG, ...opts.config },
    players: opts.players,
    seed: opts.seed ?? SEED,
    clock: { now: () => now },
    createBot: opts.bot ?? idleBot,
  });
  landEveryone(match, opts.players.map(p => p.id));
  const snaps = new Map<string, Snapshot[]>();
  const step = () => {
    now += 1000 / TICK_RATE;
    const out = match.step();
    for (const { playerId, snap } of out.snapshots) {
      if (!snaps.has(playerId)) snaps.set(playerId, []);
      snaps.get(playerId)!.push(snap);
    }
    return out;
  };
  const events = (id: string): MatchEvent[] => (snaps.get(id) ?? []).flatMap(s => s.events);
  return { match, step, snaps, events };
}

const human = (id: string, team: number): MatchPlayerSpec => ({ id, name: id.toUpperCase(), team, bot: false });

/** Per-player input builder with increasing seq. */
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

/** An open patch of land: shooter at (x, z), targets 8 m north at (x, z-8) and (x+2.5, z-8), all in sight. */
function openSpot(island: Island, props: PropColliders | null = null): { x: number; z: number } {
  for (let x = -300; x <= 300; x += 10) for (let z = -300; z <= 300; z += 10) {
    const pts = [[x, z], [x, z - 8], [x + 2.5, z - 8], [x + 1.5, z - 8]];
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

/** Yaw/pitch from a player's eye to another player's chest. */
function aimAt(match: Match, from: string, to: { x: number; y: number; z: number }) {
  const eye = eyePosition(match.inspect(from)!.move);
  const dx = to.x - eye.x, dy = to.y + 1.0 - eye.y, dz = to.z - eye.z;
  return { yaw: Math.atan2(dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

/** One precise ADS shot (release first so the semi-auto trigger re-arms). */
function shoot(m: ReturnType<typeof makeMatch>, next: ReturnType<typeof inputs>, shooter: string, target: { x: number; y: number; z: number }, viewTick?: number) {
  const { yaw, pitch } = aimAt(m.match, shooter, target);
  // Release for longer than any fire interval used here (Pocket P9: 4 ticks).
  for (let i = 0; i < 6; i++) {
    m.match.pushInputs(shooter, [next(shooter, BTN.ads, yaw, pitch, viewTick ?? m.match.tick)]);
    m.step();
  }
  m.match.pushInputs(shooter, [next(shooter, BTN.ads | BTN.fire, yaw, pitch, viewTick ?? m.match.tick)]);
  return m.step();
}

describe('Match', () => {
  it('replays deterministically for the same seed and inputs', () => {
    const run = () => {
      const players = [human('h1', 0), ...Array.from({ length: 6 }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}`, team: 1 + i, bot: true }))];
      const m = makeMatch({ players, bot: wanderBot, config: { stormSpeed: 'blitz' } });
      const next = inputs();
      const out: string[] = [];
      for (let i = 0; i < 240; i++) {
        m.match.pushInputs('h1', [next('h1', BTN.forward | (i % 7 === 0 ? BTN.fire : 0), i * 0.01, 0, m.match.tick)]);
        out.push(JSON.stringify(m.step()));
      }
      return out;
    };
    expect(run()).toEqual(run());
  });

  it('applies inputs in order, acks them and moves the player', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const next = inputs();
    const start = { ...m.match.inspect('a')!.move };
    for (let i = 0; i < 30; i++) {
      m.match.pushInputs('a', [next('a', BTN.forward, start.yaw)]);
      m.step();
    }
    const end = m.match.inspect('a')!.move;
    expect(Math.hypot(end.x - start.x, end.z - start.z)).toBeGreaterThan(2);
    expect(m.snaps.get('a')!.at(-1)!.self.ack).toBe(30);
    // Old, bad and non-finite inputs are dropped.
    const before = { x: end.x, z: end.z };
    m.match.pushInputs('a', [
      { seq: 5, dt: TICK_SECONDS, buttons: BTN.forward, yaw: 0, pitch: 0, slot: 0, viewTick: 0 },
      { seq: 31, dt: NaN, buttons: BTN.forward, yaw: 0, pitch: 0, slot: 0, viewTick: 0 },
      { seq: 32, dt: TICK_SECONDS, buttons: BTN.forward, yaw: Infinity, pitch: 0, slot: 0, viewTick: 0 },
    ]);
    m.step();
    expect(m.match.inspect('a')!.move.x).toBe(before.x);
    expect(m.snaps.get('a')!.at(-1)!.self.ack).toBe(30);
  });

  it('a shot at a visible enemy deals damage and reports hit / damaged events', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const s = openSpot(m.match.island, m.match.props);
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'b', s.x, s.z - 8);
    m.step(); m.step();
    shoot(m, inputs(), 'a', m.match.inspect('b')!.move);
    expect(m.match.inspect('b')!.vitals.hp).toBeLessThan(100);
    expect(m.events('a').some(e => e.type === 'hit' && e.target === 'b')).toBe(true);
    expect(m.events('b').some(e => e.type === 'damaged')).toBe(true);
    expect(m.snaps.get('b')!.at(-1)!.entities.find(e => e.id === 'a')!.hp).toBeNull();
  });

  it('a tree trunk between shooter and target blocks the shot', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const island = m.match.island;
    // A tree on open, level ground: shooter 4 m south of the trunk, target 4 m north, the trunk dead centre.
    const spot = island.treeSpots(3000).find(t =>
      [[t.x, t.z + 4], [t.x, t.z - 4]].every(([x, z]) => clear(island, x, z) && Math.abs(island.heightAt(x, z) - t.y) < 0.3)
      && m.match.props.query(t.x, t.z, 6).length === 1);
    expect(spot).toBeDefined();
    const t = spot!;
    teleport(m.match, 'a', t.x, t.z + 4);
    teleport(m.match, 'b', t.x, t.z - 4);
    m.step(); m.step();
    const eye = eyePosition(m.match.inspect('a')!.move);
    const b = m.match.inspect('b')!.move;
    const dy = b.y + 1 - eye.y, dz = b.z - eye.z, d = Math.hypot(dy, dz);
    const dir = { x: 0, y: dy / d, z: dz / d };
    // Only the trunk is in the way.
    expect(raycastWorld(island, eye, dir, d)).toBeNull();
    expect(raycastWorld(island, eye, dir, d, m.match.props)).toBeCloseTo(4 - 0.3, 0);
    shoot(m, inputs(), 'a', b);
    expect(m.match.inspect('b')!.vitals.hp).toBe(100);
    expect(m.events('a').some(e => e.type === 'hit')).toBe(false);
  });

  it('rewinds hitboxes to the view tick (lag compensation)', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const s = openSpot(m.match.island, m.match.props);
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'b', s.x, s.z - 8);
    for (let i = 0; i < 5; i++) m.step();
    const oldPos = { ...m.match.inspect('b')!.move };
    const { yaw, pitch } = aimAt(m.match, 'a', oldPos);
    const next = inputs();
    // a was rendering tick `viewTick` (b at the old spot); b has since moved 2.5 m east.
    const viewTick = m.match.tick;
    teleport(m.match, 'b', s.x + 2.5, s.z - 8);
    m.match.pushInputs('a', [next('a', BTN.ads, yaw, pitch, viewTick)]);
    m.step();
    m.match.pushInputs('a', [next('a', BTN.ads | BTN.fire, yaw, pitch, viewTick)]);
    m.step();
    const hpAfter = m.match.inspect('b')!.vitals.hp;
    expect(hpAfter).toBeLessThan(100);
    // The same aim with a current view misses: b is no longer there.
    shoot(m, next, 'a', oldPos, undefined);
    expect(m.match.inspect('b')!.vitals.hp).toBe(hpAfter);
  });

  it('has no friendly fire', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 0), human('c', 1), human('d', 1)], config: { mode: 'duos' } });
    const s = openSpot(m.match.island, m.match.props);
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'b', s.x, s.z - 8);
    m.step();
    shoot(m, inputs(), 'a', m.match.inspect('b')!.move);
    expect(m.match.inspect('b')!.vitals.hp).toBe(100);
    expect(m.events('a').some(e => e.type === 'hit')).toBe(false);
    // Teammates see each other's vitals.
    expect(m.snaps.get('a')!.at(-1)!.entities.find(e => e.id === 'b')!.hp).toBe(100);
  });

  it('the storm eventually kills an idle player (blitz)', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)], config: { stormSpeed: 'blitz' } });
    const half = m.match.island.half;
    teleport(m.match, 'a', half * 0.92, half * 0.92);
    let out = m.step();
    for (let i = 0; i < 20_000 && !m.match.finished; i++) out = m.step();
    expect(m.match.finished).toBe(true);
    expect(m.events('b').some(e => e.type === 'kill' && e.victim === 'a' && e.cause === 'bleed' && e.killer === null)).toBe(true);
    expect(out.results!.find(r => r.playerId === 'a')!.result.placement).toBe(2);
  });

  it('Duos: down, revive, then bleed out', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 0), human('c', 1), human('d', 1)], config: { mode: 'duos' } });
    const s = openSpot(m.match.island, m.match.props);
    const next = inputs();
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'c', s.x, s.z - 8);
    teleport(m.match, 'd', s.x + 1.5, s.z - 8);
    m.step();
    m.match.inspect('c')!.vitals.hp = 1;
    shoot(m, next, 'a', m.match.inspect('c')!.move);
    expect(m.match.inspect('c')!.vitals.life).toBe('downed');
    expect(m.events('d').some(e => e.type === 'down' && e.victim === 'c' && e.attacker === 'a')).toBe(true);

    // d holds interact next to c for REVIVE_SECONDS.
    for (let i = 0; i < REVIVE_SECONDS * TICK_RATE + 3; i++) {
      m.match.pushInputs('d', [next('d', BTN.interact)]);
      m.step();
    }
    const c = m.match.inspect('c')!;
    expect(c.vitals.life).toBe('alive');
    expect(c.vitals.hp).toBe(30);
    expect(m.events('c').some(e => e.type === 'revive' && e.reviver === 'd')).toBe(true);

    // Down again; nobody helps: bleeds out and a is credited.
    m.match.pushInputs('d', [next('d', 0)]);
    c.vitals.hp = 1;
    shoot(m, next, 'a', c.move);
    expect(c.vitals.life).toBe('downed');
    for (let i = 0; i < (BLEED_OUT_SECONDS + 1) * TICK_RATE; i++) m.step();
    expect(c.vitals.life).toBe('dead');
    expect(m.events('a').some(e => e.type === 'kill' && e.victim === 'c' && e.cause === 'bleed' && e.killer === 'a')).toBe(true);
    expect(m.match.inspect('a')!.kills).toBe(1);
    // c spectates d.
    expect(m.snaps.get('c')!.at(-1)!.self.spectating).toBe('d');
  });

  it('Duos: with the whole team down, both keep bleeding out before the match ends', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 0), human('c', 1), human('d', 1)], config: { mode: 'duos' } });
    const s = openSpot(m.match.island, m.match.props);
    const next = inputs();
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'c', s.x, s.z - 8);
    teleport(m.match, 'd', s.x + 2.5, s.z - 8);
    m.step();
    const c = m.match.inspect('c')!, d = m.match.inspect('d')!;
    c.vitals.hp = 1;
    shoot(m, next, 'a', c.move);
    d.vitals.hp = 1;
    shoot(m, next, 'a', d.move);
    expect([c.vitals.life, d.vitals.life]).toEqual(['downed', 'downed']);
    expect(m.match.finished).toBe(false);
    let out = m.step();
    for (let i = 0; i < (BLEED_OUT_SECONDS + 1) * TICK_RATE && !m.match.finished; i++) out = m.step();
    expect([c.vitals.life, d.vitals.life]).toEqual(['dead', 'dead']);
    expect(m.match.finished).toBe(true);
    const res = new Map(out.results!.map(r => [r.playerId, r.result]));
    expect(res.get('a')!.placement).toBe(1);
    expect(res.get('c')!.placement).toBe(2);
    expect(res.get('a')!.winners).toEqual(['a', 'b']);
    expect(res.get('a')!.kills).toBe(2);
  });

  /** Solo: b is downed with a medkit and presses H; roll is what the match rng returns. */
  function selfRevive(roll: number) {
    const m = makeMatch({ players: [human('a', 0), human('b', 1), human('c', 2)] });
    const next = inputs();
    const b = m.match.inspect('b')!;
    b.vitals.medkits = 1;
    hit(b.vitals, 999, true);
    (m.match as unknown as { rng: () => number }).rng = () => roll;
    const x0 = b.move.x, z0 = b.move.z;
    for (let i = 0; i < (HEALTH.medkitSeconds + 0.5) * TICK_RATE; i++) {
      m.match.pushInputs('b', [next('b', BTN.forward | (i < 3 ? BTN.medkit : 0))]);
      m.step();
      if (i === 60) {
        expect(b.vitals.channel?.kind).toBe('self-revive');
        expect(b.vitals.downedHp).toBeLessThan(100); // still bleeding
        expect(Math.hypot(b.move.x - x0, b.move.z - z0)).toBeGreaterThan(0.5); // and crawling
      }
    }
    return { m, b, next };
  }

  it('a downed player who wins the 10% roll is back up at full HP', () => {
    const { m, b } = selfRevive(0.05);
    expect(b.vitals).toMatchObject({ life: 'alive', hp: 100, medkits: 0 });
    expect(m.events('a').some(e => e.type === 'revive' && e.reviver === 'b' && e.target === 'b')).toBe(true);
  });

  it('a downed player who loses the roll keeps bleeding, with no second try', () => {
    const { m, b, next } = selfRevive(0.5);
    expect(b.vitals).toMatchObject({ life: 'downed', medkits: 1, channel: null });
    m.match.pushInputs('b', [next('b', BTN.medkit)]);
    m.step();
    expect(b.vitals.channel).toBeNull();
    for (let i = 0; i < BLEED_OUT_SECONDS * TICK_RATE; i++) m.step();
    expect(b.vitals.life).toBe('dead');
  });

  it('Duos: a partner presses H to bring a downed teammate back with a medkit', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 0), human('c', 1)], config: { mode: 'duos' } });
    const next = inputs();
    const s = openSpot(m.match.island, m.match.props);
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'b', s.x + 1.5, s.z);
    const a = m.match.inspect('a')!, b = m.match.inspect('b')!;
    a.vitals.medkits = 1;
    b.vitals.medkits = 1;
    hit(b.vitals, 999, true);
    m.match.pushInputs('b', [next('b', BTN.medkit)]);
    m.step();
    expect(b.vitals.channel?.kind).toBe('self-revive');
    // The partner takes over; the unfinished attempt isn't spent. Starting bare-handed (F) and switching works.
    m.match.pushInputs('a', [next('a', BTN.interact)]);
    m.step();
    expect(a.vitals.channel?.kind).toBe('revive');
    m.match.pushInputs('a', [next('a', BTN.interact | BTN.medkit)]);
    m.step();
    expect(a.vitals.channel?.kind).toBe('medkit-revive');
    expect(b.vitals).toMatchObject({ channel: null, revivedBy: 'a', selfReviveUsed: false });
    const bleed = b.vitals.downedHp;
    for (let i = 0; i < REVIVE_SECONDS * TICK_RATE - 10; i++) { m.match.pushInputs('a', [next('a', 0)]); m.step(); }
    expect(b.vitals.downedHp).toBe(bleed);
    for (let i = 0; i < 15; i++) { m.match.pushInputs('a', [next('a', 0)]); m.step(); }
    expect(b.vitals).toMatchObject({ life: 'alive', hp: 100, medkits: 1, revivedBy: null });
    expect(a.vitals.medkits).toBe(0);
  });

  it('Duos: walking away stops a medkit revive and keeps the medkit', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 0), human('c', 1)], config: { mode: 'duos' } });
    const next = inputs();
    const s = openSpot(m.match.island, m.match.props);
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'b', s.x + 1.5, s.z);
    const a = m.match.inspect('a')!, b = m.match.inspect('b')!;
    a.vitals.medkits = 1;
    hit(b.vitals, 999, true);
    m.match.pushInputs('a', [next('a', BTN.medkit)]);
    m.step();
    expect(b.vitals.revivedBy).toBe('a');
    teleport(m.match, 'a', s.x, s.z - 8);
    m.match.pushInputs('a', [next('a', 0)]);
    m.step();
    expect(a.vitals).toMatchObject({ channel: null, medkits: 1 });
    expect(b.vitals).toMatchObject({ life: 'downed', revivedBy: null });
  });

  it('ends with correct placements, kills and winners', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1), human('c', 2), { id: 'bot', name: 'Bot', team: 3, bot: true }] });
    const s = openSpot(m.match.island, m.match.props);
    const next = inputs();
    teleport(m.match, 'a', s.x, s.z);
    const half = m.match.island.half;
    teleport(m.match, 'bot', -half * 0.5, -half * 0.5);
    // Kill c, then the bot, then b.
    for (const victim of ['c', 'bot', 'b']) {
      teleport(m.match, victim, s.x, s.z - 8);
      m.match.inspect(victim)!.vitals.hp = 1;
      shoot(m, next, 'a', m.match.inspect(victim)!.move);
      expect(m.match.inspect(victim)!.vitals.life).toBe('downed');
      m.match.inspect(victim)!.vitals.downedHp = 0.01; // skip the bleed-out
      const out = m.step();
      expect(m.match.inspect(victim)!.vitals.life).toBe('dead');
      if (victim !== 'b') { expect(out.results).toBeNull(); teleport(m.match, victim, s.x + 50, s.z + 50); }
      else {
        const res = new Map(out.results!.map(r => [r.playerId, r.result]));
        expect(res.get('a')).toMatchObject({ placement: 1, kills: 3, winners: ['a'], winnerNames: ['A'] });
        expect(res.get('a')!.damageDealt).toBeGreaterThan(0);
        expect(res.get('b')!.placement).toBe(2);
        expect(res.get('c')!.placement).toBe(4);
        expect(res.has('bot')).toBe(false);
      }
    }
    expect(m.match.finished).toBe(true);
    // A loot pile was dropped for each elimination.
    expect(m.snaps.get('a')!.some(s2 => s2.lootAdded.length > 0)).toBe(true);
    expect(m.step().snapshots).toEqual([]);
  });

  it('picks up floor loot and reports it in lootRemoved', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const item = [...m.match.loot.floor.values()].find(f => f.item.kind !== 'weapon'
      && !m.match.island.buildings.some(b => Math.abs(f.x - b.x) < b.w / 2 + 2 && Math.abs(f.z - b.z) < b.d / 2 + 2))!;
    teleport(m.match, 'a', item.x, item.z + 1.2, 0);
    m.step();
    const next = inputs();
    m.match.pushInputs('a', [next('a', BTN.interact, 0, -0.6)]);
    m.step();
    expect(m.match.loot.floor.has(item.id)).toBe(false);
    expect(m.snaps.get('a')!.at(-1)!.lootRemoved).toContain(item.id);
    expect(m.snaps.get('b')!.at(-1)!.lootRemoved).toContain(item.id);
    expect(m.events('a').some(e => e.type === 'toast' && /Picked up/.test(e.text))).toBe(true);
  });

  it('opens a container and spills its contents as new floor loot', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const box = [...m.match.loot.containers.values()][0];
    teleport(m.match, 'a', box.x, box.z + 1.5, 0);
    m.step();
    m.match.pushInputs('a', [inputs()('a', BTN.interact, 0, -0.5)]);
    m.step();
    const snap = m.snaps.get('b')!.at(-1)!;
    expect(snap.containersOpened).toEqual([box.id]);
    expect(snap.lootAdded.length).toBe(box.contents.length);
    expect(snap.lootAdded.every(f => f.id >= 1_000_000)).toBe(true);
    expect(m.match.loot.containers.has(box.id)).toBe(false);
  });

  it('a disconnected human stands still, can be shot, and is eliminated after 60 s', () => {
    const m = makeMatch({ players: [human('a', 0), human('b', 1)] });
    const s = openSpot(m.match.island, m.match.props);
    teleport(m.match, 'a', s.x, s.z);
    teleport(m.match, 'b', s.x, s.z - 8);
    m.step();
    m.match.disconnect('b');
    const pos = { ...m.match.inspect('b')!.move };
    m.match.pushInputs('b', [inputs()('b', BTN.forward)]);
    for (let i = 0; i < 10; i++) m.step();
    expect(m.match.inspect('b')!.move.x).toBeCloseTo(pos.x, 5);
    expect(m.match.inspect('b')!.move.z).toBeCloseTo(pos.z, 5);
    shoot(m, inputs(), 'a', m.match.inspect('b')!.move);
    expect(m.match.inspect('b')!.vitals.hp).toBeLessThan(100);
    let out = m.step();
    for (let i = 0; i < 60 * TICK_RATE && !m.match.finished; i++) out = m.step();
    expect(m.match.finished).toBe(true);
    expect(m.match.inspect('b')!.vitals.life).toBe('dead');
    const res = new Map(out.results!.map(r => [r.playerId, r.result]));
    expect(res.get('a')!.placement).toBe(1);
    expect(res.get('b')!.placement).toBe(2);
    expect(m.events('a').some(e => e.type === 'toast' && /left the match/.test(e.text))).toBe(true);
  });

  it('startFor describes the match; a 40-player bot match steps fast', () => {
    const players = [human('h1', 0), ...Array.from({ length: 39 }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}`, team: 1 + i, bot: true }))];
    const m = makeMatch({ players, bot: wanderBot });
    const start = m.match.startFor('h1');
    expect(start.players.length).toBe(40);
    expect(start.lootCount).toBe(m.match.loot.floor.size);
    expect(start.tickRate).toBe(TICK_RATE);
    const t0 = performance.now();
    for (let i = 0; i < 300; i++) m.step();
    const avg = (performance.now() - t0) / 300;
    expect(avg).toBeLessThan(5);
  });
});
