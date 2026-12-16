import { DT } from '../../../core/fixedStep';
import type { Vec2 } from '../../../core/math';
import { flood } from '../../flood';
import { BOSS_FLANK_EVERY, BOSS_RANGE, CHASE_HOLD_DIST } from '../../tuning';
import type { BossState, Enemy, World } from '../../types';
import { isWalkable } from '../pathfind';
import { lineOfSight } from '../perception';

/** Ticks between two moves to the far side of the player. */
const FLANK_TICKS = Math.round(BOSS_FLANK_EVERY / DT);
/** Two angles round the player closer than this count as equal (the earlier tile in row-major order wins). */
const ANGLE_EPS = 1e-9;

export type Arena = BossState['arena'];

export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const sameTile = (a: Vec2, b: Vec2): boolean =>
  Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y);
export const inArena = (a: Arena, x: number, y: number): boolean => x >= a.x0 && x <= a.x1 && y >= a.y0 && y <= a.y1;

/** Empty floor inside the arena (doors excluded: the boss never opens one). The filter for his path searches. */
export const arenaFloor = (world: World, a: Arena, x: number, y: number): boolean =>
  inArena(a, x, y) && world.grid.tile(x, y) === 'empty';

/**
 * Flood steps from the boss's tile to every arena tile he can reach: walkable arena floor connected to his own tile
 * through such tiles (-1 elsewhere), so an arena split by walls cannot leave him planning a path that does not exist.
 */
function arenaReach(world: World, b: Enemy, a: Arena): Int16Array {
  const { width, height } = world.grid;
  return flood(world, b.pos, width * height, (x, y) => arenaFloor(world, a, x, y) && isWalkable(world, x, y));
}

/**
 * Where the boss heads when no tile of the band qualifies (R16b, his only goal before AI stage B): the player's tile
 * while it is arena floor he can reach, otherwise the reachable arena tile whose centre is nearest the player
 * (row-major order on a tie).
 */
export function arenaGoal(world: World, b: Enemy, a: Arena): Vec2 {
  const { width } = world.grid;
  const reach = arenaReach(world, b, a);
  const p = world.player.pos;
  const px = Math.floor(p.x);
  const py = Math.floor(p.y);
  if (inArena(a, px, py) && reach[py * width + px]! >= 0) return { x: px + 0.5, y: py + 0.5 };
  let best = { x: Math.floor(b.pos.x) + 0.5, y: Math.floor(b.pos.y) + 0.5 };
  let bestD = Infinity;
  for (let y = a.y0; y <= a.y1; y++) {
    for (let x = a.x0; x <= a.x1; x++) {
      if (reach[y * width + x]! < 0) continue;
      const c = { x: x + 0.5, y: y + 0.5 };
      const d = dist(c, p);
      if (d < bestD) {
        best = c;
        bestD = d;
      }
    }
  }
  return best;
}

/** True if `at` is within BOSS_RANGE of the player (bounds included) with lineOfSight to him. */
function inBand(world: World, at: Vec2): boolean {
  const d = dist(at, world.player.pos);
  return d >= BOSS_RANGE[0] && d <= BOSS_RANGE[1] && lineOfSight(world, at, world.player.pos);
}

/**
 * True if the boss may fight from the tile with centre `tile`: in the band (inBand), not the player's tile and with no
 * other living enemy's centre on it.
 */
function fightTile(world: World, b: Enemy, tile: Vec2): boolean {
  if (sameTile(tile, world.player.pos) || !inBand(world, tile)) return false;
  return !world.enemies.some((e) => e !== b && e.state !== 'dead' && sameTile(e.pos, tile));
}

/**
 * The tiles the boss may fight from (AI stage B), in row-major order, each with its flood steps from his own tile:
 * arena tiles he can reach (arenaReach) whose centre lies within BOSS_RANGE of the player with line of sight to him,
 * except the player's tile and the tile of any other living enemy (fightTile). His own tile may be one.
 */
export function bandTiles(world: World, b: Enemy, a: Arena): { tile: Vec2; steps: number }[] {
  const { width } = world.grid;
  const reach = arenaReach(world, b, a);
  const out: { tile: Vec2; steps: number }[] = [];
  for (let y = a.y0; y <= a.y1; y++) {
    for (let x = a.x0; x <= a.x1; x++) {
      const steps = reach[y * width + x]!;
      if (steps < 0) continue;
      const tile = { x: x + 0.5, y: y + 0.5 };
      if (!fightTile(world, b, tile)) continue;
      out.push({ tile, steps });
    }
  }
  return out;
}

/**
 * Where the active boss walks (AI stage B); ratzenhuber.ts asks at most every REPATH_INTERVAL. A goal equal to his own
 * position means he holds his ground. He always knows where the player is; no rng value is drawn.
 * 1. Once BOSS_FLANK_EVERY seconds have passed since `flankTick` (the activation at first) he picks the far side of
 *    the player: the band tile (bandTiles) with the widest angle round the player from his own position, the first in
 *    row-major order on a tie; `flankTick` becomes this tick. The tile is stored as `s.goal` and kept until he stands
 *    on it; arriving sets `flankTick` again, so he then holds (rules 2 and 3) for BOSS_FLANK_EVERY before the next
 *    pick. A goal he is still walking to is kept, also when the time comes, only while he may still fight from it
 *    (fightTile: in the band, not the player's tile, no other living enemy on it), so a long way round is walked to
 *    its end and not turned back half-way (in a large arena the far side is more than BOSS_FLANK_EVERY away). A goal
 *    that no longer qualifies (the player walked up to it or out of its sight, a dog stands on it) is dropped at
 *    once: when the time has come a new far side is picked, otherwise rules 2 and 3 apply with no new pick and
 *    `flankTick` unchanged, so he never walks on towards a tile next to the player.
 * 2. With no such goal, nearer than BOSS_RANGE, farther, or without line of sight: the band tile fewest flood steps
 *    away (row-major on a tie), so he backs away from a player who closes in and comes up to one who hides.
 * 3. Inside the band with line of sight: he holds.
 * 4. With no band tile at all (the player far outside the arena, or behind a closed door): `s.goal` is dropped and he
 *    acts as before stage B, heading for arenaGoal and holding within CHASE_HOLD_DIST with line of sight; a due move
 *    to the far side waits for a band tile.
 */
export function bossGoal(world: World, b: Enemy, s: BossState): Vec2 {
  const p = world.player.pos;
  const here = { x: b.pos.x, y: b.pos.y };
  if (s.goal && sameTile(b.pos, s.goal)) {
    delete s.goal;
    s.flankTick = world.tick;
  }
  const due = world.tick - s.flankTick >= FLANK_TICKS;
  if (s.goal && !fightTile(world, b, s.goal)) delete s.goal;
  if (s.goal) return { x: s.goal.x, y: s.goal.y };
  if (!due && inBand(world, b.pos)) return here;
  const band = bandTiles(world, b, s.arena);
  if (band.length === 0) {
    delete s.goal;
    return dist(b.pos, p) <= CHASE_HOLD_DIST && lineOfSight(world, b.pos, p) ? here : arenaGoal(world, b, s.arena);
  }
  let best = band[0]!;
  if (due) {
    const rx = b.pos.x - p.x;
    const ry = b.pos.y - p.y;
    let widest = -Infinity;
    for (const c of band) {
      const tx = c.tile.x - p.x;
      const ty = c.tile.y - p.y;
      const angle = Math.atan2(Math.abs(tx * ry - ty * rx), tx * rx + ty * ry);
      if (angle > widest + ANGLE_EPS) {
        best = c;
        widest = angle;
      }
    }
    s.flankTick = world.tick;
    s.goal = { x: best.tile.x, y: best.tile.y };
  } else {
    delete s.goal;
    for (const c of band) if (c.steps < best.steps) best = c;
  }
  return { x: best.tile.x, y: best.tile.y };
}
