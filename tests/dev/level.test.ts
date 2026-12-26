import { describe, expect, it } from 'vitest';
import { devLevelsFromSearch } from '../../src/dev/level';
import { BOSS_ARENA_LEVEL, CAMPAIGN } from '../../src/level/levels';
import type { LevelSource } from '../../src/level/types';

describe('devLevelsFromSearch', () => {
  it('?level=boss plays the boss arena alone', () => {
    expect(devLevelsFromSearch('?level=boss')).toEqual([BOSS_ARENA_LEVEL]);
    expect(devLevelsFromSearch('?give=all&level=boss')).toEqual([BOSS_ARENA_LEVEL]);
  });

  it('anything else leaves the normal levels', () => {
    expect(devLevelsFromSearch('')).toBeUndefined();
    expect(devLevelsFromSearch('?give=all')).toBeUndefined();
    expect(devLevelsFromSearch('?level=nope')).toBeUndefined();
  });

  /** Only the ids matter here: `level1` ... `level4`. */
  const four: LevelSource[] = [1, 2, 3, 4].map((n) => ({ ...BOSS_ARENA_LEVEL, id: `level${n}` }));

  /** The levels for `search` over `levels`, and the warnings given on the way. */
  function pick(search: string, levels?: readonly LevelSource[]) {
    const warnings: string[] = [];
    return { levels: devLevelsFromSearch(search, levels, (msg) => warnings.push(msg)), warnings };
  }

  it('?level=3 plays that level alone', () => {
    expect(pick('?level=3', four)).toEqual({ levels: [four[2]], warnings: [] });
    expect(pick('?dev&give=all&level=2', four)).toEqual({ levels: [four[1]], warnings: [] });
    // By id, not by position.
    expect(pick('?level=4', [four[0]!, four[3]!])).toEqual({ levels: [four[3]], warnings: [] });
  });

  it('?level=5 without a level 5 and ?level=abc warn once and leave the campaign', () => {
    for (const value of ['5', 'abc', '', '0', '8', '02', '3.0', ' 3', '-2', 'level3']) {
      const r = pick(`?level=${encodeURIComponent(value)}`, four);
      expect(r.levels, value).toBeUndefined();
      expect(r.warnings.length, value).toBe(1);
      expect(r.warnings[0], value).toContain(JSON.stringify(value));
    }
  });

  it('without a list it looks in the campaign', () => {
    // True for any campaign, whichever levels exist: the same answer as with the campaign handed in...
    for (const n of [2, 3, 4, 5, 6, 7]) expect(pick(`?level=${n}`), `${n}`).toEqual(pick(`?level=${n}`, CAMPAIGN));
    // ...and a level 7 that joins it is found.
    const seven: LevelSource = { ...BOSS_ARENA_LEVEL, id: 'level7' };
    const before = [...CAMPAIGN];
    CAMPAIGN.splice(0, CAMPAIGN.length, seven);
    try {
      expect(pick('?level=7')).toEqual({ levels: [seven], warnings: [] });
    } finally {
      CAMPAIGN.splice(0, CAMPAIGN.length, ...before);
    }
  });

  it('level 7 is the last one: ?level=8 warns even when a level8 exists', () => {
    const late: LevelSource[] = [7, 8].map((n) => ({ ...BOSS_ARENA_LEVEL, id: `level${n}` }));
    expect(pick('?level=7', late)).toEqual({ levels: [late[0]], warnings: [] });
    expect(pick('?level=8', late)).toEqual({ levels: undefined, warnings: [expect.stringContaining('"8"')] });
  });

  it('a repeated parameter takes the first value', () => {
    expect(pick('?level=3&level=2', four)).toEqual({ levels: [four[2]], warnings: [] });
    expect(pick('?level=nope&level=2', four)).toMatchObject({ levels: undefined, warnings: { length: 1 } });
  });

  it('?level=1 and no parameter: no warning', () => {
    for (const search of ['?level=1', '', '?dev', '?give=all']) {
      expect(pick(search, four), search).toEqual({ levels: undefined, warnings: [] });
    }
    expect(pick('?level=boss', four)).toEqual({ levels: [BOSS_ARENA_LEVEL], warnings: [] });
  });
});
