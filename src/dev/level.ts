import { BOSS_ARENA_LEVEL, CAMPAIGN } from '../level/levels';
import type { LevelSource } from '../level/types';

/**
 * Dev levels for a page URL query string (`location.search`): `level=boss` plays the boss arena alone (Task 16),
 * `level=2` to `level=7` only the level with id `level<N>` of `levels`. Undefined means the campaign: without the
 * parameter, for `level=1` (where it starts anyway), and for any other value or a level that does not exist, which is
 * reported once through `warn`.
 */
export function devLevelsFromSearch(
  search: string,
  levels: readonly LevelSource[] = CAMPAIGN,
  warn: (msg: string) => void = console.warn,
): LevelSource[] | undefined {
  const raw = new URLSearchParams(search).get('level');
  if (raw === null || raw === '1') return undefined;
  if (raw === 'boss') return [BOSS_ARENA_LEVEL];
  const level = /^[2-7]$/.test(raw) ? levels.find((l) => l.id === `level${raw}`) : undefined;
  if (level) return [level];
  warn(`[dev] ignoring level=${JSON.stringify(raw)}: no such level; playing the campaign`);
  return undefined;
}
