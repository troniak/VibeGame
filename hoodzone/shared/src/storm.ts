/**
 * Storm plan (seeded circle centres) and runtime state for Kestrel Isle.
 * Timing comes from STORM_CIRCLES / STORM_SPEED_SCALE / stormStateAt in rules.ts.
 *
 * Circle 0 starts from a circle centred on (0,0) with radius half·√2, so it covers the island corners.
 * Note: stormStateAt reports radiusFraction 1 for that start; here we use its closing progress
 * instead, so the drawn radius starts at half·√2 and ends exactly at radii[0].
 * Each circle i ends at (centers[i], radii[i]) and fits fully inside the previous end circle, so the
 * interpolated (moving + shrinking) circle always stays inside the previous one too.
 */
import type { Island } from './island';
import type { StormPlan, StormView } from './protocol';
import { createRng } from './rng';
import { STORM_CIRCLES, STORM_SPEED_SCALE, stormStateAt, type StormSpeed } from './rules';
import { dcos, dhypot, dsin } from './detmath';

/** Radius of the circle the storm starts from, as a multiple of the island half-size. */
export const STORM_START_RADIUS_FACTOR = Math.SQRT2;

const CANDIDATES = 24;
/** Keep a small margin so float error never pushes a circle outside its parent. */
const NEST_MARGIN = 0.98;

function landScore(island: Island, x: number, z: number, r: number): number {
  if (!island.isLand(x, z)) return -1;
  if (r <= 0) return 1;
  let land = 0;
  const rings = [0.45, 0.85];
  for (const k of rings) {
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      if (island.isLand(x + dcos(ang) * r * k, z + dsin(ang) * r * k)) land++;
    }
  }
  return land / (rings.length * 8);
}

export function planStorm(island: Island, seed: number, speed: StormSpeed): StormPlan {
  const half = island.half;
  const rng = createRng((seed ^ 0x570f3a1d) >>> 0);
  const radii = STORM_CIRCLES.map(c => c.radiusFraction * half);
  const centers: { x: number; z: number }[] = [];
  let px = 0, pz = 0, pr = half * STORM_START_RADIUS_FACTOR;

  for (let i = 0; i < STORM_CIRCLES.length; i++) {
    const r = radii[i];
    const maxOff = Math.max(0, pr - r) * NEST_MARGIN;
    let best: { x: number; z: number } | null = null, bestScore = -Infinity;
    for (let k = 0; k < CANDIDATES; k++) {
      const ang = rng() * Math.PI * 2;
      const d = Math.sqrt(rng()) * maxOff;
      let x = px + dcos(ang) * d, z = pz + dsin(ang) * d;
      // The first circle also stays within the island square so play doesn't drift out to sea.
      if (i === 0) {
        const lim = Math.max(0, half - r);
        x = Math.max(-lim, Math.min(lim, x));
        z = Math.max(-lim, Math.min(lim, z));
        if (dhypot(x - px, z - pz) > maxOff) continue;
      }
      const score = landScore(island, x, z, r);
      if (score > bestScore) { bestScore = score; best = { x, z }; }
    }
    if (!best || bestScore < 0) {
      // No random candidate on land: scan a polar grid inside the allowed disk, else stay put.
      best = { x: px, z: pz };
      if (!island.isLand(px, pz)) scan: for (let ring = 1; ring <= 12; ring++) {
        const d = (ring / 12) * maxOff;
        for (let a = 0; a < 24; a++) {
          const ang = (a / 24) * Math.PI * 2;
          const x = px + dcos(ang) * d, z = pz + dsin(ang) * d;
          if (island.isLand(x, z)) { best = { x, z }; break scan; }
        }
      }
    }
    centers.push(best);
    px = best.x; pz = best.z; pr = r;
  }
  return { speed, half, centers, radii };
}

export function stormAt(plan: StormPlan, seconds: number): StormView {
  const t = Math.max(0, seconds);
  const s = STORM_SPEED_SCALE[plan.speed];
  const n = STORM_CIRCLES.length;
  const last = plan.centers[n - 1];

  // Locate the phase and the time left in it (same walk as stormStateAt).
  let acc = 0, phaseRemaining = 0, finished = true;
  for (let i = 0; i < n; i++) {
    const c = STORM_CIRCLES[i];
    acc += c.hold * s;
    if (t < acc) { phaseRemaining = acc - t; finished = false; break; }
    acc += c.shrink * s;
    if (t < acc) { phaseRemaining = acc - t; finished = false; break; }
  }
  // stormStateAt walks the table by subtraction and the loop above by addition, so right at the very end
  // their float rounding can disagree; if stormStateAt already reports the finished storm, trust it.
  const st = stormStateAt(t, plan.speed);
  if (!finished && st.circle === n - 1 && !st.closing && st.radiusFraction === 0) finished = true;
  if (finished) {
    return {
      circle: n - 1, closing: false, x: last.x, z: last.z, radius: 0,
      nextX: last.x, nextZ: last.z, nextRadius: 0, phaseRemaining: 0,
      damagePerSecond: STORM_CIRCLES[n - 1].damagePerSecond,
    };
  }

  const i = st.circle;
  const startFrac = i === 0 ? 1 : STORM_CIRCLES[i - 1].radiusFraction;
  const endFrac = STORM_CIRCLES[i].radiusFraction;
  const progress = st.closing && startFrac !== endFrac
    ? Math.min(1, Math.max(0, (startFrac - st.radiusFraction) / (startFrac - endFrac)))
    : 0;
  const from = i === 0 ? { x: 0, z: 0 } : plan.centers[i - 1];
  const fromR = i === 0 ? plan.half * STORM_START_RADIUS_FACTOR : plan.radii[i - 1];
  const to = plan.centers[i], toR = plan.radii[i];
  return {
    circle: i,
    closing: st.closing,
    x: from.x + (to.x - from.x) * progress,
    z: from.z + (to.z - from.z) * progress,
    radius: fromR + (toR - fromR) * progress,
    nextX: to.x, nextZ: to.z, nextRadius: toR,
    phaseRemaining,
    damagePerSecond: STORM_CIRCLES[i].damagePerSecond,
  };
}

/** True when (x, z) is outside the safe zone. On the boundary counts as safe. */
export function inStorm(view: StormView, x: number, z: number): boolean {
  return dhypot(x - view.x, z - view.z) > view.radius;
}
