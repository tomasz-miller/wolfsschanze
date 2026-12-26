import { DT } from '../core/fixedStep';
import { atan2 } from '../core/trig';
import type { Vec2 } from '../core/math';
import type { ParsedLevel } from '../level/parse';
import { findPath } from './ai/pathfind';
import { lineOfSight } from './ai/perception';
import { isOnDuty, setState } from './ai/state';
import {
  ALARM_SWITCH_MAX_PATH,
  ALARM_TOUCH_DIST,
  ALARM_TOUCH_REACH,
  BURST_SHOTS,
  BURST_WINDOW,
  ENEMY_SWITCH_REACH,
} from './tuning';
import type { Enemy, World } from './types';

/**
 * Absorbs float drift in summed path lengths: routes within LEN_EPS of each other count as equally long (the same
 * steps summed in a different order can differ in the last bit).
 */
export const LEN_EPS = 1e-9;
/** Absorbs float drift in summed burst weights, so a threshold such as 15 or 22 cannot miss by the last bit. */
const BURST_EPS = 1e-9;
const BURST_TICKS = Math.round(BURST_WINDOW / DT);

/** Centres of the tiles in front of alarm switches, per level (the level is immutable, so the cache never goes stale). */
const frontCache = new WeakMap<ParsedLevel, Vec2[]>();

/** Empty level tiles 4-adjacent to an alarmSwitch tile, as tile centres in row-major order, without duplicates. */
function switchFronts(level: ParsedLevel): Vec2[] {
  let fronts = frontCache.get(level);
  if (fronts) return fronts;
  const { width, height, tiles } = level;
  const front = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (tiles[y * width + x] !== 'alarmSwitch') continue;
      for (const [nx, ny] of [
        [x + 1, y],
        [x, y + 1],
        [x - 1, y],
        [x, y - 1],
      ] as const) {
        if (nx >= 0 && ny >= 0 && nx < width && ny < height && tiles[ny * width + nx] === 'empty') front[ny * width + nx] = 1;
      }
    }
  }
  fronts = [];
  for (let i = 0; i < front.length; i++) {
    if (front[i]) fronts.push({ x: (i % width) + 0.5, y: Math.floor(i / width) + 0.5 });
  }
  frontCache.set(level, fronts);
  return fronts;
}

export interface AlarmRoute {
  /** Centre of the tile in front of the switch. */
  goal: Vec2;
  /** findPath result from the enemy to `goal`. */
  path: Vec2[];
  /** Path length in tiles from the centre of the enemy's tile (orthogonal steps 1, diagonal steps sqrt 2). */
  length: number;
}

/**
 * Shortest route (R13c) from `e` to a tile in front of an alarm switch with a path length of at most
 * ALARM_SWITCH_MAX_PATH, or null when there is none. Ties go to the first front tile in row-major order.
 */
export function alarmRoute(world: World, e: Enemy): AlarmRoute | null {
  let best: AlarmRoute | null = null;
  const sx = Math.floor(e.pos.x) + 0.5;
  const sy = Math.floor(e.pos.y) + 0.5;
  for (const goal of switchFronts(world.level)) {
    // A path is never shorter than the straight line between the tile centres.
    if (Math.hypot(goal.x - sx, goal.y - sy) > ALARM_SWITCH_MAX_PATH + LEN_EPS) continue;
    const path = findPath(world, e.pos, goal);
    if (path === null) continue;
    let length = 0;
    let px = sx;
    let py = sy;
    for (const n of path) {
      length += Math.hypot(n.x - px, n.y - py);
      px = n.x;
      py = n.y;
    }
    if (length > ALARM_SWITCH_MAX_PATH + LEN_EPS) continue;
    if (best === null || length < best.length - LEN_EPS) best = { goal, path, length };
  }
  return best;
}

/** True if the player or a living enemy other than `self` has its centre in tile (tx, ty). */
function tileTaken(world: World, tx: number, ty: number, self: Enemy | undefined): boolean {
  const p = world.player.pos;
  if (Math.floor(p.x) === tx && Math.floor(p.y) === ty) return true;
  return world.enemies.some(
    (x) => x !== self && x.state !== 'dead' && Math.floor(x.pos.x) === tx && Math.floor(x.pos.y) === ty,
  );
}

/** The 4-neighbours of a tile, in the fixed order east, south, west, north. */
const SIDES = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;

/** Distance from `pos` to the nearest midpoint of a face between `goal`'s tile and a 4-adjacent alarmSwitch tile. */
function switchFaceDist(world: World, pos: Vec2, goal: Vec2): number {
  const gx = Math.floor(goal.x);
  const gy = Math.floor(goal.y);
  let d = Infinity;
  for (const [nx, ny] of SIDES) {
    if (world.grid.tile(gx + nx, gy + ny) !== 'alarmSwitch') continue;
    d = Math.min(d, Math.hypot(pos.x - (gx + 0.5 + nx / 2), pos.y - (gy + 0.5 + ny / 2)));
  }
  return d;
}

export interface AlarmTouch {
  /** Point on the switch face's centre line, ALARM_TOUCH_DIST in front of the face. */
  pos: Vec2;
  /** Facing into the switch tile (the face normal pointing away from the goal tile). */
  angle: number;
}

/**
 * Where a runner bound for `goal` (the centre of a tile in front of an alarm switch) stands to work the switch: on the
 * centre line of the face towards the first alarmSwitch neighbour (east, south, west, north), ALARM_TOUCH_DIST from it.
 * Undefined when no 4-neighbour of `goal`'s tile is an alarm switch.
 */
export function alarmTouch(world: World, goal: Vec2): AlarmTouch | undefined {
  const gx = Math.floor(goal.x);
  const gy = Math.floor(goal.y);
  for (const [nx, ny] of SIDES) {
    if (world.grid.tile(gx + nx, gy + ny) !== 'alarmSwitch') continue;
    const k = 0.5 - ALARM_TOUCH_DIST;
    return { pos: { x: gx + 0.5 + nx * k, y: gy + 0.5 + ny * k }, angle: atan2(ny, nx) };
  }
  return undefined;
}

/**
 * True if enemy `self` at `pos`, running to `goal` (the centre of a tile in front of an alarm switch), can work the
 * switch: it is close enough to the midpoint of the face between `goal`'s tile and a 4-adjacent alarmSwitch tile, and
 * has grid line of sight to `goal`, so no reach through a wall corner. Close enough is ALARM_TOUCH_REACH (the runner
 * walks right up to the switch, see alarmTouch), or ENEMY_SWITCH_REACH while another actor (the player or a living
 * enemy other than `self`) has its centre on the goal tile, so an enemy parked there does not make the switch useless.
 */
export function reachesAlarmSwitch(world: World, pos: Vec2, goal: Vec2, self?: Enemy): boolean {
  const d = switchFaceDist(world, pos, goal);
  if (d > ENEMY_SWITCH_REACH) return false;
  if (d > ALARM_TOUCH_REACH && !tileTaken(world, Math.floor(goal.x), Math.floor(goal.y), self)) return false;
  return lineOfSight(world, pos, goal);
}

/** True if `pos` is within ALARM_TOUCH_REACH of a face of the alarm switch in front of `goal` (no other checks). */
export function touchesAlarmSwitch(world: World, pos: Vec2, goal: Vec2): boolean {
  return switchFaceDist(world, pos, goal) <= ALARM_TOUCH_REACH;
}

/**
 * Turns the level alarm on (R13e). A call while the alarm is on does nothing; otherwise it sets `alarm.active`,
 * `alarm.tick` (so the tick is that of the latest trigger, Task 13b) and emits one `alarm` event. Enemies standing,
 * patrolling, returning to duty, investigating, alerted or running for the alarm switch to search (patrols end; the
 * search wanders while the alarm is on, see sim/ai/fsm.ts). Deviation from the plan's "all non-dead → search":
 * enemies in chase, attack or pain keep their state, so a fight already under way is not interrupted, and enemies
 * already searching simply go on searching in alarm mode. A boss keeps his state whatever it is (R16e).
 */
export function triggerAlarm(world: World): void {
  if (world.alarm.active) return;
  world.alarm.active = true;
  world.alarm.tick = world.tick;
  world.events.push({ t: 'alarm' });
  for (const e of world.enemies) {
    if (e.kind === 'boss') continue;
    if (isOnDuty(e) || e.state === 'alerted' || e.state === 'runToAlarm') {
      setState(e, 'search');
      e.path = [];
      e.repath = 0;
      e.patrol = [];
      e.patrolIdx = 0;
    }
  }
}

/**
 * Alarm step, after the AI (R13d): forgets player shots older than BURST_WINDOW and triggers the alarm when the
 * remaining shots weigh at least BURST_SHOTS (a shot weighs `weight`, default 1; Task 15d) and an enemy heard one
 * of them.
 */
export function updateAlarm(world: World): void {
  const shots = world.playerShots;
  let old = 0;
  while (old < shots.length && world.tick - shots[old]!.tick >= BURST_TICKS) old++;
  if (old > 0) shots.splice(0, old);
  if (world.alarm.active || !shots.some((s) => s.heard)) return;
  let sum = 0;
  for (const s of shots) sum += s.weight ?? 1;
  if (sum >= BURST_SHOTS - BURST_EPS) triggerAlarm(world);
}

/**
 * The player works an alarm switch (Task 13b): turns an active, unlocked alarm off and emits one `alarmOff` event;
 * otherwise does nothing (the player cannot raise the alarm). The burst record is cleared, so only shots fired after
 * the switch-off count towards a new burst. Every searching enemy stops wandering and starts a fresh non-alarm search
 * (look around for SEARCH_TIME) that ends in a return to duty (`returnHome`, see sim/ai/fsm.ts). Enemies in any other
 * state keep it, and so does a boss (R16e).
 */
export function switchAlarmOff(world: World): void {
  const { alarm } = world;
  if (!alarm.active || alarm.locked) return;
  alarm.active = false;
  world.playerShots.length = 0;
  world.events.push({ t: 'alarmOff' });
  for (const e of world.enemies) {
    if (e.state !== 'search' || e.kind === 'boss') continue;
    setState(e, 'search');
    e.wander = undefined;
    e.pause = 0;
    e.path = [];
    e.repath = 0;
    e.returnHome = true;
  }
}
