import type { LevelSource } from '../level/types';
import { EPILOGUE, LEVEL_PAGES, NO_RUNS, PROLOGUE, type StoryPage, type StoryRuns } from '../ui/story';

/** The page of a level, or none: a dev level has no page, and neither has an index outside the list. */
function pagesOf(level: LevelSource | undefined): readonly StoryPage[] {
  const page = level && LEVEL_PAGES[level.id];
  return page ? [page] : [];
}

/**
 * The story pages for each way into play over `levels` (the campaign, or the one level a dev flag plays).
 * - `newGame`: the prologue, only when the list starts with level 1, then the first level's page.
 * - `continue`: the page of the `saved` level index; none without a save.
 * - `summary`: after the level at index `current`, the next level's page. After the last level it leads to the title,
 *   through the epilogue only at the end of a whole campaign: `level7` last and not alone (`?level=7`).
 */
export function storyRuns(levels: readonly LevelSource[], saved: number | null, current: number | null): StoryRuns {
  const first = levels[0];
  return {
    newGame: { pages: [...(first?.id === 'level1' ? PROLOGUE : []), ...pagesOf(first)], then: 'playing' },
    continue: saved === null ? NO_RUNS.continue : { pages: pagesOf(levels[saved]), then: 'playing' },
    summary: current === null ? NO_RUNS.summary : summaryRun(levels, current),
  };
}

function summaryRun(levels: readonly LevelSource[], current: number): StoryRuns['summary'] {
  if (current + 1 < levels.length) return { pages: pagesOf(levels[current + 1]), then: 'playing' };
  const wholeCampaign = levels.length > 1 && levels[levels.length - 1]!.id === 'level7';
  return { pages: wholeCampaign ? EPILOGUE : [], then: 'title' };
}
