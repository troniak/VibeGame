import { describe, expect, it } from 'vitest';
import { createIsland, type Building, type Island } from '../shared/src/island';
import {
  createMoveState, CROUCH_EYE, CROUCH_SPEED, eyePosition, JUMP_SPEED, PLAYER_RADIUS, SPRINT_SPEED, STAND_EYE,
  stepMove, SWIM_FEET, SWIM_SPEED, WALK_SPEED,
} from '../shared/src/movement';
import { BTN, DOWNED_SPEED_SCALE, type MoveOptions, type MoveState, type PlayerInput } from '../shared/src/protocol';

const DT = 1 / 30;
const OPTS: MoveOptions = { ads: false, speedScale: 1, canSprint: true };

/** Flat test island at height `ground` (water where `water(x, z)`), with the given boxes. */
function flatIsland(buildings: Building[] = [], ground = 5, water?: (x: number, z: number) => boolean): Island {
  const heightAt = (x: number, z: number) => (water?.(x, z) ? -4 : ground);
  return {
    config: { seed: 1, size: 400 }, size: 400, half: 200,
    pois: [], river: [], riverHalfWidth: 0, roads: [], bridges: [], buildings,
    heightAt,
    surfaceAt(x, z, fromY = Infinity) {
      let y = heightAt(x, z);
      for (const b of buildings) {
        if (Math.abs(x - b.x) <= b.w / 2 && Math.abs(z - b.z) <= b.d / 2 && b.y + b.h <= fromY + 0.6) y = Math.max(y, b.y + b.h);
      }
      return y;
    },
    riverDistance: () => 999,
    isLand: (x, z) => heightAt(x, z) > 0.5,
    treeSpots: () => [],
  };
}

function box(x: number, z: number, w: number, d: number, h: number, y = 5): Building {
  return { poi: 'test', x, z, w, d, h, y, color: 0 };
}

function input(buttons: number, yaw = 0, seq = 0, dt = DT): PlayerInput {
  return { seq, dt, buttons, yaw, pitch: 0, slot: 0, viewTick: 0 };
}

function run(island: Island, s: MoveState, buttons: number, ticks: number, yaw = 0, opts = OPTS): number {
  let dmg = 0;
  for (let i = 0; i < ticks; i++) dmg += stepMove(island, s, input(buttons, yaw, i), opts).fallDamage;
  return dmg;
}

/** Horizontal speed over the last second of 3 s of holding `buttons`. */
function steadySpeed(buttons: number, opts = OPTS): number {
  const isl = flatIsland();
  const s = createMoveState(isl, 0, 0);
  run(isl, s, buttons, 60, 0, opts);
  const x0 = s.x, z0 = s.z;
  run(isl, s, buttons, 30, 0, opts);
  return Math.hypot(s.x - x0, s.z - z0);
}

describe('movement', () => {
  it('createMoveState stands on the surface', () => {
    const isl = flatIsland();
    const s = createMoveState(isl, 3, 4, 1);
    expect(s).toMatchObject({ x: 3, y: 5, z: 4, yaw: 1, grounded: true, swimming: false, vault: null, eyeHeight: STAND_EYE });
    expect(eyePosition(s)).toEqual({ x: 3, y: 5 + STAND_EYE, z: 4 });
  });

  it('is deterministic', () => {
    const isl = createIsland();
    const b = isl.buildings[0];
    const seqs = () => {
      const s = createMoveState(isl, b.x + b.w / 2 + 6, b.z, -Math.PI / 2);
      const out: MoveState[] = [];
      for (let i = 0; i < 200; i++) {
        const buttons = (i % 7 < 4 ? BTN.forward : BTN.left) | (i % 40 === 5 ? BTN.jump : 0) | (i % 13 < 3 ? BTN.sprint : 0);
        stepMove(isl, s, input(buttons, -Math.PI / 2 + Math.sin(i / 10), i, 0.01 + (i % 5) * 0.008), OPTS);
        out.push(structuredClone(s));
      }
      return out;
    };
    expect(seqs()).toEqual(seqs());
  });

  it('walks north at walk speed for yaw 0', () => {
    const isl = flatIsland();
    const s = createMoveState(isl, 0, 0);
    run(isl, s, BTN.forward, 60);
    expect(s.z).toBeLessThan(-5);
    expect(Math.abs(s.x)).toBeLessThan(1e-9);
    expect(steadySpeed(BTN.forward)).toBeCloseTo(WALK_SPEED, 1);
  });

  it('yaw pi/2 faces east; right strafes', () => {
    const isl = flatIsland();
    const s = createMoveState(isl, 0, 0);
    run(isl, s, BTN.forward, 30, Math.PI / 2);
    expect(s.x).toBeGreaterThan(3);
    const t = createMoveState(isl, 0, 0);
    run(isl, t, BTN.right, 30, 0);
    expect(t.x).toBeGreaterThan(3);
  });

  it('sprint is faster than walk, only forward and not while ADS or forbidden', () => {
    expect(steadySpeed(BTN.forward | BTN.sprint)).toBeCloseTo(SPRINT_SPEED, 1);
    expect(steadySpeed(BTN.back | BTN.sprint)).toBeCloseTo(WALK_SPEED, 1);
    expect(steadySpeed(BTN.forward | BTN.sprint, { ...OPTS, canSprint: false })).toBeCloseTo(WALK_SPEED, 1);
    expect(steadySpeed(BTN.forward | BTN.sprint, { ...OPTS, ads: true })).toBeCloseTo(WALK_SPEED * 0.7, 1);
  });

  it('crouch slows you and lowers the eye', () => {
    expect(steadySpeed(BTN.forward | BTN.crouch)).toBeCloseTo(CROUCH_SPEED, 1);
    expect(steadySpeed(BTN.forward | BTN.crouch | BTN.sprint)).toBeCloseTo(CROUCH_SPEED, 1);
    const isl = flatIsland();
    const s = createMoveState(isl, 0, 0);
    run(isl, s, BTN.crouch, 30);
    expect(s.crouching).toBe(true);
    expect(s.eyeHeight).toBeCloseTo(CROUCH_EYE, 2);
  });

  it('clamps dt to 0.05', () => {
    const isl = flatIsland();
    const a = createMoveState(isl, 0, 0), b = createMoveState(isl, 0, 0);
    stepMove(isl, a, input(BTN.forward, 0, 0, 5), OPTS);
    stepMove(isl, b, input(BTN.forward, 0, 0, 0.05), OPTS);
    expect(a).toEqual(b);
    const c = createMoveState(isl, 0, 0);
    stepMove(isl, c, input(BTN.forward, 0, 0, -1), OPTS);
    expect(c.z).toBe(0);
  });

  it('jumps, falls under gravity and lands', () => {
    const isl = flatIsland();
    const s = createMoveState(isl, 0, 0);
    stepMove(isl, s, input(BTN.jump), OPTS);
    expect(s.grounded).toBe(false);
    expect(s.y).toBeGreaterThan(5);
    let peak = s.y;
    let ticks = 1;
    while (!s.grounded && ticks < 200) { stepMove(isl, s, input(0), OPTS); peak = Math.max(peak, s.y); ticks++; }
    expect(s.grounded).toBe(true);
    expect(s.y).toBe(5);
    expect(peak - 5).toBeGreaterThan(0.8);
    expect(peak - 5).toBeLessThan(JUMP_SPEED * JUMP_SPEED / (2 * 22) + 0.05);
    expect(ticks * DT).toBeGreaterThan(0.5);
    expect(ticks * DT).toBeLessThan(0.7);
  });

  it('downed players crawl: forced crouch, no jump or sprint', () => {
    const opts = { ...OPTS, speedScale: DOWNED_SPEED_SCALE };
    const isl = flatIsland();
    const s = createMoveState(isl, 0, 0);
    run(isl, s, BTN.forward | BTN.sprint | BTN.jump, 30, 0, opts);
    expect(s.crouching).toBe(true);
    expect(s.sprinting).toBe(false);
    expect(s.y).toBe(5);
    expect(steadySpeed(BTN.forward | BTN.sprint, opts)).toBeCloseTo(CROUCH_SPEED * DOWNED_SPEED_SCALE, 1);
  });

  it('cannot walk through a building on Kestrel Isle', () => {
    const isl = createIsland();
    // A building with flat-ish open ground to its east.
    // (0.9 m from its corner, where the wall has no door or window.)
    const b = isl.buildings.find(bb => {
      const x = bb.x + bb.w / 2 + 4;
      return bb.arch === 'apartment' && Math.abs(isl.heightAt(x, bb.z) - bb.y) < 1.5
        && !isl.buildings.some(o => o !== bb && Math.abs(o.x - x) < o.w / 2 + 3 && Math.abs(o.z - bb.z) < o.d / 2 + 3);
    })!;
    expect(b).toBeDefined();
    const s = createMoveState(isl, b.x + b.w / 2 + 4, b.z - b.d / 2 + 0.9);
    run(isl, s, BTN.forward | BTN.sprint, 120, -Math.PI / 2); // west, into the wall
    expect(s.x).toBeGreaterThanOrEqual(b.x + b.w / 2 + PLAYER_RADIUS - 1e-6);
    expect(s.x).toBeLessThan(b.x + b.w / 2 + PLAYER_RADIUS + 0.05);
    expect(s.y).toBeLessThan(b.y + b.h);
  });

  it('walls block you on a flat test island', () => {
    const isl = flatIsland([box(0, -6, 4, 4, 5)]);
    const s = createMoveState(isl, 0, 0);
    run(isl, s, BTN.forward, 90);
    expect(s.z).toBeCloseTo(-4 + PLAYER_RADIUS, 6);
  });

  it('steps up a low kerb without jumping', () => {
    const isl = flatIsland([box(0, -6, 4, 4, 0.4)]);
    const s = createMoveState(isl, 0, 0);
    run(isl, s, BTN.forward, 45);
    expect(s.z).toBeLessThan(-4.5);
    expect(s.y).toBeCloseTo(5.4, 6);
  });

  it('vaults onto a ledge up to 1.6 m', () => {
    const isl = flatIsland([box(0, -6, 4, 4, 1.4)]);
    const s = createMoveState(isl, 0, -3.3);
    run(isl, s, BTN.forward, 3);
    stepMove(isl, s, input(BTN.forward | BTN.jump), OPTS);
    expect(s.vault).not.toBeNull();
    run(isl, s, BTN.forward, 20);
    expect(s.vault).toBeNull();
    expect(s.y).toBeCloseTo(6.4, 1);
    expect(s.z).toBeLessThan(-4);
    expect(s.grounded).toBe(true);
  });

  it('does not vault a ledge taller than 1.6 m', () => {
    const isl = flatIsland([box(0, -6, 4, 4, 2.2)]);
    const s = createMoveState(isl, 0, -3.3);
    run(isl, s, BTN.forward, 3);
    stepMove(isl, s, input(BTN.forward | BTN.jump), OPTS);
    expect(s.vault).toBeNull();
    run(isl, s, BTN.forward, 40);
    expect(s.y).toBeLessThan(5.01);
  });

  it('swims in water at swim speed', () => {
    const isl = flatIsland([], 5, (_x, z) => z < -10);
    const s = createMoveState(isl, 0, 0);
    run(isl, s, BTN.forward | BTN.sprint, 120);
    expect(s.swimming).toBe(true);
    expect(s.y).toBe(SWIM_FEET);
    expect(s.crouching).toBe(false);
    const z0 = s.z;
    run(isl, s, BTN.forward | BTN.crouch, 30);
    expect(z0 - s.z).toBeCloseTo(SWIM_SPEED, 1);
  });

  it('walking off a high ledge over water falls in without damage', () => {
    const isl = flatIsland([], 5, (_x, z) => z < -2);
    const s = createMoveState(isl, 0, 0);
    let dmg = 0;
    for (let i = 0; i < 90; i++) dmg += stepMove(isl, s, input(i < 20 ? BTN.forward : 0), OPTS).fallDamage;
    expect(dmg).toBe(0);
    expect(s.swimming).toBe(true);
    expect(s.y).toBe(SWIM_FEET);
  });

  it('createMoveState in deep water floats at swim height', () => {
    const isl = flatIsland([], 5, () => true);
    const s = createMoveState(isl, 0, 0);
    expect(s.y).toBe(SWIM_FEET);
    expect(s.swimming).toBe(true);
  });

  it('stays inside the island bounds', () => {
    const isl = flatIsland();
    const s = createMoveState(isl, 0, 195);
    run(isl, s, BTN.back | BTN.sprint, 120);
    expect(s.z).toBe(isl.half - 1);
  });

  it('a long drop deals fall damage, a short one does not', () => {
    const isl = flatIsland([box(0, -10, 6, 6, 20), box(20, -10, 6, 6, 3)]);
    const s = createMoveState(isl, 0, -10);
    s.y = s.peakY = 25; // createMoveState places you on the ground, like Player.reset
    const dmg = run(isl, s, BTN.forward, 90); // walk off the north edge
    expect(s.y).toBe(5);
    expect(dmg).toBe(Math.round((20 - 8) * 6));

    const t = createMoveState(isl, 20, -10);
    t.y = t.peakY = 8;
    expect(run(isl, t, BTN.forward, 60)).toBe(0);
    expect(t.y).toBe(5);
  });
});
