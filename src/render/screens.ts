import { OPTION_RANGES } from '../game/options';
import type { TacticsStatus } from '../tactics/client';
import { layoutItems, type LaidItem, type UiState } from '../ui/menu';
import { TEXT } from '../ui/text';
import { drawText, textWidth } from './font';
import { SCREEN_H, SCREEN_W, VIEW_H } from './framebuffer';
import type { Framebuffer } from './framebuffer';
import { BAR, HUD_WARN, ICON_EMPTY, ICON_MISSING, ICON_OWNED, ICON_SELECTED, VALUE } from './hud';

/**
 * Screen colours, all from the HUD: the bar's warm steel as the background, its pale value colour for text, the icon
 * greys for menu items, and the low-health red as the one accent (the selection mark).
 */
export const SCREEN_BG = BAR;
export const TEXT_INK = VALUE;
export const ITEM_SELECTED = ICON_SELECTED;
export const ITEM_IDLE = ICON_OWNED;
export const ITEM_DISABLED = ICON_EMPTY;
export const ACCENT = HUD_WARN;
/** Slider: the filled part (brighter on the selected row) and the rest of the track. */
export const SLIDER_FILL = ICON_OWNED;
const SLIDER_FILL_SELECTED = ICON_SELECTED;
const SLIDER_TRACK = ICON_MISSING;
/** Text over a frozen frame gets a 1 px shadow down and right, like the in-game messages. */
const SHADOW = 0xff0a0b0c;
/** Paused, death, summary and options over the pause darken the view rows to this fraction. */
export const SCREEN_DIM = 0.3;

const TITLE_Y = 36;
const TITLE_SCALE = 3;
const HEADER_SCALE = 2;
const HEADER_Y = 36;
const OPTIONS_HEADER_Y = 24;
const SUMMARY_HEADER_Y = 28;
const SUMMARY_NAME_Y = 50;
const SUMMARY_ROWS_Y = 70;
const SUMMARY_ROW_GAP = 12;
const SUMMARY_LABEL_X = 112;
const SUMMARY_VALUE_RIGHT = 208;
const SUMMARY_PROMPT_Y = 122;
const DEAD_Y = 76;
const CLICK_TO_PLAY_Y = 60;
const STORY_W = 280;
const STORY_LINE = 10;
const STORY_PARA = 6;
const STORY_HINT_Y = 150;
const STORY_PROMPT_Y = 164;
const TRACK_H = 3;

/** Packed ABGR times `k` per channel, opaque. */
function scaled(c: number, k: number): number {
  const ch = (v: number): number => Math.round(v * k);
  return (0xff000000 | (ch((c >>> 16) & 255) << 16) | (ch((c >>> 8) & 255) << 8) | ch(c & 255)) >>> 0;
}

function rect(fb: Framebuffer, x: number, y: number, w: number, h: number, c: number): void {
  for (let j = y; j < y + h; j++) fb.out.fill(c, j * fb.w + x, j * fb.w + x + w);
}

function dimView(fb: Framebuffer): void {
  const { out } = fb;
  for (let i = 0; i < VIEW_H * fb.w; i++) out[i] = scaled(out[i]!, SCREEN_DIM);
}

/** Greedy word wrap: lines of whole words, each at most `maxW` pixels wide at scale 1. */
export function wrapText(s: string, maxW: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of s.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next) > maxW) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

interface Ink {
  shadow: boolean;
}

function text(fb: Framebuffer, ink: Ink, x: number, y: number, s: string, c: number, scale = 1): void {
  if (ink.shadow) drawText(fb, x + 1, y + 1, s, SHADOW, scale);
  drawText(fb, x, y, s, c, scale);
}

function centred(fb: Framebuffer, ink: Ink, y: number, s: string, c: number, scale = 1): void {
  text(fb, ink, (SCREEN_W - textWidth(s, scale)) >> 1, y, s, c, scale);
}

/** The Tactical AI status line under its toggle; nothing while it is off. */
const TACTICS_STATUS: Readonly<Record<TacticsStatus, string | null>> = {
  off: null,
  checking: TEXT.tacticsChecking,
  connected: TEXT.tacticsConnected,
  noServer: TEXT.tacticsNoServer,
  denied: TEXT.tacticsDenied,
};

function drawItems(fb: Framebuffer, ink: Ink, ui: UiState, items: LaidItem[], tactics?: TacticsStatus): void {
  items.forEach((item, n) => {
    const selected = n === ui.sel && item.enabled;
    const colour = !item.enabled ? ITEM_DISABLED : selected ? ITEM_SELECTED : ITEM_IDLE;
    text(fb, ink, item.x, item.y, item.label, colour);
    if (item.note && item.noteAt) text(fb, ink, item.noteAt.x, item.noteAt.y, item.note, ITEM_DISABLED);
    if (selected) rect(fb, item.x - 7, item.y + 3, 3, 1, ACCENT);
    if (item.id === 'tacticalAi') {
      const on = ui.options.tacticalAi === true;
      if (item.valueAt) text(fb, ink, item.valueAt.x, item.valueAt.y, on ? TEXT.on : TEXT.off, colour);
      const status = tactics ? TACTICS_STATUS[tactics] : null;
      if (status && item.noteAt) text(fb, ink, item.noteAt.x, item.noteAt.y, status, ITEM_DISABLED);
    }
    if (item.track && item.id in OPTION_RANGES) {
      const key = item.id as keyof typeof OPTION_RANGES;
      const [lo, hi] = OPTION_RANGES[key];
      const t = Math.min(1, Math.max(0, (ui.options[key] - lo) / (hi - lo)));
      const fill = Math.round(t * item.track.w);
      const y = item.y + 2;
      rect(fb, item.track.x, y, item.track.w, TRACK_H, SLIDER_TRACK);
      rect(fb, item.track.x, y, fill, TRACK_H, selected ? SLIDER_FILL_SELECTED : SLIDER_FILL);
    }
  });
}

/** What some screens show besides the state: the finished level's name and summary rows. */
export interface ScreenInfo {
  summary?: { name: string; rows: readonly { label: string; value: string }[] };
  /**
   * The death camera's state while it runs (Task 18d): the renderer has already darkened the view, so the death screen
   * does not dim it, and shows its text only once `textVisible`. Without it death dims and shows the text at once.
   */
  deathCam?: { textVisible: boolean };
  /** The Tactical AI advisor's status, shown under its toggle on the options screen; absent or 'off' shows nothing. */
  tactics?: TacticsStatus;
}

/**
 * Draws the screen of `ui` straight into the packed `fb.out`, after postProcess and the HUD, in fixed colours. Title,
 * story pages (intro) and options opened from the title clear the whole frame to SCREEN_BG first. Paused, death, summary and options
 * opened from the pause darken the view rows of the frozen frame (the HUD stays) and draw over them with a shadow.
 * Playing (only drawn without the pointer lock) adds the click-to-play line to the live frame.
 */
export function drawScreen(fb: Framebuffer, ui: UiState, info: ScreenInfo = {}): void {
  const s = ui.screen;
  const clear = s === 'title' || s === 'intro' || (s === 'options' && ui.optionsFrom === 'title');
  const deathCam = s === 'dead' ? info.deathCam : undefined;
  if (clear) rect(fb, 0, 0, SCREEN_W, SCREEN_H, SCREEN_BG);
  else if (s !== 'playing' && !deathCam) dimView(fb);
  const ink: Ink = { shadow: !clear };
  switch (s) {
    case 'title':
      centred(fb, ink, TITLE_Y, TEXT.title, TEXT_INK, TITLE_SCALE);
      drawItems(fb, ink, ui, layoutItems(ui));
      return;
    case 'intro': {
      const { pages } = ui.story.run;
      const page = pages[ui.story.page];
      const paras = (page?.text ?? []).map((p) => wrapText(p, STORY_W));
      const lines = paras.reduce((n, p) => n + p.length, 0);
      const h = lines * STORY_LINE + (paras.length - 1) * STORY_PARA;
      let y = (STORY_PROMPT_Y - h) >> 1;
      const x = (SCREEN_W - STORY_W) >> 1;
      for (const p of paras) {
        for (const line of p) {
          text(fb, ink, x, y, line, TEXT_INK);
          y += STORY_LINE;
        }
        y += STORY_PARA;
      }
      if (page?.hint !== undefined) centred(fb, ink, STORY_HINT_Y, page.hint, ITEM_IDLE);
      centred(fb, ink, STORY_PROMPT_Y, pages.length > 1 ? TEXT.storyKeys : TEXT.pressAnyKey, ITEM_IDLE);
      return;
    }
    case 'playing':
      centred(fb, ink, CLICK_TO_PLAY_Y, TEXT.clickToPlay, TEXT_INK);
      return;
    case 'paused':
      centred(fb, ink, HEADER_Y, TEXT.paused, TEXT_INK, HEADER_SCALE);
      drawItems(fb, ink, ui, layoutItems(ui));
      return;
    case 'options':
      centred(fb, ink, OPTIONS_HEADER_Y, TEXT.options, TEXT_INK, HEADER_SCALE);
      drawItems(fb, ink, ui, layoutItems(ui), info.tactics);
      return;
    case 'dead':
      if (!deathCam || deathCam.textVisible) centred(fb, ink, DEAD_Y, TEXT.died, TEXT_INK);
      return;
    case 'summary': {
      centred(fb, ink, SUMMARY_HEADER_Y, TEXT.levelComplete, TEXT_INK, HEADER_SCALE);
      const sum = info.summary;
      if (sum) {
        centred(fb, ink, SUMMARY_NAME_Y, sum.name, ITEM_IDLE);
        sum.rows.forEach((r, n) => {
          const y = SUMMARY_ROWS_Y + n * SUMMARY_ROW_GAP;
          text(fb, ink, SUMMARY_LABEL_X, y, r.label, ITEM_IDLE);
          text(fb, ink, SUMMARY_VALUE_RIGHT - textWidth(r.value), y, r.value, TEXT_INK);
        });
      }
      centred(fb, ink, SUMMARY_PROMPT_Y, TEXT.pressAnyKey, ITEM_IDLE);
      return;
    }
  }
}

/** Top-left of the dev frame-time readout (F3), clear of the message line. */
const FRAME_TIME_X = 2;
const FRAME_TIME_Y = 2;

/** Dev (F3): the smoothed frame time, e.g. "16.7 ms", small in the top-left corner of the view, with a shadow. */
export function drawFrameTime(fb: Framebuffer, ms: number): void {
  text(fb, { shadow: true }, FRAME_TIME_X, FRAME_TIME_Y, `${ms.toFixed(1)} ${TEXT.devMs}`, TEXT_INK);
}

/** Top of the F4 header: the F3 readout's row, but right-aligned, so the two never meet. */
const TACTICS_HEADER_Y = 2;
const TACTICS_HEADER_MARGIN = 2;

/** What the F4 header shows: the advisor status, the squads in a fight now, and the decisions logged since page load. */
export interface TacticsHeader {
  status: TacticsStatus;
  squads: number;
  total: number;
}

/** The status as the header names it (ASCII, the font has no other punctuation). */
const HEADER_STATUS: Readonly<Record<TacticsStatus, string>> = {
  off: 'off',
  checking: 'checking',
  connected: 'connected',
  noServer: 'no server',
  denied: 'blocked',
};

/** `AI <status>  squads <n>  decisions <total>`. */
export function tacticsHeaderText(status: TacticsStatus, squads: number, total: number): string {
  return `AI ${HEADER_STATUS[status]}  squads ${squads}  decisions ${total}`;
}

/**
 * F4 (dev only): the one-line AI status, drawn even with no decisions, so it reads as on and says why nothing happens.
 * Right-aligned to the view with a 2 px margin at row 2, in the screens' ink with a shadow.
 */
export function drawTacticsHeader(fb: Framebuffer, header: TacticsHeader): void {
  const s = tacticsHeaderText(header.status, header.squads, header.total);
  text(fb, { shadow: true }, SCREEN_W - TACTICS_HEADER_MARGIN - textWidth(s), TACTICS_HEADER_Y, s, TEXT_INK);
}

/**
 * First row below the F4 header and the F3 readout's rows. Nothing is drawn from it any more (the F4 decision log is
 * gone); kept so the header's test can check that it ends above this row.
 */
export const TACTICS_LOG_Y = 12;
