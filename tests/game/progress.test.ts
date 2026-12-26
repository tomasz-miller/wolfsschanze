import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS } from '../../src/game/options';
import { leavePlay, progress } from '../../src/game/progress';
import { writeSave } from '../../src/game/save';
import { storyRuns } from '../../src/game/storyRuns';
import { BOSS_ARENA_LEVEL } from '../../src/level/levels';
import type { LevelSource } from '../../src/level/types';
import { memoryStore } from '../../src/platform/storage';
import { enterFromPlay, enterScreen, initialUi, type UiState } from '../../src/ui/menu';
import { NO_RUNS } from '../../src/ui/story';

const LEVELS: LevelSource[] = ['level1', 'level2', 'level3'].map((id) => ({ ...BOSS_ARENA_LEVEL, id }));
const storeAt = (levelIndex: number) => {
  const store = memoryStore();
  writeSave(store, { version: 1, levelIndex, loadout: { health: 90, ammo: 40, weapons: ['knife', 'pistol'], current: 'pistol' } });
  return store;
};

describe('progress: what the screens know of the save and the session', () => {
  it('without a save: no Continue, and only New Game has a story', () => {
    expect(progress(LEVELS, memoryStore(), null)).toEqual({ hasSave: false, runs: storyRuns(LEVELS, null, null) });
  });

  it('takes Continue from the save and the summary from the level being played', () => {
    expect(progress(LEVELS, storeAt(1), null)).toEqual({ hasSave: true, runs: storyRuns(LEVELS, 1, null) });
    expect(progress(LEVELS, storeAt(1), { levelIndex: 1 })).toEqual({ hasSave: true, runs: storyRuns(LEVELS, 1, 1) });
    // Level 1 is index 0, not "no level".
    expect(progress(LEVELS, storeAt(0), { levelIndex: 0 }).runs).toEqual(storyRuns(LEVELS, 0, 0));
  });

  it('a save past the end of the list is no save', () => {
    expect(progress(LEVELS, storeAt(3), null)).toEqual({ hasSave: false, runs: storyRuns(LEVELS, null, null) });
  });
});

describe('leavePlay: the state when play stops', () => {
  const T0 = 100;
  const playing: UiState = enterScreen(initialUi({ ...DEFAULT_OPTIONS }, true, 0), 'playing', 0);

  it('Esc pauses, death and the lift lead to their screens, timed as enterFromPlay does', () => {
    const now = { hasSave: true, runs: NO_RUNS };
    expect(leavePlay(playing, 'esc', T0, now)).toEqual(enterFromPlay(playing, 'paused', T0));
    expect(leavePlay(playing, 'died', T0, now)).toEqual(enterFromPlay(playing, 'dead', T0));
    expect(leavePlay(playing, 'levelComplete', T0, now)).toEqual(enterFromPlay(playing, 'summary', T0));
  });

  it('does not type-check with the state of the screens as the progress', () => {
    // It has both fields, but as they were when they were last read. `npm run typecheck` fails if this line compiles.
    // @ts-expect-error a UiState is not a Progress
    expect(leavePlay(playing, 'esc', T0, playing).screen).toBe('paused');
  });

  it('the summary knows where the finished level leads: the next page, or the title after the last level', () => {
    // The runs from the title know of no level being played; those of the finished one must replace them.
    expect(playing.runs.summary.then).toBe('playing');
    const second = leavePlay(playing, 'levelComplete', T0, progress(LEVELS, storeAt(1), { levelIndex: 1 }));
    expect(second.runs.summary).toEqual(storyRuns(LEVELS, null, 1).summary);
    expect(second.runs.summary.pages.length).toBe(1);
    const last = leavePlay(playing, 'levelComplete', T0, progress(LEVELS, storeAt(2), { levelIndex: 2 }));
    expect(last.runs.summary).toEqual({ pages: [], then: 'title' });
  });
});
