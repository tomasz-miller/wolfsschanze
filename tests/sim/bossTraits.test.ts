import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DT } from '../../src/core/fixedStep';
import type { Vec2 } from '../../src/core/math';
import { BOSS_ARENA_LEVEL } from '../../src/level/levels/bossArena';
import { LEVEL_1 } from '../../src/level/levels/level1';
import { parseLevel } from '../../src/level/parse';
import type { LevelSource } from '../../src/level/types';
import { BOSS_UPDATE } from '../../src/sim/ai/bosses';
import { updateRatzenhuber } from '../../src/sim/ai/bosses/ratzenhuber';
import { damageEnemy } from '../../src/sim/ai/combat';
import { enemySpeed } from '../../src/sim/ai/fsm';
import { BOSS_TRAITS, bossTraits } from '../../src/sim/bossTraits';
import type { BossTraits } from '../../src/sim/bossTraits';
import type { Enemy, World } from '../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../src/sim/world';

/** The traits a test puts in `row` replace every boss's own; the sim reads them only through bossTraits. */
const fake = vi.hoisted((): { row: Partial<BossTraits> | null } => ({ row: null }));
vi.mock('../../src/sim/bossTraits', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/sim/bossTraits')>();
  return {
    ...real,
    bossTraits: (e: Enemy) => (fake.row ? { ...real.bossTraits(e), ...fake.row } : real.bossTraits(e)),
  };
});

beforeEach(() => {
  fake.row = null;
});

const boss = (w: World): Enemy => w.enemies.find((e) => e.kind === 'boss')!;
const arenaWorld = (): World => createWorld(parseLevel(BOSS_ARENA_LEVEL), 5, DEFAULT_LOADOUT);

/** 30 s against the active boss, the player in his arena and unhurt; the most dogs he owed after any tick. */
function fight(w: World): number {
  w.player.god = true;
  w.player.pos = { x: 6.5, y: 4.5 };
  damageEnemy(w, boss(w).id, 1);
  let owed = boss(w).boss!.dogsOwed;
  for (let t = 0; t < 1800; t++) {
    step(w, IDLE);
    takeEvents(w);
    owed = Math.max(owed, boss(w).boss!.dogsOwed);
  }
  return owed;
}

describe('boss registry (campaign foundation step 3)', () => {
  it("Ratzenhuber's row carries today's numbers", () => {
    expect(BOSS_TRAITS).toStrictEqual({
      ratzenhuber: {
        health: 400,
        speed: 1.4,
        runSpeed: 2.6,
        pistol: { cooldown: 0.6, dmg: [6, 12] },
        dogs: { alive: 2, interval: 12, total: 6 },
      },
    });
    const b = boss(arenaWorld());
    expect(b.bossId).toBe('ratzenhuber');
    expect(b.health).toBe(400);
    expect(bossTraits(b)).toBe(BOSS_TRAITS.ratzenhuber);
    delete b.bossId; // a boss made without an id
    expect(bossTraits(b)).toBe(BOSS_TRAITS.ratzenhuber);
  });

  it('every BossId has an update function', () => {
    expect(Object.keys(BOSS_UPDATE).sort()).toEqual(Object.keys(BOSS_TRAITS).sort());
    for (const update of Object.values(BOSS_UPDATE)) expect(update).toBeTypeOf('function');
    expect(BOSS_UPDATE.ratzenhuber).toBe(updateRatzenhuber);
  });

  it('a boss without dogs owes and releases none in 30 s', () => {
    // The same fight with his dogs, so that none below means something.
    const pack = arenaWorld();
    expect(fight(pack)).toBe(2);
    expect(boss(pack).boss!.dogsReleased).toBe(2);

    fake.row = { dogs: null };
    const alone = arenaWorld();
    expect(fight(alone)).toBe(0);
    expect(boss(alone).boss).toMatchObject({ active: true, dogsOwed: 0, dogsReleased: 0 });
    expect(alone.enemies).toHaveLength(1);
    expect(alone.stats.enemies).toBe(1);
  });
});

/** A row with no number of Ratzenhuber's, so a number of his still in the fight shows. */
const ODD: BossTraits = {
  health: 321,
  speed: 0.9,
  runSpeed: 3.3,
  pistol: { cooldown: 1.1, dmg: [31, 33] },
  dogs: null,
};

const ticks = (s: number): number => Math.round(s / DT);

/** `level` with an unhurt player at `player` and the boss activated by a hit; every other enemy is dead. */
function activated(player: Vec2, level: LevelSource = BOSS_ARENA_LEVEL): World {
  const w = createWorld(parseLevel(level), 4, DEFAULT_LOADOUT);
  for (const e of w.enemies) if (e.kind !== 'boss') e.state = 'dead';
  w.player.god = true;
  w.player.pos = { ...player };
  damageEnemy(w, boss(w).id, 1);
  takeEvents(w);
  return w;
}

/** The boss's top speed in tiles per second over those of `n` ticks that `counts` accepts (asked after each). */
function topSpeed(w: World, n: number, counts: (b: Enemy) => boolean): number {
  const b = boss(w);
  let top = 0;
  for (let t = 0; t < n; t++) {
    const { x, y } = b.pos;
    step(w, IDLE);
    takeEvents(w);
    if (counts(b)) top = Math.max(top, Math.hypot(b.pos.x - x, b.pos.y - y) / DT);
  }
  return top;
}

describe('every trait of the row reaches the fight', () => {
  it('health: he spawns with it', () => {
    fake.row = ODD;
    expect(boss(arenaWorld()).health).toBe(321);
  });

  it('speed: he backs off from a near player at it', () => {
    fake.row = ODD;
    const w = activated({ x: 9.7, y: 4.5 });
    expect(topSpeed(w, ticks(1), (b) => !b.boss!.run)).toBeCloseTo(0.9, 6);
    expect(enemySpeed(boss(w))).toBe(0.9);
  });

  it('speed: he steps back from a penned-in dog at it', () => {
    // As in bossDogs.test.ts: the dog flush against the arena's north wall, he touching it from the south-west.
    fake.row = { ...ODD, dogs: { alive: 1, interval: 60, total: 1 } };
    const w = activated({ x: 35.27, y: 6.49 }, LEVEL_1);
    step(w, IDLE);
    const b = boss(w);
    const dog = w.enemies.find((e) => e.owner === b.id)!;
    b.pos = { x: 32.44, y: 2.84 };
    dog.pos = { x: 32.7, y: 2.3 };
    b.path = [{ x: 33.5, y: 2.5 }];
    b.repath = 0.5;
    expect(topSpeed(w, ticks(5), (e) => e.giveWay > 0)).toBeCloseTo(0.9, 6);
  });

  it('runSpeed: he runs to hide and strike at it', () => {
    fake.row = ODD;
    const w = activated({ x: 5.5, y: 4.5 });
    expect(topSpeed(w, ticks(5), (b) => b.boss!.run === true)).toBeCloseTo(3.3, 6);
  });

  it('pistol.dmg: each of his hits takes a value of its range, both ends included', () => {
    fake.row = ODD;
    const w = activated({ x: 5.5, y: 4.5 });
    w.player.god = false;
    w.player.health = 1e6;
    const dmg = new Set<number>();
    for (let t = 0; t < ticks(60); t++) {
      step(w, IDLE);
      for (const e of takeEvents(w)) if (e.t === 'hit' && e.by === boss(w).id) dmg.add(e.dmg);
    }
    expect([...dmg].sort()).toEqual([31, 32, 33]);
  });

  it('pistol.cooldown: his aims start that far apart while he sees the player', () => {
    fake.row = ODD;
    const w = activated({ x: 5.5, y: 4.5 });
    const starts: number[] = [];
    for (let t = 0; t < ticks(30); t++) {
      step(w, IDLE);
      takeEvents(w);
      const at = boss(w).boss!.aimTick;
      if (at !== undefined && at !== starts.at(-1)) starts.push(at);
    }
    const gaps = starts.slice(1).map((at, i) => at - starts[i]!);
    expect(Math.min(...gaps)).toBe(ticks(1.1));
  });

  it('dogs: `alive` at once, one more every `interval`, `total` in all', () => {
    fake.row = { ...ODD, dogs: { alive: 3, interval: 2, total: 5 } };
    const w = activated({ x: 5.5, y: 4.5 });
    const b = boss(w);
    const released: number[] = [];
    for (let t = 0; t < ticks(12); t++) {
      const since = w.tick - b.boss!.activeTick;
      step(w, IDLE);
      for (const e of takeEvents(w)) if (e.t === 'bark') released.push(since);
      // One short of `alive` at every due time.
      const dogs = w.enemies.filter((e) => e.owner === b.id && e.state !== 'dead');
      if (dogs.length === 3) damageEnemy(w, dogs[0]!.id, 999);
    }
    expect(released).toEqual([0, 0, 0, ticks(2), ticks(4)]);
  });
});
