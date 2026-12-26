import { atan2 } from './trig';

export interface Vec2 {
  x: number;
  y: number;
}

const TWO_PI = Math.PI * 2;

/** Normalizes an angle to the range (-PI, PI]. */
export function normAngle(a: number): number {
  let r = a % TWO_PI;
  if (r <= -Math.PI) r += TWO_PI;
  else if (r > Math.PI) r -= TWO_PI;
  return r;
}

/** Angle in radians of the direction from `from` to `to` (atan2 of the delta). */
export function angleTo(from: Vec2, to: Vec2): number {
  return atan2(to.y - from.y, to.x - from.x);
}
