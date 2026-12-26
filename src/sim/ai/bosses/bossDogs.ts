import { DT } from '../../../core/fixedStep';
import { angleTo } from '../../../core/math';
import type { Vec2 } from '../../../core/math';
import { newEnemy } from '../../enemy';
import {
  BOSS_DOG_INTERVAL,
  BOSS_DOGS_ALIVE,
  BOSS_DOGS_TOTAL,
  DOG_LURK_MAX,
  DOG_LURK_NEAR,
  DOG_SIDE,
  ENEMY_RADIUS,
  GIVE_WAY_TIME,
  PLAYER_RADIUS,
} from '../../tuning';
import type { BossState, Enemy, World } from '../../types';
import { isWalkable } from '../pathfind';
import { lineOfSight } from '../perception';
import { arenaFloor, dist, sameTile } from './bossMove';
import type { Arena } from './bossMove';
import { hidden, stealthCost, stealthPath } from './stealth';

/**
 * Ratzenhuber's dogs (R16d, AI stage B Task 5): their release, and how a dog whose owner lives lurks out of the
 * player's sight and then charges with him. Like their owner they know where the player is and which way he looks.
 * Nothing here draws an rng value.
 */

/** Ticks between two periodic dog releases, counted from the activation tick. */
const DOG_TICKS = Math.round(BOSS_DOG_INTERVAL / DT);
/** Ticks a dog lurks at most. */
const LURK_TICKS = Math.round(DOG_LURK_MAX / DT);

/** True if a circle of radius `r` at `c` overlaps tile (x, y). */
function circleOverlapsTile(c: Vec2, r: number, x: number, y: number): boolean {
  const nx = Math.min(Math.max(c.x, x), x + 1);
  const ny = Math.min(Math.max(c.y, y), y + 1);
  return (c.x - nx) ** 2 + (c.y - ny) ** 2 < r * r;
}

/**
 * The free arena tile nearest the boss for a new dog (R16d): walkable empty floor (no solid decor), not the player's
 * tile, and overlapped by no living actor's circle. With `lurk` it must also be a tile to lurk on (lurkTile). Ties go
 * to the first tile in row-major order.
 */
function dogTile(world: World, b: Enemy, a: Arena, lurk: boolean): Vec2 | undefined {
  const p = world.player.pos;
  let best: Vec2 | undefined;
  let bestD = Infinity;
  for (let y = a.y0; y <= a.y1; y++) {
    for (let x = a.x0; x <= a.x1; x++) {
      if (!arenaFloor(world, a, x, y) || !isWalkable(world, x, y)) continue;
      if ((Math.floor(p.x) === x && Math.floor(p.y) === y) || circleOverlapsTile(p, PLAYER_RADIUS, x, y)) continue;
      if (world.enemies.some((e) => e.state !== 'dead' && circleOverlapsTile(e.pos, ENEMY_RADIUS, x, y))) continue;
      const c = { x: x + 0.5, y: y + 0.5 };
      const d = dist(c, b.pos);
      if (d >= bestD || (lurk && !lurkTile(world, b, c))) continue;
      best = c;
      bestD = d;
    }
  }
  return best;
}

/**
 * True if a dog (`self`, or a new one) may lurk on the tile with centre `tile`: hidden from the player, body and all,
 * more than DOG_LURK_NEAR from him, not the tile its boss hides on (`hideGoal`) and not one another dog lurks on.
 */
function lurkTile(world: World, b: Enemy, tile: Vec2, self?: Enemy): boolean {
  if (dist(tile, world.player.pos) <= DOG_LURK_NEAR || !hidden(world, tile)) return false;
  if (b.boss?.hideGoal && sameTile(b.boss.hideGoal, tile)) return false;
  return !world.enemies.some((e) => e !== self && e.state !== 'dead' && e.lurk !== undefined && sameTile(e.lurk.tile, tile));
}

/**
 * Dog release (R16d). Every DOG_TICKS after the activation tick one more dog falls due while fewer than
 * BOSS_DOGS_ALIVE of his are alive or owed (activation itself owes BOSS_DOGS_ALIVE). Owed dogs are released at once;
 * with no free tile they wait for a later tick. Never more than BOSS_DOGS_ALIVE alive, never more than BOSS_DOGS_TOTAL
 * in all. A dog appears on the free arena tile nearest the boss that it can lurk on (dogTile: hidden from the player),
 * or with no such tile on the free arena tile nearest him, as before AI stage B Task 5. It is a normal enemy in chase
 * (`owner` = the boss) that counts in `stats.enemies` and barks; it starts lurking (`lurk`, see lurkSpot).
 */
export function releaseDogs(world: World, b: Enemy, s: BossState): void {
  const alive = (): number => world.enemies.filter((e) => e.owner === b.id && e.state !== 'dead').length;
  const since = world.tick - s.activeTick;
  if (since > 0 && since % DOG_TICKS === 0 && alive() + s.dogsOwed < BOSS_DOGS_ALIVE) s.dogsOwed++;
  while (s.dogsOwed > 0) {
    if (s.dogsReleased >= BOSS_DOGS_TOTAL || alive() >= BOSS_DOGS_ALIVE) {
      s.dogsOwed = 0;
      return;
    }
    const tile = dogTile(world, b, s.arena, true) ?? dogTile(world, b, s.arena, false);
    if (!tile) return;
    const p = world.player.pos;
    const id = world.enemies.reduce((m, e) => Math.max(m, e.id), -1) + 1;
    const dog = newEnemy(id, 'dog', tile.x, tile.y, angleTo(tile, p), 'chase', []);
    dog.owner = b.id;
    dog.lastSeen = { x: p.x, y: p.y };
    dog.lurk = { since: world.tick, tile: { x: tile.x, y: tile.y } };
    world.enemies.push(dog);
    world.stats.enemies++;
    world.events.push({ t: 'bark', enemy: dog.id });
    s.dogsOwed--;
    s.dogsReleased++;
  }
}

/**
 * The living, active boss that owns dog `e`, if any. Only while he lives is `e` one of his pack: it lurks, takes the
 * routes of packRoute and knows where the player is. Without him it is a plain dog.
 */
export function packOwner(world: World, e: Enemy): Enemy | undefined {
  if (e.owner === undefined) return undefined;
  const b = world.enemies.find((x) => x.id === e.owner);
  return b && b.state !== 'dead' && b.boss?.active ? b : undefined;
}

/**
 * Another tile for lurking dog `e` once it may not lurk on its own any more: the arena tile nearest it that it may
 * lurk on (lurkTile), walkable and with no other living enemy on it; the first in row-major order on a tie. Undefined
 * with no such tile.
 */
function lurkGoal(world: World, b: Enemy, e: Enemy, a: Arena): Vec2 | undefined {
  let best: Vec2 | undefined;
  let bestD = Infinity;
  for (let y = a.y0; y <= a.y1; y++) {
    for (let x = a.x0; x <= a.x1; x++) {
      if (!arenaFloor(world, a, x, y) || !isWalkable(world, x, y)) continue;
      const c = { x: x + 0.5, y: y + 0.5 };
      const d = dist(c, e.pos);
      if (d >= bestD || !lurkTile(world, b, c, e)) continue;
      if (world.enemies.some((o) => o !== e && o.state !== 'dead' && sameTile(o.pos, c))) continue;
      best = c;
      bestD = d;
    }
  }
  return best;
}

/**
 * Where a lurking dog waits this tick, or undefined when it does not lurk (any more). A dog released by a boss lurks
 * (`e.lurk`) until the first of:
 * - its owner is on a strike and has line of sight to the player (they attack together);
 * - the player is within DOG_LURK_NEAR of it, or has line of sight to it;
 * - DOG_LURK_MAX has passed since its release;
 * - it is hit (damageEnemy deletes `lurk`) or its owner is dead;
 * - it has no tile to lurk on (below).
 * Then `lurk` is deleted and it charges for good: sim/ai/fsm.ts chases as for any dog, along packRoute while the
 * owner lives. While it lurks, a tile it may no longer lurk on (lurkTile: the player moved, or the boss hides there)
 * is replaced, at most every REPATH_INTERVAL (`e.repath`), by the nearest tile it may lurk on (lurkGoal).
 */
export function lurkSpot(world: World, e: Enemy): Vec2 | undefined {
  const l = e.lurk;
  if (!l) return undefined;
  const b = packOwner(world, e);
  const p = world.player.pos;
  if (
    !b ||
    world.tick - l.since >= LURK_TICKS ||
    dist(e.pos, p) <= DOG_LURK_NEAR ||
    lineOfSight(world, p, e.pos) ||
    (b.boss?.strike !== undefined && lineOfSight(world, b.pos, p))
  ) {
    delete e.lurk;
    return undefined;
  }
  if (e.repath <= 0 && !lurkTile(world, b, l.tile, e)) {
    const tile = lurkGoal(world, b, e, b.boss!.arena);
    if (!tile) {
      delete e.lurk;
      return undefined;
    }
    l.tile = tile;
  }
  return { x: l.tile.x, y: l.tile.y };
}

/** Where on the player's side dog `e` comes from: the node of its path nearest him still DOG_SIDE.at away, or itself. */
function approach(world: World, e: Enemy): Vec2 {
  const p = world.player.pos;
  for (let i = e.path.length - 1; i >= 0; i--) if (dist(e.path[i]!, p) >= DOG_SIDE.at) return e.path[i]!;
  return e.pos;
}

/**
 * The route of a dog whose owner lives, to its lurking tile or at the player (`goal`): the cheapest over walkable
 * tiles by STEALTH_COST (stealthPath), so it keeps out of the player's sight and view where it can. A charging dog
 * also keeps off the side the other charging dog of its owner took, if that one has the lower id (stealthCost with
 * `side` = that dog's approach), so the two come at the player from different sides. Undefined when `e` is no pack dog
 * (packOwner) or there is no such route (the goal is its own tile, or a decor tile): the caller then uses findPath.
 */
export function packRoute(world: World, e: Enemy, goal: Vec2): Vec2[] | undefined {
  if (!packOwner(world, e)) return undefined;
  const first = e.lurk
    ? undefined
    : world.enemies.find((x) => x.owner === e.owner && x.id < e.id && x.state !== 'dead' && x.lurk === undefined);
  const cost = stealthCost(world, e, first ? approach(world, first) : undefined);
  const path = stealthPath(world, e.pos, goal, (x, y) => isWalkable(world, x, y), cost);
  return path && path.length > 0 ? path : undefined;
}

/**
 * Sends dog `e` out of the way of enemy `of`: its boss, whom it never holds up, or another dog of the pack that backs
 * off itself. It gives way for GIVE_WAY_TIME (sim/ai/fsm.ts backs it straight away from `of`) and drops its path, so
 * it plans again afterwards, round where the others then stand.
 */
export function makeWay(e: Enemy, of: number): void {
  e.path = [];
  e.blocked = 0;
  e.blockedBy = of;
  e.giveWay = GIVE_WAY_TIME;
}
