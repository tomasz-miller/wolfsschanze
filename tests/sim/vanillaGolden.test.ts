import { describe, expect, it } from 'vitest';
import { hashWorld } from '../../src/sim/hash';
import { GOLDEN_HASH, RATZENHUBER_HASH, VANILLA_TICKS, runRatzenhuberFight, runVanilla } from './vanillaRun';

describe('vanilla play golden hash', () => {
  it('vanilla LEVEL_1 run keeps its golden hash', () => {
    const run = runVanilla('level1');
    expect(run.world.tick).toBe(VANILLA_TICKS);
    // The script must reach a fight, or the hash pins nothing about combat.
    expect(run.world.stats.kills > 0 || run.sawChase).toBe(true);
    expect(hashWorld(run.world)).toBe(GOLDEN_HASH.level1);
  });

  it('vanilla TEST_LEVEL run with the alarm keeps its golden hash', () => {
    const run = runVanilla('test');
    expect(run.world.tick).toBe(VANILLA_TICKS);
    expect(run.world.stats.kills > 0 || run.sawChase).toBe(true);
    expect(run.sawAlarm).toBe(true);
    expect(hashWorld(run.world)).toBe(GOLDEN_HASH.test);
  });
});

describe('Ratzenhuber fight golden hash', () => {
  it('30 s against him and his dogs in LEVEL_1 keep their golden hash', () => {
    let hisHits = 0;
    let dogBites = 0;
    let hitsOnHim = 0;
    const world = runRatzenhuberFight((events, w) => {
      const kind = (id: number | undefined) => w.enemies.find((e) => e.id === id)?.kind;
      for (const e of events) {
        if (e.t !== 'hit') continue;
        if (e.target !== 'player') hitsOnHim += kind(e.target) === 'boss' ? 1 : 0;
        else if (kind(e.by) === 'boss') hisHits++;
        else if (kind(e.by) === 'dog') dogBites++;
      }
    });
    const boss = world.enemies.find((e) => e.kind === 'boss')!;
    // A real fight, or the hash pins nothing about him: both sides hit, dogs at the start and later ones, he lives on.
    expect(hisHits).toBeGreaterThanOrEqual(5);
    expect(dogBites).toBeGreaterThan(0);
    expect(hitsOnHim).toBeGreaterThanOrEqual(10);
    expect(boss.boss!.dogsReleased).toBeGreaterThan(2);
    expect(boss.state).not.toBe('dead');
    expect(hashWorld(world)).toBe(RATZENHUBER_HASH);
  });
});
