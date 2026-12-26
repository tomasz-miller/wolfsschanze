import { cos, sin } from '../../../core/trig';
import type { Vec2 } from '../../../core/math';
import { DOG_SIDE, ENEMY_RADIUS, MAX_PATH_NODES, PLAYER_VIEW_HALF_ANGLE, STEALTH_COST } from '../../tuning';
import type { Enemy, World } from '../../types';
import { OpenList } from '../pathfind';
import { lineOfSight } from '../perception';

/**
 * Hidden tiles and routes that keep out of the player's sight, for Ratzenhuber and his dogs (AI stage B Task 5). They
 * know where the player is and which way he looks; nothing here draws an rng value or changes the world.
 */

const SQRT2 = Math.SQRT2;
/** Neighbour offsets in a fixed order (orthogonals first), as in findPath: part of the deterministic tie-breaking. */
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
];
const COS_VIEW = cos(PLAYER_VIEW_HALF_ANGLE);
const COS_SIDE = cos(DOG_SIDE.angle);

/**
 * True if an enemy standing on the centre `tile` of a tile is hidden from the player, body and all: the player has no
 * line of sight (lineOfSight) to the centre nor to the two points ENEMY_RADIUS to each side of it, across the line to
 * the player. Shots are hitscans against his circle, so a one-tile pillar must cover all of it. The player's own
 * position is never hidden.
 */
export function hidden(world: World, tile: Vec2): boolean {
  const p = world.player.pos;
  const dx = p.x - tile.x;
  const dy = p.y - tile.y;
  const d = Math.hypot(dx, dy);
  if (d === 0 || lineOfSight(world, p, tile)) return false;
  const ox = (-dy / d) * ENEMY_RADIUS;
  const oy = (dx / d) * ENEMY_RADIUS;
  return (
    !lineOfSight(world, p, { x: tile.x + ox, y: tile.y + oy }) &&
    !lineOfSight(world, p, { x: tile.x - ox, y: tile.y - oy })
  );
}

/** What a step onto tile (x, y) costs on top of its length, as a factor: the step costs length * (1 + this). */
export type TileCost = (x: number, y: number) => number;

/**
 * The route cost of every tile for `self` (STEALTH_COST), worked out on first use and kept: `seen` where the player
 * has line of sight to the tile's centre, plus `view` where it also lies within PLAYER_VIEW_HALF_ANGLE of his facing,
 * plus `taken` where another living enemy stands. With `side` (a point on the side of the player another dog comes
 * from), plus `side` on tiles within DOG_SIDE.dist of the player whose bearing from him is within DOG_SIDE.angle of
 * that point's. The player's own tile costs nothing extra.
 */
export function stealthCost(world: World, self: Enemy, side?: Vec2): TileCost {
  const { width, height } = world.grid;
  const memo = new Float32Array(width * height).fill(-1);
  const p = world.player.pos;
  const fx = cos(world.player.angle);
  const fy = sin(world.player.angle);
  const taken = new Uint8Array(width * height);
  for (const e of world.enemies) {
    if (e === self || e.state === 'dead') continue;
    const x = Math.floor(e.pos.x);
    const y = Math.floor(e.pos.y);
    if (x >= 0 && y >= 0 && x < width && y < height) taken[y * width + x] = 1;
  }
  const sx = side ? side.x - p.x : 0;
  const sy = side ? side.y - p.y : 0;
  const sd = Math.hypot(sx, sy);
  return (x, y) => {
    const i = y * width + x;
    let v = memo[i]!;
    if (v >= 0) return v;
    v = taken[i] === 1 ? STEALTH_COST.taken : 0;
    const dx = x + 0.5 - p.x;
    const dy = y + 0.5 - p.y;
    const d = Math.hypot(dx, dy);
    if (d > 0 && !(Math.floor(p.x) === x && Math.floor(p.y) === y)) {
      if (lineOfSight(world, p, { x: x + 0.5, y: y + 0.5 })) {
        v += STEALTH_COST.seen;
        if (dx * fx + dy * fy >= COS_VIEW * d) v += STEALTH_COST.view;
      }
      if (sd > 0 && d <= DOG_SIDE.dist && dx * sx + dy * sy > COS_SIDE * d * sd) v += STEALTH_COST.side;
    }
    memo[i] = v;
    return v;
  };
}

/** The cheapest way from one tile to every tile reached, as stealthField left it. */
export interface Field {
  width: number;
  /** Route cost per tile in row-major order; Infinity where no route was found. */
  cost: Float64Array;
  /** The tile a route comes from, per tile; -1 for the start and for tiles without a route. */
  parent: Int32Array;
}

/**
 * Dijkstra over tiles from the tile of `from`, 8 directions without corner cutting (a diagonal step needs both
 * orthogonal neighbours open), as findPath walks. Only tiles `open` accepts are entered; the start tile always counts.
 * A step onto a tile costs its length (1, or sqrt(2)) times 1 + `extra` of that tile. With `to`, the search stops once
 * that tile's cost is final. It gives up after MAX_PATH_NODES expansions (what is found stays). Ties go to the tile
 * queued first, so the same world gives the same field.
 */
export function stealthField(
  world: World,
  from: Vec2,
  open: (x: number, y: number) => boolean,
  extra: TileCost,
  to?: Vec2,
): Field {
  const { width, height } = world.grid;
  const n = width * height;
  const cost = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const field = { width, cost, parent };
  const sx = Math.floor(from.x);
  const sy = Math.floor(from.y);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return field;
  const start = sy * width + sx;
  const goal = to ? Math.floor(to.y) * width + Math.floor(to.x) : -1;
  // Open cache: 0 unknown, 1 open, 2 closed to him.
  const state = new Uint8Array(n);
  state[start] = 1;
  const isOpen = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const i = y * width + x;
    if (state[i] === 0) state[i] = open(x, y) ? 1 : 2;
    return state[i] === 1;
  };
  const done = new Uint8Array(n);
  const queue = new OpenList();
  cost[start] = 0;
  queue.push(start, 0, 0);
  let expanded = 0;
  while (queue.size > 0) {
    const cur = queue.pop();
    if (done[cur]) continue;
    done[cur] = 1;
    if (cur === goal || ++expanded > MAX_PATH_NODES) break;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    for (const [ox, oy] of DIRS) {
      const nx = cx + ox;
      const ny = cy + oy;
      if (!isOpen(nx, ny)) continue;
      const diagonal = ox !== 0 && oy !== 0;
      if (diagonal && !(isOpen(cx + ox, cy) && isOpen(cx, cy + oy))) continue;
      const ni = ny * width + nx;
      if (done[ni]) continue;
      const c = cost[cur]! + (diagonal ? SQRT2 : 1) * (1 + extra(nx, ny));
      if (c >= cost[ni]!) continue;
      cost[ni] = c;
      parent[ni] = cur;
      queue.push(ni, c, 0);
    }
  }
  return field;
}

/** Route cost of the tile holding `at` in `field`; Infinity without a route. */
export function fieldCost(field: Field, at: Vec2): number {
  return field.cost[Math.floor(at.y) * field.width + Math.floor(at.x)] ?? Infinity;
}

/**
 * The cheapest route (stealthField) from `from` to the tile of `to` as tile centres, the start tile left out and the
 * goal's centre last, like findPath: an empty array when both share a tile, null when there is no route over `open`
 * tiles.
 */
export function stealthPath(
  world: World,
  from: Vec2,
  to: Vec2,
  open: (x: number, y: number) => boolean,
  extra: TileCost,
): Vec2[] | null {
  const { width, height } = world.grid;
  const gx = Math.floor(to.x);
  const gy = Math.floor(to.y);
  if (gx < 0 || gy < 0 || gx >= width || gy >= height) return null;
  if (Math.floor(from.x) === gx && Math.floor(from.y) === gy) return [];
  const field = stealthField(world, from, open, extra, to);
  const goal = gy * width + gx;
  if (field.cost[goal] === Infinity) return null;
  const out: Vec2[] = [];
  for (let i = goal; field.parent[i]! >= 0; i = field.parent[i]!) {
    const x = i % width;
    out.push({ x: x + 0.5, y: (i - x) / width + 0.5 });
  }
  return out.reverse();
}
