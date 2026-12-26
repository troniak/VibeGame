/** Server robustness: a crashing match ends cleanly for its players, plus connection caps, hello timeout and join throttling. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { CLOSE_TRY_AGAIN, GameServer, clientIp, type GameServerOptions } from '../server/src/net/GameServer';
import { CLOSE_POLICY } from '../server/src/net/Connection';
import type { BotBrain, MatchApi, MatchOptions, MatchOutput } from '../server/src/contracts';
import {
  DEFAULT_LOBBY_CONFIG, PROTOCOL_VERSION, TICK_RATE,
  type MatchStart, type PlayerInput, type ServerMessage, type Snapshot,
} from '../shared/src/protocol';

class FakeMatch implements MatchApi {
  spectate(): void {}
  moveSpectator(): void {}
  readonly id: string;
  tick = 0;
  finished = false;
  explode = false;
  disconnects = 0;
  constructor(readonly opts: MatchOptions) { this.id = opts.matchId; }
  startFor(playerId: string): MatchStart {
    return { matchId: this.id, selfId: playerId, team: 0, tick: 0, tickRate: TICK_RATE, players: this.opts.players } as unknown as MatchStart;
  }
  pushInputs(): void { /* no-op */ }
  disconnect(): void { this.disconnects++; }
  step(): MatchOutput {
    if (this.explode) throw new Error('boom');
    this.tick++;
    const snapshots = this.opts.players.filter((p) => !p.bot).map((p) => ({ playerId: p.id, snap: { tick: this.tick } as unknown as Snapshot }));
    return { snapshots, results: null };
  }
}

const fakeBot = (id: string): BotBrain => ({ id, think: () => ({ seq: 0, dt: 0, buttons: 0, yaw: 0, pitch: 0, slot: 0, viewTick: 0 } as PlayerInput) });

let server: GameServer;
let matches: FakeMatch[];
let port: number;
const sockets: WebSocket[] = [];

async function boot(opts: GameServerOptions = {}): Promise<void> {
  matches = [];
  server = new GameServer({
    port: 0,
    matchFactory: (o) => { const m = new FakeMatch(o); matches.push(m); return m; },
    botFactory: fakeBot,
    ...opts,
  });
  port = await server.start();
}

afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await server?.stop();
  vi.restoreAllMocks();
});

type Next = <T extends ServerMessage['t']>(t: T, ms?: number) => Promise<Extract<ServerMessage, { t: T }>>;
interface TestClient {
  ws: WebSocket;
  next: Next;
  inbox: ServerMessage[];
  /** Resolves with the close code. */
  closed: Promise<number>;
  send: (m: unknown) => void;
}

/** Open a socket; resolves once it is open or closed (a refused socket is accepted then closed by the server). */
async function connect(ip?: string): Promise<TestClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ip ? { headers: { 'x-forwarded-for': `6.6.6.6, ${ip}` } } : undefined);
  sockets.push(ws);
  const inbox: ServerMessage[] = [];
  const waiters: { t: string; resolve: (m: ServerMessage) => void }[] = [];
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as ServerMessage;
    const i = waiters.findIndex((w) => w.t === m.t);
    if (i >= 0) waiters.splice(i, 1)[0].resolve(m);
    else inbox.push(m);
  });
  ws.on('error', () => { /* refused sockets may error */ });
  const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
  await new Promise<void>((resolve) => {
    ws.once('open', () => resolve());
    ws.once('close', () => resolve());
  });
  const next: Next = (t, ms = 2000) => {
    const i = inbox.findIndex((m) => m.t === t);
    if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0] as never);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout ${t}`)), ms);
      waiters.push({ t, resolve: (m) => { clearTimeout(timer); resolve(m as never); } });
    });
  };
  return { ws, next, inbox, closed, send: (m) => ws.send(JSON.stringify(m)) };
}

let guestN = 0;
async function hello(c: TestClient, name = 'Hawk'): Promise<void> {
  c.send({ t: 'hello', v: PROTOCOL_VERSION, id: `guest_${String(++guestN).padStart(16, 'a')}`, name });
  await c.next('welcome');
}

const internals = () => server as unknown as { sockets: Set<unknown>; ipCounts: Map<string, number>; joinBuckets: Map<string, unknown> };

describe('a match that throws', () => {
  it('sends its humans an aborted matchEnd, keeps other matches ticking, and lets the player queue again', async () => {
    await boot({ matchLingerMs: 100 });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = await connect();
    const b = await connect();
    await hello(a, 'Hawk');
    await hello(b, 'Wren');
    for (const c of [a, b]) {
      c.send({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 10 } });
      await c.next('lobby');
      c.send({ t: 'startLobby' });
      await c.next('matchStart');
    }
    expect(matches).toHaveLength(2);
    const [crashing, healthy] = matches;

    crashing.explode = true;
    const end = await a.next('matchEnd');
    expect(end.result.aborted).toBe(true);
    expect(end.result.winners).toEqual([]);
    expect(end.result.placement).toBeGreaterThan(1); // never reported as a win
    expect(errSpy).toHaveBeenCalled();

    // The other match keeps stepping and its player keeps getting snapshots.
    const tickAtCrash = healthy.tick;
    await expect.poll(() => healthy.tick, { timeout: 2000 }).toBeGreaterThan(tickAtCrash + 3);
    b.inbox.length = 0;
    await b.next('snapshot');
    expect(b.inbox.some((m) => m.t === 'matchEnd')).toBe(false);

    // The crashed match is never stepped or called again, and is dropped after the linger.
    a.send({ t: 'leaveMatch' });
    await expect.poll(() => server.health().matches, { timeout: 2000 }).toBe(1);
    expect(crashing.disconnects).toBe(0);

    // "Play again": the player can queue straight away.
    a.send({ t: 'quickPlay', mode: 'solo' });
    expect((await a.next('lobby')).lobby.kind).toBe('quickplay');
  });

  it('lets the player queue again while the crashed match still lingers', async () => {
    await boot({ matchLingerMs: 60_000 });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = await connect();
    await hello(a);
    a.send({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 10 } });
    await a.next('lobby');
    a.send({ t: 'startLobby' });
    await a.next('matchStart');
    matches[0].explode = true;
    await a.next('matchEnd');
    expect(server.health().matches).toBe(1);
    a.send({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 10 } });
    expect((await a.next('lobby')).lobby.kind).toBe('custom');
  });
});

describe('hello timeout', () => {
  it('closes a socket that never says hello, but not one that did', async () => {
    await boot({ helloTimeoutMs: 100 });
    const idle = await connect();
    const greeted = await connect();
    await hello(greeted);
    expect(await idle.closed).toBe(CLOSE_POLICY);
    await new Promise((r) => setTimeout(r, 150));
    expect(greeted.ws.readyState).toBe(WebSocket.OPEN);
    await expect.poll(() => internals().sockets.size).toBe(1);
  });

  it('clears hello timers on stop', async () => {
    await boot({ helloTimeoutMs: 60_000 });
    await connect();
    const conns = [...internals().sockets] as { helloTimer: NodeJS.Timeout | null }[];
    expect(conns[0].helloTimer).not.toBeNull();
    await server.stop();
    expect(conns[0].helloTimer).toBeNull();
  });
});

describe('connection caps', () => {
  it('refuses connections over the global cap and frees the slot on close', async () => {
    await boot({ maxConnections: 2 });
    const a = await connect();
    await connect();
    const extra = await connect();
    expect(await extra.closed).toBe(CLOSE_TRY_AGAIN);
    expect(internals().sockets.size).toBe(2);
    a.ws.close();
    await expect.poll(() => internals().sockets.size).toBe(1);
    const again = await connect();
    expect(again.ws.readyState).toBe(WebSocket.OPEN);
    await hello(again);
  });

  it('refuses connections over the per-IP cap, counts IPs separately and frees the slot on close', async () => {
    await boot({ maxConnectionsPerIp: 2, trustProxy: true });
    const a1 = await connect('10.0.0.1');
    await connect('10.0.0.1');
    const a3 = await connect('10.0.0.1');
    expect(await a3.closed).toBe(CLOSE_TRY_AGAIN);
    const b1 = await connect('10.0.0.2');
    expect(b1.ws.readyState).toBe(WebSocket.OPEN);
    expect(internals().ipCounts.get('10.0.0.1')).toBe(2);
    a1.ws.close();
    await expect.poll(() => internals().ipCounts.get('10.0.0.1')).toBe(1);
    const a4 = await connect('10.0.0.1');
    expect(a4.ws.readyState).toBe(WebSocket.OPEN);
    for (const s of sockets) s.close();
    await expect.poll(() => internals().ipCounts.size).toBe(0);
  });

  it('ignores X-Forwarded-For unless trustProxy is set', async () => {
    await boot({ maxConnectionsPerIp: 1 });
    await connect('10.0.0.1');
    const other = await connect('10.0.0.2'); // spoofed header: still 127.0.0.1
    expect(await other.closed).toBe(CLOSE_TRY_AGAIN);
  });

  it('clientIp takes the proxy-appended (last) X-Forwarded-For entry and unwraps IPv4-mapped addresses', () => {
    const req = (xff: string | undefined, remote: string) => ({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: remote } }) as never;
    expect(clientIp(req('1.1.1.1, 2.2.2.2', '::ffff:127.0.0.1'), true)).toBe('2.2.2.2');
    expect(clientIp(req('1.1.1.1, 2.2.2.2', '::ffff:127.0.0.1'), false)).toBe('127.0.0.1');
    expect(clientIp(req(undefined, '::1'), true)).toBe('::1');
  });
});

describe('join-by-code throttling', () => {
  it('shares one budget across all sockets of an IP', async () => {
    await boot({ joinBurstPerIp: 3, joinRatePerIp: 0.001, trustProxy: true });
    const a = await connect('10.0.0.1');
    const b = await connect('10.0.0.1');
    const other = await connect('10.0.0.9');
    await hello(a, 'Hawk');
    await hello(b, 'Wren');
    await hello(other, 'Kite');
    const attempt = async (c: TestClient) => {
      c.send({ t: 'joinLobby', code: 'ZZZZZZ' });
      return (await c.next('error')).code;
    };
    expect(await attempt(a)).toBe('not-found');
    expect(await attempt(b)).toBe('not-found');
    expect(await attempt(a)).toBe('not-found');
    expect(await attempt(b)).toBe('rate-limit');
    expect(await attempt(a)).toBe('rate-limit');
    // A fresh socket from the same IP does not get a fresh budget.
    const c = await connect('10.0.0.1');
    await hello(c, 'Lark');
    expect(await attempt(c)).toBe('rate-limit');
    // Other addresses are unaffected.
    expect(await attempt(other)).toBe('not-found');
  });

  it('refills over time and prunes idle buckets', async () => {
    await boot({ joinBurstPerIp: 1, joinRatePerIp: 20, trustProxy: true, heartbeatMs: 50 });
    const a = await connect('10.0.0.1');
    await hello(a);
    a.send({ t: 'joinLobby', code: 'ZZZZZZ' });
    expect((await a.next('error')).code).toBe('not-found');
    a.send({ t: 'joinLobby', code: 'ZZZZZZ' });
    expect((await a.next('error')).code).toBe('rate-limit');
    await new Promise((r) => setTimeout(r, 100));
    a.send({ t: 'joinLobby', code: 'ZZZZZZ' });
    expect((await a.next('error')).code).toBe('not-found');
    expect(internals().joinBuckets.size).toBe(1);
    a.ws.close();
    await expect.poll(() => internals().joinBuckets.size, { timeout: 2000 }).toBe(0);
  });
});
