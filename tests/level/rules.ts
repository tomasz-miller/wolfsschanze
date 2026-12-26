import type { Vec2 } from '../../src/core/math';
import { parseLevel, type ParsedLevel } from '../../src/level/parse';
import type { LevelSource, PickupKind } from '../../src/level/types';
import { isDecorOnlyTile } from '../../src/sim/ai/pathfind';
import { BOSS_TRAITS } from '../../src/sim/bossTraits';
import { ENEMY_TRAITS } from '../../src/sim/enemyTraits';
import { flood } from '../../src/sim/flood';
import { isTileFreeForPushwall } from '../../src/sim/pushwalls';
import {
  AMMO_PICKUP,
  DAMAGE_FALLOFF_DIST,
  DAMAGE_FALLOFF_MAX,
  PUSHWALL_DISTANCE,
  WEAPON_PICKUP_AMMO,
} from '../../src/sim/tuning';
import type { World } from '../../src/sim/types';
import { WEAPONS } from '../../src/sim/weapons';
import { createWorld, DEFAULT_LOADOUT } from '../../src/sim/world';

/**
 * The rules every campaign level must pass on top of validateLevel (campaign spec, criterion 8). rules.test.ts runs
 * `levelProblems` on each level of CAMPAIGN; every list names the tile or the object to look at.
 */

/** What a level breaks on purpose. A campaign level without an entry does not pass. */
export interface LevelRules {
  /** Positions of the enemies meant to stand or walk alone, exactly as in the level's objects. */
  lone: readonly (readonly [number, number])[];
  /** Tile rectangles meant to be dark, both corners included. */
  dark: readonly { x0: number; y0: number; x1: number; y1: number }[];
}

export const LEVEL_RULES: Readonly<Record<string, LevelRules>> = {
  // The knife lesson and the guard at the antechamber door.
  level1: { lone: [[12.5, 25.5], [34.5, 16.5]], dark: [] },
};

/** Largest level width and height in tiles. */
const MAX_SIZE = 40;
/** A floor tile's centre lies at most this far from a working warm lamp (ADR-004). */
const LAMP_DIST = 4;
/** The ammo budget: rounds the player enters with, and the share of his shots that hit. */
const BUDGET = { start: 10, accuracy: 0.65 } as const;
/** Distance in tiles the budget's shots are fired from. */
const SHOT_DIST = 4;

const SIDES = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;

/** Every set of keys the player can hold. */
const KEY_SETS: readonly (readonly PickupKind[])[] = [[], ['brassKey'], ['ironKey'], ['brassKey', 'ironKey']];

const at = (p: Vec2): string => `(${p.x},${p.y})`;
const worldOf = (l: ParsedLevel): World => createWorld(l, 1, DEFAULT_LOADOUT);

export function oversize(l: ParsedLevel): boolean {
  return l.width > MAX_SIZE || l.height > MAX_SIZE;
}

/** True for the tiles the player can walk to without opening a secret, every door open (as in levels.test.ts). */
function outsideSecrets(world: World): (p: Vec2) => boolean {
  const { grid } = world;
  const steps = flood(world, world.player.pos, Infinity, (x, y) =>
    ['empty', 'door', 'brassDoor', 'ironDoor'].includes(grid.tile(x, y)),
  );
  return (p) => steps[Math.floor(p.y) * grid.width + Math.floor(p.x)]! >= 0;
}

/**
 * Floor tiles outside the secrets and the `dark` rectangles whose centre has no working warm lamp within 4 tiles with a
 * clear line to it (ADR-004, the rule levels.test.ts checks on level 1). A lamp that burns only in the alarm is not
 * working.
 */
export function darkTiles(l: ParsedLevel, dark: LevelRules['dark']): string[] {
  const world = worldOf(l);
  const { grid } = world;
  const outside = outsideSecrets(world);
  const lamps = l.source.objects.filter(
    (o) => o.type === 'light' && o.color === 'warm' && o.mode !== 'broken' && !o.alarmOnly,
  );
  // Only floor on the segment, sampled every 0.01.
  const clear = (a: Vec2, b: Vec2): boolean => {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.01);
    for (let i = 0; i <= n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n;
      const y = a.y + ((b.y - a.y) * i) / n;
      if (grid.tile(Math.floor(x), Math.floor(y)) !== 'empty') return false;
    }
    return true;
  };
  const out: string[] = [];
  for (let y = 0; y < l.height; y++) {
    for (let x = 0; x < l.width; x++) {
      const c = { x: x + 0.5, y: y + 0.5 };
      if (grid.tile(x, y) !== 'empty' || !outside(c)) continue;
      if (dark.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1)) continue;
      const lit = lamps.some((o) => Math.hypot(o.x - c.x, o.y - c.y) <= LAMP_DIST && clear(c, o));
      if (!lit) out.push(at({ x, y }));
    }
  }
  return out;
}

/** Guards, soldiers and officers the sim gives no alert partner at level start. Dogs and bosses may be alone. */
export function loneEnemies(l: ParsedLevel): string[] {
  return worldOf(l)
    .enemies.filter((e) => e.kind !== 'boss' && e.kind !== 'dog' && e.partner === undefined)
    .map((e) => `${e.kind} ${at(e.pos)}`);
}

/**
 * The tiles the player can get to in the end: pushwalls are open, the tile `shut` is not, a locked door opens once its
 * key can be reached, a tile with solid decor is blocked, as in validateLevel. He holds the keys `held` from the start
 * and picks up only those in `takes`.
 */
function playerReach(
  world: World,
  start: Vec2,
  shut?: Vec2,
  held: readonly PickupKind[] = [],
  takes: readonly PickupKind[] = ['brassKey', 'ironKey'],
): (p: Vec2) => boolean {
  const { grid } = world;
  const keys = new Set(held);
  for (;;) {
    const steps = flood(world, start, Infinity, (x, y) => {
      if (x === shut?.x && y === shut.y) return false;
      const t = grid.tile(x, y);
      if (t === 'empty') return !isDecorOnlyTile(world, x, y);
      if (t === 'brassDoor') return keys.has('brassKey');
      if (t === 'ironDoor') return keys.has('ironKey');
      return t === 'door' || t === 'pushwall';
    });
    const reached = (p: Vec2): boolean => (steps[Math.floor(p.y) * grid.width + Math.floor(p.x)] ?? -1) >= 0;
    const found = world.pickups.filter((o) => takes.includes(o.kind) && !keys.has(o.kind) && reached(o.pos));
    if (found.length === 0) return reached;
    for (const o of found) keys.add(o.kind);
  }
}

/** One way the player can push a wall: the tile he stands on, the direction, and the free tiles in a row behind it. */
interface Push {
  from: Vec2;
  dx: number;
  dy: number;
  free: number;
}

/**
 * Every way to push `wall`. A push from a neighbouring tile moves the block straight away from the player (sim/use.ts),
 * so it is one for each of the four sides he can get to while this wall is shut. Free is what the sim lets the block
 * slide into (floor, no enemy at level start), and no solid decor, which it would slide through.
 */
function pushes(world: World, start: Vec2, wall: Vec2): Push[] {
  const reached = playerReach(world, start, wall);
  const out: Push[] = [];
  for (const [dx, dy] of SIDES) {
    const from = { x: wall.x - dx, y: wall.y - dy };
    if (!reached(from)) continue;
    // He stands where he pushes from, not on the start tile, which may lie behind the wall.
    world.player.pos = { x: from.x + 0.5, y: from.y + 0.5 };
    let free = 0;
    while (free < PUSHWALL_DISTANCE) {
      const x = wall.x + dx * (free + 1);
      const y = wall.y + dy * (free + 1);
      if (!isTileFreeForPushwall(world, x, y) || isDecorOnlyTile(world, x, y)) break;
      free++;
    }
    out.push({ from, dx, dy, free });
  }
  return out;
}

/** Pushwalls without two free tiles behind them, from any side: the player may push from each he can get to. */
export function shortPushwalls(l: ParsedLevel): string[] {
  const out: string[] = [];
  const world = worldOf(l);
  const start = world.player.pos;
  for (const wall of world.pushwalls) {
    const ways = pushes(world, start, wall);
    if (ways.length === 0) out.push(`${at(wall)} cannot be pushed from any side`);
    for (const { from, free } of ways) {
      if (free >= PUSHWALL_DISTANCE) continue;
      out.push(`${at(wall)} pushed from ${at(from)}: free tiles behind it: ${free}, needs ${PUSHWALL_DISTANCE}`);
    }
  }
  return out;
}

/** What the player can get to at first and loses by pushing a wall, as `<what> cut off by the pushwall ...`. */
interface Lost {
  pickups: string[];
  elevators: string[];
}

const pickupName = (o: World['pickups'][number]): string => `${o.kind} ${at(o.pos)}`;

/**
 * What a push takes from the player: the block stays on the tile it comes to rest on, and what he cannot get to from
 * where he pushed is cut off. Nothing counts as taken before the push but the keys that got him to where he pushes; if
 * different keys do, what he loses with any of them counts. The elevators are lost only when he can get to none of them
 * any more. One wall at a time; a push with too little room is left to shortPushwalls.
 */
function lostByPush(l: ParsedLevel): Lost {
  const world = worldOf(l);
  const start = world.player.pos;
  const reached = playerReach(world, start);
  const reachable = world.pickups.filter((o) => reached(o.pos));
  // He uses an elevator from a tile beside it.
  const beside = (e: Vec2, to: (p: Vec2) => boolean): boolean => SIDES.some(([dx, dy]) => to({ x: e.x + dx, y: e.y + dy }));
  const elevators: Vec2[] = [];
  for (let y = 0; y < l.height; y++) {
    for (let x = 0; x < l.width; x++) {
      if (world.grid.tile(x, y) === 'elevator' && beside({ x, y }, reached)) elevators.push({ x, y });
    }
  }
  const out: Lost = { pickups: [], elevators: [] };
  for (const wall of world.pushwalls) {
    for (const { from, dx, dy, free } of pushes(world, start, wall)) {
      if (free < PUSHWALL_DISTANCE) continue;
      const rest = { x: wall.x + dx * PUSHWALL_DISTANCE, y: wall.y + dy * PUSHWALL_DISTANCE };
      const ways = KEY_SETS.filter((keys) => playerReach(world, start, wall, [], keys)(from)).map((keys) => ({
        keys,
        after: playerReach(world, from, rest, keys),
      }));
      const by = `cut off by the pushwall ${at(wall)} pushed from ${at(from)}`;
      const lost = reachable.filter((o) => ways.some(({ keys, after }) => !keys.includes(o.kind) && !after(o.pos)));
      out.pickups.push(...lost.map((o) => `${pickupName(o)} ${by}`));
      if (ways.some(({ after }) => !elevators.some((e) => beside(e, after)))) {
        out.elevators.push(...elevators.map((e) => `${at(e)} ${by}`));
      }
    }
  }
  return out;
}

/**
 * Pickups the player can never get to, a key behind its own door included; pushwalls count as a way through. Then those
 * he loses by a push (lostByPush).
 */
export function unreachablePickups(l: ParsedLevel): string[] {
  const world = worldOf(l);
  const reached = playerReach(world, world.player.pos);
  return [...world.pickups.filter((o) => !reached(o.pos)).map(pickupName), ...lostByPush(l).pickups];
}

/** Elevators a push leaves the player without (lostByPush). One he can never get to is left to validateLevel. */
export function cutOffElevators(l: ParsedLevel): string[] {
  return lostByPush(l).elevators;
}

/** What each roll of the lmg does at SHOT_DIST, all equally likely: rollDamage in sim/weapons.ts (a test compares). */
export const HIT_DAMAGE: readonly number[] = ((): number[] => {
  const [min, max] = WEAPONS.lmg.dmg;
  const falloff = 1 - Math.min(DAMAGE_FALLOFF_MAX, SHOT_DIST / DAMAGE_FALLOFF_DIST);
  return Array.from({ length: max - min + 1 }, (_, i) => Math.max(1, Math.round((min + i) * falloff)));
})();

/** Exact expected number of hits that kill `health`: one hit, then what is left after each equally likely damage. */
function expectedHits(health: number): number {
  const hits = [0];
  for (let h = 1; h <= health; h++) {
    hits.push(1 + HIT_DAMAGE.reduce((sum, d) => sum + hits[Math.max(0, h - d)]!, 0) / HIT_DAMAGE.length);
  }
  return hits[health]!;
}

/**
 * Rounds left on average when the player enters with `start` rounds, takes every ammo box and gun outside the secrets
 * and every drop, and shoots everyone with the lmg from 4 tiles, a share `accuracy` (above 0, at most 1) of his shots
 * hitting: every enemy, and each boss with the dogs he releases at once. Exact, without random numbers. Not counted:
 * the ammo cap, the knife and a boss's later dogs.
 */
export function ammoBalance(l: ParsedLevel, start: number, accuracy: number): number {
  const outside = outsideSecrets(worldOf(l));
  let rounds = start;
  let hits = 0;
  for (const o of l.source.objects) {
    if (o.type === 'pickup' && outside(o)) {
      if (o.kind === 'ammo') rounds += AMMO_PICKUP;
      else if (o.kind === 'lmg' || o.kind === 'hmg') rounds += WEAPON_PICKUP_AMMO;
    } else if (o.type === 'enemy') {
      const { health, ammoDrop } = ENEMY_TRAITS[o.kind];
      hits += expectedHits(health);
      rounds += ammoDrop;
    } else if (o.type === 'boss') {
      const { health, dogs } = BOSS_TRAITS[o.id];
      hits += expectedHits(health) + (dogs?.alive ?? 0) * expectedHits(ENEMY_TRAITS.dog.health);
    }
  }
  return rounds - hits / accuracy;
}

/** Rounds left in `source` from the budget's start at its accuracy and at 50%, for a test's name: it never throws. */
export function ammoNote(source: LevelSource): string {
  try {
    const l = parseLevel(source);
    const left = (accuracy: number): string => ammoBalance(l, BUDGET.start, accuracy).toFixed(1);
    return `ammo from ${BUDGET.start} rounds: ${left(BUDGET.accuracy)} left at ${BUDGET.accuracy * 100}%, ${left(0.5)} at 50%`;
  } catch {
    return 'does not load';
  }
}

/** Every broken rule of a level as `<level id>: <rule>: <where>`, but for what its entry in LEVEL_RULES allows. */
export function levelProblems(l: ParsedLevel, rules: LevelRules | undefined = LEVEL_RULES[l.source.id]): string[] {
  const out: string[] = [];
  const add = (rule: string, found: string[]): void => {
    out.push(...found.map((f) => `${l.source.id}: ${rule}: ${f}`));
  };
  if (!rules) {
    out.push(`${l.source.id}: no entry in LEVEL_RULES (tests/level/rules.ts): list its lone enemies and dark areas there`);
  }
  const { lone, dark } = rules ?? { lone: [], dark: [] };
  if (oversize(l)) add('oversize', [`${l.width}x${l.height}, at most ${MAX_SIZE}x${MAX_SIZE}`]);
  add('darkTiles', darkTiles(l, dark));
  const meant = lone.map(([x, y]) => at({ x, y }));
  const alone = loneEnemies(l);
  add('loneEnemies', alone.filter((e) => !meant.some((m) => e.endsWith(` ${m}`))));
  add('LEVEL_RULES', meant.filter((m) => !alone.some((e) => e.endsWith(` ${m}`))).map((m) => `no lone enemy at ${m}`));
  add('shortPushwalls', shortPushwalls(l));
  add('unreachablePickups', unreachablePickups(l));
  add('cutOffElevators', cutOffElevators(l));
  const left = ammoBalance(l, BUDGET.start, BUDGET.accuracy);
  // `!(left >= 0)`, so a NaN does not pass.
  if (!(left >= 0)) {
    add('ammoBalance', [`${left.toFixed(1)} rounds from ${BUDGET.start} at ${BUDGET.accuracy * 100}% accuracy`]);
  }
  return out;
}
