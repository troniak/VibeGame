/** Survival rules and storm tables. Storm runs in Phase 2; the table lives here so both sides share it. */

export const HEALTH = {
  maxHp: 100,
  plateArmor: 50,
  plateSlots: 3,
  carryPlates: 8,
  carryMedkits: 3,
  plateSeconds: 1.6,
  medkitSeconds: 4.5,
} as const;

export type StormSpeed = 'relaxed' | 'normal' | 'fast' | 'blitz';

export interface StormCircle {
  /** Seconds the circle waits before it starts closing. */
  hold: number;
  /** Seconds it takes to shrink to the next radius. */
  shrink: number;
  /** Radius as a fraction of the island half-size when this circle finishes closing. */
  radiusFraction: number;
  /** HP lost per second outside the safe zone during this circle (armor is ignored). */
  damagePerSecond: number;
}

/** Eight circles; Normal speed totals 905 s (about 15 minutes). */
export const STORM_CIRCLES: StormCircle[] = [
  { hold: 120, shrink: 90, radiusFraction: 0.72, damagePerSecond: 1 },
  { hold: 90, shrink: 75, radiusFraction: 0.5, damagePerSecond: 2 },
  { hold: 75, shrink: 60, radiusFraction: 0.34, damagePerSecond: 4 },
  { hold: 60, shrink: 50, radiusFraction: 0.22, damagePerSecond: 6 },
  { hold: 50, shrink: 40, radiusFraction: 0.14, damagePerSecond: 8 },
  { hold: 40, shrink: 35, radiusFraction: 0.08, damagePerSecond: 10 },
  { hold: 30, shrink: 30, radiusFraction: 0.035, damagePerSecond: 14 },
  { hold: 20, shrink: 40, radiusFraction: 0, damagePerSecond: 20 },
];

export const STORM_SPEED_SCALE: Record<StormSpeed, number> = {
  relaxed: 1.5,
  normal: 1,
  fast: 0.7,
  blitz: 0.45,
};

/** Speed scale, falling back to Normal for an unknown speed (e.g. a bad value from saved settings). */
function speedScale(speed: StormSpeed): number {
  return Object.prototype.hasOwnProperty.call(STORM_SPEED_SCALE, speed) ? STORM_SPEED_SCALE[speed] : STORM_SPEED_SCALE.normal;
}

export function stormDurationSeconds(speed: StormSpeed): number {
  const s = speedScale(speed);
  return STORM_CIRCLES.reduce((t, c) => t + (c.hold + c.shrink) * s, 0);
}

/**
 * Returns which circle is active and the current safe radius fraction at a time since match start.
 * Non-finite or negative times are treated as 0 (match start); unknown speeds fall back to Normal.
 */
export function stormStateAt(seconds: number, speed: StormSpeed): { circle: number; closing: boolean; radiusFraction: number } {
  const s = speedScale(speed);
  let t = Number.isFinite(seconds) && seconds > 0 ? seconds : 0, prev = 1;
  for (let i = 0; i < STORM_CIRCLES.length; i++) {
    const c = STORM_CIRCLES[i];
    const hold = c.hold * s, shrink = c.shrink * s;
    if (t < hold) return { circle: i, closing: false, radiusFraction: prev };
    t -= hold;
    if (t < shrink) return { circle: i, closing: true, radiusFraction: prev + (c.radiusFraction - prev) * (t / shrink) };
    t -= shrink;
    prev = c.radiusFraction;
  }
  return { circle: STORM_CIRCLES.length - 1, closing: false, radiusFraction: 0 };
}
