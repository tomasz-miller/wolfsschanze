import { normAngle } from '../core/math';
import { cos, sin } from '../core/trig';
import type { Vec2 } from '../core/math';
import { DT } from '../core/fixedStep';
import { clampAgainstActors } from './actorCollision';
import type { Blocker } from './actorCollision';
import { clampAgainstDecor } from './decorCollision';
import { isPassable } from './doors';
import { ENEMY_RADIUS, MAX_SUBSTEP, PLAYER_RADIUS, PLAYER_SNEAK_SPEED, PLAYER_SPEED } from './tuning';
import type { Command, Enemy, World } from './types';

/**
 * A moving actor. Against walls and solid decor footprints it is a square of half-size `half`; against other actors a
 * circle of `radius` (see actorCollision.ts). `self` is the moving enemy, or null for the player.
 */
interface Body {
  pos: Vec2;
  half: number;
  radius: number;
  self: Enemy | null;
  /** First actor that shortened the move, if any. */
  blocker?: Blocker;
}

/**
 * True if the whole tile stops a moving body: not passable (see isPassable). Solid decor no longer blocks its tile here;
 * it collides by its footprint (clampAgainstDecor). A* and the validator still treat a decor tile as blocked.
 */
export function isBlockedTile(world: World, tx: number, ty: number): boolean {
  return !isPassable(world, tx, ty);
}

/**
 * Moves the body centre along one axis by `d`; if the square body (half-size `body.half`) would overlap
 * a blocking tile, the coordinate is clamped exactly to that tile's face. Solid decor footprints (clampAgainstDecor)
 * and then living actors (clampAgainstActors) shorten the move further.
 */
function moveAxis(world: World, body: Body, axis: 'x' | 'y', d: number): void {
  const p = body.pos;
  const r = body.half;
  const next = p[axis] + d;
  const other = axis === 'x' ? p.y : p.x;
  // Tiles overlapped by the box on the other axis (strict overlap: flush contact does not collide).
  const o0 = Math.floor(other - r);
  const o1 = Math.ceil(other + r) - 1;
  const a0 = Math.floor(next - r);
  const a1 = Math.ceil(next + r) - 1;
  const old = p[axis];
  let result = next;
  // Tiles already overlapped before the move: behind the centre they are being left (free to move away);
  // ahead of the centre, moving further in is refused. Only tiles newly entered clamp to their face.
  if (d > 0) {
    const entered = Math.ceil(old + r);
    for (let t = a0; t <= a1; t++) {
      if (t + 0.5 <= old || !rowBlocked(world, axis, t, o0, o1)) continue;
      result = t >= entered ? t - r : old;
      break;
    }
  } else {
    const entered = Math.floor(old - r) - 1;
    for (let t = a1; t >= a0; t--) {
      if (t + 0.5 >= old || !rowBlocked(world, axis, t, o0, o1)) continue;
      result = t <= entered ? t + 1 + r : old;
      break;
    }
  }
  result = clampAgainstDecor(world, p, r, axis, result);
  const c = clampAgainstActors(world, body.self, p, body.radius, axis, result);
  if (c.blocker !== undefined && body.blocker === undefined) body.blocker = c.blocker;
  p[axis] = c.value;
}

/** Any blocking tile at coordinate `t` on `axis`, across the other-axis range o0..o1. */
function rowBlocked(world: World, axis: 'x' | 'y', t: number, o0: number, o1: number): boolean {
  for (let o = o0; o <= o1; o++) {
    if (axis === 'x' ? isBlockedTile(world, t, o) : isBlockedTile(world, o, t)) return true;
  }
  return false;
}

/** Moves a body by (dx, dy) in sub-steps of at most MAX_SUBSTEP, axis-separated (x then y) for sliding. */
function moveBody(world: World, body: Body, dx: number, dy: number): void {
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / MAX_SUBSTEP));
  const sx = dx / n;
  const sy = dy / n;
  for (let i = 0; i < n; i++) {
    if (sx !== 0) moveAxis(world, body, 'x', sx);
    if (sy !== 0) moveAxis(world, body, 'y', sy);
  }
}

/** Moves the player by (dx, dy): square body against walls, circle of PLAYER_RADIUS against living enemies. */
export function movePlayerBy(world: World, dx: number, dy: number): void {
  moveBody(world, { pos: world.player.pos, half: PLAYER_RADIUS, radius: PLAYER_RADIUS, self: null }, dx, dy);
}

/**
 * Moves an enemy by (dx, dy): square of half-size ENEMY_RADIUS against walls and closed doors (same rule as the
 * player), circle of ENEMY_RADIUS against the player and other living enemies. Returns the first actor that
 * shortened the move, if any.
 */
export function moveEnemyBy(world: World, e: Enemy, dx: number, dy: number): Blocker | undefined {
  const body: Body = { pos: e.pos, half: ENEMY_RADIUS, radius: ENEMY_RADIUS, self: e };
  moveBody(world, body, dx, dy);
  return body.blocker;
}

/**
 * Applies turn and movement for one tick; `player.moved` tells whether the player actually moved (R12d), and
 * `player.sneaking` is set only when that move was made with `cmd.sneak`.
 */
export function movePlayer(world: World, cmd: Command): void {
  const p = world.player;
  p.angle = normAngle(p.angle + cmd.turn);
  p.moved = false;
  delete p.sneaking;

  if (cmd.forward === 0 && cmd.strafe === 0) return;

  const cosA = cos(p.angle);
  const sinA = sin(p.angle);
  let vx = cmd.forward * cosA - cmd.strafe * sinA;
  let vy = cmd.forward * sinA + cmd.strafe * cosA;
  if (cmd.forward !== 0 && cmd.strafe !== 0) {
    vx *= Math.SQRT1_2;
    vy *= Math.SQRT1_2;
  }
  const { x, y } = p.pos;
  const speed = cmd.sneak ? PLAYER_SNEAK_SPEED : PLAYER_SPEED;
  movePlayerBy(world, vx * speed * DT, vy * speed * DT);
  p.moved = p.pos.x !== x || p.pos.y !== y;
  if (p.moved && cmd.sneak) p.sneaking = true;
}
