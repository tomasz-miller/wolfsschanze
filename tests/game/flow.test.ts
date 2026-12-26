import { describe, expect, it } from 'vitest';
import { framesShown, lockGranted, loopChange, screenChange, shouldPrepare, type Effect } from '../../src/game/flow';
import { DEFAULT_OPTIONS } from '../../src/game/options';
import { leavePlay, progress } from '../../src/game/progress';
import { loadSave } from '../../src/game/save';
import { createSession, type Session } from '../../src/game/session';
import { BOSS_ARENA_LEVEL } from '../../src/level/levels';
import type { LevelSource } from '../../src/level/types';
import { memoryStore } from '../../src/platform/storage';
import { enterScreen, initialUi, layoutItems, uiKey, type UiAction, type UiState } from '../../src/ui/menu';
import type { Screen } from '../../src/ui/screens';
import { EPILOGUE, LEVEL_PAGES, PROLOGUE, type StoryRun } from '../../src/ui/story';

const fx = (prev: Screen, next: Screen, action: UiAction | null = null): Effect[] => screenChange(prev, next, action);

describe('screenChange: what the game does on each input result', () => {
  it('New Game and Continue start a session and reset per-level state; Continue plays at once and asks for the lock', () => {
    expect(fx('title', 'intro', 'newGame')).toEqual(['newSession', 'resetLevel', 'exitLock']);
    expect(fx('title', 'playing', 'continue')).toEqual(['continueSession', 'resetLevel', 'blur', 'requestLock']);
  });

  it('the intro goes to play without a reset (New Game did it), dropping held input and asking for the lock', () => {
    expect(fx('intro', 'playing', 'anyKey')).toEqual(['blur', 'requestLock']);
  });

  it('death restarts and the summary goes to the next level, both resetting; the lock they kept is asked for again', () => {
    expect(fx('dead', 'playing', 'anyKey')).toEqual(['restartLevel', 'resetLevel', 'blur', 'requestLock']);
    expect(fx('summary', 'playing', 'anyKey')).toEqual(['nextLevel', 'resetLevel', 'blur', 'requestLock']);
  });

  it('the summary of the last level ends the episode: the save goes first, then the session, then the title rereads it', () => {
    expect(fx('summary', 'title', 'anyKey')).toEqual(['nextLevel', 'resetLevel', 'dropSession', 'refreshSave', 'exitLock']);
  });

  it('a story that leads to the title drops the session, without a reset', () => {
    expect(fx('intro', 'title', 'anyKey')).toEqual(['dropSession', 'refreshSave', 'exitLock']);
  });

  it('leaving play drops held input and freezes the frame; the pause releases the lock, death and summary keep it', () => {
    expect(fx('playing', 'paused')).toEqual(['blur', 'freeze', 'exitLock']);
    expect(fx('playing', 'dead')).toEqual(['blur', 'freeze']);
    expect(fx('playing', 'summary')).toEqual(['blur', 'freeze']);
  });

  it('Resume plays and asks for the lock; Quit drops the session, resets, rereads the save and releases the lock', () => {
    expect(fx('paused', 'playing', 'resume')).toEqual(['blur', 'requestLock']);
    expect(fx('paused', 'playing')).toEqual(['blur', 'requestLock']);
    expect(fx('paused', 'title', 'quit')).toEqual(['dropSession', 'resetLevel', 'refreshSave', 'exitLock']);
  });

  it('options round trips release the lock and never reset; back to the title rereads the save', () => {
    expect(fx('title', 'options')).toEqual(['exitLock']);
    expect(fx('options', 'title')).toEqual(['refreshSave', 'exitLock']);
    expect(fx('paused', 'options')).toEqual(['exitLock']);
    expect(fx('options', 'paused')).toEqual(['exitLock']);
  });

  it('without a screen change: options are applied and saved, a click asks for the lock, a hover does nothing', () => {
    expect(fx('options', 'options', 'options')).toEqual(['applyOptions']);
    expect(fx('playing', 'playing', 'lock')).toEqual(['requestLock']);
    expect(fx('title', 'title')).toEqual([]);
    expect(fx('dead', 'dead')).toEqual([]);
  });

  it('every level change resets, and only level changes do', () => {
    const screens: Screen[] = ['title', 'intro', 'playing', 'paused', 'dead', 'summary', 'options'];
    const actions: (UiAction | null)[] = [null, 'newGame', 'continue', 'resume', 'quit', 'anyKey', 'lock', 'options'];
    for (const p of screens) {
      for (const n of screens) {
        for (const a of actions) {
          const e = screenChange(p, n, a);
          const levelChange =
            a === 'newGame' || a === 'continue' || a === 'quit' || (a === 'anyKey' && (p === 'dead' || p === 'summary'));
          expect(e.includes('resetLevel'), `${p}->${n} ${a}`).toBe(levelChange);
          // The sim starts or stops exactly when play is entered or left, and only then is held input dropped.
          expect(e.includes('blur'), `${p}->${n} ${a}`).toBe(p !== n && (p === 'playing' || n === 'playing'));
          expect(e.includes('requestLock') && e.includes('exitLock')).toBe(false);
        }
      }
    }
  });
});

describe('the end of the episode', () => {
  /** Plays level `from` of `levels` to its lift and presses a key on the summary, running the effects as game.ts does. */
  function finish(levels: LevelSource[], from: number) {
    const store = memoryStore();
    const saved = () => loadSave(store, levels.length);
    let session: Session | null = createSession(
      levels,
      store,
      { version: 1, levelIndex: from, loadout: { health: 90, ammo: 40, weapons: ['knife', 'pistol'], current: 'pistol' } },
      1,
    );
    const title = initialUi({ ...DEFAULT_OPTIONS }, true, 0, progress(levels, store, null).runs);
    session.world.status = 'complete';
    const summary = leavePlay(enterScreen(title, 'playing', 0), 'levelComplete', 1, progress(levels, store, session));
    const onSummary = saved();
    const r = uiKey(summary, 'Enter', false, 2);
    let ui: UiState = r.ui;
    for (const e of screenChange('summary', ui.screen, r.action)) {
      if (e === 'nextLevel') session?.nextLevel();
      else if (e === 'dropSession') session = null;
      else if (e === 'refreshSave') ui = { ...ui, ...progress(levels, store, session) };
    }
    return { ui, session: session as Session | null, onSummary, saved: saved() };
  }

  it('after the end the title has no Continue', () => {
    const end = finish([BOSS_ARENA_LEVEL, BOSS_ARENA_LEVEL], 1);
    expect(end.onSummary?.levelIndex).toBe(1); // closing the tab on the summary loses nothing
    expect(end.ui.screen).toBe('title');
    expect(layoutItems(end.ui).map((i) => i.id)).toEqual(['newGame', 'options', 'preview']);
    expect(end.saved).toBeNull();
    expect(end.session).toBeNull();
  });

  it('a level with another after it goes on into play and saves', () => {
    const next = finish([BOSS_ARENA_LEVEL, BOSS_ARENA_LEVEL], 0);
    expect(next.ui.screen).toBe('playing');
    expect(next.session?.levelIndex).toBe(1);
    expect(next.saved?.levelIndex).toBe(1);
  });
});

describe('lockGranted', () => {
  it('playing starts the sim with fresh input; death and summary keep it; any other screen releases a late grant', () => {
    expect(lockGranted('playing')).toEqual(['blur']);
    expect(lockGranted('dead')).toEqual([]);
    expect(lockGranted('summary')).toEqual([]);
    for (const s of ['title', 'intro', 'paused', 'options'] as const) expect(lockGranted(s)).toEqual(['exitLock']);
  });
});

describe('loopChange: the siren sounds only while playing', () => {
  const screens: Screen[] = ['title', 'intro', 'playing', 'paused', 'dead', 'summary', 'options'];

  it('leaving play (pause, death, summary) mutes the loops', () => {
    expect(loopChange('playing', 'paused')).toEqual(['muteLoops']);
    expect(loopChange('playing', 'dead')).toEqual(['muteLoops']);
    expect(loopChange('playing', 'summary')).toEqual(['muteLoops']);
  });

  it('entering play (resume, intro, Continue, restart after death, next level) resumes them', () => {
    for (const p of ['paused', 'intro', 'title', 'dead', 'summary'] as const) {
      expect(loopChange(p, 'playing'), p).toEqual(['resumeLoops']);
    }
  });

  it('no change of play, including a click that asks for the lock while playing, leaves them alone', () => {
    for (const p of screens) {
      for (const n of screens) {
        const e = loopChange(p, n);
        if (p === n || (p !== 'playing' && n !== 'playing')) expect(e, `${p}->${n}`).toEqual([]);
        else expect(e, `${p}->${n}`).toEqual([n === 'playing' ? 'resumeLoops' : 'muteLoops']);
      }
    }
  });
});

describe('shouldPrepare: the lamps are baked while a story page is open', () => {
  const intoPlay: StoryRun = { pages: [...PROLOGUE, LEVEL_PAGES.level1!], then: 'playing' };
  const intoTitle: StoryRun = { pages: EPILOGUE, then: 'title' };
  const on = (screen: Screen, run: StoryRun, page = 0): UiState => ({
    ...enterScreen(initialUi({ ...DEFAULT_OPTIONS }, false, 0), screen, 0),
    story: { run, page },
  });

  it('prepares from the second frame of the first page that leads to play', () => {
    for (const frames of [2, 3, 500]) expect(shouldPrepare(on('intro', intoPlay), frames), `${frames}`).toBe(true);
    expect(shouldPrepare(on('intro', intoPlay, 3), 2)).toBe(true);
    expect(shouldPrepare(on('intro', { pages: [LEVEL_PAGES.level1!], then: 'playing' }), 2)).toBe(true);
  });

  it('not on the first frame, not for the epilogue, not on other screens', () => {
    for (const frames of [0, 1]) expect(shouldPrepare(on('intro', intoPlay), frames), `${frames}`).toBe(false);
    for (const frames of [1, 2, 500]) expect(shouldPrepare(on('intro', intoTitle), frames), `${frames}`).toBe(false);
    for (const s of ['title', 'playing', 'paused', 'dead', 'summary', 'options'] as const) {
      expect(shouldPrepare(on(s, intoPlay), 500), s).toBe(false);
    }
  });
});

describe('framesShown: frames drawn since the screen opened', () => {
  /** The screens and the frame count as game.ts keeps them: `key` applies an input, `draw` counts a frame. */
  function game() {
    const levels = [{ ...BOSS_ARENA_LEVEL, id: 'level1' }];
    let ui: UiState = initialUi({ ...DEFAULT_OPTIONS }, false, 0, progress(levels, memoryStore(), null).runs);
    let frames = 0;
    let now = 0;
    const go = (next: UiState): void => {
      frames = framesShown(frames, ui.screen, next.screen);
      ui = next;
    };
    return {
      key: (code: string): void => go(uiKey(ui, code, false, (now += 1)).ui),
      leave: (): void => go(leavePlay(ui, 'esc', (now += 1), { hasSave: false, runs: ui.runs })),
      draw: (): void => void frames++,
      state: () => ({ screen: ui.screen, page: ui.story.page, frames, prepare: shouldPrepare(ui, frames) }),
    };
  }

  it('turning a page keeps the count', () => {
    const g = game();
    g.key('Enter');
    g.draw();
    expect(g.state()).toEqual({ screen: 'intro', page: 0, frames: 1, prepare: false });
    g.key('Space');
    expect(g.state()).toEqual({ screen: 'intro', page: 1, frames: 1, prepare: false });
    g.draw();
    expect(g.state()).toMatchObject({ frames: 2, prepare: true });
  });

  it('a second New Game counts from its own first frame', () => {
    const g = game();
    g.draw();
    g.draw();
    g.key('Enter');
    expect(g.state()).toMatchObject({ screen: 'intro', frames: 0 });
    for (let i = 0; i < 5; i++) g.draw();
    g.key('Escape');
    expect(g.state()).toMatchObject({ screen: 'playing', frames: 0 });
    for (let i = 0; i < 5; i++) g.draw();
    g.leave();
    g.draw();
    g.key('ArrowUp'); // wraps to Quit to title
    g.key('Enter');
    expect(g.state()).toMatchObject({ screen: 'title', frames: 0 });
    for (let i = 0; i < 5; i++) g.draw();
    g.key('Enter');
    expect(g.state()).toEqual({ screen: 'intro', page: 0, frames: 0, prepare: false });
    g.draw();
    expect(g.state().prepare).toBe(false);
    g.draw();
    expect(g.state().prepare).toBe(true);
  });
});
