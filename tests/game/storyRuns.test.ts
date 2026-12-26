import { describe, expect, it } from 'vitest';
import { storyRuns } from '../../src/game/storyRuns';
import { BOSS_ARENA_LEVEL, CAMPAIGN } from '../../src/level/levels';
import type { LevelSource } from '../../src/level/types';
import { EPILOGUE, LEVEL_PAGES, NO_RUNS, PROLOGUE } from '../../src/ui/story';

/** Only the ids matter here: `level1` ... `level<n>`. */
const campaign = (n: number): LevelSource[] =>
  Array.from({ length: n }, (_, i) => ({ ...BOSS_ARENA_LEVEL, id: `level${i + 1}` }));

const page = (n: number) => LEVEL_PAGES[`level${n}`]!;

describe('storyRuns', () => {
  it('new game: 3 + 1 pages', () => {
    const run = storyRuns(campaign(7), null, null).newGame;
    expect(run).toEqual({ pages: [...PROLOGUE, page(1)], then: 'playing' });
    expect(run.pages.length).toBe(4);
    // The campaign as it is today opens the same way.
    expect(storyRuns(CAMPAIGN, null, null).newGame).toEqual(run);
  });

  it('continue on level 3: only its page', () => {
    expect(storyRuns(campaign(7), 2, null).continue).toEqual({ pages: [page(3)], then: 'playing' });
    // The first level too: the prologue belongs to a new game.
    expect(storyRuns(campaign(7), 0, null).continue).toEqual({ pages: [page(1)], then: 'playing' });
  });

  it('summary of level 2 leads to page 3', () => {
    expect(storyRuns(campaign(7), null, 1).summary).toEqual({ pages: [page(3)], then: 'playing' });
  });

  it('last level without level 7: no pages, then title', () => {
    expect(storyRuns(campaign(4), null, 3).summary).toEqual({ pages: [], then: 'title' });
    expect(storyRuns(campaign(1), null, 0).summary).toEqual({ pages: [], then: 'title' });
  });

  it('after level 7: 3 pages, then title', () => {
    const run = storyRuns(campaign(7), null, 6).summary;
    expect(run).toEqual({ pages: EPILOGUE, then: 'title' });
    expect(run.pages.length).toBe(3);
  });

  it('a list shorter than seven that ends in level7 gives the epilogue', () => {
    const levels = [...campaign(2), ...campaign(7).slice(6)];
    expect(levels.map((l) => l.id)).toEqual(['level1', 'level2', 'level7']);
    expect(storyRuns(levels, null, 2).summary).toEqual({ pages: EPILOGUE, then: 'title' });
  });

  it('a seven-item list that does not end in level7 gives no pages, then title', () => {
    const levels = [...campaign(6), BOSS_ARENA_LEVEL];
    expect(levels.length).toBe(7);
    expect(storyRuns(levels, null, 6).summary).toEqual({ pages: [], then: 'title' });
  });

  it('?level=7 alone: no epilogue', () => {
    const runs = storyRuns(campaign(7).slice(6), null, 0);
    expect(runs.newGame).toEqual({ pages: [page(7)], then: 'playing' });
    expect(runs.summary).toEqual({ pages: [], then: 'title' });
  });

  it('boss arena: no pages, straight into play', () => {
    const runs = storyRuns([BOSS_ARENA_LEVEL], 0, 0);
    expect(runs.newGame).toEqual({ pages: [], then: 'playing' });
    expect(runs.continue).toEqual({ pages: [], then: 'playing' });
    expect(runs.summary).toEqual({ pages: [], then: 'title' });
  });

  it('no save and no level played: no pages for Continue and the summary', () => {
    const runs = storyRuns(campaign(7), null, null);
    expect(runs.continue).toEqual(NO_RUNS.continue);
    expect(runs.summary).toEqual(NO_RUNS.summary);
    expect(NO_RUNS).toEqual({
      newGame: { pages: [], then: 'playing' },
      continue: { pages: [], then: 'playing' },
      summary: { pages: [], then: 'playing' },
    });
  });
});
