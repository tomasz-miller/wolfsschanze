import type { BossId } from '../level/types';
import {
  BOSS_DOG_INTERVAL,
  BOSS_DOGS_ALIVE,
  BOSS_DOGS_TOTAL,
  BOSS_PISTOL,
  BOSS_RUN_SPEED,
  ENEMY_HEALTH,
  ENEMY_SPEED,
} from './tuning';
import type { Enemy } from './types';

/**
 * The numbers every boss has, one row per BossId; how he fights is his update function (BOSS_UPDATE in
 * sim/ai/bosses/index.ts) with the constants of his own module. The numbers live in tuning.ts. Import nothing but
 * tuning and types here, as in enemyTraits.ts, so that no import cycle is possible.
 */
export interface BossTraits {
  /** Full health, which he spawns with. */
  health: number;
  /** Walking and running speed in tiles per second. */
  speed: number;
  runSpeed: number;
  /** Seconds between the starts of two aims, and damage per hit, inclusive [min, max]. */
  pistol: { cooldown: number; dmg: readonly [number, number] };
  /**
   * His dogs (releaseDogs in sim/ai/bosses/bossDogs.ts): the most alive at once, seconds between two periodic releases,
   * the most in all. Null for a boss without dogs.
   */
  dogs: { alive: number; interval: number; total: number } | null;
}

export const BOSS_TRAITS: Readonly<Record<BossId, BossTraits>> = {
  ratzenhuber: {
    health: ENEMY_HEALTH.boss,
    speed: ENEMY_SPEED.boss,
    runSpeed: BOSS_RUN_SPEED,
    pistol: BOSS_PISTOL,
    dogs: { alive: BOSS_DOGS_ALIVE, interval: BOSS_DOG_INTERVAL, total: BOSS_DOGS_TOTAL },
  },
};

/** The id of boss `e`; one made without an id (only tests do) is Ratzenhuber. */
export function bossIdOf(e: Enemy): BossId {
  return e.bossId ?? 'ratzenhuber';
}

/** The traits of boss `e`. The sim reads them only through this function, never from BOSS_TRAITS (tests replace it). */
export function bossTraits(e: Enemy): BossTraits {
  return BOSS_TRAITS[bossIdOf(e)];
}
