import { describe, expect, it } from 'vitest';
import {
  AUTO_DEPLOY_HEIGHT, CHUTE_FALL, CHUTE_GLIDE_SPEED, createPlaneMove, createRedeployMove, eject, FREEFALL_GLIDE_SPEED,
  FREEFALL_MAX_FALL, FREEFALL_MIN_FALL, heightAboveGround, MIN_DEPLOY_HEIGHT, MIN_FREEFALL_BEFORE_DEPLOY, PLANE_ALTITUDE, PLANE_SPEED, planeAt,
  planPlaneRoute, REDEPLOY_HEIGHT, stepAir,
} from '../shared/src/drop';
import { createIsland, type Building, type Island } from '../shared/src/island';
import { createMoveState, stepMove, SWIM_FEET } from '../shared/src/movement';
import { BTN, type MoveOptions, type MoveState, type PlaneRoute, type PlayerInput } from '../shared/src/protocol';

const DT = 1 / 30;
const OPTS: MoveOptions = { ads: false, speedScale: 1, canSprint: true };
const island = createIsland();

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

function input(buttons: number, pitch = 0, yaw = 0, seq = 0, dt = DT): PlayerInput {
  return { seq, dt, buttons, yaw, pitch, slot: 0, viewTick: 0 };
}

/** A freefall state `height` m above flat ground (ground at 5). */
function falling(isl: Island, height: number, air: 'freefall' | 'parachute' = 'freefall'): MoveState {
  const s = createMoveState(isl, 0, 0);
  s.y += height;
  s.peakY = s.y;
  s.grounded = false;
  s.air = air;
  return s;
}

/** Steps stepAir until landed (or maxTicks); returns the events seen. */
function fly(isl: Island, s: MoveState, inp: (i: number) => PlayerInput, maxTicks = 20000) {
  let deployedAt = -1, landedAt = -1;
  for (let i = 0; i < maxTicks; i++) {
    const r = stepAir(isl, s, inp(i));
    if (r.deployed) { expect(deployedAt).toBe(-1); deployedAt = i; }
    if (r.landed) { landedAt = i; break; }
  }
  return { deployedAt, landedAt };
}

const routeFor = (seed: number) => planPlaneRoute(island, seed);

describe('plane route', () => {
  it('crosses plenty of land with doorsOpen < ejectAt < duration', () => {
    for (let seed = 0; seed < 40; seed++) {
      const r = routeFor(seed);
      expect(r.altitude).toBe(PLANE_ALTITUDE);
      expect(r.speed).toBe(PLANE_SPEED);
      expect(r.duration).toBeCloseTo(Math.hypot(r.bx - r.ax, r.bz - r.az) / r.speed, 6);
      expect(r.doorsOpen).toBeGreaterThan(0);
      expect(r.doorsOpen).toBeLessThan(r.ejectAt);
      expect(r.ejectAt).toBeLessThan(r.duration);
      // Endpoints outside the land.
      expect(island.isLand(r.ax, r.az)).toBe(false);
      expect(island.isLand(r.bx, r.bz)).toBe(false);
      expect(Math.hypot(r.ax, r.az)).toBeGreaterThan(island.half);
      expect(Math.hypot(r.bx, r.bz)).toBeGreaterThan(island.half);
      // Plenty of time over land (≥ 400 m of the 1000 m island).
      expect((r.ejectAt - r.doorsOpen) * r.speed).toBeGreaterThan(400);
      // Doors open over land, and the plane is not over land just before.
      const open = planeAt(r, r.doorsOpen + 0.2);
      expect(island.isLand(open.x, open.z)).toBe(true);
      const before = planeAt(r, r.doorsOpen - 0.5);
      expect(island.isLand(before.x, before.z)).toBe(false);
      // Nothing but sea after the last land.
      for (let t = r.ejectAt + 2; t <= r.duration; t += 1) {
        const p = planeAt(r, t);
        expect(island.isLand(p.x, p.z)).toBe(false);
      }
    }
  });

  it('is seeded and deterministic', () => {
    expect(routeFor(42)).toEqual(routeFor(42));
    expect(routeFor(1)).not.toEqual(routeFor(2));
    const yaws = new Set(Array.from({ length: 20 }, (_, i) => Math.round(routeFor(i).yaw * 4)));
    expect(yaws.size).toBeGreaterThan(5);
  });

  it('planeAt clamps to the endpoints and points along the route', () => {
    const r = routeFor(3);
    expect(planeAt(r, -10)).toMatchObject({ x: r.ax, z: r.az, y: r.altitude, yaw: r.yaw });
    expect(planeAt(r, 0)).toMatchObject({ x: r.ax, z: r.az });
    expect(planeAt(r, r.duration).x).toBeCloseTo(r.bx, 9);
    expect(planeAt(r, r.duration + 100).z).toBeCloseTo(r.bz, 9);
    const mid = planeAt(r, r.duration / 2);
    expect(mid.x).toBeCloseTo((r.ax + r.bx) / 2, 6);
    // yaw convention: forward = (sin yaw, -cos yaw).
    const dx = r.bx - r.ax, dz = r.bz - r.az, len = Math.hypot(dx, dz);
    expect(Math.sin(r.yaw)).toBeCloseTo(dx / len, 9);
    expect(-Math.cos(r.yaw)).toBeCloseTo(dz / len, 9);
    // Moves at PLANE_SPEED.
    const a = planeAt(r, 10), b = planeAt(r, 11);
    expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeCloseTo(PLANE_SPEED, 6);
  });
});

describe('plane and eject', () => {
  it('createPlaneMove rides at planeAt and stepMove does nothing', () => {
    const r = routeFor(5);
    const s = createPlaneMove(island, r, 4);
    const p = planeAt(r, 4);
    expect(s).toMatchObject({ x: p.x, y: p.y, z: p.z, yaw: r.yaw, air: 'plane', grounded: false });
    const before = structuredClone(s);
    expect(stepMove(island, s, input(BTN.forward | BTN.jump, -1), OPTS)).toEqual({ fallDamage: 0 });
    expect(s).toEqual(before);
    expect(stepAir(island, s, input(BTN.jump))).toEqual({ landed: false, deployed: false });
    expect(s).toEqual(before);
  });

  it('eject drops into freefall just below the plane with some forward speed', () => {
    const r = routeFor(5);
    const s = createPlaneMove(island, r, r.doorsOpen + 1);
    const y0 = s.y;
    eject(s, r);
    expect(s.air).toBe('freefall');
    expect(s.y).toBeLessThan(y0);
    expect(s.y).toBeGreaterThan(y0 - 10);
    const fwd = s.vx * Math.sin(r.yaw) - s.vz * Math.cos(r.yaw);
    expect(fwd).toBeGreaterThan(0);
    expect(fwd).toBeLessThan(PLANE_SPEED);
  });

  it('a full drop over Kestrel Isle lands on land with no fall damage', () => {
    const r = routeFor(11);
    const s = createPlaneMove(island, r, (r.doorsOpen + r.ejectAt) / 2);
    eject(s, r);
    const { deployedAt, landedAt } = fly(island, s, i => input(0, -0.6, r.yaw, i));
    expect(deployedAt).toBeGreaterThan(0);
    expect(landedAt).toBeGreaterThan(deployedAt);
    expect(s.air).toBeNull();
    expect(s.grounded).toBe(true);
    const after = stepMove(island, s, input(0, 0, r.yaw), OPTS);
    expect(after.fallDamage).toBe(0);
    expect(s.grounded).toBe(true);
  });
});

describe('freefall', () => {
  const steady = (pitch: number, buttons = BTN.forward, air: 'freefall' | 'parachute' = 'freefall') => {
    const isl = flatIsland();
    const s = falling(isl, 3000, air);
    for (let i = 0; i < 300; i++) stepAir(isl, s, input(buttons, pitch, 0, i));
    return { h: Math.hypot(s.vx, s.vz), v: -s.vy, s };
  };

  it('diving straight down falls fast with little horizontal speed', () => {
    const dive = steady(-Math.PI / 2);
    expect(dive.v).toBeCloseTo(FREEFALL_MAX_FALL, 0);
    expect(dive.h).toBeLessThan(FREEFALL_GLIDE_SPEED * 0.35);
  });

  it('looking level glides at full speed and falls slowly', () => {
    const level = steady(0);
    expect(level.v).toBeCloseTo(FREEFALL_MIN_FALL, 0);
    expect(level.h).toBeCloseTo(FREEFALL_GLIDE_SPEED, 0);
    // Looking up behaves like level.
    expect(steady(1).v).toBeCloseTo(FREEFALL_MIN_FALL, 0);
    // Half dive in between.
    const half = steady(-Math.PI / 4);
    expect(half.v).toBeGreaterThan(FREEFALL_MIN_FALL + 5);
    expect(half.v).toBeLessThan(FREEFALL_MAX_FALL - 5);
  });

  it('WASD steers relative to yaw; no keys bleeds horizontal speed off', () => {
    const isl = flatIsland();
    const s = falling(isl, 3000);
    for (let i = 0; i < 120; i++) stepAir(isl, s, input(BTN.forward, 0, Math.PI / 2, i));
    expect(s.vx).toBeGreaterThan(10);
    expect(Math.abs(s.vz)).toBeLessThan(1e-6);
    const t = falling(isl, 3000);
    for (let i = 0; i < 120; i++) stepAir(isl, t, input(BTN.right, 0, 0, i));
    expect(t.vx).toBeGreaterThan(10);
    for (let i = 0; i < 300; i++) stepAir(isl, t, input(0, 0, 0, i));
    expect(Math.hypot(t.vx, t.vz)).toBeLessThan(0.5);
  });

  it('velocity changes are smoothed, not instant', () => {
    const isl = flatIsland();
    const s = falling(isl, 3000);
    stepAir(isl, s, input(BTN.forward, -Math.PI / 2));
    expect(-s.vy).toBeLessThan(FREEFALL_MIN_FALL);
    expect(Math.hypot(s.vx, s.vz)).toBeLessThan(2);
  });

  it('Space deploys above MIN_DEPLOY_HEIGHT (after the minimum freefall)', () => {
    const isl = flatIsland();
    const s = falling(isl, 200);
    expect(stepAir(isl, s, input(0))).toEqual({ landed: false, deployed: false });
    expect(s.air).toBe('freefall');
    while (s.airTime < MIN_FREEFALL_BEFORE_DEPLOY) stepAir(isl, s, input(0));
    expect(stepAir(isl, s, input(BTN.jump))).toEqual({ landed: false, deployed: true });
    expect(s.air).toBe('parachute');
    // Already open: Space again reports nothing new.
    expect(stepAir(isl, s, input(BTN.jump)).deployed).toBe(false);
  });

  it('holding Space through the jump does not open the chute until MIN_FREEFALL_BEFORE_DEPLOY', () => {
    const r = routeFor(3);
    const s = createPlaneMove(island, r, r.doorsOpen + 2);
    eject(s, r);
    let t = 0;
    for (let i = 0; i < 60; i++) {
      const res = stepAir(island, s, input(BTN.jump, 0, r.yaw, i));
      if (res.deployed) break;
      t += DT;
    }
    expect(s.air).toBe('parachute');
    expect(t).toBeGreaterThanOrEqual(MIN_FREEFALL_BEFORE_DEPLOY - 1e-6);
    expect(t).toBeLessThan(MIN_FREEFALL_BEFORE_DEPLOY + DT + 1e-6);
    // A short tap right after the jump (released before the window) leaves you in freefall.
    const q = createPlaneMove(island, r, r.doorsOpen + 2);
    eject(q, r);
    for (let i = 0; i < 6; i++) stepAir(island, q, input(BTN.jump, 0, r.yaw, i));
    for (let i = 0; i < 60; i++) stepAir(island, q, input(0, 0, r.yaw, i));
    expect(q.air).toBe('freefall');
    // Same rule through stepMove with uneven frame times (client prediction).
    const u = createPlaneMove(island, r, r.doorsOpen + 2);
    eject(u, r);
    let ut = 0;
    for (let i = 0; i < 100 && u.air === 'freefall'; i++) {
      const dt = 0.007 + (i % 4) * 0.009;
      stepMove(island, u, input(BTN.jump, 0, r.yaw, i, dt), OPTS);
      ut += dt;
    }
    expect(u.air).toBe('parachute');
    expect(ut).toBeGreaterThan(MIN_FREEFALL_BEFORE_DEPLOY);
  });

  it('Space below MIN_DEPLOY_HEIGHT does nothing; you land in freefall with no damage', () => {
    const isl = flatIsland();
    const s = falling(isl, MIN_DEPLOY_HEIGHT - 5);
    const { deployedAt, landedAt } = fly(isl, s, i => input(BTN.jump, 0, 0, i));
    expect(deployedAt).toBe(-1);
    expect(landedAt).toBeGreaterThanOrEqual(0);
    expect(s.y).toBe(5);
    expect(stepMove(isl, s, input(0), OPTS).fallDamage).toBe(0);
  });

  it('auto-deploys at AUTO_DEPLOY_HEIGHT', () => {
    const isl = flatIsland();
    const s = falling(isl, 400);
    let h = Infinity;
    const { deployedAt } = fly(isl, s, i => {
      if (s.air === 'freefall') h = heightAboveGround(isl, s);
      return input(BTN.forward, -Math.PI / 2, 0, i);
    });
    expect(deployedAt).toBeGreaterThan(0);
    expect(h).toBeLessThanOrEqual(AUTO_DEPLOY_HEIGHT);
    expect(h).toBeGreaterThan(AUTO_DEPLOY_HEIGHT - FREEFALL_MAX_FALL * DT - 1);
  });
});

describe('parachute', () => {
  it('sinks slowly with gentle steering', () => {
    const isl = flatIsland();
    const s = falling(isl, 3000, 'parachute');
    for (let i = 0; i < 300; i++) stepAir(isl, s, input(BTN.forward, 0, 0, i));
    expect(-s.vy).toBeCloseTo(CHUTE_FALL, 1);
    expect(Math.hypot(s.vx, s.vz)).toBeCloseTo(CHUTE_GLIDE_SPEED, 1);
    expect(s.vz).toBeLessThan(0);
  });

  it('opening the chute slows a fast dive smoothly', () => {
    const isl = flatIsland();
    const s = falling(isl, 2000);
    for (let i = 0; i < 200; i++) stepAir(isl, s, input(0, -Math.PI / 2, 0, i));
    stepAir(isl, s, input(BTN.jump, -Math.PI / 2));
    expect(s.air).toBe('parachute');
    expect(-s.vy).toBeGreaterThan(CHUTE_FALL * 3);
    for (let i = 0; i < 90; i++) stepAir(isl, s, input(0, 0, 0, i));
    expect(-s.vy).toBeCloseTo(CHUTE_FALL, 0);
  });
});

describe('landing', () => {
  it('lands on the ground: air null, grounded, no vertical speed, no fall damage afterwards', () => {
    const isl = flatIsland();
    const s = falling(isl, 150);
    s.vy = -FREEFALL_MAX_FALL;
    const { landedAt } = fly(isl, s, i => input(BTN.forward, 0, 0, i));
    expect(landedAt).toBeGreaterThan(0);
    expect(s).toMatchObject({ y: 5, air: null, grounded: true, swimming: false, vy: 0, peakY: 5 });
    let dmg = 0;
    for (let i = 0; i < 30; i++) dmg += stepMove(isl, s, input(BTN.forward, 0, 0, i), OPTS).fallDamage;
    expect(dmg).toBe(0);
    expect(s.grounded).toBe(true);
    expect(s.y).toBe(5);
    expect(s.z).toBeLessThan(0);
  });

  it('lands in water swimming', () => {
    const isl = flatIsland([], 5, () => true);
    const s = falling(isl, 50, 'parachute');
    fly(isl, s, i => input(0, 0, 0, i));
    expect(s).toMatchObject({ air: null, grounded: true, swimming: true, y: SWIM_FEET });
  });

  it('lands on a roof', () => {
    const roof: Building = { poi: 't', x: 0, z: 0, w: 20, d: 20, h: 10, y: 5, color: 0 };
    const isl = flatIsland([roof]);
    const s = falling(isl, 60, 'parachute');
    expect(heightAboveGround(isl, s)).toBeCloseTo(50, 6);
    fly(isl, s, i => input(0, 0, 0, i));
    expect(s.y).toBe(15);
    expect(s.air).toBeNull();
  });

  it('clamps to the island bounds', () => {
    const isl = flatIsland();
    const s = falling(isl, 2000);
    for (let i = 0; i < 1200; i++) stepAir(isl, s, input(BTN.forward, 0, Math.PI / 2, i));
    expect(s.x).toBe(isl.half - 1);
  });

  it('stepMove delegates to stepAir with no fall damage', () => {
    const isl = flatIsland();
    const a = falling(isl, 120), b = falling(isl, 120);
    for (let i = 0; i < 2000 && (a.air || b.air); i++) {
      const inp = input(BTN.forward | (i === 10 ? BTN.jump : 0), -0.3, 0.4, i);
      expect(stepMove(isl, a, inp, OPTS).fallDamage).toBe(0);
      stepAir(isl, b, inp);
      expect(a).toEqual(b);
    }
    expect(a.air).toBeNull();
  });
});

describe('determinism', () => {
  it('same inputs give identical states', () => {
    const r: PlaneRoute = routeFor(9);
    const runOnce = () => {
      const s = createPlaneMove(island, r, r.doorsOpen + 3);
      eject(s, r);
      const out: MoveState[] = [];
      for (let i = 0; i < 6000 && s.air; i++) {
        const buttons = (i % 9 < 5 ? BTN.forward : BTN.left) | (i === 140 ? BTN.jump : 0);
        stepMove(island, s, input(buttons, -0.8 + Math.sin(i / 20) * 0.6, r.yaw + Math.cos(i / 30), i, 0.01 + (i % 5) * 0.008), OPTS);
        out.push(structuredClone(s));
      }
      return out;
    };
    const a = runOnce();
    expect(a.at(-1)!.air).toBeNull();
    expect(runOnce()).toEqual(a);
  });

  it('clamps dt like stepMove', () => {
    const isl = flatIsland();
    const a = falling(isl, 300), b = falling(isl, 300);
    stepAir(isl, a, input(BTN.forward, 0, 0, 0, 5));
    stepAir(isl, b, input(BTN.forward, 0, 0, 0, 0.05));
    expect(a).toEqual(b);
    const c = falling(isl, 300);
    const y = c.y;
    stepAir(isl, c, input(BTN.forward, 0, 0, 0, -1));
    expect(c.y).toBe(y);
  });
});

describe('redeploy', () => {
  it('starts under an open parachute REDEPLOY_HEIGHT above the ground', () => {
    const land = island.pois[0];
    const s = createRedeployMove(island, land.x, land.z, 1.2);
    expect(s).toMatchObject({ air: 'parachute', grounded: false, yaw: 1.2, x: land.x, z: land.z });
    expect(heightAboveGround(island, s)).toBeCloseTo(REDEPLOY_HEIGHT, 6);
    const { deployedAt, landedAt } = fly(island, s, i => input(0, 0, 1.2, i));
    expect(deployedAt).toBe(-1);
    expect(landedAt).toBeGreaterThan(0);
    expect(s.air).toBeNull();
  });
});

describe('createMoveState', () => {
  it('starts on foot (air null)', () => {
    expect(createMoveState(flatIsland(), 0, 0).air).toBeNull();
  });
});
