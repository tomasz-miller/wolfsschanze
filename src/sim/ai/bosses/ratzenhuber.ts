import { DT } from '../../../core/fixedStep';
import { angleTo } from '../../../core/math';
import type { Vec2 } from '../../../core/math';
import { bossTraits } from '../../bossTraits';
import { moveEnemyBy } from '../../movement';
import {
  AIM_TIME,
  BLOCKED_REPATH_TIME,
  BOSS_GRAZE,
  ENEMY_ATTACK_RANGE,
  ENEMY_RADIUS,
  GIVE_WAY_TIME,
  MAX_PATH_NODES,
  PLAYER_RADIUS,
  REPATH_INTERVAL,
} from '../../tuning';
import type { BossState, Enemy, World } from '../../types';
import { attackReady, enemyAttack } from '../combat';
import { findPath, isWalkable } from '../pathfind';
import { canSee, lineOfSight } from '../perception';
import { activateBoss, setState } from '../state';
import { makeWay, releaseDogs } from './bossDogs';
import { arenaFloor, bossPhase, bossPlan, dist, inArena, keepsOff, sameTile } from './bossMove';
import { stealthCost, stealthPath } from './stealth';

/** Distance at which a path node counts as reached (the boss is then snapped onto it). */
const ARRIVE_EPS = 1e-6;
/** A tick's movement shorter than this counts as no progress. */
const STALL_EPS = 1e-6;
/** Tiles round his own: the most first steps a path search can be asked to do without. */
const NEIGHBOURS = 8;

/** Ticks between the start of an aim and its shot. */
const AIM_TICKS = Math.round(AIM_TIME / DT);

/**
 * His speed in tiles per second (AI stage B Task 5): he runs (`runSpeed` of his bossTraits) where his last plan said so
 * (`s.run`: to his hiding tile and on a strike), and walks (`speed`) otherwise: backing off from a player nearer than
 * BOSS_RANGE[0], and with no tile to hide on.
 */
function speed(b: Enemy, s: BossState): number {
  const traits = bossTraits(b);
  return s.run ? traits.runSpeed : traits.speed;
}

/**
 * Walks one tick along `b.path` at `tilesPerSec`, without turning: his facing is the caller's. With no progress for
 * BLOCKED_REPATH_TIME (another actor in the way) the path is dropped and planned again, around the enemy that held him
 * up (`blockedBy`). If that is still one of his own dogs, it cannot make way (a wall behind it and his own body pen it
 * in), so he steps back from it himself first (`giveWay`, stepBack).
 */
function walk(world: World, b: Enemy, tilesPerSec: number): void {
  const node = b.path[0];
  if (!node) return;
  const from = { x: b.pos.x, y: b.pos.y };
  const dx = node.x - b.pos.x;
  const dy = node.y - b.pos.y;
  const d = Math.hypot(dx, dy);
  let blocker: ReturnType<typeof moveEnemyBy> = undefined;
  if (d > 0) {
    const len = Math.min(d, tilesPerSec * DT);
    blocker = moveEnemyBy(world, b, (dx / d) * len, (dy / d) * len);
  }
  if (dist(b.pos, node) <= ARRIVE_EPS) {
    b.pos.x = node.x;
    b.pos.y = node.y;
    b.path.shift();
  }
  const moved = dist(b.pos, from);
  if (moved > 0) {
    b.moved = true;
    b.walk += moved;
  }
  if (moved >= STALL_EPS) {
    b.stall = 0;
    b.blockedBy = undefined;
    return;
  }
  b.stall += DT;
  b.blockedBy = typeof blocker === 'number' ? blocker : undefined;
  // One of his own dogs in his way backs off at once (makeWay), whatever it was doing.
  const dog = typeof blocker === 'number' ? world.enemies.find((e) => e.id === blocker) : undefined;
  if (dog && dog.owner === b.id && dog.giveWay === 0) makeWay(dog, b.id);
  if (b.stall > BLOCKED_REPATH_TIME) {
    b.path = [];
    b.repath = 0;
    b.stall = 0;
    if (dog && dog.owner === b.id) b.giveWay = GIVE_WAY_TIME;
  }
}

/**
 * One tick of stepping back from the dog that could not make way for him (walk): straight away from it at a walk, for
 * GIVE_WAY_TIME, which frees the dog; then he plans again. A step that would take him off the arena floor is not made.
 */
function stepBack(world: World, b: Enemy, s: BossState): void {
  b.giveWay = Math.max(0, b.giveWay - DT);
  if (b.giveWay === 0) b.repath = 0;
  const dog = world.enemies.find((e) => e.id === b.blockedBy && e.state !== 'dead');
  if (!dog) return;
  const { x, y } = b.pos;
  const d = Math.hypot(x - dog.pos.x, y - dog.pos.y);
  if (d === 0) return;
  const len = bossTraits(b).speed * DT;
  moveEnemyBy(world, b, ((x - dog.pos.x) / d) * len, ((y - dog.pos.y) / d) * len);
  if (!arenaFloor(world, s.arena, Math.floor(b.pos.x), Math.floor(b.pos.y))) {
    b.pos.x = x;
    b.pos.y = y;
  }
  const moved = Math.hypot(b.pos.x - x, b.pos.y - y);
  if (moved > 0) {
    b.moved = true;
    b.walk += moved;
  }
}

/** Centre distance at which the boss and the player touch. */
const TOUCH = ENEMY_RADIUS + PLAYER_RADIUS;
/**
 * True if the straight walk from `from` to `to` runs into the player: somewhere along it the boss would be more than
 * BOSS_GRAZE nearer the player than touching him, or than he is at `from` if he is nearer already (a walk away from a
 * player he touches is free, and so is one that only grazes the player's side: the actor collision slides him past).
 */
function intoPlayer(from: Vec2, to: Vec2, p: Vec2): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - from.x) * dx + (p.y - from.y) * dy) / len2));
  const nearest = Math.hypot(from.x + t * dx - p.x, from.y + t * dy - p.y);
  return nearest < Math.min(TOUCH, dist(from, p)) - BOSS_GRAZE;
}

/**
 * True if one tick of walking from where he stands towards `to` gets him nowhere because the player's body stops it:
 * a wall or a pillar corner turns the step into the player, which the straight line of intoPlayer cannot tell. The
 * step is only tried: his position is put back, and a move has no other effect.
 */
function heldByPlayer(world: World, b: Enemy, to: Vec2, tilesPerSec: number): boolean {
  const { x, y } = b.pos;
  const d = Math.hypot(to.x - x, to.y - y);
  if (d === 0) return false;
  const len = Math.min(d, tilesPerSec * DT);
  const blocker = moveEnemyBy(world, b, ((to.x - x) / d) * len, ((to.y - y) / d) * len);
  const moved = Math.hypot(b.pos.x - x, b.pos.y - y);
  b.pos.x = x;
  b.pos.y = y;
  return blocker === 'player' && moved < STALL_EPS;
}

/**
 * A path over arena floor to `goal`, so he never leaves the arena or opens a door: the shortest (findPath with an arena
 * filter), or with `stealth` the one that keeps out of the player's sight (stealthPath over the same tiles: tiles the
 * player sees cost more, tiles in his view more still, see STEALTH_COST). Either way he walks round the player, not
 * through him. The searches, the first path found wins (a run, `stealth`, first tries only the tiles of search 1 that
 * are BOSS_RANGE[0] or more from the player, keepsOff):
 * 1. arena floor without the player's tile and its eight neighbours;
 * 2. arena floor without the player's own tile (he is already beside the player, or the only way is past him);
 * 3. plain arena floor, the last resort (the goal is the player's own tile, or the player stands in the only gap).
 * Each is tried first without the tile of the enemy that held him up (`blockedBy`), then with it, so a dog in the way
 * never sends him through the player while a route clear of the player exists.
 * A path whose first step runs into the player's body (intoPlayer: the player stands between him and the first node,
 * in his own tile or on the edge of the next) is not taken either: the search is repeated without that first tile,
 * at most once for each of his eight neighbours. A first step that only grazes the player's side (BOSS_GRAZE) is
 * taken, so against a wall he still slips out along it. Nor is a path whose first step, tried for one tick, the
 * player's body stops dead (heldByPlayer: a wall or pillar corner turns the step into him). With every way out through
 * the player (pinned in a corner) there is no path and he stands where he is, so he never pushes into a player who
 * stands still for longer than one stall (BLOCKED_REPATH_TIME).
 */
function pathTo(world: World, b: Enemy, s: BossState, goal: Vec2, stealth: boolean): Vec2[] {
  const p = world.player.pos;
  const px = Math.floor(p.x);
  const py = Math.floor(p.y);
  const floor = (x: number, y: number): boolean => arenaFloor(world, s.arena, x, y);
  const clear = (x: number, y: number): boolean => floor(x, y) && (Math.abs(x - px) > 1 || Math.abs(y - py) > 1);
  const beside = (x: number, y: number): boolean => floor(x, y) && !(x === px && y === py);
  const blocker = b.blockedBy === undefined ? undefined : world.enemies.find((e) => e.id === b.blockedBy);
  const avoid = blocker ? { x: Math.floor(blocker.pos.x), y: Math.floor(blocker.pos.y) } : undefined;
  const tilesPerSec = speed(b, s);
  const cost = stealth ? stealthCost(world, b) : undefined;
  const search = (around: Vec2 | undefined, open: (x: number, y: number) => boolean): Vec2[] | null =>
    cost
      ? stealthPath(
          world,
          b.pos,
          goal,
          (x, y) => open(x, y) && isWalkable(world, x, y) && !(around && around.x === x && around.y === y),
          cost,
        )
      : findPath(world, b.pos, goal, MAX_PATH_NODES, around, open);
  // A run keeps BOSS_RANGE[0] from the player (keepsOff) while there is such a way; a walk never asks.
  const off = (x: number, y: number): boolean => clear(x, y) && keepsOff(world, b, x, y);
  for (const filter of stealth ? [off, clear, beside, floor] : [clear, beside, floor]) {
    for (const around of avoid ? [avoid, undefined] : [undefined]) {
      const closed: Vec2[] = [];
      const open = (x: number, y: number): boolean => filter(x, y) && !closed.some((c) => c.x === x && c.y === y);
      for (let tries = 0; tries <= NEIGHBOURS; tries++) {
        const path = search(around, open);
        if (!path) break;
        const first = path[0];
        if (!first || !(intoPlayer(b.pos, first, p) || heldByPlayer(world, b, first, tilesPerSec))) return path;
        closed.push({ x: Math.floor(first.x), y: Math.floor(first.y) });
      }
    }
  }
  return [];
}

/**
 * Movement of the active boss (AI stage B): at most every REPATH_INTERVAL he asks bossPlan where to go and how, and
 * plans a path there (pathTo); a goal at his own position stops him, one in his own tile is walked to directly. Then
 * one tick of walking, or of running (speed). While he steps back from a dog that could not make way (stepBack) he does
 * neither.
 */
function move(world: World, b: Enemy, s: BossState): void {
  if (b.giveWay > 0) {
    stepBack(world, b, s);
    return;
  }
  if (b.repath <= 0) {
    b.repath = REPATH_INTERVAL;
    const { goal, stealth } = bossPlan(world, b, s);
    if (stealth) s.run = true;
    else delete s.run;
    if (dist(b.pos, goal) <= ARRIVE_EPS) b.path = [];
    else if (sameTile(b.pos, goal)) b.path = [goal];
    else b.path = pathTo(world, b, s, goal, stealth);
  }
  if (b.path.length === 0) {
    b.stall = 0;
    return;
  }
  walk(world, b, speed(b, s));
}

/**
 * setState for his aim and its end, keeping the stall bookkeeping of his walk (`stall`, `blockedBy`, and `giveWay` of a
 * step back), which setState clears. move replans every REPATH_INTERVAL in any case; what this keeps is `blockedBy`, so
 * that replan still routes round the enemy that held him up (pathTo), and `stall`, so a held-up walk is still dropped
 * after BLOCKED_REPATH_TIME (walk): he aims every `pistol.cooldown`, less than BLOCKED_REPATH_TIME, so a cleared
 * stall would never get there while he shoots.
 */
function enter(b: Enemy, state: 'attack' | 'chase'): void {
  const { stall, blockedBy, giveWay } = b;
  setState(b, state);
  b.stall = stall;
  b.blockedBy = blockedBy;
  b.giveWay = giveWay;
}

/**
 * Shooting on the move (AI stage B), his own attack path: the guard's updateAttack would stop him. With his cooldown
 * ready and the player seen (canSee) within ENEMY_ATTACK_RANGE he starts to aim: state `attack` (the renderer's aim
 * frame), `aimTick`, and the cooldown `pistol.cooldown` of his traits, so aims start one cooldown apart. AIM_TIME later
 * he fires (enemyAttack) if he still has line of sight within range, and either way goes back to `chase`. His path, `repath`
 * and stall bookkeeping are untouched throughout (enter), but for one case: an aim that ends on a strike with no path
 * left (he stood on his strike tile, which bossPlan keeps while he aims) brings the next plan forward to the next tick.
 */
function shoot(world: World, b: Enemy, s: BossState): void {
  const p = world.player.pos;
  const inRange = dist(b.pos, p) <= ENEMY_ATTACK_RANGE;
  if (s.aimTick === undefined) {
    if (!attackReady(b) || !inRange || !canSee(world, b)) return;
    enter(b, 'attack');
    s.aimTick = world.tick;
    b.cooldown = bossTraits(b).pistol.cooldown;
    return;
  }
  if (world.tick - s.aimTick < AIM_TICKS) return;
  if (inRange && lineOfSight(world, b.pos, p)) enemyAttack(world, b);
  delete s.aimTick;
  enter(b, 'chase');
  // A strike tile he stood on to aim (bossPlan keeps it while he aims): the next plan comes at once, so he does not
  // stand there until the next REPATH_INTERVAL.
  if (s.strike && b.path.length === 0) b.repath = 0;
}

/**
 * One tick of Hans Ratzenhuber, boss 1 (Task 16), called by updateEnemies instead of the general FSM (R16e). Inactive
 * he stands facing his spawn facing until the player's centre is in his arena or he sees the player (a heard shot and
 * a hit activate him elsewhere, see activateBoss); active for good, he fights on the move (AI stage B): his phase
 * clocks run (bossPhase: he hides behind a pillar, strikes from behind the player and hides again), he moves (move),
 * releases the dogs that are due (releaseDogs in bossDogs.ts, after his move so that he has picked his hiding tile
 * before they pick theirs), turns to face the player wherever he goes, and shoots (shoot) whenever he sees the player,
 * in that order every tick. His state is `chase`, or `attack` while he aims. He never enters pain or the alarm states.
 */
export function updateRatzenhuber(world: World, b: Enemy): void {
  const s = b.boss;
  if (!s) return;
  if (!s.active) {
    const p = world.player.pos;
    if (!inArena(s.arena, Math.floor(p.x), Math.floor(p.y)) && !canSee(world, b)) return;
    activateBoss(world, b);
  }
  bossPhase(world, b, s);
  move(world, b, s);
  releaseDogs(world, b, s);
  b.angle = angleTo(b.pos, world.player.pos);
  shoot(world, b, s);
}
