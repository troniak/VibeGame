import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { GameServer } from '../server/src/net/GameServer';
import { publicPlayerId } from '../server/src/lobby/identity';
import { BTN_MASK, MAX_INPUT_BATCH, parseClientMessage } from '../server/src/net/validate';
import type { BotBrain, MatchApi, MatchOptions, MatchOutput } from '../server/src/contracts';
import {
  DEFAULT_LOBBY_CONFIG, PROTOCOL_VERSION, QUICK_PLAY_COUNTDOWN, QUICK_PLAY_SIZE, TICK_RATE,
  type MatchResult, type MatchStart, type PlayerInput, type ServerMessage, type Snapshot,
} from '../shared/src/protocol';

// ---------- fakes ----------

class FakeMatch implements MatchApi {
  spectate(): void {}
  moveSpectator(): void {}
  readonly id: string;
  tick = 0;
  finished = false;
  inputs: { playerId: string; inputs: PlayerInput[] }[] = [];
  disconnected: string[] = [];
  /** Finish on this tick (null = never). */
  endAt: number | null = null;

  constructor(readonly opts: MatchOptions) {
    this.id = opts.matchId;
  }

  private humans(): string[] {
    return this.opts.players.filter((p) => !p.bot && !this.disconnected.includes(p.id)).map((p) => p.id);
  }

  startFor(playerId: string): MatchStart {
    const me = this.opts.players.find((p) => p.id === playerId)!;
    return {
      matchId: this.id, island: { seed: this.opts.seed } as unknown as MatchStart['island'], config: this.opts.config,
      selfId: playerId, team: me.team, tick: this.tick, tickRate: TICK_RATE, lootCount: 0, players: this.opts.players,
      plane: { ax: -500, az: 0, bx: 500, bz: 0, altitude: 450, speed: 32, duration: 31.25, doorsOpen: 3, ejectAt: 28, yaw: Math.PI / 2 },
    };
  }

  pushInputs(playerId: string, inputs: PlayerInput[]): void {
    this.inputs.push({ playerId, inputs });
  }

  disconnect(playerId: string): void {
    this.disconnected.push(playerId);
  }

  step(): MatchOutput {
    this.tick++;
    const snapshots = this.humans().map((playerId) => ({ playerId, snap: { tick: this.tick, time: 0 } as unknown as Snapshot }));
    let results: MatchOutput['results'] = null;
    if (this.endAt !== null && this.tick >= this.endAt && !this.finished) {
      this.finished = true;
      results = this.humans().map((playerId) => ({
        playerId, result: { placement: 1, kills: 0, winners: [playerId], winnerNames: ['x'], damageDealt: 0, survivalSeconds: 1 } satisfies MatchResult,
      }));
    }
    return { snapshots, results };
  }
}

const fakeBot = (id: string): BotBrain => ({
  id, think: () => ({ seq: 0, dt: 0, buttons: 0, yaw: 0, pitch: 0, slot: 0, viewTick: 0 }),
});

// ---------- ws client helper ----------

class Client {
  readonly ws: WebSocket;
  readonly inbox: ServerMessage[] = [];
  private waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  readonly closed: Promise<number>;

  constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.closed = new Promise<number>((resolve) => this.ws.once('close', (code) => resolve(code)));
    this.ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as ServerMessage;
      const i = this.waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) this.waiters.splice(i, 1)[0].resolve(msg);
      else this.inbox.push(msg);
    });
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) resolve();
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  send(msg: unknown): void {
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }

  next<T extends ServerMessage['t']>(t: T, pred: (m: Extract<ServerMessage, { t: T }>) => boolean = () => true, ms = 2000): Promise<Extract<ServerMessage, { t: T }>> {
    const match = (m: ServerMessage) => m.t === t && pred(m as Extract<ServerMessage, { t: T }>);
    const i = this.inbox.findIndex(match);
    if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0] as Extract<ServerMessage, { t: T }>);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${t}`)), ms);
      this.waiters.push({ pred: match, resolve: (m) => { clearTimeout(timer); resolve(m as Extract<ServerMessage, { t: T }>); } });
    });
  }
}

const ID_A = 'guest_aaaaaaaaaaaaaaaa';
const ID_B = 'guest_bbbbbbbbbbbbbbbb';

describe('parseClientMessage', () => {
  const input = { seq: 1, dt: 1 / 60, buttons: 1, yaw: 0.5, pitch: -0.1, slot: 0, viewTick: 10 };

  it('accepts every valid variant', () => {
    expect(parseClientMessage(JSON.stringify({ t: 'hello', v: 1, id: ID_A, name: 'Hawk' }))).toEqual({ t: 'hello', v: 1, id: ID_A, name: 'Hawk' });
    expect(parseClientMessage('{"t":"ping","at":12.5}')).toEqual({ t: 'ping', at: 12.5 });
    expect(parseClientMessage('{"t":"setCallsign","name":"  Night  Owl  "}')).toEqual({ t: 'setCallsign', name: 'Night Owl' });
    expect(parseClientMessage('{"t":"quickPlay","mode":"duos"}')).toEqual({ t: 'quickPlay', mode: 'duos' });
    expect(parseClientMessage('{"t":"quickPlay","mode":"solo","hallRoom":"ABC234"}')).toEqual({ t: 'quickPlay', mode: 'solo', hallRoom: 'ABC234' });
    expect(parseClientMessage(JSON.stringify({ t: 'createLobby', config: DEFAULT_LOBBY_CONFIG }))).toEqual({ t: 'createLobby', config: DEFAULT_LOBBY_CONFIG });
    expect(parseClientMessage(JSON.stringify({ t: 'updateLobby', config: DEFAULT_LOBBY_CONFIG }))?.t).toBe('updateLobby');
    expect(parseClientMessage('{"t":"joinLobby","code":"ABC234"}')).toEqual({ t: 'joinLobby', code: 'ABC234' });
    for (const t of ['listLobbies', 'startLobby', 'leaveLobby', 'leaveMatch']) expect(parseClientMessage(JSON.stringify({ t }))).toEqual({ t });
    expect(parseClientMessage(JSON.stringify({ t: 'input', inputs: [input, { ...input, seq: 2, buttons: BTN_MASK, slot: 1 }] }))?.t).toBe('input');
  });

  it('accepts spectator messages and rejects bad ones', () => {
    for (const view of ['next', 'prev', 'free']) expect(parseClientMessage(JSON.stringify({ t: 'spectate', view }))).toEqual({ t: 'spectate', view });
    expect(parseClientMessage('{"t":"spectateMove","x":10.5,"z":-3}')).toEqual({ t: 'spectateMove', x: 10.5, z: -3 });
    for (const raw of ['{"t":"spectate"}', '{"t":"spectate","view":"me"}', '{"t":"spectateMove","x":1}', '{"t":"spectateMove","x":1e9,"z":0}']) expect(parseClientMessage(raw)).toBeNull();
  });

  it('strips unknown keys', () => {
    expect(parseClientMessage(JSON.stringify({ t: 'ping', at: 1, evil: true }))).toEqual({ t: 'ping', at: 1 });
    const m = parseClientMessage(JSON.stringify({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, extra: 1 } }));
    expect(m && 'config' in m ? Object.keys(m.config).sort() : []).toEqual(Object.keys(DEFAULT_LOBBY_CONFIG).sort());
  });

  it('rejects malformed messages', () => {
    const bad = [
      'not json', '[]', 'null', '{"t":"nope"}', '{"at":1}', '{"t":"ping","at":"1"}', '{"t":"ping"}',
      '{"t":"setCallsign","name":"ab"}', '{"t":"setCallsign","name":"bad<name>"}', '{"t":"setCallsign","name":123}',
      '{"t":"quickPlay","mode":"squads"}', '{"t":"joinLobby","code":""}', `{"t":"joinLobby","code":"${'A'.repeat(17)}"}`,
      '{"t":"quickPlay","mode":"solo","hallRoom":""}', '{"t":"quickPlay","mode":"solo","hallRoom":"abc234"}',
      '{"t":"quickPlay","mode":"solo","hallRoom":"ABC2345"}', '{"t":"quickPlay","mode":"solo","hallRoom":123456}',
      JSON.stringify({ t: 'hello', v: '1', id: ID_A, name: 'Hawk' }), JSON.stringify({ t: 'hello', v: 1, id: 'x'.repeat(65), name: 'Hawk' }),
      JSON.stringify({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 12 } }),
      JSON.stringify({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, stormSpeed: 'warp' } }),
      JSON.stringify({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, bots: 'yes' } }),
      JSON.stringify({ t: 'input', inputs: {} }),
      JSON.stringify({ t: 'input', inputs: Array.from({ length: MAX_INPUT_BATCH + 1 }, (_, i) => ({ ...input, seq: i })) }),
      JSON.stringify({ t: 'input', inputs: [{ ...input, slot: 2 }] }),
      JSON.stringify({ t: 'input', inputs: [{ ...input, buttons: BTN_MASK + 1 }] }),
      JSON.stringify({ t: 'input', inputs: [{ ...input, buttons: -1 }] }),
      JSON.stringify({ t: 'input', inputs: [{ ...input, seq: 1.5 }] }),
      JSON.stringify({ t: 'input', inputs: [{ ...input, dt: -0.1 }] }),
      JSON.stringify({ t: 'input', inputs: [{ ...input, viewTick: undefined }] }),
      '{"t":"input","inputs":[{"seq":1,"dt":0.01,"buttons":0,"yaw":1e999,"pitch":0,"slot":0,"viewTick":0}]}',
      JSON.stringify({ t: 'ping', at: 1, pad: 'x'.repeat(17 * 1024) }),
    ];
    for (const raw of bad) expect(parseClientMessage(raw), raw.slice(0, 80)).toBeNull();
  });
});

describe('GameServer', () => {
  let server: GameServer;
  let port: number;
  let matches: FakeMatch[];
  const clients: Client[] = [];

  async function connect(): Promise<Client> {
    const c = new Client(port);
    clients.push(c);
    await c.opened();
    return c;
  }

  async function hello(id: string, name: string): Promise<{ c: Client; name: string }> {
    const c = await connect();
    c.send({ t: 'hello', v: PROTOCOL_VERSION, id, name });
    const w = await c.next('welcome');
    expect(w.id).toBe(publicPlayerId(id));
    return { c, name: w.name };
  }

  beforeEach(async () => {
    matches = [];
    server = new GameServer({
      port: 0,
      matchFactory: (opts) => {
        const m = new FakeMatch(opts);
        matches.push(m);
        return m;
      },
      botFactory: fakeBot,
      matchLingerMs: 100,
    });
    port = await server.start();
    expect(port).toBeGreaterThan(0);
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await server.stop();
  });

  it('welcomes a hello and answers ping', async () => {
    const { c, name } = await hello(ID_A, 'Hawk');
    expect(name).toBe('Hawk');
    c.send({ t: 'ping', at: 42 });
    const pong = await c.next('pong');
    expect(pong.at).toBe(42);
    expect(typeof pong.time).toBe('number');
  });

  it('gives connected players unique names', async () => {
    await hello(ID_A, 'Hawk');
    const b = await hello(ID_B, 'Hawk');
    expect(b.name).not.toBe('Hawk');
    expect(b.name.startsWith('Hawk')).toBe(true);
  });

  it('renames a queued player for their friends without leaving or resetting the queue', async () => {
    const a = await hello(ID_A, 'Hawk');
    const b = await hello(ID_B, 'Moss');
    a.c.send({ t: 'quickPlay', mode: 'duos', hallRoom: 'ABC234' });
    const first = (await a.c.next('lobby')).lobby;
    b.c.send({ t: 'quickPlay', mode: 'duos', hallRoom: 'ABC234' });
    await a.c.next('lobby', m => m.lobby.members.length === 2);
    await b.c.next('lobby', m => m.lobby.members.length === 2);
    a.c.send({ t: 'setCallsign', name: 'Night Owl' });
    expect((await a.c.next('callsign')).name).toBe('Night Owl');
    const mine = (await a.c.next('lobby', m => m.lobby.members.some(p => p.name === 'Night Owl'))).lobby;
    const peer = (await b.c.next('lobby', m => m.lobby.members.some(p => p.name === 'Night Owl'))).lobby;
    expect(mine.id).toBe(first.id);expect(peer.id).toBe(first.id);
    expect(mine.members[0].id).toBe(publicPlayerId(ID_A));
    expect(mine.members[0].team).toBe(first.members[0].team);
    expect(mine.hallRoom).toBe('ABC234');expect(mine.countdown).toBeLessThanOrEqual(first.countdown!);
    expect(mine.config.maxPlayers).toBe(25);expect(server.health().players).toBe(2);
    a.c.send({ t: 'setCallsign', name: 'Moss' });
    expect((await a.c.next('callsign')).name).toBe('Moss#2');
  });

  it('does not change names or interrupt an active match', async () => {
    const { c } = await hello(ID_A, 'Hawk');
    c.send({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 10, visibility: 'private' } });
    await c.next('lobby');c.send({ t: 'startLobby' });
    await c.next('matchStart');
    c.send({ t: 'setCallsign', name: 'New Name' });
    expect((await c.next('error')).code).toBe('in-match');
    expect(matches[0].disconnected).toEqual([]);
    expect(matches[0].opts.players.find(p => p.id === publicPlayerId(ID_A))?.name).toBe('Hawk');
  });

  it('rejects messages before hello, bad hellos, versions and bad JSON', async () => {
    const c = await connect();
    c.send({ t: 'listLobbies' });
    expect((await c.next('error')).code).toBe('bad-hello');
    c.send({ t: 'hello', v: PROTOCOL_VERSION + 1, id: ID_A, name: 'Hawk' });
    expect((await c.next('error')).code).toBe('version');
    c.send({ t: 'hello', v: PROTOCOL_VERSION, id: 'short', name: 'Hawk' });
    expect((await c.next('error')).code).toBe('bad-hello');
    c.send('{oops');
    expect((await c.next('error')).code).toBe('bad-message');
    c.send({ t: 'hello', v: PROTOCOL_VERSION, id: ID_A, name: 'Hawk' });
    await c.next('welcome');
    c.send('{"t":"input","inputs":"lots"}');
    expect((await c.next('error')).code).toBe('bad-message');
  });

  it('closes the older socket when the same id connects again', async () => {
    const first = await hello(ID_A, 'Hawk');
    const second = await hello(ID_A, 'Hawk');
    expect(second.name).toBe('Hawk');
    await first.c.closed;
    second.c.send({ t: 'ping', at: 1 });
    await second.c.next('pong');
  });

  it('runs a custom lobby through a match to matchEnd', async () => {
    const a = await hello(ID_A, 'Hawk');
    const b = await hello(ID_B, 'Moss');
    a.c.send({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 10, visibility: 'private' } });
    const created = (await a.c.next('lobby')).lobby;
    expect(created.kind).toBe('custom');

    b.c.send({ t: 'joinLobby', code: created.code.toLowerCase() });
    await b.c.next('lobby', (m) => m.lobby.members.length === 2);
    await a.c.next('lobby', (m) => m.lobby.members.length === 2);

    // Only the host may start.
    b.c.send({ t: 'startLobby' });
    expect((await b.c.next('error')).code).toBe('not-host');

    a.c.send({ t: 'startLobby' });
    const [sa, sb] = await Promise.all([a.c.next('matchStart'), b.c.next('matchStart')]);
    expect(sa.start.selfId).toBe(publicPlayerId(ID_A));
    expect(sb.start.selfId).toBe(publicPlayerId(ID_B));
    expect(sa.start.matchId).toBe(sb.start.matchId);
    expect(matches).toHaveLength(1);
    const match = matches[0];
    const bots = match.opts.players.filter((p) => p.bot);
    expect(bots).toHaveLength(8);
    expect(match.opts.players.filter((p) => !p.bot).map((p) => p.id).sort()).toEqual([publicPlayerId(ID_A), publicPlayerId(ID_B)].sort());
    expect(Number.isInteger(match.opts.seed)).toBe(true);

    // Snapshots flow at the tick rate.
    const s1 = await a.c.next('snapshot');
    const s2 = await a.c.next('snapshot', (m) => m.snap.tick > s1.snap.tick);
    expect(s2.snap.tick).toBeGreaterThan(s1.snap.tick);
    await b.c.next('snapshot');

    // Lobby actions are refused while in a match.
    a.c.send({ t: 'quickPlay', mode: 'solo' });
    expect((await a.c.next('error')).code).toBe('in-match');

    // Inputs reach the match.
    const input: PlayerInput = { seq: 7, dt: 1 / 60, buttons: 1, yaw: 0, pitch: 0, slot: 0, viewTick: 1 };
    a.c.send({ t: 'input', inputs: [input] });
    await expect.poll(() => match.inputs.length).toBe(1);
    expect(match.inputs[0]).toEqual({ playerId: publicPlayerId(ID_A), inputs: [input] });

    match.endAt = match.tick + 2;
    const [ea, eb] = await Promise.all([a.c.next('matchEnd'), b.c.next('matchEnd')]);
    expect(ea.result.placement).toBe(1);
    expect(eb.result.winners).toEqual([publicPlayerId(ID_B)]);
    // Play Again: a finished match (still lingering) does not block queueing again.
    a.c.send({ t: 'quickPlay', mode: 'solo' });
    expect((await a.c.next('lobby')).lobby.kind).toBe('quickplay');
    // Dropped after the linger time.
    await expect.poll(() => server.health().matches, { timeout: 2000 }).toBe(0);
  });

  it('routes friends from the same hall into one match and isolates another hall over real sockets', async () => {
    await server.stop();
    let now = Date.now();
    server = new GameServer({
      port: 0, clock: { now: () => now },
      matchFactory: opts => { const match = new FakeMatch(opts); matches.push(match); return match; },
      botFactory: fakeBot,
    });
    port = await server.start();
    const a = (await hello(ID_A, 'Hall Alice')).c;
    const b = (await hello(ID_B, 'Hall Bob')).c;
    const other = (await hello('guest_otherhall_000001', 'Other hall')).c;
    a.send({ t: 'quickPlay', mode: 'solo', hallRoom: 'ABC234' });
    const av = (await a.next('lobby')).lobby;
    b.send({ t: 'quickPlay', mode: 'solo', hallRoom: 'ABC234' });
    const bv = (await b.next('lobby')).lobby;
    other.send({ t: 'quickPlay', mode: 'solo', hallRoom: 'DEF567' });
    const ov = (await other.next('lobby')).lobby;
    expect(bv.id).toBe(av.id); expect(ov.id).not.toBe(av.id);
    expect(bv.hallRoom).toBe('ABC234'); expect(bv.members).toHaveLength(2);
    expect(matches).toHaveLength(0);
    now += 29_000;
    await a.next('lobby', m => m.lobby.countdown === 1);
    expect(matches).toHaveLength(0);
    now += 1000;
    const [sa, sb, so] = await Promise.all([a.next('matchStart'), b.next('matchStart'), other.next('matchStart')]);
    expect(sa.start.matchId).toBe(sb.start.matchId);
    expect(sa.start.matchId).not.toBe(so.start.matchId);
    expect(sa.start.players.filter(p => !p.bot)).toHaveLength(2);
    expect(sa.start.players.filter(p => p.bot)).toHaveLength(QUICK_PLAY_SIZE - 2);
    expect(so.start.players.filter(p => !p.bot)).toHaveLength(1);
    expect(sa.start.config.maxPlayers).toBe(QUICK_PLAY_SIZE);
    a.send({ t: 'input', inputs: [{ seq: 1, dt: 1 / 30, buttons: 1, yaw: 0, pitch: 0, slot: 0, viewTick: 1 }] });
    const together = matches.find(m => m.id === sa.start.matchId)!;
    await expect.poll(() => together.inputs.length).toBe(1);
    expect(matches.find(m => m.id === so.start.matchId)!.inputs).toHaveLength(0);
  }, 10_000);

  it('disconnects players from their match on leaveMatch and socket close', async () => {
    const a = await hello(ID_A, 'Hawk');
    const b = await hello(ID_B, 'Moss');
    a.c.send({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, bots: false } });
    const code = (await a.c.next('lobby')).lobby.code;
    b.c.send({ t: 'joinLobby', code });
    await b.c.next('lobby');
    a.c.send({ t: 'startLobby' });
    await Promise.all([a.c.next('matchStart'), b.c.next('matchStart')]);
    const match = matches[0];
    expect(match.opts.players).toHaveLength(2);

    b.c.send({ t: 'leaveMatch' });
    await expect.poll(() => match.disconnected).toEqual([publicPlayerId(ID_B)]);
    a.c.ws.close();
    await expect.poll(() => match.disconnected).toEqual([publicPlayerId(ID_B), publicPlayerId(ID_A)]);
    await expect.poll(() => server.health().players).toBe(1);
  });

  it('keeps a full public match running while overflow gets a separate bot-filled match', async () => {
    await server.stop();
    let now = Date.now();
    server = new GameServer({
      port: 0, clock: { now: () => now }, maxConnectionsPerIp: QUICK_PLAY_SIZE + 5,
      matchFactory: opts => { const match = new FakeMatch(opts); matches.push(match); return match; },
      botFactory: fakeBot,
    });
    port = await server.start();
    const joined: Client[] = [];
    for (let i = 0; i <= QUICK_PLAY_SIZE; i++) {
      const { c } = await hello(`queue_guest_${String(i).padStart(8, '0')}`, `Queue ${i}`);
      joined.push(c);
      c.send({ t: 'quickPlay', mode: 'solo' });
      await c.next('lobby');
    }
    const starts = await Promise.all(joined.slice(0, QUICK_PLAY_SIZE).map(c => c.next('matchStart')));
    expect(new Set(starts.map(m => m.start.matchId)).size).toBe(1);
    expect(matches).toHaveLength(1);
    expect(matches[0].opts.players).toHaveLength(QUICK_PLAY_SIZE);
    expect(matches[0].opts.players.every(p => !p.bot)).toBe(true);
    now += (QUICK_PLAY_COUNTDOWN - 1) * 1000;
    await joined[QUICK_PLAY_SIZE].next('lobby', m => m.lobby.countdown === 1);
    expect(matches).toHaveLength(1);
    now += 1000;
    const overflow = await joined[QUICK_PLAY_SIZE].next('matchStart');
    expect(overflow.start.matchId).not.toBe(starts[0].start.matchId);
    expect(overflow.start.players).toHaveLength(QUICK_PLAY_SIZE);
    expect(overflow.start.players.filter(p => p.bot)).toHaveLength(QUICK_PLAY_SIZE - 1);
    joined[0].send({ t: 'input', inputs: [{ seq: 1, dt: 1 / 30, buttons: 1, yaw: 0, pitch: 0, slot: 0, viewTick: 1 }] });
    await expect.poll(() => matches[0].inputs.length).toBe(1);
    expect(matches[1].inputs).toHaveLength(0);
  }, 10_000);

  it('serves /health', async () => {
    await hello(ID_A, 'Hawk');
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, players: 1, lobbies: 0, matches: 0 });
    expect((await fetch(`http://127.0.0.1:${port}/nope`)).status).toBe(404);
  });

  it('rate-limits floods and closes abusive sockets', async () => {
    const { c } = await hello(ID_A, 'Hawk');
    for (let i = 0; i < 400; i++) c.send({ t: 'ping', at: i });
    expect((await c.next('error')).code).toBe('rate-limit');
    expect(await c.closed).toBe(1008);
    const pongs = c.inbox.filter((m) => m.t === 'pong').length;
    expect(pongs).toBeGreaterThan(50);
    expect(pongs).toBeLessThan(200);
  });
});
