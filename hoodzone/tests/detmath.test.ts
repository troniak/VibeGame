import { describe, expect, it } from 'vitest';
import { dcos, dexp, dhypot, dhypot3, dsin } from '../shared/src/detmath';

/** IEEE-754 bit pattern of a double as 16 hex digits (big-endian). */
function bits(v: number): string {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, v);
  return dv.getBigUint64(0).toString(16).padStart(16, '0');
}

/** Deterministic sample points: a fixed grid over [-1e4, 1e4] with small jitter. */
function samples(count: number, lo: number, hi: number): number[] {
  const out: number[] = [];
  const stepSize = (hi - lo) / count;
  for (let i = 0; i <= count; i++) out.push(lo + i * stepSize + 1.23e-5 * (i % 7));
  return out;
}

// Golden outputs: [input, dsin bits, dcos bits]. Any conforming JS engine must reproduce these
// exactly, because detmath uses only correctly rounded operations. Generated once on V8.
const GOLDEN_TRIG: [number, string, string][] = [
  [0.1, '3fb98eaecb8bcb2c', '3fefd712f9a817c1'],
  [0.5, '3fdeaee8744b05f0', '3fec1528065b7d50'],
  [1, '3feaed548f090cee', '3fe14a280fb5068c'],
  [1.5, '3fefeb7a9b2c6d8b', '3fb21bd54fc5f9a7'],
  [2, '3fed18f6ead1b446', 'bfdaa22657537205'],
  [0.7853981633974483, '3fe6a09e667f3bcc', '3fe6a09e667f3bcd'],
  [1.5707963267948966, '3ff0000000000000', '3c91a62633145c07'],
  [3.141592653589793, '3ca1a62633145c07', 'bff0000000000000'],
  [3, '3fc210386db6d55b', 'bfefae04be85e5d2'],
  [4.71238898038469, 'bff0000000000000', 'bcaa79394c9e8a0a'],
  [5.5, 'bfe693c94e0ab057', '3fe6ad6c3c07d448'],
  [6.283185307179586, 'bcb1a62633145c07', '3ff0000000000000'],
  [-0.7, 'bfe49d6e694619b8', '3fe87996529f9d93'],
  [-2.4, 'bfe59d64f5c3d19b', 'bfe798bab490d185'],
  [10, 'bfe1689ef5f34f53', 'bfead9ac890c6b1f'],
  [100, 'bfe03425b78c4db8', '3feb981dbf665fdf'],
  [1234.5678, '3fb3fa00084ee3dd', 'bfefe7053dc31387'],
  [-9999.99, '3fd2f2efefee1372', 'bfee90b3c9522989'],
  [1e-8, '3e45798ee2308c3a', '3ff0000000000000'],
  [2.356194490192345, '3fe6a09e667f3bcd', 'bfe6a09e667f3bcc'],
  [3.9269908169872414, 'bfe6a09e667f3bcb', 'bfe6a09e667f3bce'],
  [0.123456789, '3fbf8653acecff98', '3fefc1a655cf4602'],
  [0.987654321, '3feab629978fa78e', '3fe19eeb7c6c2316'],
  [42, 'bfed5424ff4c0fed', 'bfd9995c01b055a6'],
  [-42, '3fed5424ff4c0fed', 'bfd9995c01b055a6'],
  [6.2831, 'bf165cde2f18c804', '3feffffffe0be81f'],
  [10000, 'bfd38f2fa75d9289', 'bfee780e88ec4409'],
  [-10000, '3fd38f2fa75d9289', 'bfee780e88ec4409'],
  [777.777, 'bfef22fae961d3a1', '3fcd8840faadf98b'],
];

const GOLDEN_HYPOT: [number, number, string][] = [
  [3, 4, '4014000000000000'],
  [1, 1, '3ff6a09e667f3bcd'],
  [123.456, -789.012, '4088f4e59fc8ba50'],
  [0.1, 0.2, '3fcc9f25c5bfedda'],
  [0.001, 500, '407f4000000044b8'],
];

describe('detmath accuracy', () => {
  it('dsin / dcos are within 1e-12 of Math over [-1e4, 1e4]', () => {
    let maxSin = 0, maxCos = 0;
    for (const x of samples(400_000, -1e4, 1e4)) {
      maxSin = Math.max(maxSin, Math.abs(dsin(x) - Math.sin(x)));
      maxCos = Math.max(maxCos, Math.abs(dcos(x) - Math.cos(x)));
    }
    expect(maxSin).toBeLessThan(1e-12);
    expect(maxCos).toBeLessThan(1e-12);
  });

  it('dsin / dcos are within 1e-15 of Math on the generation range [0, 2*pi)', () => {
    for (const x of samples(100_000, 0, Math.PI * 2 - 1e-9)) {
      expect(Math.abs(dsin(x) - Math.sin(x))).toBeLessThan(1e-15);
      expect(Math.abs(dcos(x) - Math.cos(x))).toBeLessThan(1e-15);
    }
  });

  it('dhypot matches Math.hypot to within an ulp-scale relative error', () => {
    for (const x of samples(2000, -1500, 1500)) {
      const y = x * 0.37 - 211.5;
      const ref = Math.hypot(x, y);
      expect(Math.abs(dhypot(x, y) - ref)).toBeLessThanOrEqual(ref * 4e-16);
    }
  });
});

describe('detmath golden bit patterns (must match on every JS engine)', () => {
  it.each(GOLDEN_TRIG)('trig(%s)', (x, sinBits, cosBits) => {
    expect(bits(dsin(x))).toBe(sinBits);
    expect(bits(dcos(x))).toBe(cosBits);
  });

  it.each(GOLDEN_HYPOT)('dhypot(%s, %s)', (x, y, h) => {
    expect(bits(dhypot(x, y))).toBe(h);
  });
});

describe('detmath identities and edge cases', () => {
  it('sin is odd and cos is even (exactly)', () => {
    for (const x of samples(20_000, 0, 1e4)) {
      expect(dsin(-x)).toBe(-dsin(x));
      expect(dcos(-x)).toBe(dcos(x));
    }
  });

  it('sin^2 + cos^2 = 1 and cos(x) = sin(x + pi/2) approximately', () => {
    for (const x of samples(20_000, -1e4, 1e4)) {
      const s = dsin(x), c = dcos(x);
      expect(Math.abs(s * s + c * c - 1)).toBeLessThan(1e-14);
      expect(Math.abs(dsin(x + Math.PI / 2) - c)).toBeLessThan(1e-11);
    }
  });

  it('is 2*pi periodic to within accuracy', () => {
    for (const x of samples(5000, -100, 100)) {
      expect(Math.abs(dsin(x + 2 * Math.PI) - dsin(x))).toBeLessThan(1e-13);
      expect(Math.abs(dcos(x + 2 * Math.PI) - dcos(x))).toBeLessThan(1e-13);
    }
  });

  it('stays within [-1, 1]', () => {
    for (const x of samples(50_000, -1e4, 1e4)) {
      expect(Math.abs(dsin(x))).toBeLessThanOrEqual(1);
      expect(Math.abs(dcos(x))).toBeLessThanOrEqual(1);
    }
  });

  it('handles zeros and non-finite inputs like Math', () => {
    expect(Object.is(dsin(0), 0)).toBe(true);
    expect(Object.is(dsin(-0), -0)).toBe(true);
    expect(dcos(0)).toBe(1);
    expect(dcos(-0)).toBe(1);
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(dsin(v)).toBeNaN();
      expect(dcos(v)).toBeNaN();
    }
    expect(dhypot(Infinity, NaN)).toBe(Infinity);
    expect(dhypot(NaN, -Infinity)).toBe(Infinity);
    expect(dhypot(NaN, 1)).toBeNaN();
    expect(dhypot(-3, -4)).toBe(5);
    expect(Object.is(dhypot(-0, -0), 0)).toBe(true);
  });
});

describe('dexp / dhypot3 (shared movement, combat)', () => {
  // Golden bits, generated once on V8: any conforming engine must reproduce them.
  const GOLDEN_EXP: [number, string][] = [
    [-0.7, '3fdfc80db9dd5542'],
    [-0.0125, '3fef9a3cc26c0f05'],
    [0.5, '3ffa61298e1e069c'],
    [1, '4005bf0a8b14576a'],
    [-20, '3e21b48655f37267'],
    [3.3, '403b1cd5e7807b7b'],
  ];
  it('matches the golden bits', () => {
    for (const [x, e] of GOLDEN_EXP) expect(bits(dexp(x))).toBe(e);
  });

  it('is within 2 ulp of Math.exp over its range', () => {
    for (let x = -700; x <= 700; x += 0.0731) {
      const want = Math.exp(x);
      expect(Math.abs(dexp(x) - want)).toBeLessThanOrEqual(want * 4.5e-16);
    }
  });

  it('handles the edges', () => {
    expect(dexp(0)).toBe(1);
    expect(dexp(-1000)).toBe(0);
    expect(dexp(1000)).toBe(Infinity);
    expect(dexp(NaN)).toBeNaN();
  });

  it('dhypot3 is the Euclidean length', () => {
    expect(dhypot3(2, 3, 6)).toBe(7);
    expect(dhypot3(0, 0, 0)).toBe(0);
  });
});
