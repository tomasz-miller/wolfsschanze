import { describe, expect, it } from 'vitest';
import { parseLevel } from '../../src/level/parse';
import type { EnemyKind } from '../../src/level/types';
import { tryStartAttack } from '../../src/sim/ai/combat';
import { ENEMY_TRAITS, traitsOf } from '../../src/sim/enemyTraits';
import type { World } from '../../src/sim/types';
import { DEFAULT_LOADOUT, createWorld } from '../../src/sim/world';

const HALL = ['##########', '#........#', '##########'];

/** One enemy of `kind` 4 tiles east of the player, chasing, with its cooldown ready. */
function facingOff(kind: EnemyKind): World {
  const level = parseLevel({
    id: 't',
    name: 'T',
    grid: HALL,
    objects: [{ type: 'enemy', kind, x: 5.5, y: 1.5, facing: 'W' }],
    player: { x: 1, y: 1, facing: 'E' },
  });
  const w = createWorld(level, 3, DEFAULT_LOADOUT);
  w.enemies[0]!.state = 'chase';
  return w;
}

describe('enemy traits (campaign foundation step 1)', () => {
  it("rows carry today's numbers", () => {
    expect(ENEMY_TRAITS).toStrictEqual({
      guard: {
        health: 25,
        speed: 1.6,
        runSpeed: 2.6,
        damage: [4, 10],
        attack: 'pistol',
        cooldown: [1.0, 1.6],
        shots: 1,
        hitBonus: 0,
        ammoDrop: 4,
        takesCover: true,
        raisesAlarm: true,
      },
      soldier: {
        health: 45,
        speed: 1.6,
        runSpeed: 2.6,
        damage: [3, 8],
        attack: 'lmg',
        cooldown: 1.8,
        shots: 3,
        hitBonus: 0,
        ammoDrop: 4,
        takesCover: true,
        raisesAlarm: true,
      },
      // No runSpeed: a dog never runs.
      dog: {
        health: 15,
        speed: 4.5,
        damage: [5, 9],
        attack: 'bite',
        cooldown: 0.8,
        shots: 1,
        hitBonus: 0,
        ammoDrop: 0,
        takesCover: false,
        raisesAlarm: false,
      },
      officer: {
        health: 40,
        speed: 1.6,
        runSpeed: 2.9,
        damage: [5, 11],
        attack: 'pistol',
        cooldown: [0.8, 1.2],
        shots: 1,
        hitBonus: 0.1,
        ammoDrop: 4,
        takesCover: true,
        raisesAlarm: true,
      },
    });
  });

  it('traitsOf gives the row of a kind, and none for the boss', () => {
    expect(traitsOf('guard')).toBe(ENEMY_TRAITS.guard);
    expect(traitsOf('soldier')).toBe(ENEMY_TRAITS.soldier);
    expect(traitsOf('dog')).toBe(ENEMY_TRAITS.dog);
    expect(traitsOf('boss')).toBeUndefined();
  });

  it('only a cooldown range draws from the rng', () => {
    const guard = facingOff('guard');
    const once = facingOff('guard');
    const drawn = once.rng.range(1.0, 1.6);
    expect(tryStartAttack(guard, guard.enemies[0]!)).toBe(true);
    expect(guard.enemies[0]!.cooldown).toBe(drawn);
    expect(guard.rng.getState()).toBe(once.rng.getState()); // exactly one value

    const soldier = facingOff('soldier');
    const before = soldier.rng.getState();
    expect(tryStartAttack(soldier, soldier.enemies[0]!)).toBe(true);
    expect(soldier.enemies[0]!.cooldown).toBe(1.8);
    expect(soldier.rng.getState()).toBe(before);
  });
});
