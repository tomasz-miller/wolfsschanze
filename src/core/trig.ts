/**
 * Sine, cosine and atan2 for the simulation, the same to the last bit on every machine. The native Math functions are
 * not: V8 compiles them per CPU and on arm64 the compiler fuses multiply-adds, so a few results in a thousand differ
 * from x64 in the last bit, and the same seed and commands play out differently. Here every step is a plain JS double
 * operation, which the language defines exactly. The sim must use these, never the native ones
 * (tests/sim/crossCpu.test.ts); the renderer and the audio may use Math.
 *
 * A port of fdlibm's s_sin.c, s_cos.c, e_atan2.c and s_atan.c (the source of V8's own versions), whose notice reads:
 * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved. Developed at SunPro, a Sun Microsystems, Inc.
 * business. Permission to use, copy, modify, and distribute this software is freely granted, provided that this notice
 * is preserved.
 *
 * Finite arguments only; sin and cos for |x| up to about 8e5 (the sim's angles stay within a turn or two).
 */

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
/** Index of the double's high word in `u32`. */
const HI = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1 ? 1 : 0;

/** Exponent and top mantissa bits of |x|, as an integer that orders like |x|. */
function highWord(x: number): number {
  f64[0] = x;
  return u32[HI]! & 0x7fffffff;
}

/** The double with this high word and a zero low word. */
function fromHighWord(h: number): number {
  u32[HI] = h;
  u32[1 - HI] = 0;
  return f64[0]!;
}

const TINY = 2 ** -27;

/** Sine of x + y for |x| up to about PI / 4, y the tail of x. */
function kernelSin(x: number, y: number): number {
  if (Math.abs(x) < TINY) return x;
  const z = x * x;
  const v = z * x;
  const r =
    8.33333333332248946124e-3 +
    z * (-1.98412698298579493134e-4 + z * (2.75573137070700676789e-6 + z * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10)));
  const S1 = -1.66666666666666324348e-1;
  return y === 0 ? x + v * (S1 + z * r) : x - (z * (0.5 * y - v * r) - y - v * S1);
}

/** Cosine of x + y for |x| up to about PI / 4, y the tail of x. */
function kernelCos(x: number, y: number): number {
  if (Math.abs(x) < TINY) return 1;
  const h = highWord(x);
  const z = x * x;
  const r =
    z *
    (4.16666666666666019037e-2 +
      z *
        (-1.38888888888741095749e-3 +
          z * (2.48015872894767294178e-5 + z * (-2.75573143513906633035e-7 + z * (2.08757232129817482790e-9 + z * -1.13596475577881948265e-11)))));
  if (h < 0x3fd33333) return 1 - (0.5 * z - (z * r - x * y));
  const q = h > 0x3fe90000 ? 0.28125 : fromHighWord(h - 0x00200000);
  return 1 - q - (0.5 * z - q - (z * r - x * y));
}

/** PI / 2 in three parts of 33 bits (P1, P2, P3), each with its tail. */
const P1 = 1.57079632673412561417;
const P1_TAIL = 6.07710050650619224932e-11;
const P2 = 6.07710050630396597660e-11;
const P2_TAIL = 2.02226624879595063154e-21;
const P3 = 2.02226624871116645580e-21;
const P3_TAIL = 8.47842766036889956997e-32;
const TWO_OVER_PI = 6.36619772367581382433e-1;

/** Reduces x to [n, y0, y1]: x = n * PI / 2 + y0 + y1 with |y0| up to about PI / 4 and y1 its tail. */
function reduce(x: number): [number, number, number] {
  if (highWord(x) <= 0x3fe921fb) return [0, x, 0];
  const t = Math.abs(x);
  const e = highWord(x) >> 20;
  const n = Math.trunc(t * TWO_OVER_PI + 0.5);
  let r = t - n * P1;
  let w = n * P1_TAIL;
  let y0 = r - w;
  // Close to a multiple of PI / 2 the leading bits cancel: go on with the next part of PI / 2.
  if (e - (highWord(y0) >> 20) > 16) {
    let before = r;
    w = n * P2;
    r = before - w;
    w = n * P2_TAIL - (before - r - w);
    y0 = r - w;
    if (e - (highWord(y0) >> 20) > 49) {
      before = r;
      w = n * P3;
      r = before - w;
      w = n * P3_TAIL - (before - r - w);
      y0 = r - w;
    }
  }
  const y1 = r - y0 - w;
  return x < 0 ? [-n, -y0, -y1] : [n, y0, y1];
}

export function sin(x: number): number {
  const [n, y0, y1] = reduce(x);
  const s = n & 1 ? kernelCos(y0, y1) : kernelSin(y0, y1);
  return n & 2 ? -s : s;
}

export function cos(x: number): number {
  const [n, y0, y1] = reduce(x);
  const c = n & 1 ? kernelSin(y0, y1) : kernelCos(y0, y1);
  return (n + 1) & 2 ? -c : c;
}

/** atan(0.5), atan(1), atan(1.5), atan(Infinity), each with its tail. */
const ATAN_HI = [4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1, 1.57079632679489655800] as const;
const ATAN_LO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17] as const;

/** Arctangent of a non-negative number. */
function atanPositive(a: number): number {
  if (a >= 2 ** 66) return ATAN_HI[3] + ATAN_LO[3];
  if (a < 2 ** -29) return a;
  let x = a;
  let part: 0 | 1 | 2 | 3 | -1 = -1;
  if (a >= 2.4375) {
    part = 3;
    x = -1 / a;
  } else if (a >= 1.1875) {
    part = 2;
    x = (a - 1.5) / (1 + 1.5 * a);
  } else if (a >= 0.6875) {
    part = 1;
    x = (a - 1) / (a + 1);
  } else if (a >= 0.4375) {
    part = 0;
    x = (2 * a - 1) / (2 + a);
  }
  const z = x * x;
  const w = z * z;
  const s1 =
    z *
    (3.33333333333329318027e-1 +
      w *
        (1.42857142725034663711e-1 +
          w * (9.09088713343650656196e-2 + w * (6.66107313738753120669e-2 + w * (4.97687799461593236017e-2 + w * 1.62858201153657823623e-2)))));
  const s2 =
    w *
    (-1.99999999998764832476e-1 +
      w * (-1.11111104054623557880e-1 + w * (-7.69187620504482999495e-2 + w * (-5.83357013379057348645e-2 + w * -3.65315727442169155270e-2))));
  return part === -1 ? x - x * (s1 + s2) : ATAN_HI[part] - (x * (s1 + s2) - ATAN_LO[part] - x);
}

const PI_TAIL = 1.2246467991473531772e-16;

/** Angle of the vector (x, y), in [-PI, PI], with the signed zeros of Math.atan2. */
export function atan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  const left = x < 0 || Object.is(x, -0);
  const negative = y < 0 || Object.is(y, -0);
  let a: number;
  if (y === 0) a = left ? Math.PI : 0;
  else if (x === 0) a = Math.PI / 2;
  else {
    a = atanPositive(Math.abs(y / x));
    if (left) a = Math.PI - (a - PI_TAIL);
  }
  return negative ? -a : a;
}
