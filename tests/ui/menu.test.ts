import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, OPTION_RANGES } from '../../src/game/options';
import { SCREEN_H, SCREEN_W } from '../../src/render/framebuffer';
import {
  ANY_KEY_GUARD_SEC,
  OPTION_STEP,
  enterScreen,
  initialUi,
  layoutItems,
  uiKey,
  uiPointer,
  type UiState,
} from '../../src/ui/menu';
import type { Screen } from '../../src/ui/screens';
import { NO_RUNS } from '../../src/ui/story';

const T0 = 100;
const LATE = T0 + ANY_KEY_GUARD_SEC + 0.01;

/** New Game opens a story page; Continue and the summary have none and go straight into play. */
const RUNS: UiState['runs'] = { ...NO_RUNS, newGame: { pages: [{ text: ['A page.'] }], then: 'playing' } };

function at(screen: Screen, over: Partial<UiState> = {}): UiState {
  return { ...enterScreen(initialUi({ ...DEFAULT_OPTIONS }, true, T0, RUNS), screen, T0), ...over };
}
const ids = (ui: UiState): string[] => layoutItems(ui).map((i) => i.id);
const selId = (ui: UiState): string => layoutItems(ui)[ui.sel]!.id;
function keys(ui: UiState, ...codes: string[]): UiState {
  for (const c of codes) ui = uiKey(ui, c, false, LATE).ui;
  return ui;
}
const centre = (b: { x: number; y: number; w: number; h: number }): [number, number] => [b.x + (b.w >> 1), b.y + (b.h >> 1)];

describe('menu state', () => {
  it('starts on the title with New Game selected', () => {
    const ui = initialUi({ ...DEFAULT_OPTIONS }, true, T0);
    expect(ui.screen).toBe('title');
    expect(selId(ui)).toBe('newGame');
    expect(ui.since).toBe(T0);
  });

  it('title lists Continue only with a save, Preview last and disabled', () => {
    expect(ids(at('title', { hasSave: true }))).toEqual(['newGame', 'continue', 'options', 'preview']);
    expect(ids(at('title', { hasSave: false }))).toEqual(['newGame', 'options', 'preview']);
    const preview = layoutItems(at('title')).at(-1)!;
    expect(preview.enabled).toBe(false);
    expect(preview.note).toBe('Coming soon');
  });

  it('arrows move the selection and wrap, skipping the disabled Preview', () => {
    let ui = at('title');
    ui = keys(ui, 'ArrowDown');
    expect(selId(ui)).toBe('continue');
    ui = keys(ui, 'ArrowDown');
    expect(selId(ui)).toBe('options');
    ui = keys(ui, 'ArrowDown');
    expect(selId(ui)).toBe('newGame');
    ui = keys(ui, 'ArrowUp');
    expect(selId(ui)).toBe('options');
    expect(selId(keys(at('title', { hasSave: false }), 'ArrowDown'))).toBe('options');
  });

  it('Enter or Space activates the title items', () => {
    const ng = uiKey(at('title'), 'Enter', false, LATE);
    expect(ng.action).toBe('newGame');
    expect(ng.ui.screen).toBe('intro');
    expect(ng.ui.since).toBe(LATE);
    const cont = uiKey(keys(at('title'), 'ArrowDown'), 'Space', false, LATE);
    expect(cont.action).toBe('continue');
    expect(cont.ui.screen).toBe('playing');
    const opt = uiKey(keys(at('title'), 'ArrowUp'), 'NumpadEnter', false, LATE);
    expect(opt.action).toBeNull();
    expect(opt.ui.screen).toBe('options');
    expect(opt.ui.optionsFrom).toBe('title');
    expect(selId(opt.ui)).toBe('gamma');
  });

  it('the disabled Preview cannot be activated or selected with the mouse', () => {
    const ui = at('title');
    const preview = layoutItems(ui).at(-1)!;
    const hover = uiPointer(ui, ...centre(preview.box), false, LATE);
    expect(hover.ui.sel).toBe(ui.sel);
    const click = uiPointer(ui, ...centre(preview.box), true, LATE);
    expect(click.action).toBeNull();
    expect(click.ui.screen).toBe('title');
  });

  it('pointer hover selects and click activates the item under it, from the shared layout', () => {
    const ui = at('title');
    layoutItems(ui).forEach((item, n) => {
      if (!item.enabled) return;
      expect(uiPointer(ui, ...centre(item.box), false, LATE).ui.sel).toBe(n);
    });
    const [cont] = layoutItems(ui).filter((i) => i.id === 'continue');
    const r = uiPointer(ui, ...centre(cont!.box), true, LATE);
    expect(r.action).toBe('continue');
    expect(r.ui.screen).toBe('playing');
    // Outside every item: nothing changes.
    const off = uiPointer(ui, 2, 2, true, LATE);
    expect(off.action).toBeNull();
    expect(off.ui).toEqual(ui);
  });

  it('every item box and track lies inside the framebuffer and no two boxes overlap', () => {
    for (const s of ['title', 'paused', 'options'] as const) {
      const items = layoutItems(at(s));
      expect(items.length).toBeGreaterThan(0);
      for (const { box, track } of items) {
        for (const b of track ? [box, track] : [box]) {
          expect(b.x >= 0 && b.y >= 0 && b.x + b.w <= SCREEN_W && b.y + b.h <= SCREEN_H).toBe(true);
        }
      }
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i]!.box;
          const b = items[j]!.box;
          expect(a.y + a.h <= b.y || b.y + b.h <= a.y || a.x + a.w <= b.x || b.x + b.w <= a.x).toBe(true);
        }
      }
    }
  });
});

describe('pause menu', () => {
  it('lists Resume, Options, Quit to title', () => {
    expect(ids(at('paused'))).toEqual(['resume', 'options', 'quit']);
    expect(layoutItems(at('paused')).map((i) => i.label)).toEqual(['Resume', 'Options', 'Quit to title']);
  });

  it('Resume plays on, Quit goes to the title, Options opens from the pause', () => {
    const res = uiKey(at('paused'), 'Enter', false, LATE);
    expect([res.ui.screen, res.action]).toEqual(['playing', 'resume']);
    const quit = uiKey(keys(at('paused'), 'ArrowUp'), 'Enter', false, LATE);
    expect([quit.ui.screen, quit.action]).toEqual(['title', 'quit']);
    const opt = uiKey(keys(at('paused'), 'ArrowDown'), 'Enter', false, LATE);
    expect([opt.ui.screen, opt.ui.optionsFrom, opt.action]).toEqual(['options', 'paused', null]);
  });

  it('Esc resumes, but not within the guard after the pause appeared', () => {
    const early = uiKey(at('paused'), 'Escape', false, T0 + 0.1);
    expect([early.ui.screen, early.action]).toEqual(['paused', null]);
    const late = uiKey(at('paused'), 'Escape', false, LATE);
    expect([late.ui.screen, late.action]).toEqual(['playing', 'resume']);
  });
});

describe('options menu', () => {
  it('lists the three sliders and Back', () => {
    const items = layoutItems(at('options'));
    expect(items.map((i) => i.id)).toEqual(['gamma', 'sensitivity', 'volume', 'tacticalAi', 'back']);
    expect(items.map((i) => i.label)).toEqual(['Brightness', 'Mouse sensitivity', 'Volume', 'Tactical AI', 'Back']);
    expect(items.slice(0, 3).every((i) => i.track)).toBe(true);
    expect(items[3]!.track).toBeUndefined();
  });

  it('left and right step the selected option and report the change', () => {
    expect(OPTION_STEP).toEqual({ gamma: 0.05, sensitivity: 0.1, volume: 0.05 });
    const up = uiKey(at('options'), 'ArrowRight', false, LATE);
    expect(up.action).toBe('options');
    expect(up.ui.options.gamma).toBeCloseTo(1.05, 10);
    const sens = uiKey(keys(at('options'), 'ArrowDown'), 'ArrowLeft', false, LATE);
    expect(sens.ui.options.sensitivity).toBeCloseTo(0.9, 10);
    const vol = uiKey(keys(at('options'), 'ArrowDown', 'ArrowDown'), 'ArrowLeft', false, LATE);
    expect(vol.ui.options.volume).toBeCloseTo(0.75, 10);
    expect(vol.ui.options.gamma).toBe(DEFAULT_OPTIONS.gamma);
  });

  it('steps clamp to OPTION_RANGES and land on whole steps', () => {
    let ui = at('options');
    for (let i = 0; i < 40; i++) ui = keys(ui, 'ArrowRight');
    expect(ui.options.gamma).toBe(OPTION_RANGES.gamma[1]);
    const stuck = uiKey(ui, 'ArrowRight', false, LATE);
    expect(stuck.action).toBeNull();
    for (let i = 0; i < 40; i++) ui = keys(ui, 'ArrowLeft');
    expect(ui.options.gamma).toBe(OPTION_RANGES.gamma[0]);
    ui = keys(ui, 'ArrowRight', 'ArrowRight', 'ArrowRight');
    expect(ui.options.gamma).toBe(0.75);
    let v = keys(at('options'), 'ArrowDown', 'ArrowDown');
    for (let i = 0; i < 30; i++) v = keys(v, 'ArrowLeft');
    expect(v.options.volume).toBe(0);
  });

  it('Back and Esc return to where the options were opened', () => {
    for (const from of ['title', 'paused'] as const) {
      const ui = at('options', { optionsFrom: from });
      expect(uiKey(ui, 'Escape', false, LATE).ui.screen).toBe(from);
      const back = uiKey(keys(ui, 'ArrowUp'), 'Enter', false, LATE);
      expect(back.ui.screen).toBe(from);
      expect(back.action).toBeNull();
    }
  });

  it('Enter on a slider does nothing; left and right on Back do nothing', () => {
    const ui = at('options');
    expect(uiKey(ui, 'Enter', false, LATE)).toEqual({ ui, action: null });
    const back = keys(ui, 'ArrowUp');
    expect(uiKey(back, 'ArrowRight', false, LATE)).toEqual({ ui: back, action: null });
  });

  it('a click on a slider track sets the value from the position, snapped and clamped', () => {
    const ui = at('options');
    const vol = layoutItems(ui).find((i) => i.id === 'volume')!;
    const t = vol.track!;
    const y = t.y + (t.h >> 1);
    const left = uiPointer(ui, t.x, y, true, LATE);
    expect(left.action).toBe('options');
    expect(left.ui.options.volume).toBe(0);
    expect(layoutItems(left.ui)[left.ui.sel]!.id).toBe('volume');
    expect(uiPointer(ui, t.x + t.w - 1, y, true, LATE).ui.options.volume).toBe(1);
    const mid = uiPointer(ui, t.x + Math.round((t.w - 1) / 2), y, true, LATE).ui.options.volume;
    expect(mid).toBeGreaterThanOrEqual(0.45);
    expect(mid).toBeLessThanOrEqual(0.55);
    expect(Math.abs(mid / 0.05 - Math.round(mid / 0.05))).toBeLessThan(1e-9);
    const g = layoutItems(ui).find((i) => i.id === 'gamma')!.track!;
    expect(uiPointer(ui, g.x + g.w - 1, g.y, true, LATE).ui.options.gamma).toBe(OPTION_RANGES.gamma[1]);
  });
});

describe('options menu: Tactical AI toggle', () => {
  it('menu toggle is reachable by keys and mouse', () => {
    const ui = keys(at('options'), 'ArrowDown', 'ArrowDown', 'ArrowDown');
    expect(selId(ui)).toBe('tacticalAi');
    const item = layoutItems(ui)[ui.sel]!;
    expect(item.label).toBe('Tactical AI');
    expect(item.track).toBeUndefined();
    for (const code of ['Enter', 'Space', 'ArrowLeft', 'ArrowRight']) {
      const on = uiKey(ui, code, false, LATE);
      expect([on.action, on.ui.options.tacticalAi], code).toEqual(['options', true]);
      expect(on.ui.screen).toBe('options');
      const off = uiKey(on.ui, code, false, LATE);
      expect(off.action, code).toBe('options');
      expect('tacticalAi' in off.ui.options, code).toBe(false);
    }
    const click = uiPointer(at('options'), ...centre(item.box), true, LATE);
    expect([click.action, click.ui.options.tacticalAi, selId(click.ui)]).toEqual(['options', true, 'tacticalAi']);
    const unclick = uiPointer(click.ui, item.box.x + 1, item.box.y + 1, true, LATE);
    expect(unclick.action).toBe('options');
    expect(unclick.ui.options.tacticalAi === true).toBe(false);
    // Back is still the next row and still works.
    const back = keys(ui, 'ArrowDown');
    expect(selId(back)).toBe('back');
    expect(uiKey(back, 'Enter', false, LATE).ui.screen).toBe('title');
  });

  it('a held arrow does not flap the toggle', () => {
    const ui = keys(at('options'), 'ArrowDown', 'ArrowDown', 'ArrowDown');
    expect(uiKey(ui, 'ArrowRight', true, LATE)).toEqual({ ui, action: null });
  });

  it('moving a slider keeps the toggle on', () => {
    const ui = at('options', { options: { ...DEFAULT_OPTIONS, tacticalAi: true } });
    const r = uiKey(ui, 'ArrowRight', false, LATE);
    expect(r.action).toBe('options');
    expect(r.ui.options.gamma).toBeCloseTo(1.05, 10);
    expect(r.ui.options.tacticalAi).toBe(true);
    const vol = layoutItems(ui).find((i) => i.id === 'volume')!.track!;
    expect(uiPointer(ui, vol.x, vol.y + 1, true, LATE).ui.options.tacticalAi).toBe(true);
  });
});

describe('any-key screens', () => {
  for (const [screen, label] of [['dead', 'dead'], ['summary', 'summary'], ['intro', 'intro']] as const) {
    it(`${label}: needs a fresh key or click after the ${ANY_KEY_GUARD_SEC} s guard`, () => {
      expect(ANY_KEY_GUARD_SEC).toBe(0.5);
      const ui = at(screen);
      expect(uiKey(ui, 'KeyW', false, T0 + 0.2)).toEqual({ ui, action: null });
      expect(uiPointer(ui, 160, 90, true, T0 + 0.2)).toEqual({ ui, action: null });
      expect(uiKey(ui, 'KeyW', true, LATE)).toEqual({ ui, action: null });
      expect(uiPointer(ui, 160, 90, false, LATE)).toEqual({ ui, action: null });
      const key = uiKey(ui, 'KeyW', false, LATE);
      expect([key.ui.screen, key.action]).toEqual(['playing', 'anyKey']);
      const click = uiPointer(ui, 160, 90, true, LATE);
      expect([click.ui.screen, click.action]).toEqual(['playing', 'anyKey']);
    });
  }
});

describe('the end of a level', () => {
  const ending: UiState['runs'] = { ...NO_RUNS, summary: { pages: [], then: 'title' } };

  it('the summary of the last level goes to the title', () => {
    const ui = at('summary', { runs: ending });
    expect(uiKey(ui, 'KeyW', false, T0 + 0.2)).toEqual({ ui, action: null });
    const key = uiKey(ui, 'KeyW', false, LATE);
    expect([key.ui.screen, key.action, key.ui.sel, key.ui.since]).toEqual(['title', 'anyKey', 0, LATE]);
    const click = uiPointer(ui, 160, 90, true, LATE);
    expect([click.ui.screen, click.action]).toEqual(['title', 'anyKey']);
  });

  it('death and the intro of a new game still lead to play on the last level', () => {
    for (const screen of ['dead', 'intro'] as const) {
      expect(uiKey(at(screen, { runs: ending }), 'KeyW', false, LATE).ui.screen, screen).toBe('playing');
    }
  });

  it('the state starts with the runs it is given, none by default', () => {
    expect(initialUi({ ...DEFAULT_OPTIONS }, true, T0).runs).toBe(NO_RUNS);
    expect(initialUi({ ...DEFAULT_OPTIONS }, true, T0, ending).runs).toBe(ending);
  });
});

describe('any-key screens ignore modifiers and function keys', () => {
  it('Shift, Ctrl, Alt, Meta, CapsLock, Fn and F1-F12 do not go on; letters, Space, Enter and Esc do', () => {
    const mods = [
      'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
      'CapsLock', 'Fn', 'FnLock', 'F1', 'F2', 'F3', 'F5', 'F10', 'F12',
    ];
    for (const screen of ['dead', 'summary', 'intro'] as const) {
      const ui = at(screen);
      for (const code of mods) expect(uiKey(ui, code, false, LATE), `${screen} ${code}`).toEqual({ ui, action: null });
      for (const code of ['KeyR', 'Space', 'Enter', 'Escape', 'Digit1', 'ArrowUp']) {
        expect(uiKey(ui, code, false, LATE).action, `${screen} ${code}`).toBe('anyKey');
      }
    }
  });
});

describe('playing without the pointer lock', () => {
  it('a click asks for the lock and Esc pauses', () => {
    const ui = at('playing');
    expect(uiPointer(ui, 160, 90, true, LATE)).toEqual({ ui, action: 'lock' });
    expect(uiPointer(ui, 160, 90, false, LATE)).toEqual({ ui, action: null });
    const esc = uiKey(ui, 'Escape', false, LATE);
    expect([esc.ui.screen, esc.action]).toEqual(['paused', null]);
    expect(esc.ui.since).toBe(LATE);
    expect(uiKey(ui, 'KeyW', false, LATE)).toEqual({ ui, action: null });
  });
});
