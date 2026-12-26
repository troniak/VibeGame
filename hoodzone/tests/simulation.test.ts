/**
 * Headless multi-bot match simulation: whole matches run on the real Match, bot brains, storm, combat and
 * survival modules, with no network and a fake clock. One human seat is taken by an observer who disconnects
 * at once, so we receive the event feed and the final result.
 *
 * Every brain is wrapped so the test also sees what each bot saw and did every tick (BotView in, PlayerInput
 * out). That is how the "no stuck bots", "no NaN positions", rotation and plate/heal/revive checks reach all
 * bots, not just the ones near the observer.
 */
import { describe, expect, it } from 'vitest';
import { Match } from '../server/src/match/Match';
import { createBotBrain } from '../server/src/bots/BotBrain';
import type { BotBrain, BotView, MatchPlayerSpec } from '../server/src/contracts';
import {
  BLEED_OUT_SECONDS,
  BTN, DEFAULT_LOBBY_CONFIG, TICK_RATE, type LobbyConfig, type MatchEvent, type MatchResult, type PlayerInput,
} from '../shared/src/protocol';
import { stormDurationSeconds } from '../shared/src/rules';

const OBSERVER = 'observer-0000000000000';
const MOVE = BTN.forward | BTN.back | BTN.left | BTN.right;

interface BotStats {
  team: number;
  ticks: number;
  ticksOutsideZone: number;
  ticksOutsideZoneEarly: number;
  ticksEarly: number;
  /** Longest stretch (s) spent pressing movement keys outside a fight without getting 3 m anywhere. */
  maxStuck: number;
  stuckAt: string;
  anchorX: number; anchorZ: number; anchorT: number;
  plated: number;
  healed: number;
  lastArmor: number;
  lastMedkits: number;
  fired: number;
}

interface RunOptions {
  /** Strip the fire button from every bot input: only the storm can end the match. */
  pacifist?: boolean;
  /** The observer stays connected and sends idle inputs (rides the plane, is auto-ejected, lands, may visit the Gulag). */
  live?: boolean;
}

function runMatch(config: LobbyConfig, botCount: number, seed: number, opts: RunOptions = {}) {
  let now = 0;
  const clock = { now: () => now };
  const perTeam = config.mode === 'duos' ? 2 : 1;
  const players: MatchPlayerSpec[] = [{ id: OBSERVER, name: 'Observer', team: 0, bot: false }];
  const teamOf = new Map<string, number>([[OBSERVER, 0]]);
  for (let i = 0; i < botCount; i++) {
    // The observer is alone on team 0; bots fill teams 1.. (pairs in Duos).
    const id = `bot-sim-${String(i).padStart(10, '0')}`;
    const team = 1 + Math.floor(i / perTeam);
    players.push({ id, name: `Bot ${i}`, team, bot: true });
    teamOf.set(id, team);
  }

  const stats = new Map<string, BotStats>();
  let nanSeen = '';
  const wrap = (brain: BotBrain): BotBrain => ({
    id: brain.id,
    think(view: BotView): PlayerInput {
      const inp = brain.think(view);
      if (opts.pacifist) inp.buttons &= ~BTN.fire;
      const m = view.self.move, v = view.self.vitals, s = view.storm;
      let st = stats.get(brain.id);
      if (!st) {
        st = {
          team: view.self.team, ticks: 0, ticksOutsideZone: 0, ticksOutsideZoneEarly: 0, ticksEarly: 0,
          maxStuck: 0, stuckAt: '', anchorX: m.x, anchorZ: m.z, anchorT: view.time,
          plated: 0, healed: 0, lastArmor: v.armor, lastMedkits: v.medkits, fired: 0,
        };
        stats.set(brain.id, st);
      }
      for (const n of [m.x, m.y, m.z, m.vx, m.vy, m.vz, inp.yaw, inp.pitch, v.hp, v.armor]) {
        if (!Number.isFinite(n) && !nanSeen) nanSeen = `${brain.id} at tick ${view.tick}`;
      }
      st.ticks++;
      const outside = s.radius > 0 && Math.hypot(m.x - s.x, m.z - s.z) > s.radius;
      if (outside) st.ticksOutsideZone++;
      // "Early": the first six circles, while the safe zone is still big enough to stand in comfortably.
      if (s.circle < 6) { st.ticksEarly++; if (outside) st.ticksOutsideZoneEarly++; }
      if (v.armor > st.lastArmor + 1 && v.plates < 99) st.plated++;
      if (v.medkits < st.lastMedkits && v.life === 'alive' && v.hp >= 99) st.healed++;
      st.lastArmor = v.armor; st.lastMedkits = v.medkits;
      if (inp.buttons & BTN.fire) st.fired++;

      // Stuck: pressing movement keys, not fighting, not channelling, yet nowhere 3 m away for a long time.
      const state = (brain as ReturnType<typeof createBotBrain>).debug?.().state;
      const trying = (inp.buttons & MOVE) !== 0 && state !== 'fight' && v.life === 'alive' && v.channel === null;
      if (!trying || Math.hypot(m.x - st.anchorX, m.z - st.anchorZ) > 3) {
        st.anchorX = m.x; st.anchorZ = m.z; st.anchorT = view.time;
      } else if (view.time - st.anchorT > st.maxStuck) {
        st.maxStuck = view.time - st.anchorT;
        st.stuckAt = `${brain.id} ${state} at (${m.x.toFixed(0)}, ${m.z.toFixed(0)}) t=${view.time.toFixed(0)}`;
      }
      return inp;
    },
  });

  const match = new Match({
    matchId: `sim-${seed}`, config, players, seed, clock,
    createBot: (id, botSeed) => wrap(createBotBrain(id, botSeed)),
  });
  if (!opts.live) match.disconnect(OBSERVER);
  let seq = 0;

  const stormSeconds = stormDurationSeconds(config.stormSpeed);
  const limitTicks = Math.ceil((stormSeconds + 120) * TICK_RATE);
  let result: MatchResult | null = null;
  const events: MatchEvent[] = [];
  /** Victim id -> tick of the elimination. */
  const killTick = new Map<string, number>();
  let maxStepMs = 0, totalStepMs = 0;
  for (let i = 0; i < limitTicks && !match.finished; i++) {
    now += 1000 / TICK_RATE;
    if (opts.live) match.pushInputs(OBSERVER, [{ seq: ++seq, dt: 1 / TICK_RATE, buttons: 0, yaw: 0, pitch: -0.3, slot: 0, viewTick: match.tick }]);
    const t0 = performance.now();
    const out = match.step();
    const ms = performance.now() - t0;
    totalStepMs += ms;
    maxStepMs = Math.max(maxStepMs, ms);
    for (const { snap } of out.snapshots) {
      for (const e of snap.entities) {
        for (const v of [e.x, e.y, e.z, e.yaw, e.pitch]) if (!Number.isFinite(v) && !nanSeen) nanSeen = `entity ${e.id}`;
      }
      events.push(...snap.events);
      for (const e of snap.events) if (e.type === 'kill' && !killTick.has(e.victim)) killTick.set(e.victim, match.tick);
    }
    if (out.results) result = out.results.find(r => r.playerId === OBSERVER)?.result ?? null;
  }

  const kills = events.filter((e): e is Extract<MatchEvent, { type: 'kill' }> => e.type === 'kill');
  const downs = events.filter((e): e is Extract<MatchEvent, { type: 'down' }> => e.type === 'down');
  const revives = events.filter((e): e is Extract<MatchEvent, { type: 'revive' }> => e.type === 'revive');
  const all = [...stats.values()];
  const worstStuck = all.reduce((a, b) => (b.maxStuck > a.maxStuck ? b : a), all[0]);
  return {
    match, result, kills, downs, revives, stats, teamOf, nanSeen, stormSeconds, killTick,
    seconds: match.tick / TICK_RATE,
    avgStepMs: totalStepMs / Math.max(1, match.tick), maxStepMs,
    worstStuck,
    plated: all.filter(s => s.plated > 0).length,
    healed: all.filter(s => s.healed > 0).length,
    outsideEarly: all.reduce((a, s) => a + s.ticksOutsideZoneEarly, 0) / Math.max(1, all.reduce((a, s) => a + s.ticksEarly, 0)),
  };
}

type Run = ReturnType<typeof runMatch>;

/** Assertions every finished match must pass. */
function expectSoundFinish(r: Run, botCount: number, perTeam: number) {
  expect(r.nanSeen).toBe('');
  expect(r.match.finished).toBe(true);
  // Bounded: over by the time the last circle has fully closed (it closes to radius 0), plus a short grace and
  // the bleed-out of whoever the storm downed last.
  expect(r.seconds).toBeLessThanOrEqual(r.stormSeconds + 30 + BLEED_OUT_SECONDS);
  expect(r.result).not.toBeNull();
  const winners = r.result!.winners;
  expect(winners.length).toBeGreaterThanOrEqual(1);
  expect(winners.length).toBeLessThanOrEqual(perTeam);
  expect(winners).not.toContain(OBSERVER);
  expect(new Set(winners.map(w => r.teamOf.get(w))).size).toBe(1);
  // Everyone else is eliminated exactly once; at least one winner survived (a Duos partner may have fallen),
  // unless the last teams were all wiped in the same final tick (e.g. by the closed storm): then the team
  // eliminated last that tick wins.
  const victims = r.kills.map(k => k.victim);
  expect(new Set(victims).size).toBe(victims.length);
  const winTeam = r.teamOf.get(winners[0]);
  const survivor = winners.some(w => !victims.includes(w));
  const finalTickWipe = winners.every(w => r.killTick.get(w) === r.match.tick);
  expect(survivor || finalTickWipe).toBe(true);
  const losers = [...r.teamOf.keys()].filter(id => id !== OBSERVER && r.teamOf.get(id) !== winTeam);
  for (const id of losers) expect(victims).toContain(id);
  expect(r.stats.size).toBe(botCount);
  // No friendly fire: nobody was downed or killed by a teammate.
  for (const e of [...r.kills.map(k => ({ by: k.killer, v: k.victim })), ...r.downs.map(d => ({ by: d.attacker, v: d.victim }))]) {
    if (e.by) expect(r.teamOf.get(e.by)).not.toBe(r.teamOf.get(e.v));
  }
  // No bot pressed movement keys for long without getting anywhere (outside fights).
  expect(r.worstStuck.maxStuck, r.worstStuck.stuckAt).toBeLessThan(12);
}

describe('headless multi-bot match', () => {
  it('a full 40-player Solo match (39 bots) runs to a single winner, with fights, plates and heals', () => {
    const config: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG, mode: 'solo', maxPlayers: 40, stormSpeed: 'fast' };
    const r = runMatch(config, 39, 1234);
    expectSoundFinish(r, 39, 1);
    expect(r.result!.placement).toBeGreaterThan(1);
    // Mostly decided by gunfights, not by the storm.
    expect(r.kills.filter(k => k.cause === 'weapon').length).toBeGreaterThanOrEqual(25);
    expect(r.plated).toBeGreaterThanOrEqual(5);
    expect(r.healed).toBeGreaterThanOrEqual(2);
    // Bots rotate ahead of the storm: almost no time outside the safe zone during the first six circles.
    expect(r.outsideEarly).toBeLessThan(0.02);
    // 40 players at 30 Hz must fit comfortably in the 33 ms tick budget.
    expect(r.avgStepMs).toBeLessThan(4);
  }, 180_000);

  it('a 40-player Duos match ends with one winning team; bots revive teammates and finish downed enemies', () => {
    const config: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG, mode: 'duos', maxPlayers: 40, stormSpeed: 'fast' };
    const r = runMatch(config, 38, 99);
    expectSoundFinish(r, 38, 2);
    expect(r.downs.length).toBeGreaterThan(5);
    expect(r.revives.length).toBeGreaterThan(0);
    // A downed enemy finished off by gunfire (not bled out / storm).
    const downed = new Set(r.downs.filter(d => d.attacker).map(d => d.victim));
    expect(r.kills.some(k => downed.has(k.victim) && k.cause === 'weapon' && k.killer)).toBe(true);
    expect(r.avgStepMs).toBeLessThan(4);
  }, 180_000);

  it('pacifist bots: the storm alone ends the match once the last circle closes, and bots stay ahead of it', () => {
    const config: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG, mode: 'solo', maxPlayers: 25, stormSpeed: 'blitz' };
    const r = runMatch(config, 16, 777, { pacifist: true });
    expectSoundFinish(r, 16, 1);
    // Nobody was shot, so the match lasted until the final circle (all 8 circles ran).
    expect(r.kills.filter(k => k.cause === 'weapon')).toEqual([]);
    expect(r.seconds).toBeGreaterThan(r.stormSeconds - 40 * 0.45);
    expect(r.kills.filter(k => k.cause === 'bleed' && !k.killer).length).toBeGreaterThanOrEqual(15);
    expect(r.outsideEarly).toBeLessThan(0.02);
    // With no one to shoot, bots loot, plate and heal. Phase 3: bots spend their first 25-55 s on the plane and
    // in the air, which is a big share of a blitz match's looting time, so fewer of them find plates than with
    // the Phase 2 ground spawns (this seed: 5 of 16).
    expect(r.plated).toBeGreaterThanOrEqual(4);
  }, 180_000);

  it('a Quick Play-style Solo match (plane start, Gulag on) with a connected human finishes', () => {
    const config: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG, mode: 'solo', maxPlayers: 25, stormSpeed: 'blitz', gulag: true };
    const r = runMatch(config, 16, 77, { live: true });
    expect(r.match.finished).toBe(true);
    expect(r.result).not.toBeNull();
    expect(r.result!.winners.length).toBe(1);
    expect(r.result!.survivalSeconds).toBeGreaterThan(0);
    expect(r.avgStepMs).toBeLessThan(5);
  }, 180_000);

  it('the same seed replays to the same winner', () => {
    const config: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG, mode: 'solo', maxPlayers: 10, stormSpeed: 'blitz' };
    const a = runMatch(config, 8, 42), b = runMatch(config, 8, 42);
    expect(a.result?.winners).toEqual(b.result?.winners);
    expect(a.match.tick).toBe(b.match.tick);
    expectSoundFinish(a, 8, 1);
  }, 180_000);
});
