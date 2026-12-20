/**
 * main's Player fixes (030522a) ported to the shared stepMove that online play runs on both the server and
 * in client prediction: ledge vault, mid-air mantle, slope-limited ground sticking and prop colliders.
 * Mirrors tests/vault.test.ts (which covers the practice Player) scenario for scenario.
 */
import { describe, expect, it } from 'vitest';
import { buildPropColliders, CRATE_SIZE, PropColliders } from '../shared/src/colliders';
import { createIsland, type Building, type Island } from '../shared/src/island';
import { generateLoot } from '../shared/src/loot';
import { createMoveState, JUMP_BUFFER, stepMove } from '../shared/src/movement';
import { BTN, type MoveOptions, type MoveState, type PlayerInput } from '../shared/src/protocol';
import { Predictor } from '../client/src/net/prediction';
import { Match } from '../server/src/match/Match';
import type { BotBrain } from '../server/src/contracts';
import { DEFAULT_LOBBY_CONFIG } from '../shared/src/protocol';

const GROUND = 2;
const OPTS: MoveOptions = { ads: false, speedScale: 1, canSprint: true };

/** Same minimal island as vault.test.ts: terrain from `height`, boxes with island.surfaceAt's rules. */
function testIsland(boxes: Partial<Building>[] = [], height: (x: number, z: number) => number = () => GROUND): Island {
  const buildings: Building[] = boxes.map(b => ({ poi: 't', x: 0, z: 0, w: 10, d: 10, h: 1, y: GROUND, color: 0, ...b }));
  return {
    config: { seed: 1, size: 400 }, size: 400, half: 200, pois: [], river: [], riverHalfWidth: 0, roads: [], bridges: [], buildings,
    heightAt: height,
    surfaceAt(x, z, fromY = Infinity) {
      let y = height(x, z);
      for (const b of buildings) {
        if (Math.abs(x - b.x) <= b.w / 2 && Math.abs(z - b.z) <= b.d / 2 && b.y + b.h <= fromY + 0.6) y = Math.max(y, b.y + b.h);
      }
      return y;
    },
    riverDistance: () => 1e9, isLand: () => true, treeSpots: () => [],
  };
}

/** Box with its near (south) face at z = 0, extending north (-z). The player starts south facing north (yaw 0). */
const ledge = (h: number): Partial<Building> => ({ x: 0, z: -5, w: 10, d: 10, h });

const inp = (buttons: number, dt: number, seq = 0): PlayerInput => ({ seq, dt, buttons, yaw: 0, pitch: 0, slot: 0, viewTick: 0 });

function run(island: Island, s: MoveState, seconds: number, dt: number, buttons: (t: number) => number, props: PropColliders | null = null, each?: () => void) {
  for (let t = 0; t < seconds; t += dt) {
    stepMove(island, s, inp(buttons(t), dt), OPTS, props);
    each?.();
  }
}

/** Walk north from z = 3, holding jump from the moment the feet reach `pressAtZ` (for `holdFor` seconds, else until a vault). */
function approach(boxH: number, pressAtZ: number, holdFor = Infinity, seconds = 2.5) {
  const island = testIsland([ledge(boxH)]);
  const s = createMoveState(island, 0, 3);
  let pressT = -1, vaulted = false, t = 0;
  const dt = 1 / 60;
  run(island, s, seconds, dt, () => {
    t += dt;
    if (pressT < 0 && s.z <= pressAtZ) pressT = t;
    const jump = pressT >= 0 && !vaulted && t - pressT < holdFor;
    return BTN.forward | (jump ? BTN.jump : 0);
  }, null, () => { vaulted ||= s.vault !== null; });
  return { s, vaulted };
}

describe('shared stepMove: vault and mid-air mantle', () => {
  it('vaults onto a 1.2 m ledge when jumping next to it', () => {
    const { s, vaulted } = approach(1.2, 0.7, 1 / 60);
    expect(vaulted).toBe(true);
    expect(s.y).toBeCloseTo(GROUND + 1.2, 3);
    expect(s.z).toBeLessThan(-0.5);
    expect(s.grounded).toBe(true);
  });

  it('mantles a 1.5 m ledge mid-air when jump was pressed too early (held)', () => {
    const { s, vaulted } = approach(1.5, 2.2);
    expect(vaulted).toBe(true);
    expect(s.y).toBeCloseTo(GROUND + 1.5, 3);
  });

  it('a short jump just before the ledge (released, within JUMP_BUFFER) still mantles', () => {
    expect(approach(1.2, 1.5, 2 / 60).vaulted).toBe(true);
  });

  it('the jump buffer runs out JUMP_BUFFER after release', () => {
    const island = testIsland();
    const s = createMoveState(island, 0, 0);
    stepMove(island, s, inp(BTN.jump, 1 / 60), OPTS);
    expect(s.jumpBuffer).toBe(JUMP_BUFFER);
    for (let i = 0; i < 20; i++) stepMove(island, s, inp(0, 1 / 60), OPTS);
    expect(s.jumpBuffer).toBe(0);
  });

  it('does not vault a 3 m wall, nor 2 m from the jump apex', () => {
    for (const at of [0.7, 1.5, 2.2]) {
      const { s, vaulted } = approach(3, at);
      expect(vaulted).toBe(false);
      expect(s.z).toBeGreaterThanOrEqual(0.3);
    }
    expect(approach(2.0, 2.2).vaulted).toBe(false);
  });

  it('needs headroom on the landing spot', () => {
    const island = testIsland([ledge(1.2), { x: 0, z: -5, w: 10, d: 10, y: GROUND + 2.2, h: 0.5 }]);
    const s = createMoveState(island, 0, 0.4);
    stepMove(island, s, inp(BTN.forward | BTN.jump, 1 / 60), OPTS);
    expect(s.vault).toBeNull();
  });

  it('a 0.4 m rise is stepped over without jumping', () => {
    const island = testIsland([ledge(0.4)]);
    const s = createMoveState(island, 0, 3);
    run(island, s, 1.5, 1 / 60, () => BTN.forward);
    expect(s.y).toBeCloseTo(GROUND + 0.4, 3);
    expect(s.z).toBeLessThan(-1);
  });
});

describe('shared stepMove: ground sticking is frame-rate independent', () => {
  // Terrain falling away northward (-z) at `deg`, flat before z = 0. (Math.tan is fine in tests.)
  const ramp = (deg: number) => (_x: number, z: number) => GROUND + 50 + Math.min(z, 0) * Math.tan(deg * Math.PI / 180);

  function airborneTicks(deg: number, dt: number, sprint = false) {
    const island = testIsland([], ramp(deg));
    const s = createMoveState(island, 0, 1);
    const b = BTN.forward | (sprint ? BTN.sprint : 0);
    run(island, s, 0.6, dt, () => b);
    let air = 0;
    run(island, s, 1.5, dt, () => b, null, () => { if (!s.grounded) air++; });
    return air;
  }

  it.each([1 / 144, 1 / 60, 1 / 30, 0.05])('stays glued to a 40 degree downhill at dt=%f', dt => {
    expect(airborneTicks(40, dt)).toBe(0);
    expect(airborneTicks(40, dt, true)).toBe(0);
  });

  it.each([1 / 144, 1 / 30, 0.05])('leaves the ground on a 65 degree drop at dt=%f', dt => {
    expect(airborneTicks(65, dt)).toBeGreaterThan(0);
  });
});

describe('shared stepMove: prop colliders', () => {
  function walker(setup: (c: PropColliders) => void, x = 0) {
    const c = new PropColliders(200);
    setup(c);
    const island = testIsland();
    return { island, s: createMoveState(island, x, 3), c };
  }
  const tree = (c: PropColliders) => c.addCylinder('tree', 1, 0, -2, 0.25, GROUND - 0.5, GROUND + 3);

  it('a tree trunk stops the player; without props they walk through', () => {
    const w = walker(tree);
    run(w.island, w.s, 2, 1 / 30, () => BTN.forward, w.c);
    expect(w.s.z).toBeGreaterThan(-2 + 0.25 + 0.35 - 0.01);
    const free = walker(tree);
    run(free.island, free.s, 2, 1 / 30, () => BTN.forward, null);
    expect(free.s.z).toBeLessThan(-4);
  });

  it('slides around the side of a trunk', () => {
    const w = walker(tree, 0.2);
    run(w.island, w.s, 2, 1 / 30, () => BTN.forward, w.c);
    expect(w.s.z).toBeLessThan(-4);
    expect(w.s.x).toBeGreaterThan(0.2);
  });

  it('a real-size crate blocks walking but is vaulted onto with jump', () => {
    const crate = (c: PropColliders) => c.addBox('crate', 1, 0, -1, CRATE_SIZE.w, CRATE_SIZE.d, GROUND - 0.3, GROUND + CRATE_SIZE.h);
    const w = walker(crate);
    run(w.island, w.s, 1.5, 1 / 60, () => BTN.forward, w.c);
    expect(w.s.y).toBe(GROUND);
    expect(w.s.z).toBeGreaterThan(-1 + CRATE_SIZE.d / 2 + 0.35 - 0.01);

    const v = walker(crate);
    let t = 0, vaulted = false;
    run(v.island, v.s, 1.5, 1 / 60, () => {
      t += 1 / 60;
      return (vaulted ? 0 : BTN.forward) | (t > 0.6 && t < 0.63 ? BTN.jump : 0);
    }, v.c, () => { vaulted ||= v.s.vault !== null; });
    expect(vaulted).toBe(true);
    expect(v.s.y).toBeCloseTo(GROUND + CRATE_SIZE.h, 3);
    expect(Math.abs(v.s.z + 1)).toBeLessThan(CRATE_SIZE.d / 2 + 1e-6);
  });

  it('a low cache is stepped onto without jumping', () => {
    const w = walker(c => c.addBox('cache', 1, 0, -1.5, 2, 2, GROUND - 0.3, GROUND + 0.45));
    let maxY = 0;
    run(w.island, w.s, 0.9, 1 / 60, () => BTN.forward, w.c, () => { maxY = Math.max(maxY, w.s.y); });
    expect(maxY).toBeCloseTo(GROUND + 0.45, 3);
  });
});

describe('server and client prediction use the same props', () => {
  const idleBot = (id: string): BotBrain => ({ id, think: v => ({ seq: 0, dt: v.dt, buttons: 0, yaw: 0, pitch: 0, slot: 0, viewTick: v.tick }) });

  it('Match builds the full prop set the client builds from the same island and loot', () => {
    const match = new Match({
      matchId: 'm', config: { ...DEFAULT_LOBBY_CONFIG }, seed: 5, clock: { now: () => 0 }, createBot: idleBot,
      players: [{ id: 'human-aaaaaaaaaaaaaaaa', name: 'A', team: 0, bot: false }, { id: 'bot-bbbbbbbbbbbbbbbbbb', name: 'B', team: 1, bot: true }],
    });
    const client = buildPropColliders(match.island, generateLoot(match.island).containers);
    expect(match.props.count).toBe(client.count);
    expect(match.props.count).toBeGreaterThan(1000);
  });

  it('prediction replays identically to the server step next to a real tree', () => {
    const island = createIsland({ seed: 1, size: 1000 });
    const props = buildPropColliders(island, generateLoot(island).containers);
    const t = island.treeSpots(1)[0];
    // Start 3 m south of the trunk, walk north into it while jumping now and then.
    const server = createMoveState(island, t.x, t.z + 3);
    const predictor = new Predictor(island, server, props);
    for (let i = 0; i < 90; i++) {
      const buttons = BTN.forward | (i % 25 === 0 ? BTN.jump : 0);
      const sent = predictor.createInput({ dt: 1 / 30, buttons, yaw: 0, pitch: 0, slot: 0, viewTick: 0 });
      stepMove(island, server, sent, OPTS, props);
    }
    expect(predictor.state).toEqual(server);
    // The trunk held the player back.
    expect(server.z).toBeGreaterThan(t.z);
  });
});
