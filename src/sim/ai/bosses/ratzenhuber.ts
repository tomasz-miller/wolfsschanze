import { DT } from '../../../core/fixedStep';
import { angleTo } from '../../../core/math';
import type { Vec2 } from '../../../core/math';
import { newEnemy } from '../../enemy';
import { moveEnemyBy } from '../../movement';
import {
  AIM_TIME,
  BLOCKED_REPATH_TIME,
  BOSS_DOG_INTERVAL,
  BOSS_DOGS_ALIVE,
  BOSS_DOGS_TOTAL,
  BOSS_GRAZE,
  BOSS_PISTOL,
  ENEMY_ATTACK_RANGE,
  ENEMY_RADIUS,
  ENEMY_SPEED,
  MAX_PATH_NODES,
  PLAYER_RADIUS,
  REPATH_INTERVAL,
} from '../../tuning';
import type { BossState, Enemy, World } from '../../types';
import { attackReady, enemyAttack } from '../combat';
import { findPath, isWalkable } from '../pathfind';
import { canSee, lineOfSight } from '../perception';
import { activateBoss, setState } from '../state';
import { arenaFloor, bossGoal, dist, inArena, sameTile } from './bossMove';
import type { Arena } from './bossMove';

/** Distance at which a path node counts as reached (the boss is then snapped onto it). */
const ARRIVE_EPS = 1e-6;
/** A tick's movement shorter than this counts as no progress. */
const STALL_EPS = 1e-6;
/** Ticks between two periodic dog releases, counted from the activation tick. */
const DOG_TICKS = Math.round(BOSS_DOG_INTERVAL / DT);

/** Tiles round his own: the most first steps a path search can be asked to do without. */
const NEIGHBOURS = 8;

/** Ticks between the start of an aim and its shot. */
const AIM_TICKS = Math.round(AIM_TIME / DT);

/** True if a circle of radius `r` at `c` overlaps tile (x, y). */
function circleOverlapsTile(c: Vec2, r: number, x: number, y: number): boolean {
  const nx = Math.min(Math.max(c.x, x), x + 1);
  const ny = Math.min(Math.max(c.y, y), y + 1);
  return (c.x - nx) ** 2 + (c.y - ny) ** 2 < r * r;
}

/**
 * The free arena tile nearest the boss for a new dog (R16d): walkable empty floor (no solid decor), not the player's
 * tile, and overlapped by no living actor's circle. Ties go to the first tile in row-major order.
 */
function dogTile(world: World, b: Enemy, a: Arena): Vec2 | undefined {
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
      if (d < bestD) {
        best = c;
        bestD = d;
      }
    }
  }
  return best;
}

/**
 * Dog release (R16d). Every DOG_TICKS after the activation tick one more dog falls due while fewer than
 * BOSS_DOGS_ALIVE of his are alive or owed (activation itself owes BOSS_DOGS_ALIVE). Owed dogs are released at once,
 * each on dogTile; with no free tile they wait for a later tick. Never more than BOSS_DOGS_ALIVE alive, never more than
 * BOSS_DOGS_TOTAL in all. A dog is a normal enemy that chases the player from the start (`owner` = the boss), counts in
 * `stats.enemies` and barks.
 */
function releaseDogs(world: World, b: Enemy, s: BossState): void {
  const alive = (): number => world.enemies.filter((e) => e.owner === b.id && e.state !== 'dead').length;
  const since = world.tick - s.activeTick;
  if (since > 0 && since % DOG_TICKS === 0 && alive() + s.dogsOwed < BOSS_DOGS_ALIVE) s.dogsOwed++;
  while (s.dogsOwed > 0) {
    if (s.dogsReleased >= BOSS_DOGS_TOTAL || alive() >= BOSS_DOGS_ALIVE) {
      s.dogsOwed = 0;
      return;
    }
    const tile = dogTile(world, b, s.arena);
    if (!tile) return;
    const p = world.player.pos;
    const id = world.enemies.reduce((m, e) => Math.max(m, e.id), -1) + 1;
    const dog = newEnemy(id, 'dog', tile.x, tile.y, angleTo(tile, p), 'chase', []);
    dog.owner = b.id;
    dog.lastSeen = { x: p.x, y: p.y };
    world.enemies.push(dog);
    world.stats.enemies++;
    world.events.push({ t: 'bark', enemy: dog.id });
    s.dogsOwed--;
    s.dogsReleased++;
  }
}

/**
 * Walks one tick along `b.path` at ENEMY_SPEED.boss, without turning: his facing is the caller's. With no progress for
 * BLOCKED_REPATH_TIME (another actor in the way) the path is dropped and planned again, around the enemy that held him
 * up (`blockedBy`).
 */
function walk(world: World, b: Enemy): void {
  const node = b.path[0];
  if (!node) return;
  const from = { x: b.pos.x, y: b.pos.y };
  const dx = node.x - b.pos.x;
  const dy = node.y - b.pos.y;
  const d = Math.hypot(dx, dy);
  let blocker: ReturnType<typeof moveEnemyBy> = undefined;
  if (d > 0) {
    const len = Math.min(d, ENEMY_SPEED.boss * DT);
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
  if (b.stall > BLOCKED_REPATH_TIME) {
    b.path = [];
    b.repath = 0;
    b.stall = 0;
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
function heldByPlayer(world: World, b: Enemy, to: Vec2): boolean {
  const { x, y } = b.pos;
  const d = Math.hypot(to.x - x, to.y - y);
  if (d === 0) return false;
  const len = Math.min(d, ENEMY_SPEED.boss * DT);
  const blocker = moveEnemyBy(world, b, ((to.x - x) / d) * len, ((to.y - y) / d) * len);
  const moved = Math.hypot(b.pos.x - x, b.pos.y - y);
  b.pos.x = x;
  b.pos.y = y;
  return blocker === 'player' && moved < STALL_EPS;
}

/**
 * A path over arena floor to `goal` (findPath with an arena filter, so he never leaves the arena or opens a door). He
 * walks round the player, not through him. The searches, the first path found wins:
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
function pathTo(world: World, b: Enemy, s: BossState, goal: Vec2): Vec2[] {
  const p = world.player.pos;
  const px = Math.floor(p.x);
  const py = Math.floor(p.y);
  const floor = (x: number, y: number): boolean => arenaFloor(world, s.arena, x, y);
  const clear = (x: number, y: number): boolean => floor(x, y) && (Math.abs(x - px) > 1 || Math.abs(y - py) > 1);
  const beside = (x: number, y: number): boolean => floor(x, y) && !(x === px && y === py);
  const blocker = b.blockedBy === undefined ? undefined : world.enemies.find((e) => e.id === b.blockedBy);
  const avoid = blocker ? { x: Math.floor(blocker.pos.x), y: Math.floor(blocker.pos.y) } : undefined;
  for (const filter of [clear, beside, floor]) {
    for (const around of avoid ? [avoid, undefined] : [undefined]) {
      const closed: Vec2[] = [];
      const open = (x: number, y: number): boolean => filter(x, y) && !closed.some((c) => c.x === x && c.y === y);
      for (let tries = 0; tries <= NEIGHBOURS; tries++) {
        const path = findPath(world, b.pos, goal, MAX_PATH_NODES, around, open);
        if (!path) break;
        const first = path[0];
        if (!first || !(intoPlayer(b.pos, first, p) || heldByPlayer(world, b, first))) return path;
        closed.push({ x: Math.floor(first.x), y: Math.floor(first.y) });
      }
    }
  }
  return [];
}

/**
 * Movement of the active boss (AI stage B): at most every REPATH_INTERVAL he asks bossGoal where to go and plans a path
 * there (pathTo); a goal at his own position stops him, one in his own tile is walked to directly. Then one tick of
 * walking.
 */
function move(world: World, b: Enemy, s: BossState): void {
  if (b.repath <= 0) {
    b.repath = REPATH_INTERVAL;
    const goal = bossGoal(world, b, s);
    if (dist(b.pos, goal) <= ARRIVE_EPS) b.path = [];
    else if (sameTile(b.pos, goal)) b.path = [goal];
    else b.path = pathTo(world, b, s, goal);
  }
  if (b.path.length === 0) {
    b.stall = 0;
    return;
  }
  walk(world, b);
}

/**
 * setState for his aim and its end, keeping the stall bookkeeping of his walk (`stall`, `blockedBy`), which setState
 * clears. move replans every REPATH_INTERVAL in any case; what this keeps is `blockedBy`, so that replan still routes
 * round the enemy that held him up (pathTo), and `stall`, so a held-up walk is still dropped after BLOCKED_REPATH_TIME
 * (walk): he aims every BOSS_PISTOL.cooldown, less than BLOCKED_REPATH_TIME, so a cleared stall would never get there
 * while he shoots.
 */
function enter(b: Enemy, state: 'attack' | 'chase'): void {
  const { stall, blockedBy } = b;
  setState(b, state);
  b.stall = stall;
  b.blockedBy = blockedBy;
}

/**
 * Shooting on the move (AI stage B), his own attack path: the guard's updateAttack would stop him. With his cooldown
 * ready and the player seen (canSee) within ENEMY_ATTACK_RANGE he starts to aim: state `attack` (the renderer's aim
 * frame), `aimTick`, and the cooldown BOSS_PISTOL.cooldown, so aims start one cooldown apart. AIM_TIME later he fires
 * (enemyAttack) if he still has line of sight within range, and either way goes back to `chase`. His path, `repath`
 * and stall bookkeeping are untouched throughout (enter).
 */
function shoot(world: World, b: Enemy, s: BossState): void {
  const p = world.player.pos;
  const inRange = dist(b.pos, p) <= ENEMY_ATTACK_RANGE;
  if (s.aimTick === undefined) {
    if (!attackReady(b) || !inRange || !canSee(world, b)) return;
    enter(b, 'attack');
    s.aimTick = world.tick;
    b.cooldown = BOSS_PISTOL.cooldown;
    return;
  }
  if (world.tick - s.aimTick < AIM_TICKS) return;
  if (inRange && lineOfSight(world, b.pos, p)) enemyAttack(world, b);
  delete s.aimTick;
  enter(b, 'chase');
}

/**
 * One tick of Hans Ratzenhuber, boss 1 (Task 16), called by updateEnemies instead of the general FSM (R16e). Inactive
 * he stands facing his spawn facing until the player's centre is in his arena or he sees the player (a heard shot and
 * a hit activate him elsewhere, see activateBoss); active for good, he releases his dogs (releaseDogs) and fights on
 * the move (AI stage B): he moves (move), turns to face the player wherever he walks, and shoots (shoot), in that
 * order every tick. His state is `chase`, or `attack` while he aims. He never enters pain or the alarm states.
 */
export function updateRatzenhuber(world: World, b: Enemy): void {
  const s = b.boss;
  if (!s) return;
  if (!s.active) {
    const p = world.player.pos;
    if (!inArena(s.arena, Math.floor(p.x), Math.floor(p.y)) && !canSee(world, b)) return;
    activateBoss(world, b);
  }
  releaseDogs(world, b, s);
  move(world, b, s);
  b.angle = angleTo(b.pos, world.player.pos);
  shoot(world, b, s);
}
