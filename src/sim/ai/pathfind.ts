import type { Vec2 } from '../../core/math';
import type { ParsedLevel } from '../../level/parse';
import { doorAt, isPassable } from '../doors';
import { DOOR_PASSABLE_OPEN, MAX_PATH_NODES } from '../tuning';
import type { World } from '../types';

const SQRT2 = Math.SQRT2;

/** Neighbour offsets in a fixed order (orthogonals first): part of the deterministic tie-breaking. */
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

/** Tiles holding solid decor, per level (the level is immutable, so the cache never goes stale). */
const decorCache = new WeakMap<ParsedLevel, Uint8Array>();

function solidDecor(level: ParsedLevel): Uint8Array {
  let m = decorCache.get(level);
  if (!m) {
    m = new Uint8Array(level.width * level.height);
    for (const o of level.source.objects) {
      if (o.type !== 'decor' || !o.solid) continue;
      const x = Math.floor(o.x);
      const y = Math.floor(o.y);
      if (x >= 0 && y >= 0 && x < level.width && y < level.height) m[y * level.width + x] = 1;
    }
    decorCache.set(level, m);
  }
  return m;
}

/**
 * Walkable for planning: empty floor that is not solid decor or under a moving pushwall, an unlocked door in any
 * state (the enemy opens it on the way), or a locked door that is currently open at least DOOR_PASSABLE_OPEN.
 */
function walkableTile(world: World, decor: Uint8Array, x: number, y: number): boolean {
  const t = world.grid.tile(x, y);
  if (t === 'empty') return decor[y * world.grid.width + x] === 0 && isPassable(world, x, y);
  if (t === 'door') return true;
  if (t === 'brassDoor' || t === 'ironDoor') {
    const d = doorAt(world, x, y);
    return d !== undefined && d.open >= DOOR_PASSABLE_OPEN;
  }
  return false;
}

/**
 * True if the tile is unwalkable for planning only because it holds solid decor: an empty, passable tile flagged in
 * `decor`. The player can stand in such a tile beside the decor's footprint, so findPath accepts it as a goal.
 */
function decorOnlyTile(world: World, decor: Uint8Array, x: number, y: number): boolean {
  return decor[y * world.grid.width + x] === 1 && world.grid.tile(x, y) === 'empty' && isPassable(world, x, y);
}

/** decorOnlyTile for a tile in the grid; anything outside the grid is not. */
export function isDecorOnlyTile(world: World, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= world.grid.width || y >= world.grid.height) return false;
  return decorOnlyTile(world, solidDecor(world.level), x, y);
}

/** Walkable for planning (see walkableTile); anything outside the grid is not. */
export function isWalkable(world: World, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= world.grid.width || y >= world.grid.height) return false;
  return walkableTile(world, solidDecor(world.level), x, y);
}

/** Binary min-heap of node indices ordered by (f, h, insertion order): ties resolve the same way on every run. */
export class OpenList {
  private nodes: number[] = [];
  private f: number[] = [];
  private h: number[] = [];
  private seq: number[] = [];
  private counter = 0;

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, f: number, h: number): void {
    this.nodes.push(node);
    this.f.push(f);
    this.h.push(h);
    this.seq.push(this.counter++);
    let i = this.nodes.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.less(i, parent)) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): number {
    const top = this.nodes[0]!;
    const last = this.nodes.length - 1;
    this.swap(0, last);
    this.nodes.pop();
    this.f.pop();
    this.h.pop();
    this.seq.pop();
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < this.nodes.length && this.less(l, m)) m = l;
      if (r < this.nodes.length && this.less(r, m)) m = r;
      if (m === i) break;
      this.swap(i, m);
      i = m;
    }
    return top;
  }

  private less(a: number, b: number): boolean {
    const fa = this.f[a]!;
    const fb = this.f[b]!;
    if (fa !== fb) return fa < fb;
    const ha = this.h[a]!;
    const hb = this.h[b]!;
    if (ha !== hb) return ha < hb;
    return this.seq[a]! < this.seq[b]!;
  }

  private swap(a: number, b: number): void {
    for (const arr of [this.nodes, this.f, this.h, this.seq]) {
      const t = arr[a]!;
      arr[a] = arr[b]!;
      arr[b] = t;
    }
  }
}

/** Octile distance: exact cost on an empty 8-connected grid with diagonal cost sqrt(2), so A* stays optimal. */
function octile(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return dx + dy + (SQRT2 - 2) * Math.min(dx, dy);
}

/**
 * A* over tiles from the tile of `from` to the tile of `to`, 8-directional (diagonal cost sqrt(2)) without corner
 * cutting: a diagonal step needs both orthogonal neighbours walkable. Solid tiles, solid decor, moving pushwalls and
 * locked doors (unless open at least DOOR_PASSABLE_OPEN) are walls; unlocked doors are walkable whatever their state.
 * `avoid` (tile coordinates) is treated as a wall too, except as the start tile. With a `filter`, every tile it rejects
 * is a wall too (the start tile excepted), the goal included: a boss stays on his arena tiles (R16b).
 *
 * Returns the tile centres to walk through, excluding the start tile and ending with the centre of the goal tile
 * (an empty array when both points share a tile), or null when the goal is not walkable or cannot be reached within
 * `maxNodes` node expansions. A goal tile blocked only by solid decor (isDecorOnlyTile) counts as walkable, as the
 * goal only: the path ends at its centre, inside the footprint, so the follower stops at the footprint's face.
 */
export function findPath(
  world: World,
  from: Vec2,
  to: Vec2,
  maxNodes: number = MAX_PATH_NODES,
  avoid?: Vec2,
  filter?: (x: number, y: number) => boolean,
): Vec2[] | null {
  const { width, height } = world.grid;
  const sx = Math.floor(from.x);
  const sy = Math.floor(from.y);
  const gx = Math.floor(to.x);
  const gy = Math.floor(to.y);
  if (sx === gx && sy === gy) return [];
  const inGrid = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height;
  if (!inGrid(sx, sy) || !inGrid(gx, gy)) return null;

  const decor = solidDecor(world.level);
  const n = width * height;
  // Walkability cache: 0 unknown, 1 walkable, 2 blocked.
  const walk = new Uint8Array(n);
  const walkable = (x: number, y: number): boolean => {
    if (!inGrid(x, y)) return false;
    const i = y * width + x;
    let v = walk[i]!;
    if (v === 0) {
      const avoided = avoid !== undefined && avoid.x === x && avoid.y === y;
      v = !avoided && walkableTile(world, decor, x, y) && (filter === undefined || filter(x, y)) ? 1 : 2;
      walk[i] = v;
    }
    return v === 1;
  };
  // A goal blocked only by solid decor is accepted (the follower stops at the footprint); it is never crossed on the way
  // and never counts as walkable for the corner-cutting check.
  const avoidedGoal = avoid !== undefined && avoid.x === gx && avoid.y === gy;
  const filteredGoal = filter !== undefined && !filter(gx, gy);
  const decorGoal = !avoidedGoal && !filteredGoal && decorOnlyTile(world, decor, gx, gy);
  if (!walkable(gx, gy) && !decorGoal) return null;

  const g = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const open = new OpenList();
  const start = sy * width + sx;
  const goal = gy * width + gx;
  g[start] = 0;
  open.push(start, octile(sx, sy, gx, gy), octile(sx, sy, gx, gy));
  let expanded = 0;

  while (open.size > 0) {
    const cur = open.pop();
    if (closed[cur]) continue;
    if (cur === goal) return reconstruct(parent, goal, start, width);
    closed[cur] = 1;
    if (++expanded > maxNodes) return null;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    for (const [ox, oy] of DIRS) {
      const nx = cx + ox;
      const ny = cy + oy;
      if (!walkable(nx, ny) && !(decorGoal && nx === gx && ny === gy)) continue;
      const diagonal = ox !== 0 && oy !== 0;
      if (diagonal && !(walkable(cx + ox, cy) && walkable(cx, cy + oy))) continue;
      const ni = ny * width + nx;
      if (closed[ni]) continue;
      const ng = g[cur]! + (diagonal ? SQRT2 : 1);
      if (ng >= g[ni]!) continue;
      g[ni] = ng;
      parent[ni] = cur;
      const h = octile(nx, ny, gx, gy);
      open.push(ni, ng + h, h);
    }
  }
  return null;
}

function reconstruct(parent: Int32Array, goal: number, start: number, width: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = goal; i !== start; i = parent[i]!) {
    const x = i % width;
    out.push({ x: x + 0.5, y: (i - x) / width + 0.5 });
  }
  return out.reverse();
}
