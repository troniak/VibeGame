/** Spectator view after elimination: following players and bots, the free camera, and what the server sends. */
import { describe, expect, it } from 'vitest';
import { Match } from '../server/src/match/Match';
import type { MatchPlayerSpec } from '../server/src/contracts';
import { FlyCamera } from '../client/src/game/flyCamera';
import { spectatorBanner } from '../client/src/ui/Hud';
import { BLEED_OUT_SECONDS, DEFAULT_LOBBY_CONFIG, TICK_RATE, type LobbyConfig, type Snapshot } from '../shared/src/protocol';
import { createMoveState } from '../shared/src/movement';
import { createIsland } from '../shared/src/island';

const player = (id: string, team: number, bot = false): MatchPlayerSpec => ({ id, name: id.toUpperCase(), team, bot });

/** Everyone on the ground, `at` metres along x. */
function setup(players: [MatchPlayerSpec, number][], config: Partial<LobbyConfig> = {}) {
  let now = 0;
  const match = new Match({
    matchId: 't', config: { ...DEFAULT_LOBBY_CONFIG, gulag: false, ...config }, players: players.map(p => p[0]), seed: 7, clock: { now: () => now },
    createBot: id => ({ id, think: v => ({ seq: v.tick, dt: v.dt, buttons: 0, yaw: 0, pitch: 0, slot: 0, viewTick: v.tick }) }),
  });
  for (const [p, x] of players) match.inspect(p.id)!.move = createMoveState(match.island, x, 0, 0);
  const last = new Map<string, Snapshot>();
  const step = () => { now += 1000 / TICK_RATE; for (const s of match.step().snapshots) last.set(s.playerId, s.snap); };
  /** Bleeds out this tick. */
  const kill = (id: string) => {
    const v = match.inspect(id)!.vitals;
    v.life = 'downed'; v.hp = 0; v.downedHp = 1 / BLEED_OUT_SECONDS / TICK_RATE;
    step();
    expect(match.inspect(id)!.vitals.life).toBe('dead');
  };
  step();
  return { match, step, kill, self: (id: string) => last.get(id)!.self, seen: (id: string) => last.get(id)!.entities.map(e => e.id).sort(), snap: (id: string) => last.get(id)! };
}

describe('spectating', { timeout: 30_000 }, () => {
  it('Solo: elimination starts the free camera; next / prev cycle through players and bots', () => {
    const m = setup([[player('a', 0), 0], [player('b', 1), 30], [player('bot1', 2, true), 60], [player('bot2', 3, true), 90]]);
    expect(m.self('a')).toMatchObject({ spectator: false, spectating: null, placed: null });
    m.match.spectate('a', 'next');
    m.step();
    expect(m.self('a').spectating).toBeNull(); // still in the match

    m.kill('a');
    expect(m.self('a')).toMatchObject({ spectator: true, spectating: null, placed: 4 });
    const watch = (view: 'next' | 'prev' | 'free') => { m.match.spectate('a', view); m.step(); return m.self('a').spectating; };
    expect(watch('next')).toBe('b'); // closest to the camera
    expect(watch('next')).toBe('bot1');
    expect(m.snap('a').entities.find(e => e.id === 'bot1')!.hp).toBe(100);
    expect(m.snap('a').entities.find(e => e.id === 'b')!.hp).toBeNull();
    expect(watch('next')).toBe('bot2');
    expect(watch('next')).toBe('b'); // wraps past the eliminated player
    expect(watch('prev')).toBe('bot2');
    expect(watch('free')).toBeNull();
    expect(watch('next')).toBe('bot2'); // the camera stayed there
  });

  it('moves on to someone else when the followed player is eliminated', () => {
    const m = setup([[player('a', 0), 0], [player('b', 1), 30], [player('bot1', 2, true), 60], [player('bot2', 3, true), 90]]);
    m.kill('a');
    m.match.spectate('a', 'next');
    m.kill('b');
    expect(m.self('a').spectating).toBe('bot1');
  });

  it('Duos: follows the teammate first, and has no placement until the squad is out', () => {
    const m = setup([[player('a', 0), 0], [player('b', 0), 30], [player('c', 1), 60], [player('d', 1), 90], [player('bot1', 2, true), 120]], { mode: 'duos' });
    m.kill('a');
    expect(m.self('a')).toMatchObject({ spectator: true, spectating: 'b', placed: null });
    m.kill('b');
    expect(m.self('a')).toMatchObject({ spectating: 'c', placed: 3 });
    expect(m.self('b')).toMatchObject({ spectator: true, placed: 3 });
  });

  it('sends the players around the camera, wherever it flies', () => {
    const m = setup([[player('a', 0), -450], [player('b', 1), -430], [player('bot1', 2, true), 450]]);
    m.match.moveSpectator('a', 450, 0); // not a spectator yet: ignored
    m.step();
    expect(m.seen('a')).toEqual(['b']);
    m.kill('a');
    expect(m.seen('a')).toEqual(['b']);
    m.match.moveSpectator('a', 450, 0);
    m.step();
    expect(m.seen('a')).toEqual(['bot1']);
    m.match.moveSpectator('a', 1e9, 0);
    m.step();
    expect(m.self('a').spectating).toBeNull();
    m.match.spectate('a', 'next');
    m.step();
    expect(m.self('a').spectating).toBe('bot1');
  });

  it('the Gulag comes first: no spectating while a win can still redeploy you', () => {
    const m = setup([[player('a', 0), 0], [player('b', 1), 30], [player('c', 2), 60]], { gulag: true });
    m.kill('a');
    m.step();
    expect(m.self('a').gulag).not.toBeNull();
    m.match.spectate('a', 'next');
    m.step();
    expect(m.self('a')).toMatchObject({ spectator: false, spectating: null });
  });
});

describe('free camera', () => {
  const island = createIsland();
  const fly = (cam: FlyCamera, keys: string[], yaw = 0, pitch = 0) => { for (let i = 0; i < 60; i++) cam.update(1 / 60, { down: k => keys.includes(k) }, yaw, pitch); };

  it('flies along the view, strafes right, and climbs', () => {
    const cam = new FlyCamera(island, 0, 200, 0);
    fly(cam, ['KeyW']);
    expect(cam.z).toBeLessThan(-10);
    expect(cam.y).toBeCloseTo(200);
    const x = cam.x;
    fly(cam, ['KeyD']);
    expect(cam.x).toBeGreaterThan(x + 10);
    fly(cam, ['Space']);
    expect(cam.y).toBeGreaterThan(210);
  });

  it('stays above the ground', () => {
    const cam = new FlyCamera(island, 0, 20, 0);
    for (let i = 0; i < 10; i++) fly(cam, ['KeyC', 'ShiftLeft']);
    expect(cam.y).toBeGreaterThanOrEqual(Math.max(0, island.heightAt(cam.x, cam.z)) + 0.99);
  });
});

it('names bots on the spectator banner and offers the results only once out', () => {
  const b = spectatorBanner({ target: { name: 'Hawk', kind: 'bot', hp: 79.2, armor: 50, downed: false }, results: false });
  expect(b).toMatchObject({ name: 'Hawk', info: 'Bot · 80 HP · 50 armor' });
  expect(b.keys.some(k => k.startsWith('[R]'))).toBe(false);
  expect(spectatorBanner({ target: null, results: true }).keys.at(-1)).toBe('[R] Results / leave');
});
