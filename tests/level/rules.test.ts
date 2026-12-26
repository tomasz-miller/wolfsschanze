import { describe, expect, it } from 'vitest';
import { CAMPAIGN } from '../../src/level/levels';
import { parseLevel, type ParsedLevel } from '../../src/level/parse';
import type { EnemyKind, LevelObject, PickupKind } from '../../src/level/types';
import { LEVEL_PAGES } from '../../src/ui/story';
import { createWorld, DEFAULT_LOADOUT, IDLE, step } from '../../src/sim/world';
import { updatePlayerWeapon } from '../../src/sim/weapons';
import {
  ammoBalance,
  ammoNote,
  cutOffElevators,
  darkTiles,
  HIT_DAMAGE,
  levelProblems,
  loneEnemies,
  oversize,
  shortPushwalls,
  unreachablePickups,
} from './rules';

/** A small level with the player on the first floor tile of row 1, or at `player`. */
function make(grid: string[], objects: LevelObject[] = [], player = { x: 1.5, y: 1.5 }): ParsedLevel {
  return parseLevel({ id: 'broken', name: 'Broken', grid, objects, player: { ...player, facing: 'E' } });
}
const enemy = (kind: EnemyKind, x: number, y = 1.5): LevelObject => ({ type: 'enemy', kind, x, y, facing: 'W' });
const pickup = (kind: PickupKind, x: number, y = 1.5): LevelObject => ({ type: 'pickup', kind, x, y });
const lamp = (x: number, y: number, more: Partial<Extract<LevelObject, { type: 'light' }>> = {}): LevelObject => ({
  type: 'light', x, y, color: 'warm', mode: 'steady', ...more,
});
const barrel = (x: number, y = 1.5): LevelObject => ({ type: 'decor', sprite: 'barrel', x, y, solid: true });
const boss = (x: number): LevelObject => ({
  type: 'boss', id: 'ratzenhuber', x, y: 1.5, facing: 'W', arena: { x0: 1, y0: 1, x1: 5, y1: 1 },
});
/** A room of `w` x `h` tiles, walls included. */
const room = (w: number, h: number): string[] =>
  Array.from({ length: h }, (_, y) => (y === 0 || y === h - 1 ? '#'.repeat(w) : `#${'.'.repeat(w - 2)}#`));

describe('oversize', () => {
  it('reports a level wider or taller than 40 tiles, not one of 40x40', () => {
    expect(oversize(make(room(41, 5)))).toBe(true);
    expect(oversize(make(room(5, 41)))).toBe(true);
    expect(oversize(make(room(40, 40)))).toBe(false);
  });
});

describe('darkTiles', () => {
  const hall = ['##########', '#........#', '##########'];
  const west = lamp(1.12, 1.5);

  it('reports floor farther than 4 tiles from a warm lamp', () => {
    // Tile 4 (centre 4.5) is 3.38 away, tile 5 is 4.38.
    expect(darkTiles(make(hall, [west]), [])).toEqual(['(5,1)', '(6,1)', '(7,1)', '(8,1)']);
    expect(darkTiles(make(hall, [west, lamp(8.88, 1.5)]), [])).toEqual([]);
  });

  it('a broken, a red and an alarm-only lamp light nothing', () => {
    for (const more of [{ mode: 'broken' }, { color: 'red' }, { alarmOnly: true }] as const) {
      expect(darkTiles(make(hall, [west, lamp(8.88, 1.5, more)]), []), JSON.stringify(more)).toHaveLength(4);
    }
  });

  it('a wall and a door stop the light, and floor behind a locked door counts', () => {
    expect(darkTiles(make(['#####', '#.#.#', '#...#', '#####'], [lamp(1.12, 1.5)]), [])).toContain('(3,1)');
    for (const door of ['D', 'B', 'I']) {
      expect(darkTiles(make(['#####', `#.${door}.#`, '#####'], [west]), []), door).toEqual(['(3,1)']);
    }
  });

  it('leaves out a secret and the tiles of the given rectangles, corners included, and nothing else', () => {
    expect(darkTiles(make(['######', '#.P..#', '######'], [west]), [])).toEqual([]);
    expect(darkTiles(make(hall, [west]), [{ x0: 6, y0: 1, x1: 7, y1: 1 }])).toEqual(['(5,1)', '(8,1)']);
  });
});

describe('loneEnemies', () => {
  const hall = room(12, 3);

  it('reports a guard, a soldier and an officer without a partner', () => {
    const l = make(hall, [enemy('guard', 2.5), enemy('soldier', 5.5), enemy('officer', 8.5)]);
    expect(loneEnemies(l)).toEqual(['guard (2.5,1.5)', 'soldier (5.5,1.5)', 'officer (8.5,1.5)']);
  });

  it('reports the third of three enemies side by side', () => {
    const l = make(hall, [enemy('guard', 4.5), enemy('guard', 5.5), enemy('guard', 6.5)]);
    expect(loneEnemies(l)).toEqual(['guard (6.5,1.5)']);
  });

  it('leaves out a pair, a dog and a boss', () => {
    const l = make(hall, [enemy('guard', 3.5), enemy('officer', 5.5), enemy('dog', 9.5), boss(1.5)]);
    expect(loneEnemies(l)).toEqual([]);
  });
});

describe('shortPushwalls', () => {
  it('reports a wall with fewer than two free tiles behind it', () => {
    expect(shortPushwalls(make(['#####', '#.P##', '#####']))).toEqual(['(2,1) pushed from (1,1): free tiles behind it: 0, needs 2']);
    expect(shortPushwalls(make(['#####', '#.P.#', '#####']))).toEqual(['(2,1) pushed from (1,1): free tiles behind it: 1, needs 2']);
    expect(shortPushwalls(make(['######', '#.P..#', '######']))).toEqual([]);
  });

  it('solid decor and an enemy take the tile', () => {
    const grid = ['######', '#.P..#', '######'];
    expect(shortPushwalls(make(grid, [barrel(4.5)]))).toEqual(['(2,1) pushed from (1,1): free tiles behind it: 1, needs 2']);
    expect(shortPushwalls(make(grid, [enemy('guard', 4.5)]))).toEqual(['(2,1) pushed from (1,1): free tiles behind it: 1, needs 2']);
  });

  it('checks every side the player can get to without moving that wall', () => {
    // A way round through row 3: the wall can be pushed east (two free tiles) and west (one).
    const round = ['#######', '#.P..##', '#.##.##', '#....##', '#######'];
    expect(shortPushwalls(make(round))).toEqual(['(2,1) pushed from (3,1): free tiles behind it: 1, needs 2']);
    // The way round leads through a locked door: it counts once the player can have the key.
    const locked = ['#######', '#.P..##', '#.##.##', '#.B..##', '#######'];
    expect(shortPushwalls(make(locked))).toEqual([]);
    expect(shortPushwalls(make(locked, [pickup('brassKey', 1.5, 3.5)]))).toHaveLength(1);
  });

  it('reports a wall the player cannot get to', () => {
    expect(shortPushwalls(make(['########', '#.#.P..#', '########']))).toEqual(['(4,1) cannot be pushed from any side']);
  });
});

describe('unreachablePickups', () => {
  it('reports a pickup walled in by walls or solid decor', () => {
    expect(unreachablePickups(make(['#####', '#.#.#', '#####'], [pickup('ammo', 3.5)]))).toEqual(['ammo (3.5,1.5)']);
    expect(unreachablePickups(make(room(5, 3), [barrel(2.5), pickup('medkit', 3.5)]))).toEqual(['medkit (3.5,1.5)']);
  });

  it('a pushwall is a way through', () => {
    expect(unreachablePickups(make(['######', '#.P..#', '######'], [pickup('medkit', 3.5)]))).toEqual([]);
  });

  it('a locked door opens only with a key the player can have', () => {
    for (const [door, key, wrong] of [['B', 'brassKey', 'ironKey'], ['I', 'ironKey', 'brassKey']] as const) {
      const grid = ['#######', `#..${door}..#`, '#######'];
      expect(unreachablePickups(make(grid, [pickup('ammo', 4.5)]))).toEqual(['ammo (4.5,1.5)']);
      expect(unreachablePickups(make(grid, [pickup('ammo', 4.5), pickup(wrong, 2.5)]))).toEqual(['ammo (4.5,1.5)']);
      expect(unreachablePickups(make(grid, [pickup('ammo', 4.5), pickup(key, 2.5)]))).toEqual([]);
    }
  });

  it('reports a key behind its own door and two keys that lock each other in', () => {
    expect(unreachablePickups(make(['#####', '#.I.#', '#####'], [pickup('ironKey', 3.5)]))).toEqual(['ironKey (3.5,1.5)']);
    const both = ['#######', '#B...I#', '#.###.#', '#######'];
    const start = { x: 3.5, y: 1.5 };
    expect(unreachablePickups(make(both, [pickup('ironKey', 1.5, 2.5), pickup('brassKey', 5.5, 2.5)], start))).toEqual([
      'ironKey (1.5,2.5)',
      'brassKey (5.5,2.5)',
    ]);
    // One key in the open frees the other.
    const open = [pickup('ironKey', 1.5, 2.5), pickup('brassKey', 2.5), pickup('ammo', 5.5, 2.5)];
    expect(unreachablePickups(make(both, open, start))).toEqual([]);
  });

  it('reports a pickup under the block at rest or cut off by it, as in the sim', () => {
    const under = make(['######', '#.P..#', '######'], [pickup('ironKey', 4.5)]);
    const behind = make(['#######', '#.P...#', '#######'], [pickup('ammo', 5.5)]);
    expect(unreachablePickups(under)).toEqual(['ironKey (4.5,1.5) cut off by the pushwall (2,1) pushed from (1,1)']);
    expect(unreachablePickups(behind)).toEqual(['ammo (5.5,1.5) cut off by the pushwall (2,1) pushed from (1,1)']);
    // The tile the block only slides over is fine.
    const passed = make(['######', '#.P..#', '######'], [pickup('ironKey', 3.5)]);
    expect(unreachablePickups(passed)).toEqual([]);
    for (const [l, taken] of [[under, false], [behind, false], [passed, true]] as const) {
      const world = createWorld(l, 1, DEFAULT_LOADOUT);
      step(world, { ...IDLE, use: true });
      for (let i = 0; i < 240; i++) step(world, { ...IDLE, forward: 1 });
      expect(world.pushwalls[0]!.done).toBe(true);
      expect(world.pickups[0]!.taken).toBe(taken);
    }
  });

  it('a way round the block at rest keeps a pickup reachable', () => {
    expect(unreachablePickups(make(['#######', '#.P...#', '###...#', '#######'], [pickup('ammo', 5.5)]))).toEqual([]);
  });

  it('does not count on the player taking a pickup before he pushes', () => {
    // The pocket (5,1) is open by the way round through row 3 until the block rests on (4,1).
    const round = ['#######', '#.P...#', '#.##.##', '#....##', '#######'];
    expect(unreachablePickups(make(round, [pickup('ammo', 5.5)]))).toEqual([
      'ammo (5.5,1.5) cut off by the pushwall (2,1) pushed from (1,1)',
    ]);
  });

  it('a key cut off by the block takes what lies behind its door with it', () => {
    const l = make(['########', '#.I.P..#', '########'], [pickup('medkit', 1.5), pickup('ironKey', 6.5)], { x: 3.5, y: 1.5 });
    expect(unreachablePickups(l)).toEqual([
      'medkit (1.5,1.5) cut off by the pushwall (4,1) pushed from (3,1)',
      'ironKey (6.5,1.5) cut off by the pushwall (4,1) pushed from (3,1)',
    ]);
  });

  it('the player keeps the key he needed to get to the wall', () => {
    const secret = make(['###########', '#...B..P..E', '########..#', '###########'], [
      pickup('brassKey', 2.5), pickup('medkit', 3.5), pickup('ammo', 8.5),
    ]);
    expect(unreachablePickups(secret)).toEqual([]);
    // Either key gets him to the wall, and he can go back for the other one.
    const either = make(['########', '#.B.P..#', '#.I.####', '########'], [pickup('brassKey', 1.5), pickup('ironKey', 1.5, 2.5)]);
    expect(unreachablePickups(either)).toEqual([]);
    // Pushed west, the block rests on (3,1) and shuts off the start: the key is in his pocket, the ammo is lost.
    const back = make(['########', '#.B..P.#', '###.##.#', '###....#', '########'], [pickup('brassKey', 1.5), pickup('ammo', 1.5)]);
    expect(unreachablePickups(back)).toEqual(['ammo (1.5,1.5) cut off by the pushwall (5,1) pushed from (6,1)']);
  });
});

describe('cutOffElevators', () => {
  it('reports the elevator a block at rest shuts off, as in the sim', () => {
    const shut = make(['#######', '#.P..E#', '#######']);
    expect(cutOffElevators(shut)).toEqual(['(5,1) cut off by the pushwall (2,1) pushed from (1,1)']);
    // The same with a free tile between the block and the elevator; a way round through row 2 opens it.
    expect(cutOffElevators(make(['########', '#.P...E#', '########']))).toHaveLength(1);
    const round = make(['########', '#.P...E#', '###...##', '########']);
    expect(cutOffElevators(round)).toEqual([]);
    for (const [l, status] of [[shut, 'playing'], [round, 'complete']] as const) {
      const world = createWorld(l, 1, DEFAULT_LOADOUT);
      step(world, { ...IDLE, use: true });
      // Round the block: east to it, south, east past it, north, then on to the elevator.
      const walk = (angle: number, ticks: number): void => {
        world.player.angle = angle;
        for (let i = 0; i < ticks; i++) step(world, { ...IDLE, forward: 1 });
      };
      for (let i = 0; i < 240; i++) step(world, IDLE);
      expect(world.pushwalls[0]!.done).toBe(true);
      walk(0, 60);
      walk(Math.PI / 2, 40);
      walk(0, 60);
      walk(-Math.PI / 2, 40);
      walk(0, 60);
      step(world, { ...IDLE, use: true });
      expect(world.status).toBe(status);
    }
  });

  it('another elevator he can still get to is enough, and one he never could is left to validateLevel', () => {
    expect(cutOffElevators(make(['#######', '#.P..E#', '#E#####', '#######']))).toEqual([]);
    expect(cutOffElevators(make(['########', '#.P..#E#', '########']))).toEqual([]);
  });

  it('the player keeps the key he needed to get to the wall', () => {
    const l = make(['##########', '#E..B.P..#', '##########'], [pickup('brassKey', 3.5)], { x: 2.5, y: 1.5 });
    expect(cutOffElevators(l)).toEqual([]);
  });
});

describe('ammoBalance', () => {
  const hall = room(8, 3);

  it('counts ammo and guns outside secrets only', () => {
    expect(ammoBalance(make(hall), 10, 0.65)).toBe(10);
    const l = make(['########', '#...P..#', '########'], [
      pickup('ammo', 1.5), pickup('lmg', 2.5), pickup('hmg', 3.5), pickup('medkit', 3.5), pickup('ammo', 5.5), pickup('hmg', 6.5),
    ]);
    expect(ammoBalance(l, 10, 0.65)).toBe(10 + 8 + 10 + 10);
  });

  it('takes the expected shots of a kill and adds the drop', () => {
    // At 4 tiles a round does 8, 9, 10, 10, 11, 12 or 13. A dog (15) always takes two hits and drops nothing.
    expect(ammoBalance(make(hall, [enemy('dog', 5.5)]), 10, 0.5)).toBeCloseTo(10 - 4, 12);
    // A guard (25), by hand: 1 + 666/343 hits. He drops 4.
    expect(ammoBalance(make(hall, [enemy('guard', 5.5)]), 10, 1)).toBeCloseTo(10 + 4 - (1 + 666 / 343), 12);
    expect(ammoBalance(make(hall, [enemy('guard', 5.5)]), 10, 0.65)).toBeCloseTo(10 + 4 - (1 + 666 / 343) / 0.65, 12);
  });

  it('a boss takes his own health and his first two dogs, and drops nothing', () => {
    // Renewal theorem for 400 health: h / m + E[d^2] / (2 m^2) - 1 / (2 m), with m = 73/7 and E[d^2] = 779/7.
    const m = 73 / 7;
    const hits = 400 / m + 779 / 7 / (2 * m * m) - 1 / (2 * m);
    expect(ammoBalance(make(hall, [boss(5.5)]), 0, 1)).toBeCloseTo(-hits - 2 * 2, 6);
  });

  it('uses the damage the sim deals with the lmg at 4 tiles', () => {
    const dealt = [10, 11, 12, 13, 14, 15, 16].map((roll) => {
      const world = createWorld(make(hall, [enemy('guard', 5.8)]), 1, { ...DEFAULT_LOADOUT, weapons: ['lmg'], current: 'lmg' });
      world.enemies[0]!.health = 1000;
      // The spread draw goes straight ahead, the damage draw lands on `roll`.
      world.rng = { next: () => 0.99, getState: () => 0, range: (min) => (min < 0 ? 0 : roll + 0.5) };
      updatePlayerWeapon(world, { ...IDLE, fire: true });
      const hit = world.events.find((e) => e.t === 'hit');
      return hit?.t === 'hit' ? hit.dmg : undefined;
    });
    expect(HIT_DAMAGE).toEqual(dealt);
  });
});

describe('levelProblems', () => {
  it('a level without an entry in LEVEL_RULES does not pass', () => {
    expect(levelProblems(make(room(4, 3), [lamp(1.12, 1.5)]))).toEqual([
      'broken: no entry in LEVEL_RULES (tests/level/rules.ts): list its lone enemies and dark areas there',
    ]);
  });

  it('names the level, the rule and the place', () => {
    const grid = ['###########', '#......#.P#', '###########'];
    const l = make(grid, [enemy('soldier', 3.5), pickup('medkit', 8.5), lamp(1.12, 1.5)]);
    expect(levelProblems(l, { lone: [], dark: [] })).toEqual([
      'broken: darkTiles: (5,1)',
      'broken: darkTiles: (6,1)',
      'broken: loneEnemies: soldier (3.5,1.5)',
      'broken: shortPushwalls: (9,1) cannot be pushed from any side',
      'broken: unreachablePickups: medkit (8.5,1.5)',
    ]);
    const shut = make(['#######', '#.P..E#', '#######'], [lamp(1.12, 1.5)]);
    expect(levelProblems(shut, { lone: [], dark: [] })).toEqual([
      'broken: cutOffElevators: (5,1) cut off by the pushwall (2,1) pushed from (1,1)',
    ]);
    expect(levelProblems(make(room(41, 3)), { lone: [], dark: [{ x0: 0, y0: 0, x1: 40, y1: 2 }] })).toEqual([
      'broken: oversize: 41x3, at most 40x40',
    ]);
    const poor = make(room(5, 3), [boss(3.5), lamp(1.12, 1.5)]);
    expect(levelProblems(poor, { lone: [], dark: [] })).toEqual([
      expect.stringMatching(/^broken: ammoBalance: -\d+\.\d rounds from 10 at 65% accuracy$/),
    ]);
  });

  it('allows the lone enemies of the entry, and reports an entry that names nobody', () => {
    const l = make(room(5, 3), [enemy('guard', 3.5), lamp(1.12, 1.5)]);
    expect(levelProblems(l, { lone: [[3.5, 1.5]], dark: [] })).toEqual([]);
    expect(levelProblems(l, { lone: [[3.5, 1.5], [2.5, 1.5]], dark: [] })).toEqual([
      'broken: LEVEL_RULES: no lone enemy at (2.5,1.5)',
    ]);
  });
});

describe('campaign levels', () => {
  // Parsed inside its test: a level that throws fails that one, not the whole file.
  for (const source of CAMPAIGN) {
    it(`${source.id} passes every shared rule (${ammoNote(source)})`, () => {
      expect(levelProblems(parseLevel(source))).toEqual([]);
    });
  }

  it("the levels are 'level1' to 'level<n>' in order, each with its story page", () => {
    // ?level=N, the story pages and the epilogue find a level by its id.
    const ids = CAMPAIGN.map((l) => l.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toEqual(ids.map((_, i) => `level${i + 1}`));
    expect(ids.filter((id) => !Object.hasOwn(LEVEL_PAGES, id))).toEqual([]);
  });

  it('the ammo note in the name of a test never throws', () => {
    const good = make(room(5, 3)).source;
    expect(ammoNote(good)).toBe('ammo from 10 rounds: 10.0 left at 65%, 10.0 at 50%');
    const bad = { ...good, grid: ['#####', '#.?.#', '#####'] };
    expect(() => parseLevel(bad)).toThrow();
    expect(ammoNote(bad)).toBe('does not load');
  });
});
