import { DT } from '../../../core/fixedStep';
import { atan2, cos, sin } from '../../../core/trig';
import type { Vec2 } from '../../../core/math';
import { flood } from '../../flood';
import {
  BOSS_BEHIND_SLACK,
  BOSS_FLANK_EVERY,
  BOSS_HIDE_TIME,
  BOSS_HURT,
  BOSS_RANGE,
  BOSS_STRIKE_MAX,
  BOSS_STRIKE_TIME,
  CHASE_HOLD_DIST,
} from '../../tuning';
import type { BossState, Enemy, World } from '../../types';
import { isWalkable } from '../pathfind';
import { lineOfSight } from '../perception';
import { fieldCost, hidden, stealthCost, stealthField } from './stealth';
import type { Field } from './stealth';

/** Ticks between two moves to the far side of the player. */
const FLANK_TICKS = Math.round(BOSS_FLANK_EVERY / DT);
/** Two angles round the player closer than this count as equal (the earlier tile in row-major order wins). */
const ANGLE_EPS = 1e-9;
/** Ticks he stands hidden before a strike, and ticks in the player's line of sight that end one. */
const HIDE_TICKS = Math.round(BOSS_HIDE_TIME / DT);
const STRIKE_TICKS = Math.round(BOSS_STRIKE_TIME / DT);
/** Ticks a strike lasts at most, seen or not. */
const STRIKE_MAX_TICKS = Math.round(BOSS_STRIKE_MAX / DT);
/** He stands on a tile centre when he is this close to it (his walk snaps him onto it). */
const ON_TILE_EPS = 1e-6;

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
 * The band tile fewest flood steps from him (row-major on a tie), where he backs off to from a player who is too near;
 * undefined with no band tile.
 */
function nearestBand(world: World, b: Enemy, a: Arena): Vec2 | undefined {
  let best: { tile: Vec2; steps: number } | undefined;
  for (const c of bandTiles(world, b, a)) if (!best || c.steps < best.steps) best = c;
  return best?.tile;
}

/**
 * True if the boss may run over tile (x, y) (AI stage B Task 5): its centre is BOSS_RANGE[0] or more from the player,
 * so a run of his own never takes him nearer than he lets the player come; or he stands nearer than that already, and
 * every tile is as good.
 */
export function keepsOff(world: World, b: Enemy, x: number, y: number): boolean {
  const p = world.player.pos;
  return dist(b.pos, p) < BOSS_RANGE[0] || dist({ x: x + 0.5, y: y + 0.5 }, p) >= BOSS_RANGE[0];
}

/**
 * His route costs over the arena from where he stands (stealthField): arena floor he can walk and may run over
 * (keepsOff), the player's tile left out. With `close`, the routes of a run that has no way to keep BOSS_RANGE[0]:
 * arena floor he can walk without the player's tile and its eight neighbours (search 1 of pathTo in ratzenhuber.ts).
 */
function arenaField(world: World, b: Enemy, a: Arena, close = false): Field {
  const px = Math.floor(world.player.pos.x);
  const py = Math.floor(world.player.pos.y);
  const open = (x: number, y: number): boolean =>
    arenaFloor(world, a, x, y) &&
    isWalkable(world, x, y) &&
    (close ? Math.abs(x - px) > 1 || Math.abs(y - py) > 1 : !(x === px && y === py) && keepsOff(world, b, x, y));
  return stealthField(world, b.pos, open, stealthCost(world, b));
}

/**
 * True if he may hide on the tile with centre `tile` (AI stage B Task 5): his whole body is hidden from the player
 * there (hidden), it is BOSS_RANGE[0] or more from the player and no other living enemy's centre is on it, a lurking
 * dog of his own excepted. With `free` no dog of his may lurk on it or be on its way there either (`lurk`); without,
 * such a dog gives the tile up to him (lurkSpot in bossDogs.ts).
 */
function hideTile(world: World, b: Enemy, tile: Vec2, free: boolean): boolean {
  if (dist(tile, world.player.pos) < BOSS_RANGE[0] || !hidden(world, tile)) return false;
  return !world.enemies.some((e) => {
    if (e === b || e.state === 'dead') return false;
    if (e.lurk !== undefined && e.owner === b.id) return free && (sameTile(e.pos, tile) || sameTile(e.lurk.tile, tile));
    return sameTile(e.pos, tile);
  });
}

/**
 * Where he hides: the arena tile he may hide on (hideTile) with the cheapest route from where he stands (arenaField:
 * tiles the player sees cost more, tiles in his view more still), the first in row-major order on a tie; his own tile
 * if it is one. A tile one of his dogs lurks on is taken only when there is no other. Undefined when the arena has no
 * such tile he can reach. `field` is his arenaField.
 */
function hideGoal(world: World, b: Enemy, a: Arena, field: Field): Vec2 | undefined {
  for (const free of [true, false]) {
    let best: Vec2 | undefined;
    let cheapest = Infinity;
    for (let y = a.y0; y <= a.y1; y++) {
      for (let x = a.x0; x <= a.x1; x++) {
        const tile = { x: x + 0.5, y: y + 0.5 };
        const c = fieldCost(field, tile);
        if (c >= cheapest || !hideTile(world, b, tile, free)) continue;
        best = tile;
        cheapest = c;
      }
    }
    if (best) return best;
  }
  return undefined;
}

/**
 * Where he strikes from (AI stage B Task 5): a tile of the band (bandTiles) other than his own, as far behind the
 * player as he can get without crossing the player's view for it. The exact rule: of the band tiles he has a route to
 * (arenaField), take the widest angle between the player's view direction and the direction from the player to the
 * tile (0 straight ahead of him, 180 degrees right behind him); every tile within BOSS_BEHIND_SLACK of that angle is
 * nearly as good, and of those he takes the one with the cheapest route (tiles the player sees cost more, tiles in his
 * view more still), the first in row-major order on a tie. Undefined with no such tile. `field` is his arenaField.
 */
function strikeGoal(world: World, b: Enemy, a: Arena, field: Field): Vec2 | undefined {
  const p = world.player;
  const tiles: { tile: Vec2; angle: number; cost: number }[] = [];
  let widest = -Infinity;
  for (const c of bandTiles(world, b, a)) {
    const cost = fieldCost(field, c.tile);
    if (cost === Infinity || sameTile(c.tile, b.pos)) continue;
    const bearing = atan2(c.tile.y - p.pos.y, c.tile.x - p.pos.x) - p.angle;
    const angle = Math.abs(atan2(sin(bearing), cos(bearing)));
    tiles.push({ tile: c.tile, angle, cost });
    widest = Math.max(widest, angle);
  }
  let best: { tile: Vec2; cost: number } | undefined;
  for (const c of tiles) {
    if (c.angle < widest - BOSS_BEHIND_SLACK - ANGLE_EPS) continue;
    if (!best || c.cost < best.cost) best = c;
  }
  return best?.tile;
}

/** Ends a strike: he is in the `hide` phase again and plans at once. */
function endStrike(b: Enemy, s: BossState): void {
  delete s.strike;
  delete s.goal;
  delete s.close;
  b.repath = 0;
}

/**
 * The clocks of his two phases (AI stage B Task 5), once a tick before he moves. An active boss is in the `hide`
 * phase, or on a strike while `s.strike` is set.
 * - On a strike: a tick with the player's line of sight on him counts; the strike ends (endStrike) once
 *   BOSS_STRIKE_TIME of them have passed, he has lost BOSS_HURT health since it began, or it has lasted BOSS_STRIKE_MAX
 *   in all (`strike.since`), so a strike that never brings him into sight still ends.
 * - Hiding: `hidSince` is the tick since which he has stood on `hideGoal` with his whole body hidden, unset otherwise.
 *   When that has lasted BOSS_HIDE_TIME his next plan is brought forward to this tick (bossPlan starts the strike).
 */
export function bossPhase(world: World, b: Enemy, s: BossState): void {
  if (s.strike) {
    if (lineOfSight(world, world.player.pos, b.pos)) s.strike.seen++;
    if (
      s.strike.health - b.health >= BOSS_HURT ||
      s.strike.seen >= STRIKE_TICKS ||
      world.tick - s.strike.since >= STRIKE_MAX_TICKS
    ) {
      endStrike(b, s);
    }
    return;
  }
  if (s.hideGoal && dist(b.pos, s.hideGoal) <= ON_TILE_EPS && hidden(world, s.hideGoal)) {
    s.hidSince ??= world.tick;
    if (world.tick - s.hidSince === HIDE_TICKS) b.repath = 0;
  } else {
    delete s.hidSince;
  }
}

/**
 * Where the active boss goes and how (AI stage B Task 5); ratzenhuber.ts asks at most every REPATH_INTERVAL, and at
 * once when a phase ends (bossPhase). `stealth` true: he runs (`runSpeed` of his bossTraits) along the route that
 * keeps out of the player's sight, over tiles BOSS_RANGE[0] or more from him (keepsOff), so the goals below are
 * picked, and kept, only among tiles he has such a route to (rule 5 is the exception); false: he walks the shortest
 * way, as before Task 5. A goal equal to his own position means he stands. He always knows where the player is and
 * which way he looks; no rng value is drawn.
 * 1. On a strike: he runs to `s.goal`, the band tile behind the player (strikeGoal). The goal is kept while he may
 *    fight from it (fightTile) and has a route to it that keeps BOSS_RANGE[0] (arenaField), so a player who turns on
 *    the spot does not send him elsewhere; one that no longer qualifies, or that he has reached, is replaced by a new
 *    pick, so he keeps moving until the strike ends (bossPhase). He has reached it on its centre, or anywhere on its
 *    tile once he has line of sight to the player: crossing its edge behind a pillar is not enough, or he would turn
 *    away before he could shoot. Nor has he reached it while he aims (`aimTick`): the new goal would take him out of
 *    sight before the shot; ratzenhuber.ts asks again as soon as that aim is over. With no tile to strike from the strike ends and rule 2 applies.
 * 2. Hiding: once he has stood hidden for BOSS_HIDE_TIME and there is a tile to strike from, the strike begins
 *    (`s.strike`, rule 1). Otherwise he runs to `s.hideGoal` (hideGoal) and stands there, facing the player; the tile
 *    is kept while he may hide on it (hideTile) and has a route to it that keeps BOSS_RANGE[0], and picked again
 *    otherwise: a player who has moved and cut that route would have him run in past the player and back off (rule 3)
 *    over and over, in full view. With no band tile (the player outside the arena, or behind its shut door) he so
 *    stays hidden, BOSS_RANGE[0] or more from the player, and never waits at the door.
 * 3. Backing off comes first, in either phase: while the player is nearer than BOSS_RANGE[0] he walks to the band
 *    tile fewest flood steps away (nearestBand), as before Task 5, and takes up rule 1 or 2 again from there (their
 *    goals are kept or picked as above meanwhile). With no band tile he runs on to his goal. Not on a close run
 *    (rule 5).
 * 4. With no tile to hide on at all (an arena without pillars, the player inside) and no strike: the band and
 *    far-side rhythm of bossGoal, at a walk, which backs off by its own rule.
 * 5. A close run (`s.close`): where the player stands so that no tile to hide on or strike from has a route that
 *    keeps BOSS_RANGE[0], the goal of rule 1 or 2 is picked among the tiles he can reach clear of the player's tile
 *    and its eight neighbours, and on that run rule 3 is off: he passes nearer than BOSS_RANGE[0] and does not turn
 *    back (backing off there, he ran in and out for good). The run stays close until its goal is replaced or, standing
 *    BOSS_RANGE[0] or more from the player, he has a route to it that keeps that distance again (at the latest on it).
 */
export function bossPlan(world: World, b: Enemy, s: BossState): { goal: Vec2; stealth: boolean } {
  let goal: Vec2 | undefined;
  const p = world.player.pos;
  let costs: Field | undefined;
  let closeCosts: Field | undefined;
  const field = (): Field => (costs ??= arenaField(world, b, s.arena));
  const closeField = (): Field => (closeCosts ??= arenaField(world, b, s.arena, true));
  // True if he still has a route to the goal he keeps: one that keeps BOSS_RANGE[0], or on a close run (rule 5) one
  // clear of the player's tile and its neighbours.
  const routed = (tile: Vec2): boolean => {
    const off = fieldCost(field(), tile) < Infinity;
    if (!s.close) return off;
    if (off && dist(b.pos, p) >= BOSS_RANGE[0]) {
      delete s.close;
      return true;
    }
    return fieldCost(closeField(), tile) < Infinity;
  };
  // A new goal: among the tiles with a route that keeps BOSS_RANGE[0], else among those of a close run (rule 5).
  const pick = (among: (f: Field) => Vec2 | undefined): Vec2 | undefined => {
    delete s.close;
    const off = among(field());
    if (off) return off;
    const near = among(closeField());
    if (near) s.close = true;
    return near;
  };
  if (s.strike) {
    // Not while he aims: a new goal would take him out of sight before the shot (he ran hide and strike without one).
    const reached =
      s.goal !== undefined &&
      s.aimTick === undefined &&
      (dist(b.pos, s.goal) <= ON_TILE_EPS || (sameTile(b.pos, s.goal) && lineOfSight(world, b.pos, p)));
    if (!s.goal || reached || !fightTile(world, b, s.goal) || !routed(s.goal)) {
      const next = pick((f) => strikeGoal(world, b, s.arena, f));
      if (next) s.goal = next;
      else endStrike(b, s);
    }
    if (s.strike) goal = s.goal;
  }
  if (!goal && s.hideGoal && s.hidSince !== undefined && world.tick - s.hidSince >= HIDE_TICKS) {
    const close = s.close;
    goal = pick((f) => strikeGoal(world, b, s.arena, f));
    if (!goal && close) s.close = close;
    if (goal) {
      delete s.hideGoal;
      delete s.hidSince;
      s.strike = { health: b.health, seen: 0, since: world.tick };
      s.goal = goal;
    }
  }
  if (!goal) {
    if (!s.hideGoal || !hideTile(world, b, s.hideGoal, false) || !routed(s.hideGoal)) {
      const next = pick((f) => hideGoal(world, b, s.arena, f));
      delete s.hidSince;
      if (next) s.hideGoal = next;
      else delete s.hideGoal;
    }
    if (!s.hideGoal) return { goal: bossGoal(world, b, s), stealth: false };
    delete s.goal;
    goal = s.hideGoal;
  }
  if (!s.close && dist(b.pos, p) < BOSS_RANGE[0]) {
    const back = nearestBand(world, b, s.arena);
    if (back) return { goal: back, stealth: false };
  }
  return { goal: { x: goal.x, y: goal.y }, stealth: true };
}

/**
 * Where the active boss walks when his arena has no tile to hide on (bossPlan rule 4; all he did before AI stage B
 * Task 5). A goal equal to his own position means he holds his ground. He always knows where the player is; no rng
 * value is drawn.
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
      const angle = atan2(Math.abs(tx * ry - ty * rx), tx * rx + ty * ry);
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
