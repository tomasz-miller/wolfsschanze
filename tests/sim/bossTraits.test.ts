import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BOSS_ARENA_LEVEL } from '../../src/level/levels/bossArena';
import { parseLevel } from '../../src/level/parse';
import { BOSS_UPDATE } from '../../src/sim/ai/bosses';
import { updateRatzenhuber } from '../../src/sim/ai/bosses/ratzenhuber';
import { damageEnemy } from '../../src/sim/ai/combat';
import { BOSS_TRAITS, bossTraits } from '../../src/sim/bossTraits';
import type { Enemy, World } from '../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../src/sim/world';

/** While `noDogs` is set, bossTraits gives every boss `dogs: null`; the sim reads a boss's traits only through it. */
const fake = vi.hoisted(() => ({ noDogs: false }));
vi.mock('../../src/sim/bossTraits', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/sim/bossTraits')>();
  return {
    ...real,
    bossTraits: (e: Enemy) => (fake.noDogs ? { ...real.bossTraits(e), dogs: null } : real.bossTraits(e)),
  };
});

beforeEach(() => {
  fake.noDogs = false;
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

    fake.noDogs = true;
    const alone = arenaWorld();
    expect(fight(alone)).toBe(0);
    expect(boss(alone).boss).toMatchObject({ active: true, dogsOwed: 0, dogsReleased: 0 });
    expect(alone.enemies).toHaveLength(1);
    expect(alone.stats.enemies).toBe(1);
  });
});
