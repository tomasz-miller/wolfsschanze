import type { Vec2 } from '../core/math';
import { traitsOf } from './enemyTraits';
import { ENEMY_HEALTH } from './tuning';
import type { Enemy } from './types';

/** `lastShotTick` (player and enemies) and `deathTick` before the event: far enough back that no animation is running. */
export const NEVER_SHOT = -1e9;

/**
 * A fresh enemy at full health; used by createWorld and by a boss releasing dogs (Task 16). It knows no boss id, so a
 * boss gets Ratzenhuber's health here and createWorld then sets the one of his bossTraits.
 */
export function newEnemy(
  id: number,
  kind: Enemy['kind'],
  x: number,
  y: number,
  angle: number,
  state: Enemy['state'],
  patrol: Vec2[],
): Enemy {
  return {
    id,
    kind,
    pos: { x, y },
    angle,
    health: traitsOf(kind)?.health ?? ENEMY_HEALTH.boss,
    state,
    stateTime: 0,
    patrol,
    patrolIdx: 0,
    patrolDir: 1,
    path: [],
    reaction: 0,
    cooldown: 0,
    shots: 0,
    repath: 0,
    blocked: 0,
    giveWay: 0,
    stall: 0,
    walk: 0,
    moved: false,
    lastShotTick: NEVER_SHOT,
    deathTick: NEVER_SHOT,
    pause: 0,
    home: { pos: { x, y }, angle, patrol: patrol.map((p) => ({ x: p.x, y: p.y })) },
    returnHome: false,
    yields: 0,
  };
}
