import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_LOBBY_CONFIG, INVITE_ALPHABET, PLAYER_ID_RE, PROTOCOL_VERSION, QUICK_PLAY_COUNTDOWN, type LobbyConfig, type LobbyView } from '../shared/src/protocol';
import type { LaunchPlan, LobbyEvents } from '../server/src/contracts';
import { LobbyError, LobbyManager } from '../server/src/lobby/LobbyManager';
import { publicPlayerId, validateHello } from '../server/src/lobby/identity';
import { loadIdentity, saveCallsign } from '../client/src/net/identity';

class FakeClock { t = 5_000; now(): number { return this.t; } advance(s: number): void { this.t += s * 1000; } }

class Recorder implements LobbyEvents {
  views: LobbyView[] = [];
  launches: LaunchPlan[] = [];
  lobbyChanged(view: LobbyView): void { this.views.push(view); }
  memberLeft(): void {}
  launch(plan: LaunchPlan): void { this.launches.push(plan); }
}

const guest = (n: number) => ({ id: `player-${String(n).padStart(10, '0')}`, name: `Player ${n}` });
const custom = (over: Partial<LobbyConfig> = {}): LobbyConfig => ({ ...DEFAULT_LOBBY_CONFIG, ...over });

let clock: FakeClock;
let ev: Recorder;
let lm: LobbyManager;
beforeEach(() => {
  clock = new FakeClock();
  ev = new Recorder();
  lm = new LobbyManager(ev, clock);
});

function teamSizes(plan: LaunchPlan): number[] {
  const counts = new Map<number, number>();
  for (const p of [...plan.humans, ...plan.bots]) counts.set(p.team, (counts.get(p.team) ?? 0) + 1);
  return [...counts.keys()].sort((a, b) => a - b).map((t) => counts.get(t)!);
}

describe('duos teams stay stable', () => {
  it('a leave does not reshuffle the remaining pairs; the next joiner fills the open seat', () => {
    for (let i = 1; i <= 4; i++) lm.quickPlay(guest(i), 'duos');
    // Pairs: (1,2) (3,4). Player 2 leaves.
    lm.leave(guest(2).id);
    const after = lm.lobbyOf(guest(1).id)!;
    const team = (id: string) => after.members.find((m) => m.id === id)!.team;
    expect(team(guest(3).id)).toBe(team(guest(4).id));
    expect(team(guest(1).id)).not.toBe(team(guest(3).id));
    lm.quickPlay(guest(5), 'duos');
    const v = lm.lobbyOf(guest(5).id)!;
    expect(v.members.find((m) => m.id === guest(5).id)!.team).toBe(v.members.find((m) => m.id === guest(1).id)!.team);
  });

  it('bot fill completes every half team, totals maxPlayers, and uses contiguous team numbers', () => {
    const v = lm.createLobby(guest(1), custom({ mode: 'duos', maxPlayers: 10 }));
    for (let i = 2; i <= 5; i++) lm.joinByCode(guest(i), v.code);
    lm.leave(guest(2).id);
    lm.leave(guest(4).id); // two half teams: (1,_) (3,_) and (5,_)
    lm.start(guest(1).id);
    const plan = ev.launches[0];
    expect(plan.humans.length + plan.bots.length).toBe(10);
    expect(teamSizes(plan)).toEqual([2, 2, 2, 2, 2]);
    const teams = new Set([...plan.humans, ...plan.bots].map((p) => p.team));
    expect([...teams].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  it('25-player duos fills to 25 with at most two per team', () => {
    const v = lm.createLobby(guest(1), custom({ mode: 'duos', maxPlayers: 25 }));
    lm.start(guest(1).id);
    const plan = ev.launches[0];
    expect(plan.humans.length + plan.bots.length).toBe(25);
    for (const n of teamSizes(plan)) expect(n).toBeLessThanOrEqual(2);
    expect(plan.lobbyId).toBe(v.id);
  });

  it('switching mode re-pairs members', () => {
    const v = lm.createLobby(guest(1), custom({ mode: 'solo' }));
    for (let i = 2; i <= 4; i++) lm.joinByCode(guest(i), v.code);
    expect(lm.updateConfig(guest(1).id, custom({ mode: 'duos' })).members.map((m) => m.team)).toEqual([0, 0, 1, 1]);
    expect(lm.updateConfig(guest(1).id, custom({ mode: 'solo' })).members.map((m) => m.team)).toEqual([0, 1, 2, 3]);
  });
});

describe('custom start without bots', () => {
  it('refuses to start with a single team, then allows two', () => {
    const v = lm.createLobby(guest(1), custom({ bots: false }));
    expect(() => lm.start(guest(1).id)).toThrow(LobbyError);
    lm.updateConfig(guest(1).id, custom({ bots: false, mode: 'duos' }));
    lm.joinByCode(guest(2), v.code);
    expect(() => lm.start(guest(1).id)).toThrow(LobbyError); // both on one duo
    lm.joinByCode(guest(3), v.code);
    lm.start(guest(1).id);
    expect(ev.launches).toHaveLength(1);
    expect(ev.launches[0].bots).toHaveLength(0);
  });
});

describe('quick play countdown', () => {
  it('is not reset by later joins', () => {
    lm.quickPlay(guest(1), 'solo');
    clock.advance(20); lm.tick();
    expect(lm.quickPlay(guest(2), 'solo').countdown).toBe(QUICK_PLAY_COUNTDOWN - 20);
    clock.advance(10); lm.tick();
    expect(ev.launches).toHaveLength(1);
    expect(ev.launches[0].humans).toHaveLength(2);
  });
});

describe('invite codes', () => {
  it('default codes are 6 chars from the unambiguous alphabet and unique', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const c = lm.createLobby(guest(i), custom()).code;
      expect(c).toMatch(new RegExp(`^[${INVITE_ALPHABET}]{6}$`));
      codes.add(c);
    }
    expect(codes.size).toBe(200);
    for (const ch of '01IO') expect(INVITE_ALPHABET).not.toContain(ch);
  });
});

describe('identity hardening', () => {
  it('rejects hellos claiming a bot id', () => {
    for (const id of ['bot-L1-000000000', 'BOT-L12-00000000']) {
      expect(PLAYER_ID_RE.test(id)).toBe(true);
      expect(validateHello({ t: 'hello', v: PROTOCOL_VERSION, id, name: 'Sneaky' })).toBeNull();
    }
  });

  it('publicPlayerId is stable, opaque and protocol-valid', () => {
    const a = publicPlayerId('abcdefghijklmnopqrstuvwx');
    expect(a).toBe(publicPlayerId('abcdefghijklmnopqrstuvwx'));
    expect(a).not.toBe(publicPlayerId('abcdefghijklmnopqrstuvwy'));
    expect(a).not.toContain('abcdefgh');
    expect(PLAYER_ID_RE.test(a)).toBe(true);
    expect(a.startsWith('bot-')).toBe(false);
  });
});

describe('client identity when storage fails', () => {
  class WriteFailStorage implements Storage {
    get length(): number { return 0; }
    clear(): void {}
    getItem(): string | null { return null; }
    key(): string | null { return null; }
    removeItem(): void {}
    setItem(): void { throw new Error('QuotaExceededError'); }
  }
  class ReadFailStorage extends WriteFailStorage {
    override getItem(): string | null { throw new Error('SecurityError'); }
  }

  it('keeps one id for the page when writes fail', () => {
    const s = new WriteFailStorage();
    const a = loadIdentity(s);
    expect(loadIdentity(s).id).toBe(a.id);
    expect(saveCallsign('Night Owl', s)).toBeNull();
    expect(loadIdentity(s)).toEqual({ id: a.id, callsign: 'Night Owl' });
  });

  it('keeps one id for the page when reads throw', () => {
    const s = new ReadFailStorage();
    const a = loadIdentity(s);
    expect(loadIdentity(s).id).toBe(a.id);
  });
});
