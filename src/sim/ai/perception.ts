import { cos, sin } from '../../core/trig';
import type { Vec2 } from '../../core/math';
import { isPassable } from '../doors';
import { VIEW_HALF_ANGLE, VIEW_RANGE } from '../tuning';
import type { Enemy, World } from '../types';

const COS_HALF_ANGLE = cos(VIEW_HALF_ANGLE);

/**
 * Grid line of sight from `a` to `b` (grid DDA). Sight is blocked by every tile that is not passable (isPassable):
 * solid tiles, tiles covered by a moving pushwall, and doors with `open` below DOOR_PASSABLE_OPEN. The tiles holding
 * the two end points do not block. A line through the exact corner of two tiles is blocked if either of them blocks.
 * Actors and decor never block sight.
 */
export function lineOfSight(world: World, a: Vec2, b: Vec2): boolean {
  let tx = Math.floor(a.x);
  let ty = Math.floor(a.y);
  const ex = Math.floor(b.x);
  const ey = Math.floor(b.y);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const deltaX = dx === 0 ? Infinity : Math.abs(1 / dx);
  const deltaY = dy === 0 ? Infinity : Math.abs(1 / dy);
  let tMaxX = dx === 0 ? Infinity : (dx > 0 ? tx + 1 - a.x : a.x - tx) * deltaX;
  let tMaxY = dy === 0 ? Infinity : (dy > 0 ? ty + 1 - a.y : a.y - ty) * deltaY;
  // Upper bound on tiles visited; guards against float drift missing the end tile.
  let budget = Math.abs(ex - tx) + Math.abs(ey - ty) + 2;
  const blocks = (x: number, y: number): boolean => !(x === ex && y === ey) && !isPassable(world, x, y);

  while ((tx !== ex || ty !== ey) && budget-- > 0) {
    if (tMaxX < tMaxY) {
      tx += stepX;
      tMaxX += deltaX;
    } else if (tMaxY < tMaxX) {
      ty += stepY;
      tMaxY += deltaY;
    } else {
      if (blocks(tx + stepX, ty) || blocks(tx, ty + stepY)) return false;
      tx += stepX;
      ty += stepY;
      tMaxX += deltaX;
      tMaxY += deltaY;
    }
    if (blocks(tx, ty)) return false;
  }
  return true;
}

/**
 * True if the enemy's eyes see point `p`: within VIEW_RANGE, within VIEW_HALF_ANGLE of its facing, and with grid line
 * of sight (lineOfSight; the tile holding `p` never blocks, so a closed door's own centre is seen). Does not check
 * whether the enemy is alive.
 */
export function seesPoint(world: World, e: Enemy, p: Vec2): boolean {
  const dx = p.x - e.pos.x;
  const dy = p.y - e.pos.y;
  const d2 = dx * dx + dy * dy;
  if (d2 > VIEW_RANGE * VIEW_RANGE) return false;
  if (cos(e.angle) * dx + sin(e.angle) * dy < COS_HALF_ANGLE * Math.sqrt(d2)) return false;
  return lineOfSight(world, e.pos, p);
}

/** True if a living enemy sees the player (seesPoint at the player's position). */
export function canSee(world: World, e: Enemy): boolean {
  if (e.state === 'dead') return false;
  return seesPoint(world, e, world.player.pos);
}
