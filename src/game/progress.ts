import type { LevelSource } from '../level/types';
import type { KeyValueStore } from '../platform/storage';
import { enterFromPlay, type UiState } from '../ui/menu';
import { nextScreen } from '../ui/screens';
import { loadSave } from './save';
import { storyRuns } from './storyRuns';

/**
 * What the screens know of the save and the session: is Continue offered, and where each way into play leads. `screen`
 * is never set; it only keeps a whole UiState, whose progress may be stale, from passing as one.
 */
export type Progress = Pick<UiState, 'hasSave' | 'runs'> & { screen?: never };

/** The progress over `levels` with the autosave in `store`, while `session` (null without one) is being played. */
export function progress(
  levels: readonly LevelSource[],
  store: KeyValueStore,
  session: { readonly levelIndex: number } | null,
): Progress {
  const saved = loadSave(store, levels.length);
  return { hasSave: saved !== null, runs: storyRuns(levels, saved?.levelIndex ?? null, session?.levelIndex ?? null) };
}

/**
 * The state when play stops at `now` for `ev`. `current` is the progress at that moment: the summary must know what
 * follows the level just finished, the next page or, after the last level, the title.
 */
export function leavePlay(ui: UiState, ev: 'esc' | 'died' | 'levelComplete', now: number, current: Progress): UiState {
  return enterFromPlay({ ...ui, ...current }, nextScreen('playing', ev), now);
}
