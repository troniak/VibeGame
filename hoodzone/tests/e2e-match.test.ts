/**
 * Phase 3 end-to-end verification (UND-5): a full headless match from plane launch through the Gulag to the
 * final Victory, with the real Match, the real bot brains and two scripted humans; plus a real-socket run that
 * proves matchStart (with the plane) → snapshots → Space over the wire → freefall through the real GameServer.
 *
 * Staging (kept to the minimum, everything else is the real flow): the two humans are placed facing each other
 * for the first elimination, the second human is dropped from a height for a fall-damage elimination, the
 * Gulag fighters are placed in one lane of the arena, the redeployed winner is kept topped up (so a bot can't
 * end the run early) and, if one bot team is left at the end, it is placed in front of the winner.
 */
import { publicPlayerId } from '../server/src/lobby/identity';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { Match, type MatchPlayer } from '../server/src/match/Match';
import { createBotBrain } from '../server/src/bots/BotBrain';
import { GameServer } from '../server/src/net/GameServer';
import type { MatchOutput, MatchPlayerSpec } from '../server/src/contracts';
import {
  BTN, PROTOCOL_VERSION, TICK_RATE, TICK_SECONDS,
  type LobbyConfig, type MatchEvent, type MatchResult, type PlayerInput, type ServerMessage, type Snapshot,
} from '../shared/src/protocol';
import { createMoveState, eyePosition } from '../shared/src/movement';
import { raycastWorld } from '../shared/src/combat';
import { MIN_FREEFALL_BEFORE_DEPLOY } from '../shared/src/drop';
import { GULAG_BOT_WAIT, GULAG_CLOSE_CIRCLE, GULAG_COUNTDOWN, GULAG_RESULT_SECONDS } from '../shared/src/gulag';
import { stormStateAt, STORM_CIRCLES, STORM_SPEED_SCALE } from '../shared/src/rules';
import { inStorm } from '../shared/src/storm';
import type { Island } from '../shared/src/island';

/** Fixed seed: the plane doors open ~5 s in (short wall time for the socket test). */
const SEED = 25;
const CONFIG: LobbyConfig = { mode: 'solo', maxPlayers: 10, bots: true, stormSpeed: 'blitz', gulag: true, visibility: 'private' };
const H1 = 'guest_e2e_one_00000001';
const H2 = 'guest_e2e_two_00000002';

/** Match seconds when Circle 3 (index GULAG_CLOSE_CIRCLE) starts shrinking. */
function gulagCloseTime(): number {
  const s = STORM_SPEED_SCALE[CONFIG.stormSpeed];
  let t = 0;
  for (let i = 0; i < GULAG_CLOSE_CIRCLE; i++) t += (STORM_CIRCLES[i].hold + STORM_CIRCLES[i].shrink) * s;
  return t + STORM_CIRCLES[GULAG_CLOSE_CIRCLE].hold * s;
}

const clear = (island: Island, x: number, z: number) =>
  island.isLand(x, z) && island.heightAt(x, z) > 0.5 &&
  !island.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + 3 && Math.abs(z - b.z) < b.d / 2 + 3);

/** An open, flat spot with a clear 8 m line of sight to the north. */
function openSpot(island: Island, near: { x: number; z: number }): { x: number; z: number } {
  let best: { x: number; z: number } | null = null, bestD = Infinity;
  for (let x = -400; x <= 400; x += 10) for (let z = -400; z <= 400; z += 10) {
    if (![[x, z], [x, z - 8], [x + 2.5, z - 8]].every(([px, pz]) => clear(island, px, pz))) continue;
    if (Math.abs(island.heightAt(x, z) - island.heightAt(x, z - 8)) > 1) continue;
    const eye = eyePosition(createMoveState(island, x, z));
    const ty = island.surfaceAt(x, z - 8) + 1.0;
    const d = Math.hypot(ty - eye.y, 8);
    if (raycastWorld(island, eye, { x: 0, y: (ty - eye.y) / d, z: -8 / d }, d) !== null) continue;
    const dd = Math.hypot(x - near.x, z - near.z);
    if (dd < bestD) { bestD = dd; best = { x, z }; }
  }
  if (!best) throw new Error('no open spot');
  return best;
}

function aimAt(from: MatchPlayer, to: MatchPlayer) {
  const eye = eyePosition(from.move);
  const dx = to.move.x - eye.x, dy = to.move.y + (to.vitals.life === 'downed' ? 0.35 : 1.0) - eye.y, dz = to.move.z - eye.z;
  return { yaw: Math.atan2(dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

describe('Phase 3 end to end (headless, real Match + real bot brains)', () => {
  it('plane → drop → landing → Gulag (human vs human) → redeploy → Gulag closes → Victory', () => {
    const players: MatchPlayerSpec[] = [
      { id: H1, name: 'Hawk', team: 0, bot: false },
      { id: H2, name: 'Wren', team: 1, bot: false },
    ];
    for (let i = 0; i < 8; i++) players.push({ id: `bot${i}`, name: `Bot ${i}`, team: 2 + i, bot: true });
    const botIds = players.filter(p => p.bot).map(p => p.id);
    let now = 0;
    const match = new Match({ matchId: 'e2e', config: CONFIG, players, seed: SEED, clock: { now: () => now }, createBot: createBotBrain });
    const route = match.plane;
    const closeAt = gulagCloseTime();
    const p1 = () => match.inspect(H1)!;
    const p2 = () => match.inspect(H2)!;
    const all = () => players.map(p => match.inspect(p.id)!);

    // --- driver -----------------------------------------------------------------------------------------
    const seqs = new Map<string, number>();
    const last = new Map<string, Snapshot>();
    const events = new Map<string, MatchEvent[]>([[H1, []], [H2, []]]);
    let results: MatchOutput['results'] = null;
    let resultTick = -1;
    const send = (id: string, buttons: number, yaw: number, pitch: number) => {
      const seq = (seqs.get(id) ?? 0) + 1;
      seqs.set(id, seq);
      const input: PlayerInput = { seq, dt: TICK_SECONDS, buttons, yaw, pitch, slot: 0, viewTick: match.tick };
      match.pushInputs(id, [input]);
    };
    /** Default scripted human: ride the plane, dive forward, then stand still. */
    const defaultInput = (id: string) => {
      const p = match.inspect(id)!;
      if (p.move.air === 'freefall' || p.move.air === 'parachute') send(id, BTN.forward, p.move.yaw, -1.2);
      else send(id, 0, p.move.yaw, 0);
    };
    let override: Map<string, () => void> = new Map();
    let god = false;
    /** First landing (match seconds) of everyone who left the plane; -1 = eliminated before landing. */
    const landedAt = new Map<string, number>();
    const step = () => {
      for (const id of [H1, H2]) (override.get(id) ?? (() => defaultInput(id)))();
      override = new Map();
      now += 1000 / TICK_RATE;
      const before = new Map(all().map(p => [p.id, { air: p.move.air, hp: p.vitals.hp }]));
      const out = match.step();
      for (const p of all()) {
        if (landedAt.has(p.id)) continue;
        if (p.vitals.life === 'dead') { landedAt.set(p.id, -1); continue; }
        const b = before.get(p.id)!;
        if (p.move.air === null && b.air !== null) {
          landedAt.set(p.id, match.tick * TICK_SECONDS);
          expect(p.vitals.hp, `${p.id} hard landing`).toBe(b.hp);
        }
      }
      for (const { playerId, snap } of out.snapshots) { last.set(playerId, snap); events.get(playerId)!.push(...snap.events); }
      if (out.results) { results = out.results; resultTick = match.tick; }
      if (god && p1().vitals.life === 'alive' && p1().space === 0) { p1().vitals.hp = 100; p1().vitals.armor = 150; }
      return out;
    };
    const time = () => match.tick * TICK_SECONDS;

    // --- 1. everyone starts aboard the plane --------------------------------------------------------------
    expect(match.startFor(H1).plane).toEqual(route);
    expect(route.doorsOpen).toBeLessThan(route.ejectAt);
    for (const p of all()) expect(p.move.air).toBe('plane');
    step();
    let prevT = last.get(H1)!.planeT!;
    expect(prevT).toBeCloseTo(TICK_SECONDS, 6);
    expect(last.get(H1)!.self.move.air).toBe('plane');
    expect(last.get(H1)!.entities).toEqual([]); // riders are invisible
    expect(last.get(H1)!.gulagOpen).toBe(true);

    // --- 2. humans jump with Space after doorsOpen; bots are all out by ejectAt ---------------------------
    // Space before the doors open does nothing.
    override.set(H1, () => send(H1, BTN.jump, 0, 0));
    step();
    expect(p1().move.air).toBe('plane');
    const jumpAt = route.doorsOpen + 1;
    while (time() < jumpAt) {
      step();
      const t = last.get(H1)!.planeT!;
      expect(t).toBeGreaterThan(prevT);
      prevT = t;
      for (const p of all()) if (p.bot) expect(p.move.air === 'plane' || time() >= route.doorsOpen).toBe(true);
    }
    // H1 taps Space (6 ticks), H2 holds it for a second: the chute must not open from the jump press.
    let h1Ticks = 0, h2Ticks = 0, h2DeployedAfter = -1;
    for (let i = 0; i < TICK_RATE; i++) {
      const a = p1().move.air, b = p2().move.air;
      if (i < 6) override.set(H1, () => send(H1, BTN.jump, route.yaw, -1.2));
      override.set(H2, () => send(H2, BTN.jump, route.yaw, -1.2));
      step();
      if (a !== 'plane' || p1().move.air !== 'plane') h1Ticks++;
      if (b === 'freefall' || p2().move.air === 'freefall') h2Ticks++;
      if (h2DeployedAfter < 0 && p2().move.air === 'parachute') h2DeployedAfter = p2().move.airTime;
      if (i === 0) {
        expect(p1().move.air).toBe('freefall');
        expect(p2().move.air).toBe('freefall');
      }
    }
    expect(p1().move.air).toBe('freefall'); // a tap never opens the chute
    expect(p2().move.air).toBe('parachute'); // holding Space opens it after the minimum freefall
    expect(h2Ticks * TICK_SECONDS).toBeGreaterThanOrEqual(MIN_FREEFALL_BEFORE_DEPLOY);
    expect(h1Ticks).toBeGreaterThan(0);
    while (time() < route.ejectAt) step();
    step();
    for (const id of botIds) expect(match.inspect(id)!.move.air, `${id} stuck in the plane`).not.toBe('plane');

    // --- 3. everyone lands, with no fall damage ----------------------------------------------------------
    while (landedAt.size < players.length && time() < 150) step();
    expect(landedAt.size).toBe(players.length);
    expect([...landedAt.values()].filter(t => t > 0).length).toBeGreaterThanOrEqual(8);
    for (const id of [H1, H2]) {
      expect(landedAt.get(id)).toBeGreaterThan(0);
      expect(match.inspect(id)!.vitals.hp).toBe(100);
    }
    const allEvents = () => [...events.get(H1)!, ...events.get(H2)!];
    expect(allEvents().some(e => e.type === 'kill' && e.cause === 'fall')).toBe(false);
    expect(allEvents().some(e => e.type === 'toast' && e.text.startsWith('Hard landing'))).toBe(false);
    expect(last.get(H1)!.planeT).toBeNull();
    expect(time()).toBeLessThan(closeAt);

    // --- 4. both humans are eliminated close together, before Circle 3 shrinks ---------------------------
    // H2 shoots H1 (staged: facing each other on open ground, H1 at 1 hp).
    const spot = openSpot(match.island, { x: p2().move.x, z: p2().move.z });
    const place = (p: MatchPlayer, x: number, z: number, isl: Island = match.island) => { p.move = createMoveState(isl, x, z, 0); };
    place(p2(), spot.x, spot.z);
    place(p1(), spot.x, spot.z - 8);
    p1().vitals.hp = 1; p1().vitals.armor = 0;
    for (let i = 0; i < 12 && p1().vitals.life === 'alive'; i++) {
      const { yaw, pitch } = aimAt(p2(), p1());
      override.set(H2, () => send(H2, BTN.ads | (i >= 6 && i % 2 === 0 ? BTN.fire : 0), yaw, pitch));
      override.set(H1, () => send(H1, 0, 0, 0));
      step();
    }
    // H1 goes down first (still on the island, no Gulag yet), then bleeds out (shortened) and H2 is credited.
    expect(p1().vitals.life).toBe('downed');
    expect(p1().gulag).toBeNull();
    p1().vitals.downedHp = 0.01;
    step();
    expect(events.get(H2)!.some(e => e.type === 'kill' && e.killer === H2 && e.victim === H1 && e.cause === 'bleed')).toBe(true);
    expect(p1().gulag?.state).toBe('queued');
    expect(last.get(H1)!.self.zone).toBe('gulag');
    expect(last.get(H1)!.self.gulag?.state).toBe('queued');
    expect(p2().damageDealt).toBeGreaterThan(0);
    // H2 is dropped from 40 m at 1 hp: a fall-damage elimination a moment later.
    const h2Spot = openSpot(match.island, { x: spot.x + 60, z: spot.z + 60 });
    place(p2(), h2Spot.x, h2Spot.z);
    p2().move.y += 40; p2().move.peakY = p2().move.y; p2().move.grounded = false;
    p2().vitals.hp = 1; p2().vitals.armor = 0;
    const firstOut = time();
    for (let i = 0; i < 5 * TICK_RATE && p2().vitals.life === 'alive'; i++) step();
    expect(events.get(H2)!.some(e => e.type === 'down' && e.victim === H2 && e.attacker === null)).toBe(true);
    p2().vitals.downedHp = 0.01;
    step();
    expect(p2().gulag).not.toBeNull();
    expect(time() - firstOut).toBeLessThan(GULAG_BOT_WAIT);
    // Two queued humans are paired with each other (no Gulag bot).
    for (let i = 0; i < 2 && p1().gulag?.state === 'queued'; i++) step();
    expect(p1().gulag?.state).toBe('countdown');
    expect(p2().gulag?.state).toBe('countdown');
    expect(p1().gulag!.round).toBe(p2().gulag!.round);
    expect(match.inspect('gulag-bot-1')).toBeUndefined();
    for (const id of [H1, H2]) {
      const s = last.get(id)!.self;
      expect(s.zone).toBe('gulag');
      expect(s.gulag?.opponentId).toBe(id === H1 ? H2 : H1);
    }
    // Identical loadouts.
    const k1 = p1().arsenal, k2 = p2().arsenal;
    expect(k1.slots[0]).toEqual(k2.slots[0]);
    expect(k1.slots[1]).toBeNull();
    expect(k1.ammo).toEqual(k2.ammo);
    expect(p1().vitals).toEqual(p2().vitals);
    expect(p1().space).toBe(p2().space);
    expect(p1().space).toBeGreaterThan(0);
    // The arena is private: each sees only the other; nobody on the island sees them.
    step();
    expect(last.get(H1)!.entities.map(e => e.id)).toEqual([H2]);
    // Countdown → fight.
    for (let i = 0; i < GULAG_COUNTDOWN * TICK_RATE + 2 && p1().gulag?.state !== 'fighting'; i++) step();
    expect(p1().gulag?.state).toBe('fighting');
    expect(last.get(H1)!.self.gulag?.state).toBe('fighting');

    // --- 5. the round resolves (staged lane, H2 at 1 hp; H1 shoots for real) ------------------------------
    const arena = match.gulagArena!;
    place(p1(), -6, 4, arena);
    place(p2(), 2, 4, arena);
    p2().vitals.hp = 1;
    const h1DamageBefore = p1().damageDealt;
    for (let i = 0; i < 4 * TICK_RATE && p1().gulag?.state === 'fighting'; i++) {
      const { yaw, pitch } = aimAt(p1(), p2());
      override.set(H1, () => send(H1, BTN.ads | (i >= 10 && i % 3 === 0 ? BTN.fire : 0), yaw, pitch));
      override.set(H2, () => send(H2, 0, Math.PI / 2, 0));
      step();
    }
    expect(p1().gulag?.state).toBe('won');
    expect(p2().gulag?.state).toBe('lost');
    expect(p1().damageDealt).toBeGreaterThan(h1DamageBefore);
    expect(events.get(H1)!.some(e => e.type === 'gulag' && e.winner === H1 && e.loser === H2)).toBe(true);
    const h2Out = time();

    // --- 6. the winner redeploys under a parachute inside the safe circle, and lands ----------------------
    for (let i = 0; i < GULAG_RESULT_SECONDS * TICK_RATE + 2 && p1().zone === 'gulag'; i++) step();
    expect(p1().zone).toBe('island');
    expect(p1().move.air).toBe('parachute');
    expect(last.get(H1)!.self.zone).toBe('island');
    expect(last.get(H1)!.self.move.air).toBe('parachute');
    expect(last.get(H1)!.self.vitals.life).toBe('alive');
    const storm = last.get(H1)!.storm;
    expect(inStorm(storm, p1().move.x, p1().move.z)).toBe(false);
    // The loser is out for good, back on the island view.
    expect(p2().zone).toBe('island');
    expect(p2().vitals.life).toBe('dead');
    expect(last.get(H2)!.self.gulag).toBeNull();
    // From here on H1 is kept at full HP so the bots (who can shoot a player under a parachute) can't
    // end the run early; the flow itself (landing, Gulag closing, placements) is real.
    god = true;
    for (let i = 0; i < 60 * TICK_RATE && p1().move.air !== null; i++) step();
    expect(p1().vitals.life).toBe('alive');
    expect(p1().move.air).toBeNull();
    expect(p1().vitals.hp).toBe(100);
    expect(time()).toBeLessThan(closeAt);

    // --- 7. the Gulag closes when Circle 3 starts shrinking -----------------------------------------------
    let closedAt = -1;
    while (closedAt < 0 && !match.finished) {
      // H1 walks toward the next safe circle.
      const st = last.get(H1)!.storm;
      const m = p1().move;
      const yaw = Math.atan2(st.nextX - m.x, -(st.nextZ - m.z));
      const far = Math.hypot(st.nextX - m.x, st.nextZ - m.z) > 8;
      override.set(H1, () => send(H1, far ? BTN.forward | BTN.sprint : 0, yaw, 0));
      step();
      if (!last.get(H1)!.gulagOpen) closedAt = time();
    }
    expect(closedAt).toBeGreaterThan(0);
    expect(Math.abs(closedAt - closeAt)).toBeLessThanOrEqual(TICK_SECONDS * 1.01);
    const stAt = stormStateAt(closedAt, CONFIG.stormSpeed);
    expect(stAt.circle).toBe(GULAG_CLOSE_CIRCLE);
    expect(stAt.closing).toBe(true);
    expect(events.get(H1)!.some(e => e.type === 'toast' && e.text === 'The Gulag is closed')).toBe(true);

    // --- 8. run to the end ---------------------------------------------------------------------------------
    const islandTeams = () => new Set(all().filter(p => p.space === 0 && p.vitals.life !== 'dead').map(p => p.team)).size;
    let staged = false;
    while (!match.finished && time() < 1200) {
      if (!staged && islandTeams() === 2 && p1().vitals.life === 'alive') {
        // One bot team left: put it in front of the winner (the shot itself is real).
        staged = true;
        const foe = all().find(p => p.bot && p.space === 0 && p.vitals.life !== 'dead')!;
        const s = openSpot(match.island, { x: last.get(H1)!.storm.x, z: last.get(H1)!.storm.z });
        place(p1(), s.x, s.z);
        for (let i = 0; i < 3 * TICK_RATE && !match.finished; i++) {
          place(foe, s.x, s.z - 8);
          foe.vitals.hp = 1; foe.vitals.armor = 0;
          const { yaw, pitch } = aimAt(p1(), foe);
          override.set(H1, () => send(H1, BTN.ads | (i >= 6 && i % 3 === 0 ? BTN.fire : 0), yaw, pitch));
          step();
        }
        continue;
      }
      const st = last.get(H1)!.storm;
      const m = p1().move;
      const yaw = Math.atan2(st.nextX - m.x, -(st.nextZ - m.z));
      const far = Math.hypot(st.nextX - m.x, st.nextZ - m.z) > 8;
      override.set(H1, () => send(H1, far ? BTN.forward | BTN.sprint : 0, yaw, 0));
      step();
    }
    expect(match.finished).toBe(true);
    expect(results).not.toBeNull();
    const res = new Map<string, MatchResult>(results!.map(r => [r.playerId, r.result]));
    expect([...res.keys()].sort()).toEqual([H1, H2].sort());
    const r1 = res.get(H1)!, r2 = res.get(H2)!;
    // Exactly one winning team: H1 (Victory).
    expect(r1.placement).toBe(1);
    expect(r1.winners).toEqual([H1]);
    expect(r1.winnerNames).toEqual(['Hawk']);
    expect(r2.winners).toEqual([H1]);
    expect(r2.placement).toBeGreaterThan(1);
    expect(r2.placement).toBeLessThanOrEqual(10);
    expect(last.get(H1)!.teamsAlive).toBe(1);
    // Stats.
    const hitBy = (id: string) => events.get(id)!.some(e => e.type === 'hit' && e.amount > 0);
    for (const [id, r] of res) {
      expect(r.damageDealt > 0).toBe(hitBy(id));
      expect(r.kills).toBe(events.get(id)!.filter(e => e.type === 'kill' && e.killer === id).length);
    }
    expect(r1.damageDealt).toBeGreaterThan(0);
    expect(r2.damageDealt).toBeGreaterThan(0);
    expect(r2.kills).toBe(1); // H1, sent to the Gulag
    expect(r1.kills).toBeGreaterThanOrEqual(staged ? 1 : 0);
    const end = resultTick * TICK_SECONDS;
    expect(r1.survivalSeconds).toBeCloseTo(end, 1);
    expect(r2.survivalSeconds).toBeCloseTo(h2Out, 1);
    expect(r2.survivalSeconds).toBeGreaterThan(landedAt.get(H2)!);
    expect(r2.survivalSeconds).toBeLessThan(r1.survivalSeconds);
    expect(end).toBeGreaterThan(closeAt);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------------------
// Real sockets: the real GameServer + real Match (fixed seed) + real bot brains, two ws clients.

class Client {
  readonly ws: WebSocket;
  readonly inbox: ServerMessage[] = [];
  private waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  readonly snaps: Snapshot[] = [];

  constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as ServerMessage;
      if (msg.t === 'snapshot') { this.snaps.push(msg.snap); if (this.snaps.length > 400) this.snaps.shift(); }
      const i = this.waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) this.waiters.splice(i, 1)[0].resolve(msg);
      else if (msg.t !== 'snapshot') this.inbox.push(msg);
    });
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) resolve();
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  send(msg: unknown): void { this.ws.send(JSON.stringify(msg)); }

  next<T extends ServerMessage['t']>(t: T, pred: (m: Extract<ServerMessage, { t: T }>) => boolean = () => true, ms = 5000): Promise<Extract<ServerMessage, { t: T }>> {
    const match = (m: ServerMessage) => m.t === t && pred(m as Extract<ServerMessage, { t: T }>);
    const i = this.inbox.findIndex(match);
    if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0] as Extract<ServerMessage, { t: T }>);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${t}`)), ms);
      this.waiters.push({ pred: match, resolve: (m) => { clearTimeout(timer); resolve(m as Extract<ServerMessage, { t: T }>); } });
    });
  }
}

describe('Phase 3 end to end (real GameServer over WebSockets)', () => {
  let server: GameServer;
  let port: number;
  const clients: Client[] = [];
  beforeAll(async () => {
    server = new GameServer({ port: 0, matchFactory: (o) => new Match({ ...o, seed: SEED }), botFactory: createBotBrain, matchLingerMs: 200 });
    port = await server.start();
  });
  afterAll(async () => {
    for (const c of clients) c.ws.terminate();
    await server.stop();
  });

  it('custom lobby → matchStart with the plane → snapshots → Space over the wire → freefall', async () => {
    const hello = async (id: string, name: string) => {
      const c = new Client(port);
      clients.push(c);
      await c.opened();
      c.send({ t: 'hello', v: PROTOCOL_VERSION, id, name });
      await c.next('welcome');
      return c;
    };
    const a = await hello(H1, 'Hawk');
    const b = await hello(H2, 'Wren');
    a.send({ t: 'createLobby', config: CONFIG });
    const lobby = (await a.next('lobby')).lobby;
    expect(lobby.config.gulag).toBe(true);
    b.send({ t: 'joinLobby', code: lobby.code });
    await a.next('lobby', m => m.lobby.members.length === 2);
    a.send({ t: 'startLobby' });
    const [sa, sb] = await Promise.all([a.next('matchStart'), b.next('matchStart')]);
    expect(sa.start.matchId).toBe(sb.start.matchId);
    expect(sa.start.players).toHaveLength(10);
    expect(sa.start.players.filter(p => p.bot)).toHaveLength(8);
    expect(sa.start.config.gulag).toBe(true);
    const route = sa.start.plane;
    expect(route.altitude).toBeGreaterThan(400);
    expect(route.doorsOpen).toBeLessThan(8);

    // Snapshots: aboard the plane, planeT advancing, Gulag open.
    const waitSnap = async (c: Client, pred: (s: Snapshot) => boolean, ms: number) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const s = c.snaps.find(pred);
        if (s) return s;
        await new Promise(r => setTimeout(r, 20));
      }
      throw new Error('snapshot not seen');
    };
    const first = await waitSnap(a, s => s.planeT !== null, 3000);
    expect(first.self.move.air).toBe('plane');
    expect(first.gulagOpen).toBe(true);
    expect(first.self.zone).toBe('island');
    const later = await waitSnap(a, s => s.planeT !== null && s.planeT > first.planeT! + 0.3, 3000);
    expect(later.self.move.air).toBe('plane');
    expect(later.tick).toBeGreaterThan(first.tick);

    // Wait for the doors, then send Space as real inputs (one per ~frame) over the wire.
    await waitSnap(a, s => s.planeT !== null && s.planeT > route.doorsOpen + 0.2, (route.doorsOpen + 5) * 1000);
    let seq = 0;
    const input = (buttons: number) => ({ seq: ++seq, dt: 1 / 60, buttons, yaw: route.yaw, pitch: -1, slot: 0, viewTick: a.snaps.at(-1)!.tick });
    a.send({ t: 'input', inputs: [input(BTN.jump), input(BTN.jump)] });
    const out = await waitSnap(a, s => s.self.move.air === 'freefall', 2000);
    expect(out.self.ack).toBeGreaterThanOrEqual(1);
    expect(out.self.move.y).toBeLessThan(route.altitude);
    // B (no inputs, still aboard) sees A falling.
    const seen = await waitSnap(b, s => s.entities.some(e => e.id === publicPlayerId(H1) && e.air === 'freefall'), 2000);
    expect(seen.self.move.air).toBe('plane');
    // A keeps falling even while its client sends nothing (stalled-input fix): the height keeps dropping.
    const y0 = a.snaps.at(-1)!.self.move.y;
    await new Promise(r => setTimeout(r, 600));
    expect(a.snaps.at(-1)!.self.move.y).toBeLessThan(y0 - 5);
    expect(a.snaps.at(-1)!.self.move.air).toBe('freefall');
  }, 30_000);
});
