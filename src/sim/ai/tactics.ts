import { DT } from '../../core/fixedStep';
import { atan2 } from '../../core/trig';
import type { Vec2 } from '../../core/math';
import { flood } from '../flood';
import {
  AGGR_HOLD,
  AMBUSH_DOOR_STEPS,
  AMBUSH_WAIT_DIST,
  CHASE_HOLD_DIST,
  FLANK_DIST,
  FLANK_FLOOD_MARGIN,
  ORDER_TTL,
} from '../tuning';
import type { Aggression, Door, Enemy, OrderId, SquadAdvice, World } from '../types';
import { isWalkable } from './pathfind';
import { lineOfSight } from './perception';
import { FIGHTING_STATES } from './state';

export type { ActiveOrder, Aggression, OrderId, SquadAdvice } from '../types';

/** Every order, in the order the cumulative draw walks them. */
export const ORDER_IDS: readonly OrderId[] = ['hold', 'push', 'flank', 'ambush', 'fallBack', 'raiseAlarm'];

/** The boss and the dogs he releases fight on their own and never form or join a squad. */
const inSquads = (e: Enemy): boolean => e.kind !== 'boss' && e.owner === undefined;
const fighting = (e: Enemy): boolean => inSquads(e) && FIGHTING_STATES.has(e.state);

/** An alert pair is one squad named after its lower id (also after one of them died); a lone enemy is its own. */
export function squadOf(_world: World, e: Enemy): number {
  return e.partner === undefined ? e.id : Math.min(e.id, e.partner);
}

/** Ids of the squads with at least one living member in a fight, ascending. */
export function squads(world: World): number[] {
  const ids = new Set<number>();
  for (const e of world.enemies) if (fighting(e)) ids.add(squadOf(world, e));
  return [...ids].sort((a, b) => a - b);
}

const weight = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * One draw from `weights` (raw, unnormalised) with a single rng value over the cumulative distribution in index order;
 * -1 without a draw when nothing positive and finite is left.
 */
function draw(world: World, weights: number[]): number {
  let sum = 0;
  for (const w of weights) sum += w;
  if (!(sum > 0) || !Number.isFinite(sum)) return -1;
  const r = world.rng.next() * sum;
  let acc = 0;
  let last = -1;
  for (let i = 0; i < weights.length; i++) {
    if (weights[i]! <= 0) continue;
    acc += weights[i]!;
    last = i;
    if (r < acc) return i;
  }
  return last; // rounding left r at the very top
}

/**
 * Applies the tactical model's advice (Task 2). Advice for a squad not in `squads(world)` is ignored, as is any
 * advice after the first for the same squad. Non-finite, negative and unknown order weights are dropped and the rest
 * normalised; with nothing left the advice is ignored (no rng value, no event). Otherwise one rng value draws the
 * order and, if the aggression triple is valid, one more draws the aggression (an invalid one means normal, 1).
 * Each draw emits one `orderChosen`. `hold` clears the order of the squad's fighting members; any other order is
 * given to them for ORDER_TTL seconds. Dead members and members on duty are left alone.
 */
export function applyAdvice(world: World, advice: readonly SquadAdvice[]): void {
  const open = new Set(squads(world));
  for (const a of advice) {
    if (!open.delete(a.squad)) continue;
    const pick = draw(world, ORDER_IDS.map((id) => weight(a.order?.[id])));
    if (pick < 0) continue;
    const kind = ORDER_IDS[pick]!;
    const agg = Array.isArray(a.aggression) && a.aggression.length === 3 ? draw(world, a.aggression.map(weight)) : -1;
    const aggression = (agg < 0 ? 1 : agg) as Aggression;
    const until = world.tick + Math.round(ORDER_TTL / DT);
    for (const e of world.enemies) {
      if (!fighting(e) || squadOf(world, e) !== a.squad) continue;
      if (kind === 'hold') delete e.order;
      else e.order = { kind, aggression, until };
    }
    world.events.push({ t: 'orderChosen', squad: a.squad, order: kind });
  }
}

/** Ends `e`'s order once the world reaches its `until` tick; run at the start of the enemy's FSM tick (Task 3a). */
export function expireOrder(world: World, e: Enemy): void {
  if (e.order !== undefined && world.tick >= e.order.until) delete e.order;
}

/**
 * Distance at which a chasing enemy other than a dog holds (Task 3a): `push` scales CHASE_HOLD_DIST by
 * AGGR_HOLD[aggression], `fallBack` holds at the cautious distance. No order, `raiseAlarm` (until it is resolved),
 * `flank` and `ambush` keep CHASE_HOLD_DIST (Task 3b: they walk to their target before the hold check).
 */
export function chaseHoldDist(e: Enemy): number {
  const o = e.order;
  if (o?.kind === 'push') return CHASE_HOLD_DIST * AGGR_HOLD[o.aggression];
  if (o?.kind === 'fallBack') return CHASE_HOLD_DIST * AGGR_HOLD[0];
  return CHASE_HOLD_DIST;
}

/** `e`'s alert partner, if it has one and it is alive. */
function livingPartner(world: World, e: Enemy): Enemy | undefined {
  const partner = e.partner === undefined ? undefined : world.enemies.find((x) => x.id === e.partner);
  return partner && partner.state !== 'dead' ? partner : undefined;
}

/** 4-neighbour offsets in the order east, south, west, north (ties go to the first, as in the FSM's chaseGoal). */
const SIDES: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/** Two distances to the threat closer than this count as a tie (the lower id then holds). */
const DIST_EPS = 1e-9;

/**
 * Where a `fallBack` leads (Task 3a; one rally point per squad since the final review). The threat is `e`'s own
 * `lastSeen`, else the living partner's. With a living partner the squad gathers at one point: when the partner already
 * has a fallBack target, the rally is that target; otherwise the member farther from the threat holds (its target is
 * the centre of its own tile; on a tie the lower id holds) and the other walks beside it. Without a known threat the
 * partner is the rally, as before. Beside the rally means the centre of a 4-neighbour of the rally
 * tile that is empty floor, walkable, reached from `e` by a 4-neighbour flood over walkable tiles (A* reaches the same
 * tiles) and not the threat tile; `e`'s own tile if it is one of them, else the nearest to `e` of those not nearer the
 * threat than `e` is now (all of them if none is), ties E, S, W, N. Undefined when no such tile exists (the order is
 * then dropped). With the partner dead or missing, the centre of `e`'s home tile. Pure geometry, no rng: the result is
 * stored once in `order.target`. It uses only what the enemies know (`lastSeen`), never the player's true position.
 */
export function fallBackTarget(world: World, e: Enemy): Vec2 | undefined {
  const partner = livingPartner(world, e);
  if (!partner) return { x: Math.floor(e.home.pos.x) + 0.5, y: Math.floor(e.home.pos.y) + 0.5 };
  const threat = e.lastSeen ?? partner.lastSeen;
  const planned = partner.order?.kind === 'fallBack' ? partner.order.target : undefined;
  if (!planned && threat) {
    const mine = Math.hypot(e.pos.x - threat.x, e.pos.y - threat.y);
    const theirs = Math.hypot(partner.pos.x - threat.x, partner.pos.y - threat.y);
    const holds = mine > theirs + DIST_EPS || (Math.abs(mine - theirs) <= DIST_EPS && e.id < partner.id);
    if (holds) return { x: Math.floor(e.pos.x) + 0.5, y: Math.floor(e.pos.y) + 0.5 };
  }
  return besideRally(world, e, planned ?? partner.pos, threat);
}

/** The tile beside `rally` that `e` falls back to (see fallBackTarget), or undefined. */
function besideRally(world: World, e: Enemy, rally: Vec2, threat: Vec2 | undefined): Vec2 | undefined {
  const { width, height } = world.grid;
  const tx = Math.floor(rally.x);
  const ty = Math.floor(rally.y);
  const ex = Math.floor(e.pos.x);
  const ey = Math.floor(e.pos.y);
  const threatTile = (x: number, y: number): boolean =>
    threat !== undefined && x === Math.floor(threat.x) && y === Math.floor(threat.y);
  const toThreat = (p: Vec2): number => (threat ? Math.hypot(p.x - threat.x, p.y - threat.y) : Infinity);
  const reach = flood(world, e.pos, width * height, (x, y) => isWalkable(world, x, y));
  const now = toThreat(e.pos);
  let best: Vec2 | undefined;
  let bestD = Infinity;
  let bestBack = false;
  for (const [ox, oy] of SIDES) {
    const x = tx + ox;
    const y = ty + oy;
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    if (!isWalkable(world, x, y) || world.grid.tile(x, y) !== 'empty' || threatTile(x, y)) continue;
    if (reach[y * width + x]! < 0) continue;
    const c = { x: x + 0.5, y: y + 0.5 };
    if (x === ex && y === ey) return c;
    // A tile not nearer the threat than `e` is now always beats one that is.
    const back = !(toThreat(c) < now);
    const d = Math.hypot(c.x - e.pos.x, c.y - e.pos.y);
    if ((back && !bestBack) || (back === bestBack && d < bestD)) {
      best = c;
      bestD = d;
      bestBack = back;
    }
  }
  return best;
}

/** Two flank angles closer than this count as a tie (row-major order then decides). */
const ANGLE_EPS = 1e-9;

/**
 * Where a `flank` leads (Task 3b, R6). With `c` the centre of the `lastSeen` tile: the centre of a tile `e` can reach
 * that is empty floor (no door), not the lastSeen tile, FLANK_DIST from `c` and in line of sight of `c`. Reach is a
 * 4-neighbour flood over walkable tiles (as A* treats them) that enters only tiles whose centre lies within
 * max(FLANK_DIST[1], `e`'s distance from `c`) + FLANK_FLOOD_MARGIN of `c`, so a spot reachable only by a route bending
 * farther out is missed. Of the candidates the one with the largest angle between (tile - c) and (living partner - c),
 * or (`e` - c) without one, so the pair closes in from two sides; ties go row-major. Undefined without a candidate.
 * Pure geometry, no rng: the result is stored once in `order.target`. It uses only what the enemies know (`lastSeen`,
 * the partner), never the player's true position.
 */
export function flankTarget(world: World, e: Enemy, lastSeen: Vec2): Vec2 | undefined {
  const { width, height } = world.grid;
  const lx = Math.floor(lastSeen.x);
  const ly = Math.floor(lastSeen.y);
  const c = { x: lx + 0.5, y: ly + 0.5 };
  const ref = livingPartner(world, e)?.pos ?? e.pos;
  const rx = ref.x - c.x;
  const ry = ref.y - c.y;
  const [near, far] = FLANK_DIST;
  const radius = Math.max(far, Math.hypot(e.pos.x - c.x, e.pos.y - c.y)) + FLANK_FLOOD_MARGIN;
  const reach = flood(
    world,
    e.pos,
    width * height,
    (x, y) => Math.hypot(x + 0.5 - c.x, y + 0.5 - c.y) <= radius && isWalkable(world, x, y),
  );
  let best: Vec2 | undefined;
  let bestAngle = -Infinity;
  for (let y = Math.max(0, ly - far); y <= Math.min(height - 1, ly + far); y++) {
    for (let x = Math.max(0, lx - far); x <= Math.min(width - 1, lx + far); x++) {
      if (reach[y * width + x]! < 0 || world.grid.tile(x, y) !== 'empty' || (x === lx && y === ly)) continue;
      const t = { x: x + 0.5, y: y + 0.5 };
      const tx = t.x - c.x;
      const ty = t.y - c.y;
      const d = Math.hypot(tx, ty);
      if (d < near || d > far || !lineOfSight(world, t, c)) continue;
      const angle = atan2(Math.abs(tx * ry - ty * rx), tx * rx + ty * ry);
      if (angle > bestAngle + ANGLE_EPS) {
        best = t;
        bestAngle = angle;
      }
    }
  }
  return best;
}

/**
 * True if the tile is where `e` last saw the player, where a living enemy other than `e` stands, or the target of the
 * living partner's order (so a pair never heads for one tile). Never the player's true position: only what `e` knows.
 */
function taken(world: World, e: Enemy, x: number, y: number): boolean {
  const on = (p: Vec2 | undefined): boolean => p !== undefined && Math.floor(p.x) === x && Math.floor(p.y) === y;
  return (
    on(e.lastSeen) ||
    on(livingPartner(world, e)?.order?.target) ||
    world.enemies.some((o) => o !== e && o.state !== 'dead' && on(o.pos))
  );
}

/**
 * Where an `ambush` waits (Task 3b, R6). The door: an unlocked one (`lock` 'none', no key needed) within
 * AMBUSH_DOOR_STEPS 4-neighbour steps of `e` over walkable tiles, the nearest to the lastSeen tile by the same flood
 * (no lastSeen: to `e`), ties row-major. The spot: on `e`'s side of the door (the side whose neighbour `e` reaches
 * without crossing the door, the nearer one if both, ties row-major), AMBUSH_WAIT_DIST tiles from the door along its
 * axis (passage along x when its N and S neighbours are not empty, as the renderer and the knife draw it), or 1 tile
 * when that one is not walkable empty floor or is taken (see taken: `lastSeen`, another living enemy, the partner's
 * target). The 1-tile spot is used unless it is the partner's target. Returns the spot's and the door tile's centres,
 * or undefined without a door or a walkable spot. Pure geometry, no rng.
 */
export function ambushSpot(world: World, e: Enemy): { target: Vec2; face: Vec2 } | undefined {
  const { width } = world.grid;
  const walk = (x: number, y: number): boolean => isWalkable(world, x, y);
  const near = flood(world, e.pos, AMBUSH_DOOR_STEPS, walk);
  let seen: Int16Array | undefined;
  let door: Door | undefined;
  let doorSteps = Infinity;
  const doors = [...world.doors].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const d of doors) {
    if (d.lock !== 'none' || near[d.y * width + d.x]! < 0) continue;
    seen ??= flood(world, e.lastSeen ?? e.pos, width * world.grid.height, walk);
    const s = seen[d.y * width + d.x]!;
    const steps = s < 0 ? Infinity : s;
    if (door === undefined || steps < doorSteps) {
      door = d;
      doorSteps = steps;
    }
  }
  if (!door) return undefined;
  const { x: dx, y: dy } = door;
  const alongX = world.grid.tile(dx, dy - 1) !== 'empty' && world.grid.tile(dx, dy + 1) !== 'empty';
  const [ax, ay] = alongX ? [1, 0] : [0, 1];
  const mine = flood(world, e.pos, AMBUSH_DOOR_STEPS, (x, y) => !(x === dx && y === dy) && walk(x, y));
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= world.grid.height ? -1 : mine[y * width + x]!;
  let side = 0;
  let sideSteps = Infinity;
  for (const s of [-1, 1]) {
    const v = at(dx + s * ax, dy + s * ay);
    if (v >= 0 && v < sideSteps) {
      side = s;
      sideSteps = v;
    }
  }
  if (side === 0) return undefined;
  const floor = (x: number, y: number): boolean => world.grid.tile(x, y) === 'empty' && walk(x, y);
  const fx = dx + side * ax * AMBUSH_WAIT_DIST;
  const fy = dy + side * ay * AMBUSH_WAIT_DIST;
  const nx = dx + side * ax;
  const ny = dy + side * ay;
  const face = { x: dx + 0.5, y: dy + 0.5 };
  if (floor(fx, fy) && !taken(world, e, fx, fy)) return { target: { x: fx + 0.5, y: fy + 0.5 }, face };
  const partnerTarget = livingPartner(world, e)?.order?.target;
  const partners = partnerTarget !== undefined && Math.floor(partnerTarget.x) === nx && Math.floor(partnerTarget.y) === ny;
  if (floor(nx, ny) && !partners) return { target: { x: nx + 0.5, y: ny + 0.5 }, face };
  return undefined;
}
