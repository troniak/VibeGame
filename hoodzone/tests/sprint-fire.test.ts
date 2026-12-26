/** Firing interrupts a sprint, in the shared rules, the real match, the client's prediction and offline practice. */
import { describe, expect, it } from 'vitest';
import { Predictor } from '../client/src/net/prediction';
import { Match } from '../server/src/match/Match';
import { createArsenal, tickArsenal } from '../shared/src/arsenal';
import { createIsland } from '../shared/src/island';
import { createMoveState, FIRE_TO_SPRINT, SPRINT_SPEED, SPRINT_TO_FIRE, stepMove, WALK_SPEED, weaponButtons } from '../shared/src/movement';
import { BTN, DEFAULT_LOBBY_CONFIG, TICK_RATE, TICK_SECONDS, type MoveOptions, type MoveState, type PlayerInput } from '../shared/src/protocol';
import type { WeaponId } from '../shared/src/weapons';
import { makeSim } from './weapon-sim';

const island = createIsland();
const OPTS: MoveOptions = { ads: false, speedScale: 1, canSprint: true };
const RUN = BTN.forward | BTN.sprint;
const speed = (s: MoveState) => Math.hypot(s.vx, s.vz);

/** A runner at full sprint on open ground, with a gun. */
function runner(weapon: WeaponId, dt = 1 / 60) {
  const m = createMoveState(island, 0, 120), a = createArsenal();
  a.slots[0] = { weapon, rarity: 'worn', ammoInMag: 10 };
  let seq = 0;
  const step = (buttons: number, opts = OPTS) => {
    const input: PlayerInput = { seq: ++seq, dt, buttons, yaw: 0, pitch: 0, slot: 0, viewTick: 0 };
    stepMove(island, m, input, opts);
    return tickArsenal(a, dt, { ...input, buttons: weaponButtons(m, buttons) }, true).shots;
  };
  for (let t = 0; t < 1; t += dt) step(RUN);
  return { m, step, dt };
}

describe('sprinting and shooting', () => {
  it.each(['ranger', 'pocket'] as const)('%s: no shot at a sprint; the sprint stops, then the gun fires', weapon => {
    const r = runner(weapon);
    expect(r.m.sprinting).toBe(true);
    expect(speed(r.m)).toBeCloseTo(SPRINT_SPEED, 1);
    let first = -1;
    for (let i = 1; i <= 30; i++) {
      const shots = r.step(RUN | BTN.fire);
      expect(r.m.sprinting).toBe(false);
      if (shots && first < 0) { first = i * r.dt; expect(speed(r.m)).toBeLessThan(5); }
    }
    expect(first).toBeGreaterThanOrEqual(SPRINT_TO_FIRE - 1e-6);
    expect(first).toBeLessThan(SPRINT_TO_FIRE + 0.05);
    expect(speed(r.m)).toBeCloseTo(WALK_SPEED, 1);
  });

  it('sprints on by itself after the trigger is released', () => {
    const r = runner('ranger');
    for (let i = 0; i < 20; i++) r.step(RUN | BTN.fire);
    let t = 0;
    while (!r.m.sprinting && t < 1) { r.step(RUN); t += r.dt; }
    expect(t).toBeGreaterThan(FIRE_TO_SPRINT - 0.02);
    expect(t).toBeLessThan(FIRE_TO_SPRINT + 0.05);
  });

  it.each(['ranger', 'pocket'] as const)('%s: a one-frame tap at a sprint still fires exactly once', weapon => {
    for (const dt of [1 / 30, 1 / 60, 1 / 144]) {
      const r = runner(weapon, dt);
      let shots = r.step(RUN | BTN.fire);
      expect(shots).toBe(0);
      for (let t = 0; t < 1; t += dt) shots += r.step(RUN);
      expect(shots).toBe(1);
      expect(r.m.sprinting).toBe(true);
    }
  });

  it('there is no delay when walking', () => {
    const r = runner('ranger');
    for (let i = 0; i < 30; i++) r.step(BTN.forward);
    expect(r.step(BTN.forward | BTN.fire)).toBe(1);
  });

  it('the match applies it, and the client predicts the same movement', () => {
    let now = 0;
    const match = new Match({
      matchId: 'sprint', config: DEFAULT_LOBBY_CONFIG, seed: 7, clock: { now: () => now }, createBot: () => { throw new Error('no bots'); },
      players: [{ id: 'a', name: 'A', team: 0, bot: false }, { id: 'b', name: 'B', team: 1, bot: false }],
    });
    match.inspect('b')!.move = createMoveState(match.island, 200, 120);
    const p = match.inspect('a')!;
    p.move = createMoveState(match.island, 0, 120);
    const client = new Predictor(match.island, p.move);
    const shotAt: number[] = [], sprinting: boolean[] = [];
    for (let i = 0; i < 90; i++) {
      now += 1000 / TICK_RATE;
      const input = client.createInput({ dt: TICK_SECONDS, buttons: RUN | (i === 45 ? BTN.fire : 0), yaw: 0, pitch: 0, slot: 0, viewTick: match.tick }, OPTS);
      match.pushInputs('a', [input]);
      const before = p.arsenal.slots[0]!.ammoInMag;
      match.step();
      if (p.arsenal.slots[0]!.ammoInMag < before) shotAt.push(i);
      sprinting.push(p.move.sprinting);
      expect(client.state.sprinting).toBe(p.move.sprinting);
      expect(client.state.gunDelay).toBe(p.move.gunDelay);
      expect(client.state.vz).toBeCloseTo(p.move.vz, 6);
    }
    expect(shotAt).toEqual([49]);
    expect(sprinting[44]).toBe(true);
    expect(sprinting[45]).toBe(false);
    expect(sprinting[89]).toBe(true);
  });

  it('offline practice holds the shot until the weapon is up', async () => {
    for (const auto of [false, true]) {
      const player = { gunDelay: 0.15 };
      const sim = await makeSim({ player });
      if (auto) { sim.inv.slots[0] = { weapon: 'ranger', rarity: 'worn', ammoInMag: 10 }; sim.inv.version++; sim.step(0.5); }
      const ammo = () => sim.inv.slots[0]!.ammoInMag, start = ammo();
      sim.press('Mouse0');
      sim.step(0.3);
      expect(ammo()).toBe(start);
      player.gunDelay = 0;
      sim.step(0.3);
      expect(ammo()).toBe(start - 1);
    }
  });
});
