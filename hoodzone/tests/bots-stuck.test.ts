/** Bots never freeze: real brains, real movement and real matches, watching only where the bodies are. */
import { describe, expect, it } from 'vitest';
import { createBotBrain } from '../server/src/bots/BotBrain';
import { navOf, structureAt } from '../server/src/bots/interior';
import type { BotView } from '../server/src/contracts';
import { Match } from '../server/src/match/Match';
import { createIsland } from '../shared/src/island';
import { createMoveState, stepMove } from '../shared/src/movement';
import { BTN, DEFAULT_LOBBY_CONFIG, DOWNED_SPEED_SCALE, TICK_RATE, TICK_SECONDS, type LobbyConfig } from '../shared/src/protocol';
import { createVitals } from '../shared/src/survival';

const SLOW = 120_000;

function longestStandstill(seed: number, config: Partial<LobbyConfig>): { seconds: number; where: string } {
  const n = 30, perTeam = config.mode === 'duos' ? 2 : 1;
  // The match needs one human; that one never moves and is not measured.
  const players = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, team: Math.floor(i / perTeam), bot: i > 0 }));
  let now = 0;
  const match = new Match({
    matchId: 'stuck', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 40, ...config }, players, seed,
    clock: { now: () => now }, createBot: createBotBrain,
  });
  const spots = new Map<string, { x: number; z: number; tick: number }>();
  let worst = { seconds: 0, where: 'nowhere' };
  for (let tick = 0; tick < TICK_RATE * 900 && !match.finished; tick++) {
    now += 1000 / TICK_RATE;
    match.step();
    for (let i = 1; i < n; i++) {
      const p = match.inspect(`p${i}`)!, m = p.move, spot = spots.get(p.id);
      // Healing and reviving are the only good reasons to stay put.
      if (p.vitals.life !== 'alive' || m.air || p.vitals.channel) { spots.delete(p.id); continue; }
      if (!spot || Math.hypot(m.x - spot.x, m.z - spot.z) > 1) { spots.set(p.id, { x: m.x, z: m.z, tick }); continue; }
      const seconds = (tick - spot.tick) / TICK_RATE;
      if (seconds > worst.seconds) worst = { seconds, where: `${p.id} at ${m.x.toFixed(1)}, ${m.y.toFixed(1)}, ${m.z.toFixed(1)} from ${(spot.tick / TICK_RATE).toFixed(0)} s` };
    }
  }
  expect(match.finished).toBe(true);
  return worst;
}

describe('bots keep moving', () => {
  // Before the fix a bot froze for 309 s (duos, 5), 117 s (duos, 10) and 100 s (solo, 13) in these matches.
  it.each([['duos', 'normal', 5], ['duos', 'normal', 10], ['solo', 'blitz', 13]] as const)('%s, %s storm, seed %i: nobody stands still for long', (mode, stormSpeed, seed) => {
    const worst = longestStandstill(seed, { mode, stormSpeed });
    expect(worst.seconds, worst.where).toBeLessThan(8);
  }, SLOW);

  it('walks out of every building from any floor or roof', () => {
    const island = createIsland(), trapped: string[] = [];
    island.structures!.forEach((s, index) => {
      const nav = navOf(island, s) as unknown as { x: number[]; y: number[]; z: number[]; isOutside: boolean[] };
      const goalX = s.building.x + (s.building.x > 0 ? -60 : 60);
      for (let k = 7; k < nav.x.length; k += Math.ceil(nav.x.length / 12)) {
        if (nav.isOutside[k]) continue;
        const m = createMoveState(island, nav.x[k], nav.z[k]);
        m.y = nav.y[k];
        const brain = createBotBrain('b', k, 0.5);
        let out = false;
        for (let tick = 0; tick < TICK_RATE * 30 && !out; tick++) {
          // Outside the storm circle, whose centre is well away from the building: the bot has to leave.
          const view: BotView = {
            tick, time: tick * TICK_SECONDS, dt: TICK_SECONDS, island, players: [], loot: [], containers: [], downedTeammates: [], zone: 'island', plane: null,
            storm: { circle: 0, closing: false, x: goalX, z: s.building.z, radius: 20, nextX: goalX, nextZ: s.building.z, nextRadius: 10, phaseRemaining: 60, damagePerSecond: 1 },
            self: { id: 'b', team: 1, move: m, vitals: createVitals(), weapon: null, rarity: null, ammoInMag: 0, reserve: 0, slots: [null, null] },
          };
          stepMove(island, m, brain.think(view), { ads: false, speedScale: 1, canSprint: true });
          expect(Number.isFinite(m.x + m.y + m.z)).toBe(true);
          out = structureAt(island, m.x, m.z, 1) === null;
        }
        if (!out) trapped.push(`building ${index} (${s.building.arch}) from ${nav.x[k].toFixed(1)}, ${nav.y[k].toFixed(1)}, ${nav.z[k].toFixed(1)}`);
      }
    });
    expect(trapped).toEqual([]);
  }, SLOW);

  it('a downed bot with nobody around keeps crawling, but holds still while being revived', () => {
    const island = createIsland(), brain = createBotBrain('b', 3, 0.5), m = createMoveState(island, 0, 120);
    const vitals = { ...createVitals(), life: 'downed' as const, hp: 0 };
    const think = (tick: number, revivedBy: string | null) => brain.think({
      tick, time: tick * TICK_SECONDS, dt: TICK_SECONDS, island, players: [], loot: [], containers: [], downedTeammates: [], zone: 'island', plane: null,
      storm: { circle: 0, closing: false, x: 0, z: 0, radius: 900, nextX: 0, nextZ: 0, nextRadius: 600, phaseRemaining: 60, damagePerSecond: 1 },
      self: { id: 'b', team: 1, move: m, vitals: { ...vitals, revivedBy }, weapon: null, rarity: null, ammoInMag: 0, reserve: 0, slots: [null, null] },
    });
    const start = { x: m.x, z: m.z };
    let tick = 0;
    for (; tick < TICK_RATE * 10; tick++) stepMove(island, m, think(tick, null), { ads: false, speedScale: DOWNED_SPEED_SCALE, canSprint: false });
    expect(Math.hypot(m.x - start.x, m.z - start.z)).toBeGreaterThan(3);
    expect(think(tick, 'mate').buttons & (BTN.forward | BTN.back | BTN.left | BTN.right)).toBe(0);
  });
});
