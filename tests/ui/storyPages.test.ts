import { describe, expect, it } from 'vitest';
import { loopChange, screenChange, type Effect } from '../../src/game/flow';
import { DEFAULT_OPTIONS } from '../../src/game/options';
import { storyRuns } from '../../src/game/storyRuns';
import { BOSS_ARENA_LEVEL } from '../../src/level/levels';
import type { LevelSource } from '../../src/level/types';
import { ANY_KEY_GUARD_SEC, enterFromPlay, enterScreen, initialUi, uiKey, uiPointer, type UiResult, type UiState } from '../../src/ui/menu';
import { nextScreen } from '../../src/ui/screens';
import { EPILOGUE, LEVEL_PAGES, NO_RUNS, PROLOGUE, type StoryPage } from '../../src/ui/story';

const T0 = 100;
/** Just past the guard of a screen or page that appeared at the time given. */
const after = (t: number): number => t + ANY_KEY_GUARD_SEC + 0.01;

/** Only the ids matter here: `level1` ... `level<n>`. */
const campaign = (n: number): LevelSource[] =>
  Array.from({ length: n }, (_, i) => ({ ...BOSS_ARENA_LEVEL, id: `level${i + 1}` }));
const levelPage = (n: number): StoryPage => LEVEL_PAGES[`level${n}`]!;

/** The title over the seven levels, `saved` the level index of the autosave. */
const title = (saved: number | null = null): UiState =>
  initialUi({ ...DEFAULT_OPTIONS }, saved !== null, T0, storyRuns(campaign(7), saved, null));
/** The summary that appeared at T0 after the level at index `current`. */
const summary = (current: number): UiState =>
  enterFromPlay(
    { ...enterScreen(title(current), 'playing', T0 - 60), runs: storyRuns(campaign(7), current, current) },
    'summary',
    T0,
  );
const press = (ui: UiState, code: string, now: number): UiResult => uiKey(ui, code, false, now);
/** The page on screen, or null on any other screen. */
const shown = (ui: UiState): StoryPage | null => (ui.screen === 'intro' ? ui.story.run.pages[ui.story.page]! : null);
/** What the game does on the way from `from` to the result. */
const effects = (from: UiState, r: UiResult): Effect[] => [
  ...screenChange(from.screen, r.ui.screen, r.action),
  ...loopChange(from.screen, r.ui.screen),
];
/** Any-key presses from `ui`, each just after the guard, until the pages are over; returns the pages seen. */
function readAll(ui: UiState): { pages: StoryPage[]; last: UiState; end: UiResult } {
  const pages: StoryPage[] = [];
  for (let guard = 0; guard < 20; guard++) {
    pages.push(shown(ui)!);
    const r = press(ui, 'KeyW', after(ui.since));
    if (r.ui.screen !== 'intro') return { pages, last: ui, end: r };
    // A page turn is no action, so it has no effect: no session, no lock, no reset, no siren.
    expect(r.action).toBeNull();
    expect(effects(ui, r)).toEqual([]);
    expect(r.ui.since).toBe(after(ui.since));
    ui = r.ui;
  }
  throw new Error('the pages never end');
}

describe('story pages', () => {
  it('New Game shows 4 pages, one key each, then plays', () => {
    const t = title();
    const open = press(t, 'Enter', T0 + 1);
    expect([open.ui.screen, open.action, open.ui.since]).toEqual(['intro', 'newGame', T0 + 1]);
    expect(effects(t, open)).toEqual(['newSession', 'resetLevel', 'exitLock']);
    const { pages, last, end } = readAll(open.ui);
    expect(pages).toEqual([...PROLOGUE, levelPage(1)]);
    expect([end.ui.screen, end.action]).toEqual(['playing', 'anyKey']);
    expect(effects(last, end)).toEqual(['blur', 'requestLock', 'resumeLoops']);
  });

  it('a click turns a page like a key; hovering, modifiers and F-keys do not', () => {
    const open = press(title(), 'Enter', T0 + 1).ui;
    const t = after(open.since);
    const click = uiPointer(open, 160, 90, true, t);
    expect(shown(click.ui)).toBe(PROLOGUE[1]);
    expect(click.action).toBeNull();
    // The same press a moment later (a double click) does not turn the next page.
    expect(uiPointer(click.ui, 160, 90, true, t + 0.2)).toEqual({ ui: click.ui, action: null });
    expect(uiPointer(open, 160, 90, false, t)).toEqual({ ui: open, action: null });
    for (const code of ['ShiftLeft', 'MetaLeft', 'ControlLeft', 'AltRight', 'CapsLock', 'Fn', 'F5']) {
      expect(press(open, code, t), code).toEqual({ ui: open, action: null });
    }
  });

  it('a held key turns no page and every page waits 0.5 s', () => {
    expect(ANY_KEY_GUARD_SEC).toBe(0.5);
    let ui = press(title(), 'Enter', T0 + 1).ui;
    for (let page = 0; page < 4; page++) {
      expect(ui.story.page).toBe(page);
      // The key that opened this page is still down: its repeats never go on, however late.
      for (const dt of [0.03, 0.4, 0.51, 5]) {
        for (const code of ['Enter', 'Escape']) {
          expect(uiKey(ui, code, true, ui.since + dt), `page ${page}, held ${code}, ${dt} s`).toEqual({ ui, action: null });
        }
      }
      for (const dt of [0, 0.2, 0.49]) {
        for (const code of ['KeyW', 'Enter', 'Escape']) {
          expect(press(ui, code, ui.since + dt), `page ${page}, ${code}, ${dt} s`).toEqual({ ui, action: null });
        }
        expect(uiPointer(ui, 160, 90, true, ui.since + dt), `page ${page}, click, ${dt} s`).toEqual({ ui, action: null });
      }
      ui = press(ui, 'KeyW', ui.since + 0.5).ui;
    }
    expect(ui.screen).toBe('playing');
  });

  it('Esc skips all pages, but not in the first 0.5 s', () => {
    const open = press(title(), 'Enter', T0 + 1).ui;
    expect(press(open, 'Escape', open.since + 0.2)).toEqual({ ui: open, action: null });
    const skip = press(open, 'Escape', after(open.since));
    expect([skip.ui.screen, skip.action]).toEqual(['playing', 'anyKey']);
    expect(effects(open, skip)).toEqual(['blur', 'requestLock', 'resumeLoops']);
    // From a later page too, once that page has stood for 0.5 s.
    const second = press(open, 'KeyW', after(open.since)).ui;
    expect(press(second, 'Escape', second.since + 0.2)).toEqual({ ui: second, action: null });
    expect(press(second, 'Escape', after(second.since)).ui.screen).toBe('playing');
    // The same Esc still held does not pause the game it led to.
    expect(uiKey(skip.ui, 'Escape', true, skip.ui.since + 1)).toEqual({ ui: skip.ui, action: null });
  });

  it("Continue shows the saved level's page only", () => {
    const t = press(title(2), 'ArrowDown', T0 + 1).ui;
    const open = press(t, 'Enter', T0 + 1);
    expect([open.ui.screen, open.action]).toEqual(['intro', 'continue']);
    expect(effects(t, open)).toEqual(['continueSession', 'resetLevel', 'exitLock']);
    const { pages, end } = readAll(open.ui);
    expect(pages).toEqual([levelPage(3)]);
    expect(end.ui.screen).toBe('playing');
  });

  it("the summary shows the next level's page and releases the lock", () => {
    const s = summary(1);
    expect(press(s, 'KeyW', T0 + 0.2)).toEqual({ ui: s, action: null });
    const open = press(s, 'KeyW', after(T0));
    expect([open.ui.screen, open.action, open.ui.since]).toEqual(['intro', 'anyKey', after(T0)]);
    expect(effects(s, open)).toEqual(['nextLevel', 'resetLevel', 'exitLock']);
    const { pages, end } = readAll(open.ui);
    expect(pages).toEqual([levelPage(3)]);
    expect(end.ui.screen).toBe('playing');
    // A click, and an Esc (which may be the one that left the lock), open the page as well and never skip it.
    expect(shown(uiPointer(s, 160, 90, true, after(T0)).ui)).toBe(levelPage(3));
    const esc = press(s, 'Escape', after(T0)).ui;
    expect(shown(esc)).toBe(levelPage(3));
    expect(press(esc, 'Escape', esc.since + 0.2).ui).toBe(esc);
  });

  it('after level 7 the epilogue leads to the title', () => {
    const s = summary(6);
    const open = press(s, 'KeyW', after(T0));
    expect(effects(s, open)).toEqual(['nextLevel', 'resetLevel', 'exitLock']);
    const { pages, last, end } = readAll(open.ui);
    expect(pages).toEqual(EPILOGUE);
    expect([end.ui.screen, end.action, end.ui.sel]).toEqual(['title', 'anyKey', 0]);
    expect(effects(last, end)).toEqual(['dropSession', 'refreshSave', 'exitLock']);
    const skip = press(open.ui, 'Escape', after(open.ui.since));
    expect([skip.ui.screen, skip.action]).toEqual(['title', 'anyKey']);
  });

  it('death restarts without a page', () => {
    const dead: UiState = { ...summary(1), screen: 'dead' };
    const r = press(dead, 'KeyW', after(T0));
    expect([r.ui.screen, r.action]).toEqual(['playing', 'anyKey']);
    expect(effects(dead, r)).toEqual(['restartLevel', 'resetLevel', 'blur', 'requestLock', 'resumeLoops']);
  });

  it('a level without pages plays at once from New Game, Continue and the summary', () => {
    const none = initialUi({ ...DEFAULT_OPTIONS }, true, T0, NO_RUNS);
    const fresh = press(none, 'Enter', T0 + 1);
    expect([fresh.ui.screen, fresh.action]).toEqual(['playing', 'newGame']);
    expect(effects(none, fresh)).toEqual(['newSession', 'resetLevel', 'blur', 'requestLock', 'resumeLoops']);
    const cont = press(press(none, 'ArrowDown', T0 + 1).ui, 'Enter', T0 + 1);
    expect([cont.ui.screen, cont.action]).toEqual(['playing', 'continue']);
    expect(press(enterScreen(none, 'summary', T0), 'KeyW', after(T0)).ui.screen).toBe('playing');
  });

  it('pages on screen stay as they are when the runs change under them', () => {
    const open = press(title(), 'Enter', T0 + 1).ui;
    const { pages, end } = readAll({ ...open, runs: { ...NO_RUNS, newGame: { pages: EPILOGUE, then: 'title' } } });
    expect(pages).toEqual([...PROLOGUE, levelPage(1)]);
    expect(end.ui.screen).toBe('playing');
  });
});

describe('screen events of the story', () => {
  it('story opens the pages and start goes past them, from the title and the summary only', () => {
    for (const s of ['title', 'summary'] as const) {
      expect(nextScreen(s, 'story'), s).toBe('intro');
      expect(nextScreen(s, 'start'), s).toBe('playing');
    }
    for (const s of ['intro', 'playing', 'paused', 'dead', 'options'] as const) expect(nextScreen(s, 'story'), s).toBe(s);
    for (const s of ['paused', 'dead', 'options'] as const) expect(nextScreen(s, 'start'), s).toBe(s);
  });
});
