import type { BossId } from '../../../level/types';
import type { Enemy, World } from '../../types';
import { updateRatzenhuber } from './ratzenhuber';

/**
 * One tick of each boss, by id; updateEnemies (sim/ai/fsm.ts) runs it instead of the general FSM (R16e). Built when
 * this module loads, so nothing in this folder may import this file or fsm.ts: such a cycle could load it before the
 * update functions exist.
 */
export const BOSS_UPDATE: Readonly<Record<BossId, (world: World, b: Enemy) => void>> = {
  ratzenhuber: updateRatzenhuber,
};
