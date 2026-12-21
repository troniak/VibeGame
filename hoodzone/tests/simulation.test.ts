/**
 * Headless multi-bot match simulation: a whole match runs on the real Match, bot brains, storm,
 * combat and survival modules, with no network and a fake clock. One human seat is taken by an
 * observer who disconnects at once, so we receive snapshots and the final result.
 */
import { describe, expect, it } from 'vitest';
import { Match } from '../server/src/match/Match';
import { createBotBrain } from '../server/src/bots/BotBrain';
import type { MatchPlayerSpec } from '../server/src/contracts';
import { DEFAULT_LOBBY_CONFIG, TICK_RATE, type LobbyConfig, type MatchResult, type Snapshot } from '../shared/src/protocol';
import { stormDurationSeconds } from '../shared/src/rules';

function runMatch(config: LobbyConfig, botCount: number, seed: number, live = false) {
  let now = 0;
  const clock = { now: () => now };
  const perTeam = config.mode === 'duos' ? 2 : 1;
  const players: MatchPlayerSpec[] = [{ id: 'observer-0000000000000', name: 'Observer', team: 0, bot: false }];
  for (let i = 0; i < botCount; i++) {
    // The observer is alone on team 0; bots fill teams 1.. (pairs in Duos).
    players.push({ id: `bot-sim-${String(i).padStart(10, '0')}`, name: `Bot ${i}`, team: 1 + Math.floor(i / perTeam), bot: true });
  }
  const match = new Match({ matchId: `sim-${seed}`, config, players, seed, clock, createBot: createBotBrain });
  // live: the observer stays connected and sends idle inputs (rides the plane, is auto-ejected, lands, may visit the Gulag).
  if (!live) match.disconnect('observer-0000000000000');
  let seq = 0;

  const limitTicks = Math.ceil((stormDurationSeconds(config.stormSpeed) + 120) * TICK_RATE);
  let result: MatchResult | null = null;
  let last: Snapshot | null = null;
  let kills = 0, maxStepMs = 0, totalStepMs = 0;
  const seen = new Set<string>();
  for (let i = 0; i < limitTicks && !match.finished; i++) {
    now += 1000 / TICK_RATE;
    if (live) match.pushInputs('observer-0000000000000', [{ seq: ++seq, dt: 1 / TICK_RATE, buttons: 0, yaw: 0, pitch: -0.3, slot: 0, viewTick: match.tick }]);
    const t0 = performance.now();
    const out = match.step();
    const ms = performance.now() - t0;
    totalStepMs += ms;
    maxStepMs = Math.max(maxStepMs, ms);
    for (const { snap } of out.snapshots) {
      last = snap;
      for (const e of snap.entities) {
        seen.add(e.id);
        for (const v of [e.x, e.y, e.z, e.yaw, e.pitch]) expect(Number.isFinite(v)).toBe(true);
      }
      for (const ev of snap.events) if (ev.type === 'kill') kills++;
    }
    if (out.results) result = out.results.find(r => r.playerId === 'observer-0000000000000')?.result ?? null;
  }
  return { match, result, last, kills, seen, avgStepMs: totalStepMs / Math.max(1, match.tick), maxStepMs };
}

describe('headless multi-bot match', () => {
  it('a 16-bot Solo blitz match runs to a single winner before the storm ends', () => {
    const config: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG, mode: 'solo', maxPlayers: 25, stormSpeed: 'blitz' };
    const r = runMatch(config, 16, 1234);
    expect(r.match.finished).toBe(true);
    expect(r.result).not.toBeNull();
    expect(r.result!.winners.length).toBe(1);
    expect(r.result!.winners[0]).not.toBe('observer-0000000000000');
    expect(r.result!.placement).toBeGreaterThan(1);
    expect(r.last).not.toBeNull();
    expect(r.last!.teamsAlive).toBeLessThanOrEqual(1);
    expect(r.avgStepMs).toBeLessThan(5);
    // Bots fought or the storm cleaned up: every bot but the winner was eliminated.
    expect(r.kills).toBeGreaterThanOrEqual(15);
  }, 180_000);

  it('a Duos blitz match ends with one winning team of at most two', () => {
    const config: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG, mode: 'duos', maxPlayers: 25, stormSpeed: 'blitz' };
    const r = runMatch(config, 15, 99);
    expect(r.match.finished).toBe(true);
    expect(r.result).not.toBeNull();
    expect(r.result!.winners.length).toBeGreaterThanOrEqual(1);
    expect(r.result!.winners.length).toBeLessThanOrEqual(2);
    expect(r.result!.winners).not.toContain('observer-0000000000000');
  }, 180_000);

  it('a Quick Play-style Solo match (plane start, Gulag on) with a connected human finishes', () => {
    const config: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG, mode: 'solo', maxPlayers: 25, stormSpeed: 'blitz', gulag: true };
    const r = runMatch(config, 16, 77, true);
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
  }, 180_000);
});
