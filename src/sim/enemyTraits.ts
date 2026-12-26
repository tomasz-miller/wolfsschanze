import type { EnemyKind } from '../level/types';
import {
  DOG_BITE_COOLDOWN,
  ENEMY_AMMO_DROP,
  ENEMY_DAMAGE,
  ENEMY_HEALTH,
  ENEMY_RUN_SPEED,
  ENEMY_SPEED,
  GUARD_COOLDOWN,
  OFFICER,
  SOLDIER_BURST,
} from './tuning';
import type { Enemy } from './types';

/**
 * What sets one kind of enemy apart, so behaviour reads a trait instead of comparing kinds. The numbers live in
 * tuning.ts. Import nothing but tuning and types here: sim, tactics and audio all read this module.
 */
export interface EnemyTraits {
  /** Full health, which it spawns with. */
  health: number;
  /** Walking speed in tiles per second. */
  speed: number;
  /** Speed in chase, running for the alarm and under a squad order; left out for a kind that never runs. */
  runSpeed?: number;
  /** Damage of one shot or bite, inclusive [min, max]. */
  damage: readonly [number, number];
  attack: 'bite' | 'pistol' | 'lmg';
  /** Seconds between the starts of two attacks: a range is drawn with the world rng, a number draws nothing. */
  cooldown: number | readonly [number, number];
  /** Shots per attack. */
  shots: number;
  /** Added to the hit chance of a shot, before the clamp (hitChance in sim/ai/combat.ts). */
  hitBonus: number;
  /** Rounds in the ammo pickup it leaves when it dies; 0 leaves none. */
  ammoDrop: number;
  /** True if it may fight from cover (usesCover in sim/ai/fsm.ts). */
  takesCover: boolean;
  /** True if it may run for the alarm switch (mayRunForAlarm in sim/ai/fsm.ts). */
  raisesAlarm: boolean;
}

export const ENEMY_TRAITS: Readonly<Record<EnemyKind, EnemyTraits>> = {
  guard: {
    health: ENEMY_HEALTH.guard,
    speed: ENEMY_SPEED.guard,
    runSpeed: ENEMY_RUN_SPEED.guard,
    damage: ENEMY_DAMAGE.guard,
    attack: 'pistol',
    cooldown: GUARD_COOLDOWN,
    shots: 1,
    hitBonus: 0,
    ammoDrop: ENEMY_AMMO_DROP,
    takesCover: true,
    raisesAlarm: true,
  },
  soldier: {
    health: ENEMY_HEALTH.soldier,
    speed: ENEMY_SPEED.soldier,
    runSpeed: ENEMY_RUN_SPEED.soldier,
    damage: ENEMY_DAMAGE.soldier,
    attack: 'lmg',
    cooldown: SOLDIER_BURST.every,
    shots: SOLDIER_BURST.shots,
    hitBonus: 0,
    ammoDrop: ENEMY_AMMO_DROP,
    takesCover: true,
    raisesAlarm: true,
  },
  dog: {
    health: ENEMY_HEALTH.dog,
    speed: ENEMY_SPEED.dog,
    damage: ENEMY_DAMAGE.dog,
    attack: 'bite',
    cooldown: DOG_BITE_COOLDOWN,
    shots: 1,
    hitBonus: 0,
    ammoDrop: 0,
    takesCover: false,
    raisesAlarm: false,
  },
  officer: {
    ...OFFICER,
    attack: 'pistol',
    shots: 1,
    ammoDrop: ENEMY_AMMO_DROP,
    takesCover: true,
    raisesAlarm: true,
  },
};

/** The traits of `kind`; undefined for the boss, who has no row and fights by his own rules (sim/ai/bosses). */
export function traitsOf(kind: Enemy['kind']): EnemyTraits | undefined {
  return kind === 'boss' ? undefined : ENEMY_TRAITS[kind];
}
