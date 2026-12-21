import { describe, expect, it } from 'vitest';
import { createIsland, DEFAULT_ISLAND } from '../shared/src/island';
import { STORM_CIRCLES, STORM_SPEED_SCALE, stormDurationSeconds, stormStateAt, type StormSpeed } from '../shared/src/rules';
import { inStorm, planStorm, STORM_START_RADIUS_FACTOR, stormAt } from '../shared/src/storm';

const island = createIsland(DEFAULT_ISLAND);
const SPEEDS: StormSpeed[] = ['relaxed', 'normal', 'fast', 'blitz'];
const SEEDS = [1, 7, 42, 1234, 99999, 0xdeadbeef];

describe('planStorm', () => {
  it('is deterministic for (island, seed, speed)', () => {
    for (const speed of SPEEDS) {
      expect(planStorm(island, 42, speed)).toEqual(planStorm(island, 42, speed));
    }
    expect(planStorm(island, 1, 'normal').centers).not.toEqual(planStorm(island, 2, 'normal').centers);
  });

  it('has 8 circles with radii = fraction * half', () => {
    const plan = planStorm(island, 7, 'normal');
    expect(plan.centers).toHaveLength(8);
    expect(plan.radii).toEqual(STORM_CIRCLES.map(c => c.radiusFraction * island.half));
    expect(plan.half).toBe(island.half);
    expect(plan.speed).toBe('normal');
  });

  it('nests every circle inside the previous one (several seeds, every speed)', () => {
    for (const speed of SPEEDS) {
      for (const seed of SEEDS) {
        const plan = planStorm(island, seed, speed);
        let px = 0, pz = 0, pr = island.half * STORM_START_RADIUS_FACTOR;
        for (let i = 0; i < 8; i++) {
          const d = Math.hypot(plan.centers[i].x - px, plan.centers[i].z - pz);
          expect(d + plan.radii[i]).toBeLessThanOrEqual(pr + 1e-9);
          px = plan.centers[i].x; pz = plan.centers[i].z; pr = plan.radii[i];
        }
      }
    }
  });

  it('puts circle centres, and always the final one, on land', () => {
    for (let seed = 0; seed < 40; seed++) {
      const plan = planStorm(island, seed * 7919 + 3, 'normal');
      for (const c of plan.centers) expect(island.isLand(c.x, c.z)).toBe(true);
      expect(plan.radii[7]).toBe(0);
    }
  });

  it('ends sensibly: a small but playable last circle, then closes fully at a land centre', () => {
    for (const speed of SPEEDS) {
      const plan = planStorm(island, 13, speed);
      // Circle 7 (second to last) is still a few metres wide; circle 8 closes to a point.
      expect(plan.radii[6]).toBeGreaterThan(5);
      expect(plan.radii[6]).toBeLessThan(island.half * 0.1);
      expect(plan.radii[7]).toBe(0);
      expect(island.isLand(plan.centers[7].x, plan.centers[7].z)).toBe(true);
      for (let i = 1; i < 8; i++) expect(plan.radii[i]).toBeLessThan(plan.radii[i - 1]);
    }
  });

  it('starts from a circle that covers the island corners', () => {
    const v = stormAt(planStorm(island, 5, 'normal'), 0);
    expect(v.x).toBe(0);
    expect(v.z).toBe(0);
    for (const [x, z] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      expect(inStorm(v, x * island.half, z * island.half)).toBe(false);
    }
  });
});

describe('stormAt', () => {
  it('shrinks monotonically and every sampled circle stays inside the earlier ones', () => {
    for (const speed of SPEEDS) {
      const plan = planStorm(island, 77, speed);
      const total = stormDurationSeconds(speed);
      let prev = stormAt(plan, 0);
      for (let t = 0.5; t <= total + 5; t += 0.5) {
        const v = stormAt(plan, t);
        expect(v.radius).toBeLessThanOrEqual(prev.radius + 1e-9);
        expect(Math.hypot(v.x - prev.x, v.z - prev.z) + v.radius).toBeLessThanOrEqual(prev.radius + 1e-6);
        prev = v;
      }
    }
  });

  it('matches stormStateAt timing', () => {
    for (const speed of SPEEDS) {
      const plan = planStorm(island, 3, speed);
      const total = stormDurationSeconds(speed);
      for (let t = 0; t < total; t += 3.7) {
        const v = stormAt(plan, t), st = stormStateAt(t, speed);
        expect(v.circle).toBe(st.circle);
        expect(v.closing).toBe(st.closing);
        expect(v.damagePerSecond).toBe(STORM_CIRCLES[st.circle].damagePerSecond);
        expect(v.nextRadius).toBe(plan.radii[st.circle]);
        // circle 0 starts at half·√2 instead of half; afterwards radii agree with stormStateAt.
        if (st.circle > 0) expect(v.radius).toBeCloseTo(st.radiusFraction * plan.half, 6);
        // phaseRemaining lands exactly on the phase boundary.
        const after = stormStateAt(t + v.phaseRemaining + 1e-6, speed);
        const before = stormStateAt(t + v.phaseRemaining - 1e-3, speed);
        expect(before.circle === st.circle && before.closing === st.closing).toBe(true);
        expect(after.circle !== st.circle || after.closing !== st.closing || t + v.phaseRemaining >= total - 1e-6).toBe(true);
      }
    }
  });

  it('first phase lasts hold * speed scale', () => {
    for (const speed of SPEEDS) {
      const v = stormAt(planStorm(island, 3, speed), 0);
      expect(v.phaseRemaining).toBeCloseTo(STORM_CIRCLES[0].hold * STORM_SPEED_SCALE[speed], 6);
      expect(v.closing).toBe(false);
    }
  });

  it('reaches the end circle exactly when each shrink finishes', () => {
    const plan = planStorm(island, 11, 'normal');
    let t = 0;
    for (let i = 0; i < 8; i++) {
      t += STORM_CIRCLES[i].hold + STORM_CIRCLES[i].shrink;
      const v = stormAt(plan, t - 1e-7);
      expect(v.x).toBeCloseTo(plan.centers[i].x, 3);
      expect(v.z).toBeCloseTo(plan.centers[i].z, 3);
      expect(v.radius).toBeCloseTo(plan.radii[i], 3);
    }
  });

  it('faster speeds finish sooner', () => {
    const ends = SPEEDS.map(speed => {
      const plan = planStorm(island, 9, speed);
      let t = 0;
      while (stormAt(plan, t).phaseRemaining > 0) t += 1;
      return t;
    });
    for (let i = 1; i < ends.length; i++) expect(ends[i]).toBeLessThan(ends[i - 1]);
    expect(ends[1]).toBeCloseTo(stormDurationSeconds('normal'), -1);
  });

  it('after the storm ends: radius 0 at the final centre, phaseRemaining 0', () => {
    for (const speed of SPEEDS) {
      const plan = planStorm(island, 21, speed);
      for (const t of [stormDurationSeconds(speed), stormDurationSeconds(speed) + 1, 1e6]) {
        const v = stormAt(plan, t);
        expect(v.radius).toBe(0);
        expect(v.phaseRemaining).toBe(0);
        expect(v.closing).toBe(false);
        expect(v.circle).toBe(7);
        expect(v.x).toBe(plan.centers[7].x);
        expect(v.z).toBe(plan.centers[7].z);
        expect(v.damagePerSecond).toBe(STORM_CIRCLES[7].damagePerSecond);
        expect(inStorm(v, v.x + 0.01, v.z)).toBe(true);
      }
    }
  });

  it('treats negative time as the match start', () => {
    const plan = planStorm(island, 4, 'fast');
    expect(stormAt(plan, -10)).toEqual(stormAt(plan, 0));
  });
});

describe('inStorm', () => {
  const view = { circle: 2, closing: false, x: 10, z: -20, radius: 50, nextX: 0, nextZ: 0, nextRadius: 30, phaseRemaining: 5, damagePerSecond: 4 };
  it('compares distance to the radius', () => {
    expect(inStorm(view, 10, -20)).toBe(false);
    expect(inStorm(view, 59, -20)).toBe(false);
    expect(inStorm(view, 60, -20)).toBe(false);
    expect(inStorm(view, 61, -20)).toBe(true);
    expect(inStorm(view, 10 + 36, -20 + 36)).toBe(true);
  });
});
