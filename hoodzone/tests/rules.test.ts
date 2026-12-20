import { describe, expect, it } from 'vitest';
import { HEALTH, STORM_CIRCLES, STORM_SPEED_SCALE, stormDurationSeconds, stormStateAt, type StormSpeed } from '../shared/src/rules';

const SPEEDS: StormSpeed[] = ['relaxed', 'normal', 'fast', 'blitz'];

describe('storm circles', () => {
  it('has exactly 8 circles', () => {
    expect(STORM_CIRCLES).toHaveLength(8);
  });

  it('radius fractions strictly decrease to 0', () => {
    let prev = 1;
    for (const c of STORM_CIRCLES) {
      expect(c.radiusFraction).toBeLessThan(prev);
      expect(c.radiusFraction).toBeGreaterThanOrEqual(0);
      prev = c.radiusFraction;
    }
    expect(STORM_CIRCLES[STORM_CIRCLES.length - 1].radiusFraction).toBe(0);
  });

  it('damage is non-decreasing and timings positive', () => {
    for (let i = 0; i < STORM_CIRCLES.length; i++) {
      const c = STORM_CIRCLES[i];
      expect(c.hold).toBeGreaterThan(0);
      expect(c.shrink).toBeGreaterThan(0);
      expect(c.damagePerSecond).toBeGreaterThan(0);
      if (i > 0) expect(c.damagePerSecond).toBeGreaterThanOrEqual(STORM_CIRCLES[i - 1].damagePerSecond);
    }
  });
});

describe('stormStateAt', () => {
  it.each(SPEEDS)('%s: t=0 is circle 0 at full radius, holding', speed => {
    expect(stormStateAt(0, speed)).toEqual({ circle: 0, closing: false, radiusFraction: 1 });
  });

  it('interpolates mid-shrink', () => {
    const c0 = STORM_CIRCLES[0];
    const mid = stormStateAt(c0.hold + c0.shrink / 2, 'normal');
    expect(mid.circle).toBe(0);
    expect(mid.closing).toBe(true);
    expect(mid.radiusFraction).toBeCloseTo((1 + c0.radiusFraction) / 2, 6);

    const c1 = STORM_CIRCLES[1];
    const t = c0.hold + c0.shrink + c1.hold + c1.shrink * 0.25;
    const s = stormStateAt(t, 'normal');
    expect(s.circle).toBe(1);
    expect(s.closing).toBe(true);
    expect(s.radiusFraction).toBeCloseTo(c0.radiusFraction + (c1.radiusFraction - c0.radiusFraction) * 0.25, 6);
  });

  it('scales with speed', () => {
    const c0 = STORM_CIRCLES[0];
    const s = STORM_SPEED_SCALE.relaxed;
    const mid = stormStateAt((c0.hold + c0.shrink / 2) * s, 'relaxed');
    expect(mid.closing).toBe(true);
    expect(mid.radiusFraction).toBeCloseTo((1 + c0.radiusFraction) / 2, 6);
  });

  it('radius is non-increasing over time', () => {
    let prev = Infinity;
    const total = stormDurationSeconds('normal');
    for (let t = 0; t <= total + 10; t += 1) {
      const r = stormStateAt(t, 'normal').radiusFraction;
      expect(r).toBeLessThanOrEqual(prev + 1e-12);
      prev = r;
    }
  });

  it.each(SPEEDS)('%s: radius is 0 after the total duration', speed => {
    const total = stormDurationSeconds(speed);
    expect(stormStateAt(total, speed).radiusFraction).toBe(0);
    expect(stormStateAt(total + 100, speed).radiusFraction).toBe(0);
    expect(stormStateAt(total + 100, speed).circle).toBe(STORM_CIRCLES.length - 1);
  });
});

describe('storm speeds', () => {
  it('relaxed > normal > fast > blitz durations', () => {
    const d = SPEEDS.map(stormDurationSeconds);
    for (let i = 1; i < d.length; i++) expect(d[i]).toBeLessThan(d[i - 1]);
  });

  it('relaxed is 1.5x normal', () => {
    expect(stormDurationSeconds('relaxed')).toBeCloseTo(stormDurationSeconds('normal') * 1.5, 6);
  });

  it('normal duration equals the sum of hold + shrink', () => {
    expect(stormDurationSeconds('normal')).toBe(STORM_CIRCLES.reduce((t, c) => t + c.hold + c.shrink, 0));
  });
});

describe('HEALTH', () => {
  it('3 plates x 50 = 150 armor', () => {
    expect(HEALTH.plateSlots).toBe(3);
    expect(HEALTH.plateArmor).toBe(50);
    expect(HEALTH.plateSlots * HEALTH.plateArmor).toBe(150);
    expect(HEALTH.maxHp).toBe(100);
  });
});

describe('storm totals (pinned)', () => {
  it.each([
    ['relaxed', 1357.5], ['normal', 905], ['fast', 633.5], ['blitz', 407.25],
  ] as [StormSpeed, number][])('%s totals %d s', (speed, seconds) => {
    expect(stormDurationSeconds(speed)).toBeCloseTo(seconds, 6);
  });

  it('every circle: radius non-increasing, hold and shrink positive', () => {
    let prev = 1;
    for (const c of STORM_CIRCLES) {
      expect(c.radiusFraction).toBeLessThanOrEqual(prev);
      expect(c.hold).toBeGreaterThan(0);
      expect(c.shrink).toBeGreaterThan(0);
      prev = c.radiusFraction;
    }
  });
});
