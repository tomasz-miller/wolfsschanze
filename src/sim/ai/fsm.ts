import { DT } from '../../core/fixedStep';
import { angleTo, normAngle } from '../../core/math';
import { atan2 } from '../../core/trig';
import type { Vec2 } from '../../core/math';
import { LEN_EPS, alarmRoute, alarmTouch, reachesAlarmSwitch, touchesAlarmSwitch, triggerAlarm } from '../alarm';
import type { AlarmRoute } from '../alarm';
import { bossIdOf, bossTraits } from '../bossTraits';
import { doorAt, isPassable, openDoor } from '../doors';
import { traitsOf } from '../enemyTraits';
import { flood } from '../flood';
import { moveEnemyBy } from '../movement';
import {
  ALARM_SEARCH_RADIUS,
  BLOCKED_REPATH_TIME,
  DOG_MELEE_RANGE,
  ENEMY_RADIUS,
  GIVE_WAY_TIME,
  MAX_PATH_NODES,
  PARTNER_DIST,
  PLAYER_RADIUS,
  REPATH_INTERVAL,
  RETURN_MAX_GIVE_WAYS,
  SEARCH_PAUSE,
  SEARCH_TIME,
  SEARCH_TURN_SPEED,
} from '../tuning';
import type { ActiveOrder, Enemy, World } from '../types';
import { BOSS_UPDATE } from './bosses';
import { lurkSpot, makeWay, packOwner, packRoute } from './bosses/bossDogs';
import { attackReady, dogBite, tryStartAttack, updateAttack, updatePain } from './combat';
import { coverSpot } from './cover';
import { findPath, isDecorOnlyTile, isWalkable } from './pathfind';
import { canSee, lineOfSight } from './perception';
import { becomeAlerted, isOnDuty, setState, startChase } from './state';
import { ambushSpot, chaseHoldDist, expireOrder, fallBackTarget, flankTarget, squadOf } from './tactics';

/** Distance at which a path node counts as reached (the enemy is then snapped onto it). */
const ARRIVE_EPS = 1e-6;
/** A tick's movement shorter than this counts as no progress. */
const STALL_EPS = 1e-6;
/** An enemy opens a door on its path once the door tile centre is this close (it stands in a neighbouring tile). */
const DOOR_REACH = 1.5;
/** Centre distance at which an enemy touches the player (circle against circle, plus slack for float drift). */
const PLAYER_CONTACT = ENEMY_RADIUS + PLAYER_RADIUS + 0.01;

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const centreOf = (p: Vec2): Vec2 => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 });
const sameTile = (a: Vec2, b: Vec2): boolean => Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y);
const byId = (world: World, id: number | undefined): Enemy | undefined =>
  id === undefined ? undefined : world.enemies.find((x) => x.id === id);

/**
 * Pairs alert partners at level start (R11e): in id order, each enemy without a partner takes the nearest other
 * enemy without a partner within PARTNER_DIST (lowest id on a tie). The boss is never partnered.
 */
export function assignPartners(enemies: Enemy[]): void {
  for (const a of enemies) {
    if (a.kind === 'boss' || a.partner !== undefined) continue;
    let best: Enemy | undefined;
    let bestD = Infinity;
    for (const b of enemies) {
      if (b === a || b.kind === 'boss' || b.partner !== undefined) continue;
      const d = dist(a.pos, b.pos);
      if (d <= PARTNER_DIST && d < bestD) {
        best = b;
        bestD = d;
      }
    }
    if (best) {
      a.partner = best.id;
      best.partner = a.id;
    }
  }
}

/**
 * Called when `e` has been held up by another enemy for longer than BLOCKED_REPATH_TIME. Looks for a path to `goal`
 * that treats the blocker's tile as a wall. Without one, in a mutual jam (both hold each other up) between two patrols
 * one of them turns round (see canTurnRound); otherwise the enemy with the higher id gives way and the other waits for
 * it. A blocker counts as jammed only while it is itself pushing (see isPushing), never on a leftover `blockedBy`.
 * Returns true when `e` is stuck: no way around and no jam to wait out. Waits (returns false) while the repath timer
 * has not run out.
 */
function unblock(world: World, e: Enemy, goal: Vec2): boolean {
  if (e.repath > 0) return false;
  const b = byId(world, e.blockedBy);
  e.blocked = 0;
  if (!b) return false;
  if (!sameTile(e.pos, b.pos)) {
    e.repath = REPATH_INTERVAL;
    const avoid = { x: Math.floor(b.pos.x), y: Math.floor(b.pos.y) };
    const path = findPath(world, e.pos, goal, MAX_PATH_NODES, avoid);
    if (path && path.length > 0) {
      e.path = path;
      return false;
    }
  }
  if (b.blockedBy === e.id && isPushing(b)) {
    if (e.state === 'patrol' && b.state === 'patrol') {
      // Head-on patrols with no way round (R11l): one of them turns round instead of backing off, the higher id
      // if it can, otherwise the lower id. The other waits, marked as held up, until the way is clear. If neither
      // can turn (a single-waypoint patrol against one parked at its route end, say), the give-way below still runs
      // between the two patrols.
      const [hi, lo] = e.id > b.id ? [e, b] : [b, e];
      const turner = canTurnRound(hi) ? hi : canTurnRound(lo) ? lo : undefined;
      if (turner === e) {
        turnRound(e);
        return false;
      }
      if (turner === b) {
        e.blocked = DT;
        return false;
      }
    }
    // Mutual jam: the higher id backs off; the lower id waits for it and stays marked as held up, so the other
    // side still sees an active jam on its own turn.
    if (e.id > b.id) {
      e.giveWay = GIVE_WAY_TIME;
      if (e.state === 'return' || e.state === 'investigate') e.yields++;
    }
    else e.blocked = DT;
    return false;
  }
  return true;
}

/** Index of the waypoint after `i` in the direction the patrol loop is walked. */
function nextWaypoint(e: Enemy, i: number): number {
  const n = e.patrol.length;
  return (((i + e.patrolDir) % n) + n) % n;
}

/** Index of the waypoint `e` came from: the one it heads for once it turns round. */
function waypointBehind(e: Enemy): number {
  const n = e.patrol.length;
  return (((e.patrolIdx - e.patrolDir) % n) + n) % n;
}

/**
 * A patrol can turn round if it has more than one waypoint and is not standing on the waypoint behind it (parked at
 * the end of its route there is nowhere to turn back to). One that has just left that waypoint can still turn.
 */
function canTurnRound(e: Enemy): boolean {
  return e.patrol.length > 1 && dist(e.pos, e.patrol[waypointBehind(e)]!) > ARRIVE_EPS;
}

/** Reverses the patrol direction, heads for the waypoint behind and plans again on the next tick. */
function turnRound(e: Enemy): void {
  e.patrolIdx = waypointBehind(e);
  e.patrolDir = e.patrolDir === 1 ? -1 : 1;
  dropPath(e);
}

/**
 * True if the enemy is actively trying to move (chasing, patrolling, running for the alarm, wandering in an alarm
 * search, returning to duty or walking to heard footsteps or a door the player opened) and is held up or giving way
 * right now.
 */
function isPushing(b: Enemy): boolean {
  const moving =
    b.state === 'chase' ||
    b.state === 'patrol' ||
    b.state === 'runToAlarm' ||
    b.state === 'search' ||
    b.state === 'return' ||
    b.state === 'investigate';
  return moving && (b.blocked > 0 || b.giveWay > 0);
}

/** Records a move of the enemy from `from` for the walk animation. */
function noteMove(e: Enemy, from: Vec2): void {
  const d = dist(e.pos, from);
  if (d > 0) {
    e.moved = true;
    e.walk += d;
  }
}

/**
 * Movement speed of `e` in tiles per second: a kind with a `runSpeed` runs in chase, while running for the alarm and
 * under any squad order; everything else, dogs included, walks at its `speed`, a boss at that of his bossTraits.
 */
export function enemySpeed(e: Enemy): number {
  const traits = traitsOf(e.kind);
  if (traits?.runSpeed !== undefined && (e.state === 'chase' || e.state === 'runToAlarm' || e.order)) {
    return traits.runSpeed;
  }
  return traits?.speed ?? bossTraits(e).speed;
}

/**
 * One tick of a living boss's dog (packOwner) that gives way to `b` (unit direction (ux, uy) away from it). It backs straight off; where
 * a wall, a corner or another body stops that dead it steps across that direction instead and keeps to that side
 * (`e.aside`) while it gives way, so it goes round `b` along the wall and does not step out and back in turns. The side
 * is the one away from where `b` is walking (its next path node; the left of the way back with none) if a step there
 * gets it anywhere, else the other; with neither it stays where it is. Returns the actor that shortened its way back.
 */
function packGiveWay(
  world: World,
  e: Enemy,
  b: Enemy,
  ux: number,
  uy: number,
  step: number,
): ReturnType<typeof moveEnemyBy> {
  const { x, y } = e.pos;
  const sidestep = (side: 1 | -1): boolean => {
    moveEnemyBy(world, e, -uy * side * step, ux * side * step);
    if (Math.hypot(e.pos.x - x, e.pos.y - y) >= STALL_EPS) return true;
    e.pos.x = x;
    e.pos.y = y;
    return false;
  };
  if (e.aside !== undefined) {
    if (sidestep(e.aside)) return undefined;
    delete e.aside;
  }
  const held = moveEnemyBy(world, e, ux * step, uy * step);
  if (Math.hypot(e.pos.x - x, e.pos.y - y) >= STALL_EPS) return held;
  const node = b.path[0];
  const first = node && (x - node.x) * -uy + (y - node.y) * ux < 0 ? -1 : 1;
  if (sidestep(first)) e.aside = first;
  else if (sidestep(-first as 1 | -1)) e.aside = -first as 1 | -1;
  return held;
}

/**
 * Walks one tick along `e.path` (or backs away while giving way), opening unlocked doors on the way and keeping track
 * of other enemies holding it up. `goal` is where the path leads, for the repath around a blocker. Returns true when
 * the enemy is stuck behind another enemy (see unblock), or when a decor footprint stops it short of a last node in a
 * decor tile (the path is then walked out).
 */
function advance(world: World, e: Enemy, goal: Vec2): boolean {
  const step = enemySpeed(e) * DT;
  const from = { x: e.pos.x, y: e.pos.y };

  if (e.giveWay > 0) {
    e.giveWay = Math.max(0, e.giveWay - DT);
    const b = byId(world, e.blockedBy);
    if (b) {
      const dx = e.pos.x - b.pos.x;
      const dy = e.pos.y - b.pos.y;
      const d = Math.hypot(dx, dy);
      if (d > 0) {
        e.angle = atan2(dy, dx);
        // A dog of a living boss steps aside where it cannot back off (packGiveWay); any other enemy, a dead boss's
        // dog too, backs straight off.
        const pack = packOwner(world, e) !== undefined;
        const held = pack
          ? packGiveWay(world, e, b, dx / d, dy / d, step)
          : moveEnemyBy(world, e, (dx / d) * step, (dy / d) * step);
        // A dog that backs off into another dog of the same living boss sends that one back too (makeWay), so two
        // dogs in a row never keep their master pinned.
        const other = pack && typeof held === 'number' ? byId(world, held) : undefined;
        if (other && other.owner === e.owner && other.giveWay === 0) makeWay(other, e.id);
      }
    }
    if (e.giveWay === 0) {
      e.blockedBy = undefined;
      delete e.aside;
    }
    noteMove(e, from);
    return false;
  }

  const node = e.path[0];
  if (!node) return false;
  const nx = Math.floor(node.x);
  const ny = Math.floor(node.y);
  const door = doorAt(world, nx, ny);
  if (door && !isPassable(world, nx, ny)) {
    if (door.lock !== 'none') {
      // A locked door closed on the planned path (it was open when planned): drop the path and plan again.
      dropPath(e);
      return false;
    }
    if (dist(e.pos, node) <= DOOR_REACH && (door.state === 'closed' || door.state === 'closing')) openDoor(world, door);
  }

  const dx = node.x - e.pos.x;
  const dy = node.y - e.pos.y;
  const d = Math.hypot(dx, dy);
  let blocker: ReturnType<typeof moveEnemyBy> = undefined;
  if (d > 0) {
    const len = Math.min(d, step);
    e.angle = atan2(dy, dx);
    blocker = moveEnemyBy(world, e, (dx / d) * len, (dy / d) * len);
  }
  if (dist(e.pos, node) <= ARRIVE_EPS) {
    e.pos.x = node.x;
    e.pos.y = node.y;
    e.path.shift();
  } else if (
    e.path.length === 1 &&
    blocker === undefined &&
    dist(e.pos, from) < STALL_EPS &&
    isDecorOnlyTile(world, nx, ny)
  ) {
    // The last node is the centre of a decor tile (a goal beside decor, see findPath) and the footprint has stopped
    // the enemy: it has come as far as it can. Reported like a stuck walk, so a chase without sight searches and an
    // alarm search starts wandering here instead of pressing against the decor and planning the same path again.
    // No actor held it up, so no jam is left behind for isPushing.
    e.path.shift();
    e.stall = 0;
    e.blocked = 0;
    e.blockedBy = undefined;
    noteMove(e, from);
    return true;
  }
  noteMove(e, from);

  // No progress without an actor in the way: a wall or a pushwall come to rest across the path. Waiting at an
  // unlocked door that is opening is progress enough (it becomes passable within half a second).
  const waitingForDoor = door !== undefined && door.lock === 'none' && door.state === 'opening';
  if (blocker === undefined && !waitingForDoor && dist(e.pos, from) < STALL_EPS) {
    e.stall += DT;
    if (e.stall > BLOCKED_REPATH_TIME) dropPath(e);
  } else {
    e.stall = 0;
  }

  if (typeof blocker === 'number' && blocker === e.owner) {
    // A boss's dog never holds its master up (AI stage B Task 5): it backs away from him at once and plans again
    // after that, round where he then stands. Only a boss's dog has an `owner`, and a dead body never blocks.
    makeWay(e, blocker);
  } else if (typeof blocker === 'number') {
    e.blocked += DT;
    e.blockedBy = blocker;
    if (e.blocked > BLOCKED_REPATH_TIME) return unblock(world, e, goal);
  } else {
    e.blocked = 0;
    e.blockedBy = undefined;
  }
  return false;
}

/**
 * Forgets the current path and allows an immediate search for a new one (chase and patrol plan again). Any jam
 * bookkeeping goes with it (R11m), so an enemy without a path never counts as pushing (see isPushing).
 */
function dropPath(e: Enemy): void {
  e.path = [];
  e.repath = 0;
  e.stall = 0;
  e.blocked = 0;
  e.blockedBy = undefined;
}

function patrol(world: World, e: Enemy): void {
  const n = e.patrol.length;
  if (n === 0) return;
  if (e.path.length === 0 && e.giveWay === 0) {
    let wp = e.patrol[e.patrolIdx]!;
    if (dist(e.pos, wp) <= ARRIVE_EPS) {
      if (n === 1) return;
      e.patrolIdx = nextWaypoint(e, e.patrolIdx);
      wp = e.patrol[e.patrolIdx]!;
    }
    if (e.repath > 0) return;
    e.repath = REPATH_INTERVAL;
    const path = findPath(world, e.pos, wp);
    if (path === null) {
      // Unreachable for now (a locked door, a pushwall in the way): try the next waypoint on a later tick.
      e.patrolIdx = nextWaypoint(e, e.patrolIdx);
      return;
    }
    e.path = path.length > 0 ? path : [{ x: wp.x, y: wp.y }];
  }
  if (advance(world, e, e.patrol[e.patrolIdx]!)) {
    e.patrolIdx = nextWaypoint(e, e.patrolIdx);
    e.path = [];
  }
}

/**
 * An enemy that may run for the alarm switch (R13c): an alerted one whose reaction delay is over, or (`ordered`) a
 * holder of a squad `raiseAlarm` order (Task 3a). Both compete for the one runner slot in updateEnemies.
 */
interface RunCandidate extends AlarmRoute {
  e: Enemy;
  ordered?: boolean;
}

/**
 * True if some enemy holds the single runner slot (R13c): it is in runToAlarm, or in pain on its way to the switch
 * (pain keeps `runTo`, see setState). The slot is derived from states, so a runner's death frees it.
 */
function runnerActive(world: World): boolean {
  return world.enemies.some((x) => x.state === 'runToAlarm' || (x.state === 'pain' && x.runTo !== undefined));
}

/** True if `e` may run for the alarm (R13c): the alarm is off, its kind `raisesAlarm`, and the runner slot is free. */
function mayRunForAlarm(world: World, e: Enemy): boolean {
  if (world.alarm.active || !traitsOf(e.kind)?.raisesAlarm) return false;
  return !runnerActive(world);
}

function alerted(world: World, e: Enemy, candidates: RunCandidate[]): void {
  // Strictly greater: the reaction time must have fully passed before this tick.
  if (e.stateTime > e.reaction) {
    // With a switch close enough it may run for the alarm instead; updateEnemies picks one runner after all enemies
    // have run, so the enemy stays alerted until then.
    const route = mayRunForAlarm(world, e) ? alarmRoute(world, e) : null;
    if (route) candidates.push({ e, ...route });
    else startChase(e);
    return;
  }
  // Turn to the player only while it is in sight (R11n); otherwise keep facing where it was last seen.
  const p = world.player.pos;
  if (lineOfSight(world, e.pos, p)) {
    e.angle = angleTo(e.pos, p);
    e.lastSeen = { x: p.x, y: p.y };
  }
}

/**
 * Where a chaser that sees the player heads: the centre of the player's tile, unless solid decor blocks that tile
 * (isDecorOnlyTile). Then the footprint could stop the chaser on a face too far from the player, so it heads for the
 * walkable 4-neighbour tile whose shared edge is nearest the player instead (ties in the order E, S, W, N). From that
 * centre the player, who stands beside the footprint near that edge, is within a dog's bite. Without a walkable
 * neighbour it keeps the decor tile.
 */
function chaseGoal(world: World, p: Vec2): Vec2 {
  const tx = Math.floor(p.x);
  const ty = Math.floor(p.y);
  if (!isDecorOnlyTile(world, tx, ty)) return centreOf(p);
  const sides: readonly (readonly [number, number, number])[] = [
    [1, 0, tx + 1 - p.x],
    [0, 1, ty + 1 - p.y],
    [-1, 0, p.x - tx],
    [0, -1, p.y - ty],
  ];
  let best: Vec2 | undefined;
  let bestD = Infinity;
  for (const [ox, oy, d] of sides) {
    if (d >= bestD || !isWalkable(world, tx + ox, ty + oy)) continue;
    best = { x: tx + ox + 0.5, y: ty + oy + 0.5 };
    bestD = d;
  }
  return best ?? centreOf(p);
}

/** True if a dog could bite the player this tick: cooldown ready, within DOG_MELEE_RANGE, line of sight. */
function canBite(world: World, e: Enemy): boolean {
  const p = world.player.pos;
  return attackReady(e) && dist(e.pos, p) <= DOG_MELEE_RANGE && lineOfSight(world, e.pos, p);
}

/**
 * One tick of a boss's dog that lurks (AI stage B Task 5, lurkSpot in bosses/bossDogs.ts): it walks to `spot` along
 * packRoute, planning at most every REPATH_INTERVAL, and waits there facing the player; sent out of its boss's way
 * (makeWay) it backs off first and then walks back. It knows where the player is.
 */
function lurk(world: World, e: Enemy, spot: Vec2): void {
  const p = world.player.pos;
  e.lastSeen = { x: p.x, y: p.y };
  if (dist(e.pos, spot) <= ARRIVE_EPS && e.giveWay === 0) {
    e.angle = angleTo(e.pos, p);
    e.path = [];
    e.blocked = 0;
    e.blockedBy = undefined;
    e.stall = 0;
    return;
  }
  const last = e.path[e.path.length - 1];
  if ((last === undefined || !sameTile(last, spot)) && e.repath <= 0 && e.giveWay === 0) {
    e.repath = REPATH_INTERVAL;
    e.path = sameTile(e.pos, spot) ? [spot] : (packRoute(world, e, spot) ?? findPath(world, e.pos, spot) ?? []);
  }
  advance(world, e, spot);
}

function chase(world: World, e: Enemy): void {
  const p = world.player.pos;
  // A dog of a living boss (AI stage B Task 5) lurks first; charging, it always knows where the player is and takes
  // the routes of packRoute. Every other enemy, a dog whose boss is dead included, is untouched by this.
  const pack = e.owner !== undefined && packOwner(world, e) !== undefined;
  if (e.owner !== undefined) {
    const spot = lurkSpot(world, e);
    if (spot) {
      lurk(world, e, spot);
      return;
    }
  }
  const sees = pack || canSee(world, e);
  if (sees) {
    e.lastSeen = { x: p.x, y: p.y };
    // An enemy with a gun, its cooldown ready and the player in range stops to shoot (R12b).
    if (tryStartAttack(world, e)) return;
    // An ambush is over once the player is in sight (R6); the chase goes on as vanilla.
    if (e.order?.kind === 'ambush') delete e.order;
  }
  // An order that takes no cover (a fallBack, flank or ambush on its way, a reckless push) ends any cover at once, and
  // the walk to it with it (leaveCover drops the path), so the chase below plans again in this tick instead of walking
  // the old path on for up to REPATH_INTERVAL. Only an enemy that had a cover loses its path.
  if (!usesCover(e) && e.cover !== undefined) leaveCover(e);

  // A fallBack, flank or ambush on its way walks there instead of holding (R5, R6); only a dog's ready bite in range
  // comes first. Without a path the order is dropped here (a flank without a spot becomes a push) and the hold below
  // already uses the distance that applies now.
  if (walksToTarget(e.order) && !(e.kind === 'dog' && canBite(world, e)) && goToTarget(world, e)) return;

  // An enemy that takes cover fights from it between shots (AI stage B) instead of holding in the open.
  if (fightFromCover(world, e, sees)) return;

  // A dog closes in to bite range (R12c); the others hold at CHASE_HOLD_DIST, or where their squad order says.
  const hold = e.kind === 'dog' ? DOG_MELEE_RANGE : chaseHoldDist(e);
  if (dist(e.pos, p) <= hold && lineOfSight(world, e.pos, p)) {
    // Close enough to fight: hold the position, face the player.
    e.angle = angleTo(e.pos, p);
    e.blocked = 0;
    e.blockedBy = undefined;
    e.giveWay = 0;
    delete e.aside;
    e.stall = 0;
    if (e.kind === 'dog') dogBite(world, e);
    return;
  }
  if (followOrder(world, e)) return;

  const target = sees ? p : e.lastSeen;
  if (!target) {
    setState(e, 'search');
    return;
  }
  if (!sees && e.path.length === 0 && e.giveWay === 0 && sameTile(e.pos, target)) {
    setState(e, 'search');
    return;
  }

  const goal = sees ? chaseGoal(world, p) : centreOf(target);
  const last = e.path[e.path.length - 1];
  const stale = last === undefined || !sameTile(last, goal);
  if (stale && e.repath <= 0 && e.giveWay === 0) {
    e.repath = REPATH_INTERVAL;
    const path = (pack ? packRoute(world, e, goal) : undefined) ?? findPath(world, e.pos, goal);
    if (path === null) {
      e.path = [];
      if (!sees) setState(e, 'search');
      return;
    }
    e.path = path.length > 0 ? path : [goal];
  }
  if (advance(world, e, goal) && !sees) setState(e, 'search');
}

/**
 * True if `e` fights from cover in chase (AI stage B): its kind `takesCover` and it has no squad order, a `push` that is
 * not reckless (aggression below 2), or a `raiseAlarm` (until it is resolved). fallBack, flank and ambush walk to their
 * own target and a reckless push presses on, so they never take cover; dogs and the boss never do.
 */
export function usesCover(e: Enemy): boolean {
  if (!traitsOf(e.kind)?.takesCover) return false;
  const o = e.order;
  return o === undefined || (o.kind === 'push' && o.aggression < 2) || o.kind === 'raiseAlarm';
}

/** True if another living enemy has its centre in the tile of `p`. */
function tileTaken(world: World, e: Enemy, p: Vec2): boolean {
  return world.enemies.some((o) => o !== e && o.state !== 'dead' && sameTile(o.pos, p));
}

/** Gives up `e`'s cover with nothing moved: the path goes and the chase plans again at once (see dropPath). */
function leaveCover(e: Enemy): void {
  delete e.cover;
  dropPath(e);
}

/**
 * Cover in chase (AI stage B Task 2) for an enemy that usesCover; any other loses its `cover` here. Runs after the
 * reflexes (a ready shot at a visible player in range, see chase) and after an order's walk to its target.
 * - Picking: while it sees the player with its cooldown running, without cover or with a cover tile that lineOfSight
 *   now reaches from `lastSeen`, it asks coverSpot once `repath` has run out. A cover found takes the REPATH_INTERVAL
 *   slot and plans its walk at once; none found drops an exposed cover and leaves `repath` alone, so the chase goes on
 *   exactly as without cover (spec 4). So a cover is picked at most once per REPATH_INTERVAL.
 * - With cover it heads for the peek tile once its cooldown is ready (the reflex shoots as soon as it sees the player on
 *   the way; after the attack it comes back here and walks back). On the peek it turns to `lastSeen` and shoots
 *   (tryStartAttack) if it now sees the player. Otherwise it heads for the cover tile, where it stands facing
 *   `lastSeen`, also without sight of the player. One step between the two tiles is walked straight; anything farther
 *   goes through findPath (at most once per REPATH_INTERVAL) and advance, like walkOrder.
 * - It gives up the cover, with nothing moved, when its goal tile holds another living enemy, when no path leads there,
 *   or when it stands on the peek with its cooldown ready and cannot shoot (no sight of the player, or out of range):
 *   the chase goes on in the same tick (to `lastSeen` without sight, spec 3). Stuck on the way (advance gives up) it
 *   gives it up after this tick's move, and the chase takes over next tick.
 * Uses only `lastSeen`, never the player's true position, and draws no rng value. Returns true when cover took this tick.
 */
function fightFromCover(world: World, e: Enemy, sees: boolean): boolean {
  const seen = e.lastSeen;
  if (!usesCover(e) || !seen) {
    delete e.cover;
    return false;
  }
  const ready = attackReady(e);
  let picked = false;
  if (sees && !ready && e.repath <= 0 && (e.cover === undefined || lineOfSight(world, e.cover.tile, seen))) {
    const cover = coverSpot(world, e, seen);
    if (cover) {
      e.cover = cover;
      e.repath = REPATH_INTERVAL;
      e.path = [];
      picked = true;
    } else {
      delete e.cover;
    }
  }
  const cover = e.cover;
  if (!cover) return false;
  const goal = ready ? cover.peek : cover.tile;
  if (tileTaken(world, e, goal)) {
    leaveCover(e);
    return false;
  }
  if (e.path.length === 0 && e.giveWay === 0 && dist(e.pos, goal) <= ARRIVE_EPS) {
    e.angle = angleTo(e.pos, seen);
    if (ready) {
      // On the peek it turns to `lastSeen` (it walked out facing its path) and shoots if it now sees the player in range.
      if (canSee(world, e)) {
        e.lastSeen = { x: world.player.pos.x, y: world.player.pos.y };
        if (tryStartAttack(world, e)) return true;
      }
      leaveCover(e);
      return false;
    }
    e.blocked = 0;
    e.blockedBy = undefined;
    e.stall = 0;
    return true;
  }
  const last = e.path[e.path.length - 1];
  if ((last === undefined || !sameTile(last, goal)) && e.giveWay === 0) {
    if (sameTile(e.pos, cover.tile) || sameTile(e.pos, cover.peek)) {
      // Within the cover's two tiles: coverSpot checked the step between them (no corner cutting).
      e.path = [goal];
    } else if (picked || e.repath <= 0) {
      e.repath = REPATH_INTERVAL;
      const path = findPath(world, e.pos, goal);
      if (path === null) {
        leaveCover(e);
        return false;
      }
      e.path = path.length > 0 ? path : [goal];
    }
  }
  if (advance(world, e, goal)) leaveCover(e);
  return true;
}

/** How a walk to an order's goal went this tick (see walkOrder). */
type OrderWalk = 'arrived' | 'walking' | 'gaveUp' | 'noPath';

/**
 * One tick of the walk to an order's `goal` tile, planned like chase: a path that does not end on the goal tile is
 * planned again at most once per REPATH_INTERVAL, unlocked doors are opened on the way. 'arrived' once the path is
 * walked out on the goal tile. Without a path ('noPath') the order is deleted before anything moved, so the caller
 * goes on with the vanilla state in the same tick (repath reset, so it plans at once). Stuck behind another enemy or a
 * decor footprint ('gaveUp') the order is deleted too, after this tick's move: the vanilla state takes over next tick.
 */
function walkOrder(world: World, e: Enemy, goal: Vec2): OrderWalk {
  if (e.path.length === 0 && e.giveWay === 0 && sameTile(e.pos, goal)) return 'arrived';
  const last = e.path[e.path.length - 1];
  if ((last === undefined || !sameTile(last, goal)) && e.repath <= 0 && e.giveWay === 0) {
    e.repath = REPATH_INTERVAL;
    const path = findPath(world, e.pos, goal);
    if (path === null) {
      dropPath(e);
      delete e.order;
      return 'noPath';
    }
    e.path = path.length > 0 ? path : [goal];
  }
  if (advance(world, e, goal)) {
    dropPath(e);
    delete e.order;
    return 'gaveUp';
  }
  return 'walking';
}

/** Orders that walk to a stored `order.target`: fallBack (Task 3a), flank and ambush (Task 3b). */
function walksToTarget(o: ActiveOrder | undefined): boolean {
  return o?.kind === 'fallBack' || o?.kind === 'flank' || o?.kind === 'ambush';
}

/**
 * Works out `order.target` on the first tick that sees the order without one, and plans at once. fallBack:
 * fallBackTarget; without a reachable spot beside the rally the order is deleted. flank: flankTarget from `lastSeen`; without a spot the order becomes a push in place (aggression and
 * `until` kept), without `lastSeen` it is deleted. ambush: ambushSpot, which also sets `face`; without a door or spot
 * the order is deleted (as hold).
 */
function planTarget(world: World, e: Enemy, o: ActiveOrder): void {
  if (o.kind === 'fallBack') {
    const t = fallBackTarget(world, e);
    if (!t) {
      delete e.order;
      return;
    }
    o.target = t;
  } else if (o.kind === 'flank') {
    if (!e.lastSeen) {
      delete e.order;
      return;
    }
    const t = flankTarget(world, e, e.lastSeen);
    if (!t) {
      o.kind = 'push';
      return;
    }
    o.target = t;
  } else {
    const spot = ambushSpot(world, e);
    if (!spot) {
      delete e.order;
      return;
    }
    o.target = spot.target;
    o.face = spot.face;
  }
  dropPath(e);
}

/**
 * A fallBack, flank or ambush not yet at its target (Task 3a R5, Task 3b R6): works out the target once (planTarget)
 * and walks there. Returns true when the walk took this tick; false once arrived, without such an order, when the
 * target could not be worked out (the order is then deleted or a push), or when no path exists (the order is deleted).
 * Whenever it returns false nothing has moved, so the vanilla state goes on in the same tick.
 */
function goToTarget(world: World, e: Enemy): boolean {
  const o = e.order;
  if (!o || !walksToTarget(o)) return false;
  if (!o.target) planTarget(world, e, o);
  if (e.order !== o || !walksToTarget(o) || !o.target) return false;
  if (e.path.length === 0 && e.giveWay === 0 && sameTile(e.pos, o.target)) return false;
  return walkOrder(world, e, o.target) !== 'noPath';
}

/**
 * Moves a chasing or searching enemy for its squad order (Task 3a, 3b), after the reflexes have had their turn: a
 * chaser that sees the player shoots or bites when it can and holds within its hold distance (chaseHoldDist), a
 * searcher that sees the player chases. Returns true when the order took this tick; false leaves it to the vanilla state.
 * - fallBack, flank, ambush: walk to `order.target` (goToTarget; a chaser does that before the hold check, R5, R6),
 *   then stand there until the order expires, facing `lastSeen` (fallBack, flank) or the door (ambush, `face`); there a
 *   chaser holds at its hold distance like any other. An ambush ends on sight of the player (chase, search).
 * - push: in chase only the hold distance changes. In a search with the alarm off it first walks to `lastSeen` (vanilla
 *   turns in place), then searches as usual; with the alarm on the vanilla search walks there anyway. It sets no
 *   `target`: it follows the live `lastSeen`. A flank without a spot becomes a push and goes on here in the same tick.
 * - hold never gets here (applyAdvice deletes the order); raiseAlarm is resolved in updateEnemies.
 */
function followOrder(world: World, e: Enemy): boolean {
  if (walksToTarget(e.order)) {
    if (goToTarget(world, e)) return true;
    const arrived = e.order;
    if (arrived && walksToTarget(arrived) && arrived.target) {
      const at = arrived.face ?? e.lastSeen;
      if (at) e.angle = angleTo(e.pos, at);
      return true;
    }
    // Dropped (no path, no target) or turned into a push: vanilla, or push below, goes on.
  }
  const o = e.order;
  if (o?.kind === 'push' && e.state === 'search' && !world.alarm.active && e.lastSeen) {
    const walk = walkOrder(world, e, centreOf(e.lastSeen));
    return walk === 'walking' || walk === 'gaveUp';
  }
  return false;
}

/**
 * Holders of a `raiseAlarm` order, in id order, whose squad has a holder in chase or search this tick (Task 3a); a
 * squad whose holders are all alerted, attacking or in pain keeps its order until one of them chases or searches.
 */
function raiseAlarmHolders(world: World): Enemy[] {
  const holders = world.enemies.filter((e) => e.state !== 'dead' && e.order?.kind === 'raiseAlarm');
  if (holders.length === 0) return holders;
  const ready = new Set<number>();
  for (const e of holders) if (e.state === 'chase' || e.state === 'search') ready.add(squadOf(world, e));
  return holders.filter((e) => ready.has(squadOf(world, e)));
}

/**
 * The runner works the switch: the alarm goes on and it chases. A runner that walked right up to the switch (within
 * ALARM_TOUCH_REACH of the face) faces it first, so it is seen turned to the switch on the tick the alarm goes on.
 */
function arriveAtSwitch(world: World, e: Enemy, goal: Vec2): void {
  const touch = alarmTouch(world, goal);
  if (touch && touchesAlarmSwitch(world, e.pos, goal)) e.angle = touch.angle;
  triggerAlarm(world);
  startChase(e);
}

/**
 * runToAlarm tick (R13c): follow the path to the tile in front of the switch (`runTo`) without attacking, opening
 * unlocked doors on the way. Once on that tile with its path walked out, it goes on straight to the touch point
 * (alarmTouch: on the switch face's centre line, ALARM_TOUCH_DIST from it). It arrives as soon as it can reach the
 * switch (reachesAlarmSwitch: within ALARM_TOUCH_REACH of the switch face, ENEMY_SWITCH_REACH while another actor
 * stands on the goal tile), checked before and after this tick's move and before any give-up, so an enemy parked on
 * the goal tile does not stop it. On arrival the alarm goes on and the runner chases. A runner whose path is gone and
 * cannot be planned again, that is stuck behind another enemy, or that the player blocks bodily, gives up and chases.
 */
function runToAlarm(world: World, e: Enemy): void {
  const goal = e.runTo;
  if (!goal) {
    startChase(e);
    return;
  }
  if (reachesAlarmSwitch(world, e.pos, goal, e)) {
    arriveAtSwitch(world, e, goal);
    return;
  }
  const touch = e.path.length === 0 && e.giveWay === 0 && sameTile(e.pos, goal) ? alarmTouch(world, goal) : undefined;
  if (touch) {
    // On the goal tile: walk past its centre straight up to the switch.
    e.path = [{ ...touch.pos }];
  } else if (e.path.length === 0 && e.giveWay === 0) {
    if (e.repath > 0) return;
    e.repath = REPATH_INTERVAL;
    const path = findPath(world, e.pos, goal);
    if (path === null) {
      startChase(e);
      return;
    }
    e.path = path.length > 0 ? path : [goal];
  }
  const stuck = advance(world, e, goal);
  if (reachesAlarmSwitch(world, e.pos, goal, e)) {
    arriveAtSwitch(world, e, goal);
    return;
  }
  if (stuck) {
    startChase(e);
    return;
  }
  // The player stands in its way (actors do not pass through each other): it gives up the run and fights.
  if (!e.moved && e.path.length > 0 && dist(e.pos, world.player.pos) <= PLAYER_CONTACT) startChase(e);
}

/** Starts wandering around the enemy's current tile and pauses there first. */
function startWander(world: World, e: Enemy): void {
  e.wander = centreOf(e.pos);
  dropPath(e);
  e.pause = world.rng.range(SEARCH_PAUSE[0], SEARCH_PAUSE[1]);
}

/**
 * A random empty, walkable tile (not a door, not the enemy's own tile) at most ALARM_SEARCH_RADIUS 4-neighbour steps
 * from the wander spot, drawn with the world rng; undefined if there is none.
 */
function pickWanderTile(world: World, e: Enemy, spot: Vec2): Vec2 | undefined {
  const dist = flood(world, spot, ALARM_SEARCH_RADIUS, (x, y) => isWalkable(world, x, y));
  const { width } = world.grid;
  const own = Math.floor(e.pos.y) * width + Math.floor(e.pos.x);
  const tiles: number[] = [];
  for (let i = 0; i < dist.length; i++) {
    if (dist[i]! < 0 || i === own) continue;
    const x = i % width;
    const y = (i - x) / width;
    if (world.grid.tile(x, y) === 'empty') tiles.push(i);
  }
  if (tiles.length === 0) return undefined;
  const i = tiles[Math.floor(world.rng.next() * tiles.length)]!;
  const x = i % width;
  return { x: x + 0.5, y: (i - x) / width + 0.5 };
}

/**
 * Search while the alarm is on (R13f): first walk to `lastSeen` (if any), then wander for good around the tile where
 * that walk ended (`wander`). Each leg goes to a random tile from pickWanderTile; at the end of a leg the enemy
 * pauses SEARCH_PAUSE seconds (rng), looking around. Path searches stay at most one per REPATH_INTERVAL.
 */
function alarmSearch(world: World, e: Enemy): void {
  if (e.wander === undefined) {
    const target = e.lastSeen;
    // Arrived once the path to it is walked out (the enemy then stands on the tile centre).
    if (!target || (e.path.length === 0 && e.giveWay === 0 && sameTile(e.pos, target))) {
      startWander(world, e);
      return;
    }
    const goal = centreOf(target);
    if (e.path.length === 0 && e.giveWay === 0) {
      if (e.repath > 0) return;
      e.repath = REPATH_INTERVAL;
      const path = findPath(world, e.pos, goal);
      if (path === null) {
        startWander(world, e);
        return;
      }
      e.path = path.length > 0 ? path : [goal];
    }
    if (advance(world, e, goal)) startWander(world, e);
    return;
  }

  if (e.path.length === 0 && e.giveWay === 0) {
    if (e.pause > 0) {
      e.pause = Math.max(0, e.pause - DT);
      e.angle = normAngle(e.angle + SEARCH_TURN_SPEED * DT);
      return;
    }
    if (e.repath > 0) return;
    e.repath = REPATH_INTERVAL;
    const tile = pickWanderTile(world, e, e.wander);
    const path = tile ? findPath(world, e.pos, tile) : null;
    if (path === null || path.length === 0) {
      e.pause = world.rng.range(SEARCH_PAUSE[0], SEARCH_PAUSE[1]);
      return;
    }
    e.path = path;
  }
  const walking = e.path.length > 0;
  const goal = e.path[e.path.length - 1] ?? e.wander;
  if (advance(world, e, goal)) dropPath(e);
  // End of a leg: arrived, or the path was dropped (stuck, a door locked across it).
  if (walking && e.path.length === 0) e.pause = world.rng.range(SEARCH_PAUSE[0], SEARCH_PAUSE[1]);
}

/**
 * After the alarm is switched off (Task 13b): a patroller takes its original route back (`home.patrol`) and heads for
 * the nearest waypoint (straight-line distance, lower index on a tie) in its spawn direction; patrol() walks it there.
 * Any other enemy enters `return` and walks to its spawn position.
 */
function returnToDuty(e: Enemy): void {
  const route = e.home.patrol;
  if (route.length === 0) {
    setState(e, 'return');
    dropPath(e);
    return;
  }
  let best = 0;
  for (let i = 1; i < route.length; i++) if (dist(e.pos, route[i]!) < dist(e.pos, route[best]!)) best = i;
  setState(e, 'patrol');
  dropPath(e);
  e.patrol = route.map((p) => ({ x: p.x, y: p.y }));
  e.patrolIdx = best;
  e.patrolDir = 1;
}

/** Back at its post (or unable to get there): stand, facing the spawn facing. */
function standAtPost(e: Enemy): void {
  setState(e, 'stand');
  dropPath(e);
  e.angle = e.home.angle;
}

/**
 * `return` tick (Task 13b): walk to the spawn position like a patrol walks to a waypoint (findPath, unlocked doors
 * opened on the way, path searches at most one per REPATH_INTERVAL), then stand facing the spawn facing. If the post
 * cannot be reached (no path), the enemy is stuck behind another one, or it has given way RETURN_MAX_GIVE_WAYS times
 * (a head-on jam in a 1-wide corridor), it stands where it is, with the spawn facing.
 * Sight and noise are handled as for stand and patrol (see updateEnemies and sim/noise.ts).
 */
function walkHome(world: World, e: Enemy): void {
  const home = e.home.pos;
  if (e.yields >= RETURN_MAX_GIVE_WAYS && e.giveWay === 0) {
    standAtPost(e);
    return;
  }
  if (e.path.length === 0 && e.giveWay === 0) {
    if (dist(e.pos, home) <= ARRIVE_EPS) {
      standAtPost(e);
      return;
    }
    if (e.repath > 0) return;
    e.repath = REPATH_INTERVAL;
    const path = findPath(world, e.pos, home);
    if (path === null) {
      standAtPost(e);
      return;
    }
    // findPath ends at the centre of the home tile; the post itself may lie off-centre.
    const last = path[path.length - 1];
    if (!last || dist(last, home) > ARRIVE_EPS) path.push({ x: home.x, y: home.y });
    e.path = path;
  }
  if (advance(world, e, home)) {
    standAtPost(e);
    return;
  }
  if (e.path.length === 0 && e.giveWay === 0 && dist(e.pos, home) <= ARRIVE_EPS) standAtPost(e);
}

/**
 * `investigate` tick without sight of the player (AI stage A Task 3). With a heard spot (`investigate`) it walks at
 * walking speed to the centre of that spot's tile like a patrol to a waypoint (findPath, unlocked doors opened on the
 * way, path searches at most one per REPATH_INTERVAL). It is there once the path is walked out within ARRIVE_EPS of
 * that centre; no path, stuck behind another enemy or a decor footprint (advance returns true), or RETURN_MAX_GIVE_WAYS
 * give-ways in this state (a head-on jam, counted in unblock) end the walk where it is. Either way the spot is
 * cleared and `stateTime` restarts: it looks around in place (turning at SEARCH_TURN_SPEED) and after SEARCH_TIME
 * returns to duty (returnToDuty: a patroller resumes its route, anyone else walks back to its post).
 */
function investigate(world: World, e: Enemy): void {
  const spot = e.investigate;
  if (!spot) {
    if (e.stateTime >= SEARCH_TIME) {
      returnToDuty(e);
      return;
    }
    e.angle = normAngle(e.angle + SEARCH_TURN_SPEED * DT);
    return;
  }
  // A head-on jam in a 1-wide corridor must not push it back all the way (as walkHome): after RETURN_MAX_GIVE_WAYS
  // give-ways in this state the walk ends where it is.
  if (e.yields >= RETURN_MAX_GIVE_WAYS && e.giveWay === 0) {
    endInvestigateWalk(e);
    return;
  }
  const goal = centreOf(spot);
  if (e.path.length === 0 && e.giveWay === 0) {
    if (dist(e.pos, goal) <= ARRIVE_EPS) {
      endInvestigateWalk(e);
      return;
    }
    if (e.repath > 0) return;
    e.repath = REPATH_INTERVAL;
    const path = findPath(world, e.pos, goal);
    if (path === null) {
      endInvestigateWalk(e);
      return;
    }
    e.path = path.length > 0 ? path : [goal];
  }
  if (advance(world, e, goal)) {
    endInvestigateWalk(e);
    return;
  }
  if (e.path.length === 0 && e.giveWay === 0 && dist(e.pos, goal) <= ARRIVE_EPS) endInvestigateWalk(e);
}

/** The walk to the heard spot is over (arrived, no path or stuck): clear the spot and start the look-around. */
function endInvestigateWalk(e: Enemy): void {
  delete e.investigate;
  e.stateTime = 0;
  dropPath(e);
}

function search(world: World, e: Enemy): void {
  if (canSee(world, e)) {
    if (e.order?.kind === 'ambush') delete e.order; // seen: the ambush is over (R6)
    const p = world.player.pos;
    e.lastSeen = { x: p.x, y: p.y };
    startChase(e);
    return;
  }
  if (followOrder(world, e)) {
    // While an order holds the search, its look-around timer stands at zero: once the order ends (expiry, arrival,
    // drop) the search gets its full SEARCH_TIME where the enemy then is.
    e.stateTime = 0;
    return;
  }
  if (world.alarm.active) {
    alarmSearch(world, e);
    return;
  }
  if (e.stateTime >= SEARCH_TIME) {
    // A search the alarm switch-off restarted ends in a return to duty; any other ends where the enemy is (Task 11).
    if (e.returnHome) returnToDuty(e);
    else setState(e, 'stand');
    return;
  }
  e.angle = normAngle(e.angle + SEARCH_TURN_SPEED * DT);
}

/**
 * One AI tick for every enemy, in id order (R11d): perception, state transitions and movement. Partners alarmed by
 * an enemy this tick become alerted after all enemies have run, in the order they were alarmed. Enemies whose
 * reaction ended this tick with a switch in reach compete for the one runner slot afterwards (R13c): the shortest
 * route wins (lower id on a tie) and enters runToAlarm, the others chase. A boss runs his own update instead
 * (BOSS_UPDATE); dogs he releases join the list and run in the same tick.
 */
export function updateEnemies(world: World): void {
  const alarmed: Enemy[] = [];
  const candidates: RunCandidate[] = [];
  for (const e of world.enemies) {
    e.moved = false;
    if (e.state === 'dead') continue;
    expireOrder(world, e);
    const before = e.state;
    e.repath = Math.max(0, e.repath - DT);
    e.cooldown = Math.max(0, e.cooldown - DT);
    if (e.kind === 'boss') {
      // A boss runs his own machine, outside the alarm and partner logic (R16e).
      BOSS_UPDATE[bossIdOf(e)](world, e);
      if (e.state === before) e.stateTime += DT;
      continue;
    }
    switch (e.state) {
      case 'stand':
      case 'patrol':
      case 'return':
      case 'investigate':
        if (canSee(world, e)) {
          becomeAlerted(world, e);
          const partner = byId(world, e.partner);
          if (partner) alarmed.push(partner);
        } else if (e.state === 'patrol') {
          patrol(world, e);
        } else if (e.state === 'return') {
          walkHome(world, e);
        } else if (e.state === 'investigate') {
          investigate(world, e);
        }
        break;
      case 'alerted':
        alerted(world, e, candidates);
        break;
      case 'runToAlarm':
        runToAlarm(world, e);
        break;
      case 'chase':
        chase(world, e);
        break;
      case 'search':
        search(world, e);
        break;
      case 'attack':
        // Only sight starts an attack (tryStartAttack), so an ambusher in attack has seen the player: the order lasted
        // the reflex's first tick and ends now (R6).
        if (e.order?.kind === 'ambush') delete e.order;
        updateAttack(world, e);
        break;
      case 'pain':
        updatePain(world, e);
        break;
      default:
        break;
    }
    if (e.state === before) e.stateTime += DT;
  }
  // A squad order to raise the alarm (Task 3a) sends a chasing or searching enemy that could run for it
  // into the same competition, so there is still at most one runner. Losers keep their state; every holder's order
  // ends here (the runner's with runToAlarm), also when nobody can run (the alarm is on, someone runs, no switch near).
  const raisers = raiseAlarmHolders(world);
  for (const e of raisers) {
    if ((e.state !== 'chase' && e.state !== 'search') || !mayRunForAlarm(world, e)) continue;
    const route = alarmRoute(world, e);
    if (route) candidates.push({ e, ...route, ordered: true });
  }
  if (raisers.length > 0) candidates.sort((a, b) => a.e.id - b.e.id);
  if (candidates.length > 0) {
    // Candidates are in id order, so a strict comparison sends ties to the lower id. Lengths within LEN_EPS count as
    // a tie: the same steps summed in a different order can differ in the last bit.
    let best = candidates[0]!;
    for (const c of candidates) if (c.length < best.length - LEN_EPS) best = c;
    const free = !world.alarm.active && !runnerActive(world);
    for (const c of candidates) {
      if (c === best && free) {
        setState(c.e, 'runToAlarm');
        c.e.runTo = c.goal;
        c.e.path = c.path;
        c.e.repath = REPATH_INTERVAL;
      } else if (!c.ordered) {
        startChase(c.e);
      }
    }
  }
  for (const e of raisers) delete e.order;
  for (const p of alarmed) {
    if (isOnDuty(p) || p.state === 'search') becomeAlerted(world, p);
  }
}
