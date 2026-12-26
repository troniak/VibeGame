/** Regression tests for netcode fixes: input-time metering, backpressure, catch-up snapshot times, play-again, client batching. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { GameServer } from '../server/src/net/GameServer';
import { Connection, MAX_BUFFERED_BYTES, MAX_INPUT_BUDGET, MAX_INPUT_DT } from '../server/src/net/Connection';
import type { BotBrain, MatchApi, MatchOptions, MatchOutput } from '../server/src/contracts';
import { INPUT_SEND_INTERVAL_MS, NetClient, type WebSocketLike } from '../client/src/net/NetClient';
import {
  DEFAULT_LOBBY_CONFIG, PROTOCOL_VERSION, TICK_RATE,
  type MatchStart, type PlayerInput, type ServerMessage, type Snapshot,
} from '../shared/src/protocol';

const input = (seq: number, dt: number): PlayerInput => ({ seq, dt, buttons: 0, yaw: 0, pitch: 0, slot: 0, viewTick: 0 });
const sumDt = (xs: PlayerInput[]) => xs.reduce((s, i) => s + i.dt, 0);

describe('Connection.meterInputs', () => {
  it('caps simulated input time to real elapsed time plus a bounded slack (no speed hack)', () => {
    let now = 0;
    const conn = new Connection({ readyState: 1 } as unknown as WebSocket, () => now);
    // A cheater sends 10 inputs of 0.05 s every 33 ms tick for 10 s: 15x real time.
    let total = 0;
    let seq = 0;
    for (let tick = 0; tick < 300; tick++) {
      now += 1000 / 30;
      total += sumDt(conn.meterInputs(Array.from({ length: 10 }, () => input(++seq, MAX_INPUT_DT))));
    }
    expect(total).toBeLessThanOrEqual(now / 1000 + MAX_INPUT_BUDGET + 1e-9);
    expect(total).toBeGreaterThan(now / 1000 - 0.1);
  });

  it('leaves an honest 60 Hz client untouched, even with bursty arrival', () => {
    let now = 0;
    const conn = new Connection({ readyState: 1 } as unknown as WebSocket, () => now);
    let seq = 0;
    for (let i = 0; i < 600; i++) {
      // Inputs made every 16.7 ms but delivered in bursts of 6 every 100 ms.
      if (i % 6 === 5) {
        now += 100;
        const batch = Array.from({ length: 6 }, () => input(++seq, 1 / 60));
        const out = conn.meterInputs(batch);
        expect(out.map((x) => x.dt)).toEqual(batch.map((x) => x.dt));
      }
    }
  });

  it('clamps a single oversized dt and does not mutate the caller\'s inputs', () => {
    const conn = new Connection({ readyState: 1 } as unknown as WebSocket, () => 0);
    const big = input(1, 0.9);
    expect(conn.meterInputs([big])[0].dt).toBe(MAX_INPUT_DT);
    expect(big.dt).toBe(0.9);
  });
});

describe('Connection.send backpressure', () => {
  it('terminates a client that is not reading instead of buffering without bound', () => {
    const ws = { readyState: 1, bufferedAmount: MAX_BUFFERED_BYTES + 1, send: vi.fn(), terminate: vi.fn() };
    const conn = new Connection(ws as unknown as WebSocket);
    conn.send({ t: 'lobbyLeft' });
    expect(ws.send).not.toHaveBeenCalled();
    expect(ws.terminate).toHaveBeenCalledTimes(1);
    ws.bufferedAmount = 0;
    conn.send({ t: 'lobbyLeft' });
    expect(ws.send).toHaveBeenCalledTimes(1);
  });
});

// ---------- GameServer ----------

class TimeMatch implements MatchApi {
  spectate(): void {}
  moveSpectator(): void {}
  readonly id: string;
  tick = 0;
  finished = false;
  times: number[] = [];
  endAt: number | null = null;
  pushed: PlayerInput[][] = [];
  constructor(readonly opts: MatchOptions) { this.id = opts.matchId; }
  startFor(playerId: string): MatchStart {
    return { matchId: this.id, selfId: playerId, team: 0, tick: 0, tickRate: TICK_RATE, players: this.opts.players } as unknown as MatchStart;
  }
  pushInputs(_id: string, inputs: PlayerInput[]): void { this.pushed.push(inputs); }
  disconnect(): void { /* no-op */ }
  step(): MatchOutput {
    this.tick++;
    const time = this.opts.clock.now();
    this.times.push(time);
    const humans = this.opts.players.filter((p) => !p.bot).map((p) => p.id);
    const snapshots = humans.map((playerId) => ({ playerId, snap: { tick: this.tick, time } as unknown as Snapshot }));
    let results: MatchOutput['results'] = null;
    if (this.endAt !== null && this.tick >= this.endAt) {
      this.finished = true;
      results = humans.map((playerId) => ({ playerId, result: { placement: 1, kills: 0, winners: [playerId], winnerNames: [] } as never }));
    }
    return { snapshots, results };
  }
}

const fakeBot = (id: string): BotBrain => ({ id, think: () => input(0, 0) });

describe('GameServer timing and match lifecycle', () => {
  let server: GameServer;
  let matches: TimeMatch[];
  let port: number;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    matches = [];
    server = new GameServer({
      port: 0,
      matchFactory: (o) => { const m = new TimeMatch(o); matches.push(m); return m; },
      botFactory: fakeBot,
      matchLingerMs: 60_000,
    });
    port = await server.start();
  });
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.terminate();
    await server.stop();
  });

  it('stamps catch-up ticks with evenly spaced times, not one shared instant', () => {
    const s = server as unknown as { launch: (p: unknown) => void; nextTickAt: number; runLoop: () => void; loopTimer: NodeJS.Timeout | null };
    if (s.loopTimer) clearTimeout(s.loopTimer);
    s.launch({ lobbyId: 'l', config: DEFAULT_LOBBY_CONFIG, humans: [], bots: [{ id: 'b1', name: 'B', team: 0 }] });
    const m = matches[0];
    // Pretend the event loop stalled for 4 ticks.
    s.nextTickAt = Date.now() - 4 * (1000 / TICK_RATE);
    const before = m.times.length;
    s.runLoop();
    const times = m.times.slice(before);
    expect(times.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeCloseTo(1000 / TICK_RATE, 0);
  });

  async function client(): Promise<{ ws: WebSocket; next: <T extends ServerMessage['t']>(t: T) => Promise<Extract<ServerMessage, { t: T }>> }> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws);
    const inbox: ServerMessage[] = [];
    const waiters: { t: string; resolve: (m: ServerMessage) => void }[] = [];
    ws.on('message', (d) => {
      const m = JSON.parse(String(d)) as ServerMessage;
      const i = waiters.findIndex((w) => w.t === m.t);
      if (i >= 0) waiters.splice(i, 1)[0].resolve(m);
      else inbox.push(m);
    });
    await new Promise((r) => ws.once('open', r));
    const next = <T extends ServerMessage['t']>(t: T) => {
      const i = inbox.findIndex((m) => m.t === t);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0] as Extract<ServerMessage, { t: T }>);
      return new Promise<Extract<ServerMessage, { t: T }>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout ${t}`)), 2000);
        waiters.push({ t, resolve: (m) => { clearTimeout(timer); resolve(m as Extract<ServerMessage, { t: T }>); } });
      });
    };
    return { ws, next };
  }

  it('lets a player queue again right after matchEnd, while the finished match still lingers', async () => {
    const a = await client();
    a.ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, id: 'guest_aaaaaaaaaaaaaaaa', name: 'Hawk' }));
    await a.next('welcome');
    a.ws.send(JSON.stringify({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 10 } }));
    await a.next('lobby');
    a.ws.send(JSON.stringify({ t: 'startLobby' }));
    await a.next('matchStart');
    matches[0].endAt = matches[0].tick + 1;
    await a.next('matchEnd');
    expect(server.health().matches).toBe(1); // still lingering
    a.ws.send(JSON.stringify({ t: 'quickPlay', mode: 'solo' }));
    expect((await a.next('lobby')).lobby.kind).toBe('quickplay');
  });

  it('meters input dt from the wire before it reaches the match', async () => {
    const a = await client();
    a.ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, id: 'guest_aaaaaaaaaaaaaaaa', name: 'Hawk' }));
    await a.next('welcome');
    a.ws.send(JSON.stringify({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 10 } }));
    await a.next('lobby');
    a.ws.send(JSON.stringify({ t: 'startLobby' }));
    await a.next('matchStart');
    // 3 messages of 30 inputs claiming 0.05 s each = 4.5 s of simulation, sent instantly.
    let seq = 0;
    for (let k = 0; k < 3; k++) a.ws.send(JSON.stringify({ t: 'input', inputs: Array.from({ length: 30 }, () => input(++seq, 0.05)) }));
    await expect.poll(() => matches[0].pushed.length).toBe(3);
    const total = matches[0].pushed.flat().reduce((s, i) => s + i.dt, 0);
    expect(total).toBeLessThanOrEqual(MAX_INPUT_BUDGET + 0.2);
  });
});

// ---------- NetClient ----------

class FakeSocket implements WebSocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: { t: string; inputs?: PlayerInput[] }[] = [];
  closedByClient = false;
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  constructor(readonly url: string) { FakeSocket.instances.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closedByClient = true; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.({}); }
  recv(msg: ServerMessage) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  drop() { this.readyState = 3; this.onclose?.({ code: 1006 }); }
}

describe('NetClient hardening', () => {
  let clock = 0;
  const identity = { id: 'x'.repeat(24), callsign: 'Heron42' };
  const latest = () => FakeSocket.instances[FakeSocket.instances.length - 1];
  beforeEach(() => { FakeSocket.instances = []; clock = 1000; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  async function online(): Promise<NetClient> {
    const c = new NetClient('ws://t/ws', identity, { WebSocketImpl: FakeSocket, now: () => clock });
    const p = c.connect();
    latest().open();
    latest().recv({ t: 'welcome', id: identity.id, name: 'Heron42', time: 0 });
    await p;
    return c;
  }

  it('batches inputs from a 240 Hz frame loop under the server rate limit, keeping every input in order', async () => {
    const c = await online();
    const ws = latest();
    let seq = 0;
    for (let frame = 0; frame < 240; frame++) {
      clock += 1000 / 240;
      vi.advanceTimersByTime(1000 / 240);
      c.send({ t: 'input', inputs: [input(++seq, 1 / 240)] });
    }
    c.flushInputs();
    const msgs = ws.sent.filter((m) => m.t === 'input');
    expect(msgs.length).toBeLessThanOrEqual(Math.ceil(1000 / INPUT_SEND_INTERVAL_MS) + 1);
    expect(msgs.flatMap((m) => m.inputs!.map((i) => i.seq))).toEqual(Array.from({ length: 240 }, (_, i) => i + 1));
    c.close();
  });

  it('sends a 60 Hz input stream one message per frame without delay', async () => {
    const c = await online();
    const ws = latest();
    for (let i = 1; i <= 10; i++) {
      clock += 1000 / 60;
      c.send({ t: 'input', inputs: [input(i, 1 / 60)] });
      expect(ws.sent.filter((m) => m.t === 'input')).toHaveLength(i);
    }
    c.close();
  });

  it('closes its own socket after a fatal hello refusal', async () => {
    const c = new NetClient('ws://t/ws', identity, { WebSocketImpl: FakeSocket, now: () => clock });
    const p = c.connect();
    latest().open();
    latest().recv({ t: 'error', code: 'bad-hello', message: 'nope' });
    await expect(p).rejects.toThrow('nope');
    expect(latest().closedByClient).toBe(true);
    expect(c.status).toBe('offline');
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('reconnects after leaving a match (leaveMatch ends the in-match state)', async () => {
    const c = await online();
    latest().recv({ t: 'matchStart', start: {} as never });
    c.send({ t: 'leaveMatch' });
    latest().drop();
    expect(c.status).toBe('connecting');
    vi.advanceTimersByTime(500);
    expect(FakeSocket.instances).toHaveLength(2);
    c.close();
  });
});
