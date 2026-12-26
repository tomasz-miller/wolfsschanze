import { describe, expect, it } from 'vitest';
import { createRng } from '../../src/core/rng';
import { atan2, cos, sin } from '../../src/core/trig';

/** Two units in the last place of a result near 1: V8's own functions are within one of the true value. */
const ULPS = 4.5e-16;

describe('trig', () => {
  it('agrees with the native functions to the last bits', () => {
    const r = createRng(1);
    for (let i = 0; i < 50_000; i++) {
      const range = i % 3 === 0 ? 0.01 : i % 3 === 1 ? 8 : 1000;
      const a = (r.next() - 0.5) * range;
      const b = (r.next() - 0.5) * range;
      expect(Math.abs(sin(a) - Math.sin(a))).toBeLessThanOrEqual(ULPS);
      expect(Math.abs(cos(a) - Math.cos(a))).toBeLessThanOrEqual(ULPS);
      expect(Math.abs(atan2(a, b) - Math.atan2(a, b))).toBeLessThanOrEqual(ULPS);
    }
  });

  it('is exact on the axes and diagonals, near multiples of PI / 2 included', () => {
    for (let n = -8; n <= 8; n++) {
      const a = (n * Math.PI) / 2;
      expect(Math.abs(sin(a) - Math.sin(a))).toBeLessThanOrEqual(1e-30);
      expect(Math.abs(cos(a) - Math.cos(a))).toBeLessThanOrEqual(1e-30);
    }
    for (const y of [-1, -0, 0, 1]) for (const x of [-1, -0, 0, 1]) expect(Object.is(atan2(y, x), Math.atan2(y, x))).toBe(true);
  });

  it('passes NaN on', () => {
    expect([sin(NaN), cos(NaN)]).toEqual([NaN, NaN]);
    for (const v of [0, 1]) expect([atan2(NaN, v), atan2(v, NaN)]).toEqual([NaN, NaN]);
  });
});
