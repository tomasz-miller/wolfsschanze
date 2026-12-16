import type { Vec2 } from '../../core/math';
import { flood } from '../flood';
import { COVER_STEPS, ENEMY_ATTACK_RANGE } from '../tuning';
import type { Cover, Enemy, World } from '../types';
import { isWalkable } from './pathfind';
import { lineOfSight } from './perception';

/** Peek neighbours in the order they are tried: E, S, W, N, then SE, SW, NW, NE. */
const PEEK_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
];

const centre = (x: number, y: number): Vec2 => ({ x: x + 0.5, y: y + 0.5 });
const inTile = (p: Vec2, x: number, y: number): boolean => Math.floor(p.x) === x && Math.floor(p.y) === y;

/**
 * Where `e` takes cover from the player's last known position `lastSeen` (AI stage B). A candidate is an `empty`
 * (never a door), walkable tile at most COVER_STEPS 4-neighbour steps from `e`'s tile over walkable tiles (its own tile
 * included) without lineOfSight from its centre to `lastSeen`. It needs a peek tile: the first neighbour in the order
 * E, S, W, N, SE, SW, NW, NE that is `empty` and walkable (a diagonal also needs both orthogonal neighbours it passes
 * walkable, no corner cutting), has lineOfSight to `lastSeen` and lies within ENEMY_ATTACK_RANGE of it. Neither tile
 * may be the lastSeen tile, hold the centre of another living enemy, or be another living enemy's `cover` tile or peek.
 * The nearest candidate by flood steps wins, ties to the smaller y, then x. Sight ignores decor and is blocked by
 * closed doors (lineOfSight), so decor is never cover. Uses only what the enemy knows, never the player's true
 * position; draws no rng value. Returns tile centres, or undefined when no candidate has a peek.
 */
export function coverSpot(world: World, e: Enemy, lastSeen: Vec2): Cover | undefined {
  const { width, height } = world.grid;
  const others = world.enemies.filter((o) => o !== e && o.state !== 'dead');
  const free = (x: number, y: number): boolean =>
    world.grid.tile(x, y) === 'empty' &&
    isWalkable(world, x, y) &&
    !inTile(lastSeen, x, y) &&
    !others.some(
      (o) => inTile(o.pos, x, y) || (o.cover !== undefined && (inTile(o.cover.tile, x, y) || inTile(o.cover.peek, x, y))),
    );
  const peekOf = (x: number, y: number): Vec2 | undefined => {
    for (const [dx, dy] of PEEK_DIRS) {
      const px = x + dx;
      const py = y + dy;
      if (!free(px, py)) continue;
      if (dx !== 0 && dy !== 0 && !(isWalkable(world, px, y) && isWalkable(world, x, py))) continue;
      const p = centre(px, py);
      if (Math.hypot(p.x - lastSeen.x, p.y - lastSeen.y) <= ENEMY_ATTACK_RANGE && lineOfSight(world, p, lastSeen)) return p;
    }
    return undefined;
  };

  const steps = flood(world, e.pos, COVER_STEPS, (x, y) => isWalkable(world, x, y));
  const ex = Math.floor(e.pos.x);
  const ey = Math.floor(e.pos.y);
  let best: Cover | undefined;
  let bestSteps = Infinity;
  // Row-major scan of the flood's bounding box: with a strict `<` the first candidate at the fewest steps is the one
  // with the smallest y, then x.
  for (let y = Math.max(0, ey - COVER_STEPS); y <= Math.min(height - 1, ey + COVER_STEPS); y++) {
    for (let x = Math.max(0, ex - COVER_STEPS); x <= Math.min(width - 1, ex + COVER_STEPS); x++) {
      const s = steps[y * width + x]!;
      if (s < 0 || s >= bestSteps || !free(x, y)) continue;
      const tile = centre(x, y);
      if (lineOfSight(world, tile, lastSeen)) continue;
      const peek = peekOf(x, y);
      if (peek === undefined) continue;
      best = { tile, peek };
      bestSteps = s;
    }
  }
  return best;
}
