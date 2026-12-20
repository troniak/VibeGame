/**
 * Deterministic replacements for the Math functions that ECMAScript does not require to be
 * correctly rounded (Math.sin, Math.cos, Math.hypot, ...). Engines (V8, SpiderMonkey,
 * JavaScriptCore) may return results that differ by an ulp, and world generation uses hard
 * thresholds on one shared RNG stream, so one flipped comparison would shift the whole island.
 *
 * Everything here uses only exactly specified operations: + - * / (IEEE-754 binary64, correctly
 * rounded, and JS never fuses a*b+c into an FMA), Math.sqrt, Math.round, Math.floor and
 * comparisons. The same input therefore gives the same bits on every conforming engine.
 *
 * These are not correctly rounded; they are within about 1e-15 absolute of the true value for
 * |x| <= 1e5 radians (tested to < 1e-12 over [-1e4, 1e4]). Larger arguments still give a
 * deterministic result but lose accuracy (the Cody-Waite reduction below is only exact while
 * k = round(x * 2/pi) fits in about 20 bits). Generation only feeds angles in [0, 2*pi).
 */

const TWO_OVER_PI = 6.36619772367581382433e-1; // 0x3FE45F306DC9C883

// pi/2 split in the fdlibm (Cody-Waite) style: PIO2_1 and PIO2_2 have 33 significant bits, so
// k * PIO2_1 and k * PIO2_2 are exact for |k| < 2^20, and x - k * PIO2_1 is exact.
const PIO2_1 = 1.57079632673412561417e+0; //  0x3FF921FB54400000
const PIO2_2 = 6.07710050630396597660e-11; // 0x3DD0B4611A600000
const PIO2_3 = 2.02226624879595063154e-21; // 0x3BA3198A2E037073 (pio2_2t: the rest of pi/2)

// fdlibm __kernel_sin / __kernel_cos minimax coefficients on [-pi/4, pi/4].
const S1 = -1.66666666666666324348e-1;
const S2 = 8.33333333332248946124e-3;
const S3 = -1.98412698298579493134e-4;
const S4 = 2.75573137070700676789e-6;
const S5 = -2.50507602534068634195e-8;
const S6 = 1.58969099521155010221e-10;

const C1 = 4.16666666666666019037e-2;
const C2 = -1.38888888888741095749e-3;
const C3 = 2.48015872894767294178e-5;
const C4 = -2.75573143513906633035e-7;
const C5 = 2.08757232129817482790e-9;
const C6 = -1.13596475577881948265e-11;

/** sin on the reduced range [-pi/4, pi/4]. Horner, fixed evaluation order. */
function kernelSin(r: number): number {
  const z = r * r;
  return r + r * z * (S1 + z * (S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)))));
}

/** cos on the reduced range [-pi/4, pi/4]. */
function kernelCos(r: number): number {
  const z = r * r;
  const hz = 0.5 * z;
  const w = 1 - hz;
  // ((1 - w) - hz) recovers the rounding error of 1 - hz exactly (fdlibm trick).
  return w + (((1 - w) - hz) + z * z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6))))));
}

/** Reduces x to r in [-pi/4, pi/4] (approximately) and quadrant q in 0..3, with x = r + k*pi/2. */
function reduce(x: number): { r: number; q: number } {
  const k = Math.round(x * TWO_OVER_PI);
  const r = ((x - k * PIO2_1) - k * PIO2_2) - k * PIO2_3;
  // k is an integer-valued double; this is exact for |k| < 2^53 and handles negative k.
  const q = k - 4 * Math.floor(k / 4);
  return { r, q };
}

/** Deterministic Math.sin replacement. NaN / +-Infinity give NaN; +-0 is preserved. */
export function dsin(x: number): number {
  if (!Number.isFinite(x)) return NaN;
  if (x === 0) return x;
  const { r, q } = reduce(x);
  switch (q) {
    case 0: return kernelSin(r);
    case 1: return kernelCos(r);
    case 2: return -kernelSin(r);
    default: return -kernelCos(r);
  }
}

/** Deterministic Math.cos replacement. NaN / +-Infinity give NaN. */
export function dcos(x: number): number {
  if (!Number.isFinite(x)) return NaN;
  const { r, q } = reduce(x);
  switch (q) {
    case 0: return kernelCos(r);
    case 1: return -kernelSin(r);
    case 2: return -kernelCos(r);
    default: return kernelSin(r);
  }
}

/**
 * Deterministic 2D Math.hypot replacement: sqrt(x*x + y*y) with only correctly rounded ops.
 * Unlike Math.hypot there is no overflow/underflow rescaling; that is fine for world
 * coordinates (|x|, |y| far below 1e150). Infinity in either argument gives Infinity, else NaN
 * propagates, matching Math.hypot for the cases generation can hit.
 */
export function dhypot(x: number, y: number): number {
  if (x === Infinity || x === -Infinity || y === Infinity || y === -Infinity) return Infinity;
  return Math.sqrt(x * x + y * y);
}
