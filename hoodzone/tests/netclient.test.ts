import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIsland, DEFAULT_ISLAND } from '../shared/src/island';
import { createMoveState, stepMove } from '../shared/src/movement';
import {
  BTN, CALLSIGN_RE, PLAYER_ID_RE, PROTOCOL_VERSION,
  type EntitySnap, type MoveOptions, type MoveState, type PlayerInput, type SelfSnap, type ServerMessage, type Snapshot,
} from '../shared/src/protocol';
import { IDENTITY_KEY, isValidCallsign, loadIdentity, saveCallsign } from '../client/src/net/identity';
import { resolveServerUrl } from '../client/src/net/serverUrl';
import { NetClient, type WebSocketLike } from '../client/src/net/NetClient';
import { HARD_SNAP_DISTANCE, MAX_PENDING_INPUTS, Predictor } from '../client/src/net/prediction';
import { SnapshotBuffer } from '../client/src/net/interpolation';

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
}

// ---------------- identity ----------------
describe('identity', () => {
  it('keeps a newly chosen name for this visit when an old stored identity is read-only', () => {
    const stored = new MemoryStorage();
    const before = loadIdentity(stored);
    stored.setItem = () => { throw new Error('Storage quota'); };
    expect(saveCallsign('New Class Name', stored)).toBeNull();
    expect(loadIdentity(stored)).toEqual({ id: before.id, callsign: 'New Class Name' });
  });
  it('creates, persists and reloads a guest identity', () => {
    const s = new MemoryStorage();
    const a = loadIdentity(s);
    expect(a.id).toHaveLength(24);
    expect(PLAYER_ID_RE.test(a.id)).toBe(true);
    expect(CALLSIGN_RE.test(a.callsign)).toBe(true);
    expect(JSON.parse(s.getItem(IDENTITY_KEY)!)).toEqual(a);
    expect(loadIdentity(s)).toEqual(a);
    expect(loadIdentity(new MemoryStorage()).id).not.toBe(a.id);
  });

  it('regenerates on bad stored data', () => {
    for (const bad of ['not json', '42', 'null', '{"id":"short","callsign":"Heron12"}', '{"id":"' + 'a'.repeat(24) + '","callsign":"x"}']) {
      const s = new MemoryStorage();
      s.setItem(IDENTITY_KEY, bad);
      const id = loadIdentity(s);
      expect(PLAYER_ID_RE.test(id.id)).toBe(true);
      expect(CALLSIGN_RE.test(id.callsign)).toBe(true);
      expect(JSON.parse(s.getItem(IDENTITY_KEY)!)).toEqual(id);
    }
    // A valid id survives a bad callsign.
    const s = new MemoryStorage();
    s.setItem(IDENTITY_KEY, JSON.stringify({ id: 'b'.repeat(24), callsign: '!!' }));
    expect(loadIdentity(s).id).toBe('b'.repeat(24));
  });

  it('validates, trims and saves callsigns', () => {
    const s = new MemoryStorage();
    const before = loadIdentity(s);
    expect(saveCallsign('  Night Owl  ', s)).toBeNull();
    expect(loadIdentity(s)).toEqual({ id: before.id, callsign: 'Night Owl' });
    expect(saveCallsign('ab', s)).toMatch(/3/);
    expect(saveCallsign('a'.repeat(17), s)).toMatch(/16/);
    expect(saveCallsign('bad<name>', s)).toBeTypeOf('string');
    expect(loadIdentity(s).callsign).toBe('Night Owl');
    expect(isValidCallsign('Gull_7-x')).toBe(true);
    expect(isValidCallsign('no!')).toBe(false);
    expect(isValidCallsign(' pad ')).toBe(false);
  });
});

// ---------------- serverUrl ----------------
describe('resolveServerUrl', () => {
  const loc = (href: string) => {
    const u = new URL(href);
    return { protocol: u.protocol, host: u.host, hostname: u.hostname, search: u.search };
  };
  it('honours ?server= for ws/wss only', () => {
    expect(resolveServerUrl(loc('https://a.test/?server=wss://game.test:9000/ws'))).toBe('wss://game.test:9000/ws');
    expect(resolveServerUrl(loc('http://a.test/?server=ws://10.0.0.2:5181/ws'))).toBe('ws://10.0.0.2:5181/ws');
    expect(resolveServerUrl(loc('https://a.test/?server=https://evil.test'))).toBe('wss://a.test/ws');
  });
  it('uses the Vite proxy in dev', () => {
    expect(resolveServerUrl(loc('http://localhost:5180/'))).toBe('ws://localhost:5180/ws');
    expect(resolveServerUrl(loc('http://192.168.1.4:5180/?seed=3'))).toBe('ws://192.168.1.4:5180/ws');
  });
  it('uses wss same host on https, else port 5181', () => {
    expect(resolveServerUrl(loc('https://hoodzone.example.com/play'))).toBe('wss://hoodzone.example.com/ws');
    expect(resolveServerUrl(loc('http://example.com:8080/'))).toBe('ws://example.com:5181/ws');
    expect(resolveServerUrl(loc('http://localhost/'))).toBe('ws://localhost:5181/ws');
  });
});

// ---------------- NetClient ----------------
class FakeSocket implements WebSocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  closedByClient = false;
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  constructor(readonly url: string) { FakeSocket.instances.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closedByClient = true; this.readyState = 3; }
  // test helpers
  open() { this.readyState = 1; this.onopen?.({}); }
  recv(msg: ServerMessage) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  drop() { this.readyState = 3; this.onclose?.({ code: 1006 }); }
}

describe('NetClient', () => {
  let clock = 0;
  const identity = { id: 'x'.repeat(24), callsign: 'Heron42' };
  const make = () => new NetClient('ws://test/ws', identity, { WebSocketImpl: FakeSocket, now: () => clock });
  const latest = () => FakeSocket.instances[FakeSocket.instances.length - 1];
  beforeEach(() => { FakeSocket.instances = []; clock = 1000; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('sends hello on open and resolves on welcome', async () => {
    const c = make();
    let done = false;
    const p = c.connect().then(() => { done = true; });
    expect(c.status).toBe('connecting');
    const ws = latest();
    expect(ws.url).toBe('ws://test/ws');
    ws.open();
    expect(ws.sent[0]).toEqual({ t: 'hello', v: PROTOCOL_VERSION, id: identity.id, name: identity.callsign });
    await Promise.resolve();
    expect(done).toBe(false);
    clock += 40;
    ws.recv({ t: 'welcome', id: identity.id, name: 'Heron42', time: 50_000 });
    await p;
    expect(done).toBe(true);
    expect(c.status).toBe('online');
    // initial offset from welcome: 50000 + 20 - 1040
    expect(c.serverNow()).toBeCloseTo(50_020, 5);
    c.close();
  });

  it('dispatches typed handlers and unsubscribes', async () => {
    const c = make();
    const p = c.connect();
    const ws = latest();
    ws.open();
    ws.recv({ t: 'welcome', id: identity.id, name: 'Heron42', time: 0 });
    await p;
    const codes: string[] = [];
    const off = c.on('error', (m) => codes.push(m.code));
    let lists = 0;
    c.on('lobbyList', (m) => { lists += m.lobbies.length; });
    ws.recv({ t: 'error', code: 'full', message: 'Lobby full' });
    ws.recv({ t: 'lobbyList', lobbies: [] });
    ws.onmessage?.({ data: 'garbage{' });
    off();
    ws.recv({ t: 'error', code: 'not-found', message: '' });
    expect(codes).toEqual(['full']);
    expect(lists).toBe(0);
    expect(c.send({ t: 'listLobbies' })).toBe(true);
    expect(ws.sent).toContainEqual({ t: 'listLobbies' });
    c.close();
  });

  it('pings every 2 s and smooths RTT and clock offset', async () => {
    const c = make();
    const p = c.connect();
    const ws = latest();
    ws.open();
    ws.recv({ t: 'welcome', id: identity.id, name: 'Heron42', time: 0 });
    await p;
    const pings = () => ws.sent.filter((m) => (m as { t: string }).t === 'ping').length;
    expect(pings()).toBe(1);
    vi.advanceTimersByTime(2000);
    expect(pings()).toBe(2);
    vi.advanceTimersByTime(4000);
    expect(pings()).toBe(4);

    // Server clock is exactly local + 10000, one-way latency 30 ms.
    const OFFSET = 10_000;
    const exchange = (up: number, down: number) => {
      const at = clock;
      clock += up;
      const time = clock + OFFSET;
      clock += down;
      c.onPong({ at, time });
    };
    exchange(30, 30);
    expect(c.rttMs).toBe(60);
    expect(c.serverNow() - clock).toBeCloseTo(OFFSET, 5);
    for (let i = 0; i < 8; i++) exchange(30, 30);
    expect(c.rttMs).toBeCloseTo(60, 5);
    // One huge asymmetric outlier barely moves the offset and the RTT is clamped.
    exchange(30, 900);
    expect(Math.abs(c.serverNow() - clock - OFFSET)).toBeLessThan(5);
    expect(c.rttMs).toBeLessThan(120);
    c.close();
  });

  it('reconnects with backoff before a match, re-sending hello', async () => {
    const c = make();
    const p = c.connect();
    latest().open();
    latest().recv({ t: 'welcome', id: identity.id, name: 'Heron42', time: 0 });
    await p;
    latest().drop();
    expect(c.status).toBe('connecting');
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(499);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    latest().drop(); // failed attempt → 1000 ms
    vi.advanceTimersByTime(999);
    expect(FakeSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(3);
    latest().open();
    expect(latest().sent[0]).toMatchObject({ t: 'hello' });
    latest().recv({ t: 'welcome', id: identity.id, name: 'Heron42', time: 0 });
    expect(c.status).toBe('online');
    c.close();
  });

  it('does not reconnect after a drop during a match', async () => {
    const c = make();
    const p = c.connect();
    latest().open();
    latest().recv({ t: 'welcome', id: identity.id, name: 'Heron42', time: 0 });
    await p;
    latest().recv({ t: 'matchStart', start: {} as never });
    latest().drop();
    expect(c.status).toBe('offline');
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('close() stops reconnects and rejects a pending connect', async () => {
    const c = make();
    const p = c.connect();
    latest().drop();
    c.close();
    await expect(p).rejects.toThrow();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(c.status).toBe('offline');

    const c2 = make();
    const p2 = c2.connect();
    latest().open();
    latest().recv({ t: 'welcome', id: identity.id, name: 'Heron42', time: 0 });
    await p2;
    const ws = latest();
    c2.close();
    expect(ws.closedByClient).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a version error before welcome rejects and does not retry', async () => {
    const c = make();
    const p = c.connect();
    latest().open();
    latest().recv({ t: 'error', code: 'version', message: 'Update your client' });
    await expect(p).rejects.toThrow('Update your client');
    latest().drop();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(c.status).toBe('offline');
  });
});

// ---------------- Predictor ----------------
const island = createIsland(DEFAULT_ISLAND);
const spawn = island.pois[0];
const OPTS: MoveOptions = { ads: false, speedScale: 1, canSprint: true };
const cloneMove = (s: MoveState): MoveState => ({ ...s, vault: s.vault ? { ...s.vault } : null });

function inputAt(i: number): Omit<PlayerInput, 'seq'> {
  const buttons = BTN.forward | (i % 40 < 20 ? BTN.sprint : BTN.right) | (i === 30 ? BTN.jump : 0);
  return { dt: 1 / 60, buttons, yaw: 0.3 + i * 0.01, pitch: 0, slot: 0, viewTick: 0 };
}

describe('Predictor', () => {
  it('matches a pure stepMove run without server corrections', () => {
    const start = createMoveState(island, spawn.x, spawn.z);
    const pred = new Predictor(island, start);
    const ref = cloneMove(start);
    for (let i = 0; i < 90; i++) {
      const input = pred.createInput(inputAt(i), OPTS);
      expect(input.seq).toBe(i + 1);
      stepMove(island, ref, input, OPTS);
    }
    expect(pred.state).toEqual(ref);
    expect(pred.pendingCount).toBe(90);
  });

  it('reconcile drops acked inputs and replays pending ones from the server state', () => {
    const start = createMoveState(island, spawn.x, spawn.z);
    const pred = new Predictor(island, start);
    const inputs = Array.from({ length: 30 }, (_, i) => pred.createInput(inputAt(i), OPTS));
    // Server applied the first 10 but has the player 0.5 m further east.
    const server = cloneMove(start);
    for (const inp of inputs.slice(0, 10)) stepMove(island, server, inp, OPTS);
    server.x += 0.5;
    const self = { ack: 10, move: cloneMove(server) } as SelfSnap;
    const expected = cloneMove(server);
    for (const inp of inputs.slice(10)) stepMove(island, expected, inp, OPTS);

    const visualBefore = pred.renderPosition();
    pred.reconcile(self, OPTS);
    expect(pred.lastAck).toBe(10);
    expect(pred.pendingCount).toBe(20);
    expect(pred.state.x).toBeCloseTo(expected.x, 9);
    expect(pred.state.z).toBeCloseTo(expected.z, 9);
    // No visual pop: rendered position is unchanged right after the correction.
    const visualAfter = pred.renderPosition();
    expect(visualAfter.x).toBeCloseTo(visualBefore.x, 9);
    expect(visualAfter.z).toBeCloseTo(visualBefore.z, 9);
    expect(Math.hypot(pred.renderOffset.x, pred.renderOffset.z)).toBeGreaterThan(0.1);

    // Ack everything: nothing pending, state equals server state.
    const all = cloneMove(server);
    for (const inp of inputs.slice(10)) stepMove(island, all, inp, OPTS);
    pred.reconcile({ ack: 30, move: all } as SelfSnap, OPTS);
    expect(pred.pendingCount).toBe(0);
    expect(pred.state.x).toBe(all.x);
    // Stale snapshots are ignored.
    pred.reconcile({ ack: 5, move: start } as SelfSnap, OPTS);
    expect(pred.lastAck).toBe(30);
    expect(pred.state.x).toBe(all.x);
  });

  it('decays the visual offset over ~100 ms and hard-snaps big errors', () => {
    const start = createMoveState(island, spawn.x, spawn.z);
    const pred = new Predictor(island, start);
    pred.createInput(inputAt(0), OPTS);
    const server = cloneMove(start);
    server.x += 1;
    pred.reconcile({ ack: 1, move: server } as SelfSnap, OPTS);
    const o0 = Math.abs(pred.renderOffset.x);
    expect(o0).toBeGreaterThan(0.5);
    pred.update(0.1);
    expect(Math.abs(pred.renderOffset.x)).toBeCloseTo(o0 * Math.exp(-1), 6);
    for (let i = 0; i < 30; i++) pred.update(1 / 60);
    expect(Math.abs(pred.renderOffset.x)).toBeLessThan(0.01);

    const far = cloneMove(server);
    far.x += HARD_SNAP_DISTANCE + 2;
    pred.reconcile({ ack: 1, move: far } as SelfSnap, OPTS);
    expect(pred.renderOffset).toEqual({ x: 0, y: 0, z: 0 });
    expect(pred.renderPosition().x).toBe(far.x);
  });

  it('caps pending inputs', () => {
    const pred = new Predictor(island, createMoveState(island, spawn.x, spawn.z));
    for (let i = 0; i < MAX_PENDING_INPUTS + 30; i++) pred.createInput(inputAt(i), OPTS);
    expect(pred.pendingCount).toBe(MAX_PENDING_INPUTS);
  });
});

// ---------------- SnapshotBuffer ----------------
function ent(id: string, x: number, yaw = 0, extra: Partial<EntitySnap> = {}): EntitySnap {
  return {
    id, name: id, team: 1, x, y: 0, z: 0, yaw, pitch: 0, crouching: false, life: 'alive', weapon: null, rarity: null,
    fired: false, hp: null, armor: null, downedHp: null, air: null, ...extra,
  };
}
const snap = (tick: number, entities: EntitySnap[]): Snapshot => ({ tick, time: tick * 100, entities } as Snapshot);

describe('SnapshotBuffer', () => {
  it('interpolates positions at the midpoint and takes discrete fields from the newer snapshot', () => {
    const b = new SnapshotBuffer();
    b.push(snap(10, [ent('a', 0, 0, { fired: false, crouching: false })]));
    b.push(snap(11, [ent('a', 10, 0, { fired: true, crouching: true, life: 'downed' })]));
    const s = b.sample(1050);
    expect(s.entities[0].x).toBeCloseTo(5);
    expect(s.entities[0]).toMatchObject({ fired: true, crouching: true, life: 'downed' });
    expect(s.viewTick).toBe(10);
  });

  it('interpolates yaw along the shortest arc', () => {
    const b = new SnapshotBuffer();
    b.push(snap(1, [ent('a', 0, Math.PI - 0.1)]));
    b.push(snap(2, [ent('a', 0, -Math.PI + 0.1)]));
    const yaw = b.sample(150).entities[0].yaw;
    expect(Math.abs(Math.abs(yaw) - Math.PI)).toBeLessThan(1e-9);
  });

  it('extrapolates at most 100 ms past the newest snapshot, then holds', () => {
    const b = new SnapshotBuffer();
    b.push(snap(1, [ent('a', 0)]));
    b.push(snap(2, [ent('a', 1)])); // 1 m per 100 ms
    expect(b.sample(250).entities[0].x).toBeCloseTo(1.5);
    expect(b.sample(300).entities[0].x).toBeCloseTo(2);
    expect(b.sample(900).entities[0].x).toBeCloseTo(2);
    expect(b.sample(900).viewTick).toBe(2);
  });

  it('handles entities appearing and disappearing', () => {
    const b = new SnapshotBuffer();
    b.push(snap(1, [ent('a', 0), ent('gone', 3)]));
    b.push(snap(2, [ent('a', 2), ent('new', 7)]));
    const ids = b.sample(150).entities.map((e) => e.id).sort();
    expect(ids).toEqual(['a', 'new']);
    expect(b.sample(150).entities.find((e) => e.id === 'new')!.x).toBe(7);
    expect(b.sample(50).entities.map((e) => e.id).sort()).toEqual(['a', 'gone']);
  });

  it('reports viewTick and keeps about 1 s of snapshots', () => {
    const b = new SnapshotBuffer();
    for (let t = 1; t <= 40; t++) b.push(snap(t, [ent('a', t)]));
    b.push(snap(20, [ent('a', 999)])); // out-of-order duplicate ignored
    expect(b.size).toBeLessThanOrEqual(12);
    expect(b.sample(3550).viewTick).toBe(35);
    expect(b.sample(3550).entities[0].x).toBeCloseTo(35.5);
    expect(new SnapshotBuffer().sample(0)).toEqual({ entities: [], viewTick: 0 });
  });
});
