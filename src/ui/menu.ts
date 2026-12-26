import { OPTION_RANGES, clampOptions, withTacticalAi, type Options } from '../game/options';
import { DEATH_TEXT_SEC } from '../render/deathCam';
import { GLYPH_H, textWidth } from '../render/font';
import { SCREEN_W } from '../render/framebuffer';
import { menuItems, nextScreen, type MenuItem, type Screen } from './screens';
import { NO_RUNS, type StoryRun, type StoryRuns } from './story';
import { TEXT } from './text';

/** The three sliders of the options screen. */
export type OptionKey = 'gamma' | 'sensitivity' | 'volume';
export type ItemId = MenuItem['id'] | 'resume' | 'quit' | 'back' | OptionKey | 'tacticalAi';

/** A rectangle in framebuffer pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A menu item where it is drawn: label top-left (x, y), the box the mouse hits, a slider's track, and where its note
 * (if any) is drawn: top-left `noteAt`, on its own line under the label. The note is never hit by the mouse. The
 * Tactical AI toggle has no track: its value (Off/On) goes at `valueAt`, where the tracks are, and its status line
 * (drawn from the advisor's status, not part of the layout) at `noteAt`, under its box.
 */
export interface LaidItem {
  id: ItemId;
  label: string;
  enabled: boolean;
  note?: string;
  noteAt?: { x: number; y: number };
  valueAt?: { x: number; y: number };
  x: number;
  y: number;
  box: Box;
  track?: Box;
}

/** What the screen state needs to know besides the screen: selection, where options came from, save, options. */
export interface UiState {
  screen: Screen;
  /** Index of the selected item in `layoutItems` (menu screens only). */
  sel: number;
  /** Where the options screen was opened, and returns to. */
  optionsFrom: 'title' | 'paused';
  /** The title offers Continue; set by the game each time the title opens. */
  hasSave: boolean;
  options: Options;
  /**
   * What each way into play leads through and to (`storyRuns`), set by the game with `hasSave` and when play stops.
   * Read only when one of those ways is taken.
   */
  runs: StoryRuns;
  /** The story on the `intro` screen and its page, taken from `runs` when it opened; later changes of `runs` leave it. */
  story: { run: StoryRun; page: number };
  /**
   * Time (seconds) the current screen, or the current story page, appeared. The death screen appears with its text,
   * after the death camera (`enterFromPlay`), so its any-key guard starts only then.
   */
  since: number;
}

/**
 * What the game must do after an input: start a new game or continue the saved one, resume (ask for the pointer lock),
 * quit to the title (drop the session), go on from an any-key screen, ask for the lock from a click, or apply and save
 * the changed options. The new screen itself is in the returned state.
 */
export type UiAction = 'newGame' | 'continue' | 'resume' | 'quit' | 'anyKey' | 'lock' | 'options';

export interface UiResult {
  ui: UiState;
  action: UiAction | null;
}

/** Arrow left/right step per option. */
export const OPTION_STEP: Readonly<Record<OptionKey, number>> = { gamma: 0.05, sensitivity: 0.1, volume: 0.05 };
/**
 * Each story page, death and the summary take input only this long after they appeared, and only a fresh press (no key
 * repeat), so a key or button held when they appeared cannot skip them. Esc on the pause screen waits as long, so the
 * Esc that released the pointer lock cannot resume at once.
 */
export const ANY_KEY_GUARD_SEC = 0.5;

const ITEM_GAP = 14;
const ITEM_PAD_X = 12;
/** A note's line starts this far below its label's: just under the label's hit box (18d fix 2). */
const NOTE_LINE = GLYPH_H + 4;
/** First item row on the title (below the title) and on the pause screen (below its header). */
const TITLE_ITEMS_Y = 92;
const PAUSE_ITEMS_Y = 70;
/** Options rows: label at OPT_LABEL_X, slider track (or the toggle's value) at TRACK_X. */
const OPT_ROWS_Y = 56;
const OPT_GAP = 16;
const OPT_LABEL_X = 64;
const OPT_ROW_X = 52;
const OPT_ROW_W = 216;
const TRACK_X = 180;
const TRACK_W = 80;
/** The toggle's status line starts this far below its label, just under its box. */
const OPT_STATUS_DY = OPT_GAP;
/** Back sits this far below the toggle's label: past the status line and a gap. */
const OPT_BACK_DY = 2 * OPT_GAP + 8;
const OPT_KEYS: readonly OptionKey[] = ['gamma', 'sensitivity', 'volume'];
const OPT_LABELS: Readonly<Record<OptionKey, string>> = {
  gamma: TEXT.brightness,
  sensitivity: TEXT.sensitivity,
  volume: TEXT.volume,
};

const ANY_KEY_SCREENS: readonly Screen[] = ['intro', 'dead', 'summary'];

/**
 * A column of labels from row `y`, each centred on its own on the screen's centre column (18d fix 1); a note goes on its
 * own line right under its label, centred too (18d fix 2; only Preview has one, and it is last). Every box spans the widest label, centred, plus ITEM_PAD_X on both
 * sides, so the mouse hits a row anywhere across the menu.
 */
function column(rows: readonly (Omit<MenuItem, 'id'> & { id: ItemId })[], y: number): LaidItem[] {
  const w = Math.max(...rows.map((r) => textWidth(r.label)));
  const boxX = (SCREEN_W - w) >> 1;
  return rows.map((r, n) => {
    const top = y + n * ITEM_GAP;
    const item: LaidItem = {
      id: r.id,
      label: r.label,
      enabled: r.enabled,
      x: (SCREEN_W - textWidth(r.label)) >> 1,
      y: top,
      box: { x: boxX - ITEM_PAD_X, y: top - 3, w: w + 2 * ITEM_PAD_X, h: GLYPH_H + 6 },
    };
    if (r.note !== undefined) {
      item.note = r.note;
      item.noteAt = { x: (SCREEN_W - textWidth(r.note)) >> 1, y: top + NOTE_LINE };
    }
    return item;
  });
}

/** The items of a menu screen where they are drawn; the renderer and the mouse both read this. Empty elsewhere. */
export function layoutItems(ui: Pick<UiState, 'screen' | 'hasSave'>): LaidItem[] {
  switch (ui.screen) {
    case 'title':
      return column(menuItems(ui.hasSave), TITLE_ITEMS_Y);
    case 'paused':
      return column(
        [
          { id: 'resume', label: TEXT.resume, enabled: true },
          { id: 'options', label: TEXT.options, enabled: true },
          { id: 'quit', label: TEXT.quit, enabled: true },
        ],
        PAUSE_ITEMS_Y,
      );
    case 'options': {
      const row = (id: ItemId, label: string, y: number, slider: boolean): LaidItem => {
        const item: LaidItem = {
          id,
          label,
          enabled: true,
          x: OPT_LABEL_X,
          y,
          box: { x: OPT_ROW_X, y: y - 4, w: OPT_ROW_W, h: OPT_GAP - 1 },
        };
        if (slider) item.track = { x: TRACK_X, y: y - 4, w: TRACK_W, h: OPT_GAP - 1 };
        return item;
      };
      const items = OPT_KEYS.map((k, n) => row(k, OPT_LABELS[k], OPT_ROWS_Y + n * OPT_GAP, true));
      const toggleY = OPT_ROWS_Y + OPT_KEYS.length * OPT_GAP;
      const toggle = row('tacticalAi', TEXT.tacticalAi, toggleY, false);
      toggle.valueAt = { x: TRACK_X, y: toggleY };
      toggle.noteAt = { x: OPT_LABEL_X, y: toggleY + OPT_STATUS_DY };
      items.push(toggle, row('back', TEXT.back, toggleY + OPT_BACK_DY, false));
      return items;
    }
    default:
      return [];
  }
}

/** The state on page load: the title, New Game selected. */
export function initialUi(options: Options, hasSave: boolean, now: number, runs: StoryRuns = NO_RUNS): UiState {
  const story = { run: NO_RUNS.newGame, page: 0 };
  return { screen: 'title', sel: 0, optionsFrom: 'title', hasSave, options, runs, story, since: now };
}

/** The same state on `screen`, which appeared at `now`, with its first item selected. */
export function enterScreen(ui: UiState, screen: Screen, now: number): UiState {
  return { ...ui, screen, sel: 0, since: now };
}

/**
 * The state when play stops at `now` for `screen` (pause, death, summary). Death appears DEATH_TEXT_SEC later, when
 * the death camera has fallen and darkened and its text shows (Task 18d), so a key cannot skip the fall; the others
 * appear at once.
 */
export function enterFromPlay(ui: UiState, screen: Screen, now: number): UiState {
  return enterScreen(ui, screen, screen === 'dead' ? now + DEATH_TEXT_SEC : now);
}

const isOption = (id: ItemId): id is OptionKey => (OPT_KEYS as readonly string[]).includes(id);
/** Rounds away float noise, so steps land on whole hundredths. */
const tidy = (v: number): number => Math.round(v * 1000) / 1000;

/** Flips Tactical AI; the game applies and saves it like a slider change. */
function toggleTactics(ui: UiState): UiResult {
  return { ui: { ...ui, options: withTacticalAi(ui.options, ui.options.tacticalAi !== true) }, action: 'options' };
}

function withOption(ui: UiState, key: OptionKey, value: number): UiResult {
  const options = clampOptions({ ...ui.options, [key]: tidy(value) });
  if (options[key] === ui.options[key]) return { ui, action: null };
  return { ui: { ...ui, options }, action: 'options' };
}

/** Moves the selection by `d`, wrapping and skipping disabled items. */
function move(ui: UiState, d: 1 | -1): UiState {
  const items = layoutItems(ui);
  let sel = ui.sel;
  for (let n = 0; n < items.length; n++) {
    sel = (sel + d + items.length) % items.length;
    if (items[sel]!.enabled) return { ...ui, sel };
  }
  return ui;
}

function go(ui: UiState, screen: Screen, now: number, action: UiAction | null = null): UiResult {
  return { ui: enterScreen(ui, screen, now), action };
}

/** Past the last page of `run`, or past a run without pages. */
function leaveStory(ui: UiState, run: StoryRun, now: number, action: UiAction): UiResult {
  return go(ui, nextScreen(ui.screen, run.then === 'title' ? 'end' : 'start'), now, action);
}

/** Into `run` with `action`: its first page, or straight to where it leads when it has none. */
function enterStory(ui: UiState, run: StoryRun, now: number, action: UiAction): UiResult {
  if (run.pages.length === 0) return leaveStory(ui, run, now, action);
  return go({ ...ui, story: { run, page: 0 } }, nextScreen(ui.screen, 'story'), now, action);
}

/** Activates item `id` of the current menu screen. */
function activate(ui: UiState, id: ItemId, now: number): UiResult {
  const s = ui.screen;
  switch (id) {
    case 'newGame':
      return enterStory(ui, ui.runs.newGame, now, 'newGame');
    case 'continue':
      return enterStory(ui, ui.runs.continue, now, 'continue');
    case 'options': {
      const from = s === 'paused' ? 'paused' : 'title';
      return go({ ...ui, optionsFrom: from }, nextScreen(s, 'options'), now);
    }
    case 'resume':
      return go(ui, nextScreen(s, 'resume'), now, 'resume');
    case 'quit':
      return go(ui, nextScreen(s, 'back'), now, 'quit');
    case 'back':
      return go(ui, nextScreen(s, 'back', ui.optionsFrom), now);
    case 'tacticalAi':
      return toggleTactics(ui);
    default:
      return { ui, action: null };
  }
}

/** Keys that are not "any key": modifiers, Caps Lock, Fn and the function keys (Cmd+Tab or Cmd+R must not go on). */
const NOT_ANY_KEY = /^(?:Shift|Control|Alt|Meta|OS|CapsLock|Fn)|^F\d+$/;

/** An any-key press on a story page, death or the summary; `skip` (Esc) leaves a story from any of its pages. */
function anyKey(ui: UiState, fresh: boolean, skip: boolean, now: number): UiResult {
  if (!fresh || now - ui.since < ANY_KEY_GUARD_SEC) return { ui, action: null };
  if (ui.screen === 'summary') return enterStory(ui, ui.runs.summary, now, 'anyKey');
  if (ui.screen !== 'intro') return go(ui, nextScreen(ui.screen, 'anyKey'), now, 'anyKey');
  const { run, page } = ui.story;
  if (skip || page + 1 >= run.pages.length) return leaveStory(ui, run, now, 'anyKey');
  return { ui: { ...ui, story: { run, page: page + 1 }, since: now }, action: null };
}

/**
 * A keydown (`code` = KeyboardEvent.code) at time `now`. Menus: arrows up/down select (wrapping, skipping Preview),
 * Enter or Space activate, left/right step a slider or flip the Tactical AI toggle (not on key repeat), Esc goes
 * back (options), resumes (pause, after the guard) or does nothing (title). Story pages, death and summary: any fresh
 * key after the guard but modifiers, Caps Lock, Fn and F-keys goes on, on a story page to the next one, and Esc skips
 * the rest of the story. New Game, Continue and the summary lead through their story in `runs` into play, the summary
 * of the last level to the title. Playing (only without the pointer lock): Esc pauses.
 */
export function uiKey(ui: UiState, code: string, repeat: boolean, now: number): UiResult {
  const s = ui.screen;
  if (ANY_KEY_SCREENS.includes(s)) return anyKey(ui, !repeat && !NOT_ANY_KEY.test(code), code === 'Escape', now);
  if (s === 'playing') return code === 'Escape' && !repeat ? go(ui, nextScreen(s, 'esc'), now) : { ui, action: null };
  const items = layoutItems(ui);
  const item = items[ui.sel];
  switch (code) {
    case 'ArrowUp':
      return { ui: move(ui, -1), action: null };
    case 'ArrowDown':
      return { ui: move(ui, 1), action: null };
    case 'ArrowLeft':
    case 'ArrowRight':
      // The toggle flips once per press; a held arrow would flap it.
      if (item?.id === 'tacticalAi') return repeat ? { ui, action: null } : toggleTactics(ui);
      if (!item || !isOption(item.id)) return { ui, action: null };
      return withOption(ui, item.id, ui.options[item.id] + (code === 'ArrowRight' ? 1 : -1) * OPTION_STEP[item.id]);
    case 'Enter':
    case 'NumpadEnter':
    case 'Space':
      if (repeat || !item?.enabled) return { ui, action: null };
      return activate(ui, item.id, now);
    case 'Escape':
      if (repeat) return { ui, action: null };
      if (s === 'options') return go(ui, nextScreen(s, 'esc', ui.optionsFrom), now);
      if (s === 'paused' && now - ui.since >= ANY_KEY_GUARD_SEC) return go(ui, nextScreen(s, 'esc'), now, 'resume');
      return { ui, action: null };
    default:
      return { ui, action: null };
  }
}

/** The slider value at framebuffer column `x` of `track`, on the option's step grid. */
function trackValue(key: OptionKey, track: Box, x: number): number {
  const [lo, hi] = OPTION_RANGES[key];
  const t = Math.min(1, Math.max(0, (x - track.x) / (track.w - 1)));
  const step = OPTION_STEP[key];
  return lo + Math.round((t * (hi - lo)) / step) * step;
}

const inside = (b: Box, x: number, y: number): boolean => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;

/**
 * The mouse at framebuffer pixel (x, y), `click` for a left button press. Menus: hovering an enabled item selects it,
 * a click activates it (anywhere on the Tactical AI box flips it); a click on a slider's track sets the value from the
 * position. Story pages, death and summary: a click after the guard goes on, on a story page to the next one; the
 * summary of the last level leads to the title, through the epilogue if it has one. Playing (only without the pointer
 * lock): a click asks for the lock.
 */
export function uiPointer(ui: UiState, x: number, y: number, click: boolean, now: number): UiResult {
  const s = ui.screen;
  if (ANY_KEY_SCREENS.includes(s)) return anyKey(ui, click, false, now);
  if (s === 'playing') return { ui, action: click ? 'lock' : null };
  const items = layoutItems(ui);
  const n = items.findIndex((it) => it.enabled && inside(it.box, x, y));
  if (n < 0) return { ui, action: null };
  const item = items[n]!;
  const selected = n === ui.sel ? ui : { ...ui, sel: n };
  if (!click) return { ui: selected, action: null };
  if (item.track && isOption(item.id)) {
    if (!inside(item.track, x, y)) return { ui: selected, action: null };
    return withOption(selected, item.id, trackValue(item.id, item.track, x));
  }
  return activate(selected, item.id, now);
}
