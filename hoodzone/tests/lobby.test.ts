import { beforeEach, describe, expect, it } from 'vitest';
import {
  CALLSIGN_RE, DEFAULT_LOBBY_CONFIG, INVITE_ALPHABET, PLAYER_ID_RE, PROTOCOL_VERSION, QUICK_PLAY_COUNTDOWN, QUICK_PLAY_SIZE,
  type LobbyConfig, type LobbyView,
} from '../shared/src/protocol';
import type { LaunchPlan, LobbyEvents } from '../server/src/contracts';
import { LobbyError, LobbyManager } from '../server/src/lobby/LobbyManager';
import { uniqueName, validateHello } from '../server/src/lobby/identity';
import { BOT_NAMES } from '../server/src/lobby/names';

class FakeClock { t = 1_000_000; now(): number { return this.t; } advance(s: number): void { this.t += s * 1000; } }

class Recorder implements LobbyEvents {
  views: LobbyView[] = [];
  left: [string, string][] = [];
  launches: LaunchPlan[] = [];
  lobbyChanged(view: LobbyView): void { this.views.push(view); }
  memberLeft(playerId: string, lobbyId: string): void { this.left.push([playerId, lobbyId]); }
  launch(plan: LaunchPlan): void { this.launches.push(plan); }
}

const guest = (n: number) => ({ id: `player-${String(n).padStart(10, '0')}`, name: `Player ${n}` });
const custom = (over: Partial<LobbyConfig> = {}): LobbyConfig => ({ ...DEFAULT_LOBBY_CONFIG, ...over });

function seqRng(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length];
}

function expectError(fn: () => unknown, code: string): void {
  try { fn(); } catch (e) {
    expect(e).toBeInstanceOf(LobbyError);
    expect((e as LobbyError).code).toBe(code);
    return;
  }
  throw new Error(`expected LobbyError(${code})`);
}

let clock: FakeClock;
let ev: Recorder;
let lm: LobbyManager;
beforeEach(() => {
  clock = new FakeClock();
  ev = new Recorder();
  lm = new LobbyManager(ev, clock);
});

describe('quick play', () => {
  it('counts down from the first human and launches with bot fill', () => {
    const v = lm.quickPlay(guest(1), 'solo');
    expect(v.kind).toBe('quickplay');
    expect(v.countdown).toBe(QUICK_PLAY_COUNTDOWN);
    expect(v.config).toMatchObject({ maxPlayers: QUICK_PLAY_SIZE, bots: true, stormSpeed: 'normal', gulag: true, visibility: 'public' });
    expect(v.members[0].host).toBe(false);
    const again = lm.quickPlay(guest(2), 'solo');
    expect(again.id).toBe(v.id);

    const before = ev.views.length;
    clock.advance(0.3); lm.tick();
    expect(ev.views.length).toBe(before); // same displayed second
    clock.advance(0.8); lm.tick();
    expect(ev.views.length).toBe(before + 1);
    expect(ev.views.at(-1)!.countdown).toBe(QUICK_PLAY_COUNTDOWN - 1);
    expect(lm.lobbyOf(guest(1).id)!.countdown).toBe(QUICK_PLAY_COUNTDOWN - 1);

    clock.advance(QUICK_PLAY_COUNTDOWN); lm.tick();
    expect(ev.launches).toHaveLength(1);
    const plan = ev.launches[0];
    expect(plan.humans.map((h) => h.team)).toEqual([0, 1]);
    expect(plan.bots).toHaveLength(QUICK_PLAY_SIZE - 2);
    expect(new Set(plan.bots.map((b) => b.team)).size).toBe(QUICK_PLAY_SIZE - 2);
    expect(plan.bots[0].team).toBe(2);
    for (const b of plan.bots) {
      expect(b.id.startsWith(`bot-${plan.lobbyId}-`)).toBe(true);
      expect(b.id.length).toBeGreaterThanOrEqual(16);
      expect(BOT_NAMES).toContain(b.name);
    }
    expect(new Set(plan.bots.map((b) => b.name)).size).toBe(plan.bots.length);
    expect(lm.lobbyOf(guest(1).id)).toBeNull();
    // A new quick play lobby opens afterwards.
    expect(lm.quickPlay(guest(3), 'solo').id).not.toBe(plan.lobbyId);
  });

  it('launches as soon as it is full', () => {
    for (let i = 0; i < QUICK_PLAY_SIZE; i++) lm.quickPlay(guest(i), 'solo');
    expect(ev.launches).toHaveLength(1);
    expect(ev.launches[0].humans).toHaveLength(QUICK_PLAY_SIZE);
    expect(ev.launches[0].bots).toHaveLength(0);
  });

  it('launches capped batches independently, with overflow waiting and only empty seats becoming bots', () => {
    const privateRoom = lm.createLobby(guest(1000), custom({ visibility: 'private' }));
    const humans = QUICK_PLAY_SIZE * 2 + 3;
    for (let i = 0; i < humans; i++) lm.quickPlay(guest(i), 'solo');
    expect(ev.launches.map(p => p.humans.length)).toEqual([QUICK_PLAY_SIZE, QUICK_PLAY_SIZE]);
    expect(ev.launches.every(p => p.bots.length === 0)).toBe(true);
    const overflow = lm.lobbyOf(guest(humans - 1).id)!;
    expect(overflow.members).toHaveLength(3);
    expect(overflow.countdown).toBe(QUICK_PLAY_COUNTDOWN);
    clock.advance(QUICK_PLAY_COUNTDOWN - 1); lm.tick();
    expect(ev.launches).toHaveLength(2);
    clock.advance(1); lm.tick();
    expect(ev.launches).toHaveLength(3);
    expect(ev.launches[2].humans).toHaveLength(3);
    expect(ev.launches[2].bots).toHaveLength(QUICK_PLAY_SIZE - 3);
    expect(new Set(ev.launches.map(p => p.lobbyId)).size).toBe(3);
    expect(new Set(ev.launches.flatMap(p => p.humans.map(h => h.id))).size).toBe(humans);
    expect(lm.lobbyOf(guest(1000).id)?.id).toBe(privateRoom.id);
  });

  it('keeps solo and duos separate and drops a lobby when every human leaves', () => {
    const a = lm.quickPlay(guest(1), 'solo');
    const b = lm.quickPlay(guest(2), 'duos');
    expect(a.id).not.toBe(b.id);
    lm.leave(guest(1).id);
    expect(ev.left).toContainEqual([guest(1).id, a.id]);
    const c = lm.quickPlay(guest(3), 'solo');
    expect(c.id).not.toBe(a.id);
    expect(c.countdown).toBe(QUICK_PLAY_COUNTDOWN);
    clock.advance(QUICK_PLAY_COUNTDOWN + 1); lm.tick();
    expect(ev.launches.map((p) => p.lobbyId).sort()).toEqual([b.id, c.id].sort());
  });

  it('is not listed publicly', () => {
    lm.quickPlay(guest(1), 'solo');
    expect(lm.listPublic()).toEqual([]);
  });
});

describe('game hall queues', () => {
  it('puts friends from one hall in the same queue without a HoodZone invite code', () => {
    const a = lm.quickPlay(guest(1), 'solo', 'ABC234');
    clock.advance(10);
    const b = lm.quickPlay(guest(2), 'solo', 'ABC234');
    expect(b.id).toBe(a.id);
    expect(b.hallRoom).toBe('ABC234');
    expect(b.countdown).toBe(20);
    expect(b.config).toMatchObject({ maxPlayers: QUICK_PLAY_SIZE, bots: true, visibility: 'private' });
    expect(lm.quickPlay(guest(1), 'solo', 'ABC234').members).toHaveLength(2);
    clock.advance(20); lm.tick();
    expect(ev.launches).toHaveLength(1);
    expect(ev.launches[0].humans.map(h => h.id)).toEqual([guest(1).id, guest(2).id]);
    expect(ev.launches[0].bots).toHaveLength(QUICK_PLAY_SIZE - 2);
  });

  it('isolates different hall rooms, modes, ordinary Quick Play and private custom lobbies', () => {
    const views = [lm.quickPlay(guest(1), 'solo', 'ABC234'), lm.quickPlay(guest(2), 'solo', 'DEF567'),
      lm.quickPlay(guest(3), 'solo', 'PUBLIC'), lm.quickPlay(guest(4), 'solo'),
      lm.quickPlay(guest(5), 'duos', 'ABC234'), lm.createLobby(guest(6), custom({ visibility: 'private' }))];
    expect(new Set(views.map(v => v.id)).size).toBe(6);
    expect(views[2].config.visibility).toBe('public');
    expect(lm.listPublic()).toHaveLength(0);
    clock.advance(30); lm.tick();
    expect(ev.launches).toHaveLength(5);
    expect(lm.lobbyOf(guest(6).id)?.id).toBe(views[5].id);
  });

  it('preserves the cap and launches overflow as another independent hall match', () => {
    for (let i = 0; i < QUICK_PLAY_SIZE + 2; i++) lm.quickPlay(guest(i), 'solo', 'ABC234');
    expect(ev.launches).toHaveLength(1);
    expect(ev.launches[0].humans).toHaveLength(QUICK_PLAY_SIZE);
    expect(ev.launches[0].bots).toHaveLength(0);
    const next = lm.lobbyOf(guest(QUICK_PLAY_SIZE).id)!;
    expect(next.members).toHaveLength(2);
    expect(next.hallRoom).toBe('ABC234');
    clock.advance(30); lm.tick();
    expect(ev.launches[1].lobbyId).not.toBe(ev.launches[0].lobbyId);
    expect(ev.launches[1].humans).toHaveLength(2);
    expect(ev.launches[1].bots).toHaveLength(QUICK_PLAY_SIZE - 2);
  });

  it('cleans an abandoned hall queue and rejects malformed room keys', () => {
    const original = lm.quickPlay(guest(1), 'solo', 'ABC234');
    lm.leave(guest(1).id);
    clock.advance(20);
    const next = lm.quickPlay(guest(2), 'solo', 'ABC234');
    expect(next.id).not.toBe(original.id);
    expect(next.countdown).toBe(30);
    for (const room of ['', 'abc234', 'ABC2345', 'https://example.com']) expectError(() => lm.quickPlay(guest(3), 'solo', room), 'bad-message');
    expect(lm.lobbyOf(guest(3).id)).toBeNull();
  });
});

describe('duos teams', () => {
  it('pairs humans in join order and completes the half team with a bot first', () => {
    for (let i = 0; i < 3; i++) lm.quickPlay(guest(i), 'duos');
    expect(lm.lobbyOf(guest(2).id)!.members.map((m) => m.team)).toEqual([0, 0, 1]);
    clock.advance(QUICK_PLAY_COUNTDOWN); lm.tick();
    const plan = ev.launches[0];
    expect(plan.humans.map((h) => h.team)).toEqual([0, 0, 1]);
    expect(plan.bots).toHaveLength(QUICK_PLAY_SIZE - 3);
    expect(plan.bots[0].team).toBe(1);
    const all = [...plan.humans, ...plan.bots];
    const counts = new Map<number, number>();
    for (const p of all) counts.set(p.team, (counts.get(p.team) ?? 0) + 1);
    for (const n of counts.values()) expect(n).toBeLessThanOrEqual(2);
    expect(counts.size).toBe(Math.ceil(QUICK_PLAY_SIZE / 2));
  });
});

describe('custom lobbies', () => {
  it('creates, joins by code, and reports full', () => {
    const v = lm.createLobby(guest(1), custom({ maxPlayers: 10, bots: false }));
    expect(v.kind).toBe('custom');
    expect(v.countdown).toBeNull();
    expect(v.code).toMatch(new RegExp(`^[${INVITE_ALPHABET}]{6}$`));
    expect(v.members[0]).toMatchObject({ id: guest(1).id, host: true });
    const j = lm.joinByCode(guest(2), `  ${v.code.toLowerCase()} `);
    expect(j.id).toBe(v.id);
    expect(j.members[1].host).toBe(false);
    for (let i = 3; i <= 10; i++) lm.joinByCode(guest(i), v.code);
    expectError(() => lm.joinByCode(guest(11), v.code), 'full');
    expectError(() => lm.joinByCode(guest(11), 'ZZZZZZ'), 'not-found');
  });

  it('only lets the host start or update, and launches humans only without bots', () => {
    const v = lm.createLobby(guest(1), custom({ bots: false }));
    lm.joinByCode(guest(2), v.code);
    expectError(() => lm.start(guest(2).id), 'not-host');
    expectError(() => lm.updateConfig(guest(2).id, custom()), 'not-host');
    expectError(() => lm.start(guest(9).id), 'not-in-lobby');
    lm.start(guest(1).id);
    expect(ev.launches[0].humans).toHaveLength(2);
    expect(ev.launches[0].bots).toHaveLength(0);
    expect(lm.lobbyOf(guest(1).id)).toBeNull();
  });

  it('fills with bots on start when config.bots, and a single human can start', () => {
    const v = lm.createLobby(guest(1), custom({ maxPlayers: 10, bots: true, mode: 'duos' }));
    lm.start(guest(1).id);
    const plan = ev.launches[0];
    expect(plan.lobbyId).toBe(v.id);
    expect(plan.humans).toEqual([{ id: guest(1).id, name: guest(1).name, team: 0 }]);
    expect(plan.bots.map((b) => b.team)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it('hands the host over and closes when empty', () => {
    const v = lm.createLobby(guest(1), custom());
    lm.joinByCode(guest(2), v.code);
    lm.joinByCode(guest(3), v.code);
    lm.leave(guest(1).id);
    const after = lm.lobbyOf(guest(2).id)!;
    expect(after.members.map((m) => [m.id, m.host])).toEqual([[guest(2).id, true], [guest(3).id, false]]);
    lm.updateConfig(guest(2).id, custom({ stormSpeed: 'blitz' }));
    expect(lm.lobbyOf(guest(3).id)!.config.stormSpeed).toBe('blitz');
    lm.leave(guest(2).id);
    lm.leave(guest(3).id);
    expect(lm.listPublic()).toEqual([]);
    expectError(() => lm.joinByCode(guest(4), v.code), 'not-found');
  });

  it('lists public custom lobbies only', () => {
    const pub = lm.createLobby(guest(1), custom());
    lm.createLobby(guest(2), custom({ visibility: 'private' }));
    const list = lm.listPublic();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: pub.id, code: pub.code, players: 1, hostName: guest(1).name });
  });

  it('can join a private lobby by code', () => {
    const v = lm.createLobby(guest(1), custom({ visibility: 'private' }));
    expect(lm.joinByCode(guest(2), v.code).members).toHaveLength(2);
  });

  it('re-rolls colliding invite codes', () => {
    // First code AAAAAA, second attempt AAAAAA again (collision), then BBBBBB.
    const rng = seqRng([...Array(6).fill(0), ...Array(6).fill(0), ...Array(6).fill(1 / INVITE_ALPHABET.length)]);
    const m = new LobbyManager(new Recorder(), clock, rng);
    expect(m.createLobby(guest(1), custom()).code).toBe('AAAAAA');
    expect(m.createLobby(guest(2), custom()).code).toBe('BBBBBB');
  });

  it('validates the config', () => {
    const bads: unknown[] = [
      null, 'solo',
      { ...custom(), mode: 'trios' },
      { ...custom(), maxPlayers: 12 },
      { ...custom(), maxPlayers: '25' },
      { ...custom(), stormSpeed: 'warp' },
      { ...custom(), bots: 1 },
      { ...custom(), gulag: 'no' },
      { ...custom(), visibility: 'friends' },
    ];
    for (const b of bads) expectError(() => lm.createLobby(guest(1), b as LobbyConfig), 'bad-message');
    expect(lm.lobbyOf(guest(1).id)).toBeNull();
    const v = lm.createLobby(guest(1), custom({ maxPlayers: 25 }));
    for (let i = 2; i <= 11; i++) lm.joinByCode(guest(i), v.code);
    expectError(() => lm.updateConfig(guest(1).id, custom({ maxPlayers: 10 })), 'bad-message');
    expectError(() => lm.updateConfig(guest(1).id, { ...custom(), stormSpeed: 'x' } as unknown as LobbyConfig), 'bad-message');
  });

  it('makes duplicate names unique within a lobby', () => {
    const v = lm.createLobby(guest(1), custom());
    const j = lm.joinByCode({ id: guest(2).id, name: guest(1).name }, v.code);
    expect(j.members[1].name).toBe(`${guest(1).name}#2`);
  });
});

describe('one lobby per player', () => {
  it('leaves the old lobby when joining another', () => {
    const a = lm.createLobby(guest(1), custom());
    lm.joinByCode(guest(2), a.code);
    const q = lm.quickPlay(guest(2), 'solo');
    expect(ev.left).toContainEqual([guest(2).id, a.id]);
    expect(lm.lobbyOf(guest(1).id)!.members).toHaveLength(1);
    expect(lm.lobbyOf(guest(2).id)!.id).toBe(q.id);
    const b = lm.createLobby(guest(2), custom());
    expect(ev.left).toContainEqual([guest(2).id, q.id]);
    lm.joinByCode(guest(2), a.code);
    expect(ev.left).toContainEqual([guest(2).id, b.id]);
    expect(lm.listPublic().map((l) => l.id)).toEqual([a.id]);
    // Joining a quick play lobby you're already in is a no-op.
    const q2 = lm.quickPlay(guest(3), 'duos');
    const leftBefore = ev.left.length;
    expect(lm.quickPlay(guest(3), 'duos').id).toBe(q2.id);
    expect(ev.left.length).toBe(leftBefore);
  });
});

describe('identity', () => {
  const id = 'abcdefghijklmnop_-12';
  it('accepts a valid hello and cleans the name', () => {
    expect(PLAYER_ID_RE.test(id)).toBe(true);
    expect(validateHello({ t: 'hello', v: PROTOCOL_VERSION, id, name: '  Sky   Rider ' })).toEqual({ id, name: 'Sky Rider' });
  });
  it('rejects bad hellos', () => {
    const ok = { t: 'hello', v: PROTOCOL_VERSION, id, name: 'Rider' };
    for (const bad of [
      null, 42, 'hello',
      { ...ok, t: 'ping' },
      { ...ok, v: PROTOCOL_VERSION + 1 },
      { ...ok, id: 'short' },
      { ...ok, id: 'a'.repeat(65) },
      { ...ok, id: 'has space in it ok?' },
      { ...ok, id: 7 },
      { ...ok, name: 'ab' },
      { ...ok, name: 'x'.repeat(17) },
      { ...ok, name: 'bad<name>' },
      { ...ok, name: undefined },
    ]) expect(validateHello(bad)).toBeNull();
  });
  it('makes names unique within 16 chars', () => {
    expect(uniqueName('Rider', new Set())).toBe('Rider');
    expect(uniqueName('Rider', new Set(['Rider']))).toBe('Rider#2');
    expect(uniqueName('Rider', new Set(['Rider', 'Rider#2']))).toBe('Rider#3');
    const long = 'ABCDEFGHIJKLMNOP';
    const u = uniqueName(long, new Set([long]));
    expect(u).toBe('ABCDEFGHIJKLMN#2');
    expect(u.length).toBeLessThanOrEqual(16);
  });
  it('bot names are original-style callsigns', () => {
    expect(BOT_NAMES.length).toBeGreaterThanOrEqual(50);
    expect(new Set(BOT_NAMES).size).toBe(BOT_NAMES.length);
    for (const n of BOT_NAMES) expect(CALLSIGN_RE.test(n)).toBe(true);
  });
});
