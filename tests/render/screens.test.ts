import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_OPTIONS, OPTION_RANGES } from '../../src/game/options';
import { storyRuns } from '../../src/game/storyRuns';
import { BOSS_ARENA_LEVEL } from '../../src/level/levels';
import { GLYPH_H, drawText, textWidth } from '../../src/render/font';
import { SCREEN_H, SCREEN_W, VIEW_H, createFramebuffer } from '../../src/render/framebuffer';
import type { Framebuffer } from '../../src/render/framebuffer';
import {
  ITEM_DISABLED,
  ITEM_IDLE,
  ITEM_SELECTED,
  SCREEN_BG,
  SCREEN_DIM,
  SLIDER_FILL,
  TEXT_INK,
  drawScreen,
  wrapText,
  type ScreenInfo,
} from '../../src/render/screens';
import { enterScreen, initialUi, layoutItems, type UiState } from '../../src/ui/menu';
import type { Screen } from '../../src/ui/screens';
import { EPILOGUE, LEVEL_PAGES, PROLOGUE, type StoryRun } from '../../src/ui/story';
import { summaryRows } from '../../src/ui/summary';
import { TEXT } from '../../src/ui/text';

vi.mock('../../src/render/font', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/render/font')>();
  return { ...actual, drawText: vi.fn(actual.drawText) };
});
const drawTextMock = vi.mocked(drawText);

const VIEW_GREY = 0xff808080;
const HUD_GREY = 0xff404040;
const SUMMARY = { name: 'Test Level', rows: summaryRows({ kills: 3, enemies: 7, secrets: 1, secretsTotal: 2 } as never, 754) };

function ui(screen: Screen, over: Partial<UiState> = {}): UiState {
  return { ...enterScreen(initialUi({ ...DEFAULT_OPTIONS }, true, 0), screen, 0), ...over };
}
function frame(): Framebuffer {
  const fb = createFramebuffer(SCREEN_W, SCREEN_H);
  fb.out.fill(VIEW_GREY, 0, VIEW_H * SCREEN_W);
  fb.out.fill(HUD_GREY, VIEW_H * SCREEN_W);
  return fb;
}
function count(fb: Framebuffer, c: number, b = { x: 0, y: 0, w: SCREEN_W, h: SCREEN_H }): number {
  let n = 0;
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (fb.out[y * fb.w + x] === c) n++;
  return n;
}
/** True if `s` at `scale` appears somewhere in the output with every glyph pixel exactly `ink`. */
function shows(fb: Framebuffer, s: string, ink: number, scale = 1): boolean {
  const probe = createFramebuffer(SCREEN_W, SCREEN_H);
  drawText(probe, 0, 0, s, 1, scale);
  const offs: number[][] = [];
  probe.out.forEach((v, i) => {
    if (v === 1) offs.push([i % SCREEN_W, Math.floor(i / SCREEN_W)]);
  });
  const [fx, fy] = offs[0]!;
  for (let y = 0; y < fb.h; y++) {
    for (let x = 0; x < fb.w; x++) {
      if (fb.out[y * fb.w + x] !== ink) continue;
      const ox = x - fx!;
      const oy = y - fy!;
      if (offs.every(([dx, dy]) => fb.out[(oy + dy!) * fb.w + ox + dx!] === ink)) return true;
    }
  }
  return false;
}
const dim = (c: number): number => {
  const k = (v: number): number => Math.round(v * SCREEN_DIM);
  return (0xff000000 | (k((c >>> 16) & 255) << 16) | (k((c >>> 8) & 255) << 8) | k(c & 255)) >>> 0;
};

describe('drawScreen', () => {
  it('title: clears to the background and draws the title and every item inside its box', () => {
    const fb = frame();
    const u = ui('title');
    drawScreen(fb, u);
    expect(count(fb, VIEW_GREY) + count(fb, HUD_GREY)).toBe(0);
    expect(count(fb, SCREEN_BG)).toBeGreaterThan(SCREEN_W * SCREEN_H * 0.8);
    expect(shows(fb, TEXT.title, TEXT_INK, 3)).toBe(true);
    for (const item of layoutItems(u)) {
      const inBox = count(fb, ITEM_SELECTED, item.box) + count(fb, ITEM_IDLE, item.box) + count(fb, ITEM_DISABLED, item.box);
      expect(inBox, item.id).toBeGreaterThan(0);
    }
  });

  it('title: the selected item differs from the idle ones and Preview is dim with its note', () => {
    const fb = frame();
    const u = ui('title', { sel: 1 });
    drawScreen(fb, u);
    const items = layoutItems(u);
    expect(shows(fb, TEXT.continue, ITEM_SELECTED)).toBe(true);
    expect(shows(fb, TEXT.newGame, ITEM_IDLE)).toBe(true);
    expect(shows(fb, TEXT.options, ITEM_IDLE)).toBe(true);
    expect(shows(fb, TEXT.preview, ITEM_DISABLED)).toBe(true);
    expect(shows(fb, TEXT.comingSoon, ITEM_DISABLED)).toBe(true);
    items.forEach((item, n) => {
      if (n !== 1) expect(count(fb, ITEM_SELECTED, item.box), item.id).toBe(0);
    });
    expect(new Set([ITEM_SELECTED, ITEM_IDLE, ITEM_DISABLED, TEXT_INK]).size).toBe(4);
  });

  it('title without a save has no Continue', () => {
    const fb = frame();
    drawScreen(fb, ui('title', { hasSave: false }));
    expect(shows(fb, TEXT.continue, ITEM_IDLE) || shows(fb, TEXT.continue, ITEM_SELECTED)).toBe(false);
  });

  it('intro: clears to the background and draws every line of the page wrapped, Dąb included, and the prompt', () => {
    const fb = frame();
    const page = PROLOGUE[1]!;
    drawScreen(fb, ui('intro', { story: { run: { pages: [page], then: 'playing' }, page: 0 } }));
    expect(count(fb, VIEW_GREY) + count(fb, HUD_GREY)).toBe(0);
    for (const para of page.text) for (const line of wrapText(para, 280)) expect(shows(fb, line, TEXT_INK), line).toBe(true);
    expect(shows(fb, 'Dąb.', TEXT_INK)).toBe(true);
    expect(shows(fb, TEXT.pressAnyKey, ITEM_IDLE)).toBe(true);
  });

  for (const s of ['paused', 'dead', 'summary'] as const) {
    it(`${s}: dims the view rows only, then draws its text`, () => {
      const fb = frame();
      drawScreen(fb, ui(s), { summary: SUMMARY });
      expect(count(fb, VIEW_GREY)).toBe(0);
      expect(count(fb, HUD_GREY)).toBe(SCREEN_W * (SCREEN_H - VIEW_H));
      expect(fb.out[0]).toBe(dim(VIEW_GREY));
      expect(count(fb, dim(VIEW_GREY))).toBeGreaterThan(SCREEN_W * VIEW_H * 0.8);
    });
  }

  it('paused: header and the three items', () => {
    const fb = frame();
    drawScreen(fb, ui('paused'));
    expect(shows(fb, TEXT.paused, TEXT_INK, 2)).toBe(true);
    expect(shows(fb, TEXT.resume, ITEM_SELECTED)).toBe(true);
    expect(shows(fb, TEXT.options, ITEM_IDLE)).toBe(true);
    expect(shows(fb, TEXT.quit, ITEM_IDLE)).toBe(true);
  });

  it('dead: the death line', () => {
    const fb = frame();
    drawScreen(fb, ui('dead'));
    expect(shows(fb, TEXT.died, TEXT_INK)).toBe(true);
  });

  it('summary: header, level name and the summaryRows rows', () => {
    const fb = frame();
    drawScreen(fb, ui('summary'), { summary: SUMMARY });
    expect(shows(fb, TEXT.levelComplete, TEXT_INK, 2)).toBe(true);
    expect(shows(fb, 'Test Level', ITEM_IDLE)).toBe(true);
    expect(SUMMARY.rows.map((r) => r.value)).toEqual(['12:34', '3/7', '1/2']);
    for (const r of SUMMARY.rows) {
      expect(shows(fb, r.label, ITEM_IDLE), r.label).toBe(true);
      expect(shows(fb, r.value, TEXT_INK), r.value).toBe(true);
    }
    expect(shows(fb, TEXT.pressAnyKey, ITEM_IDLE)).toBe(true);
  });

  it('options: from the title it clears, from the pause it dims; labels and Back drawn', () => {
    const t = frame();
    drawScreen(t, ui('options', { optionsFrom: 'title' }));
    expect(count(t, VIEW_GREY) + count(t, HUD_GREY)).toBe(0);
    const p = frame();
    drawScreen(p, ui('options', { optionsFrom: 'paused' }));
    expect(count(p, VIEW_GREY)).toBe(0);
    expect(p.out[0]).toBe(dim(VIEW_GREY));
    for (const fb of [t, p]) {
      expect(shows(fb, TEXT.options, TEXT_INK, 2)).toBe(true);
      expect(shows(fb, TEXT.brightness, ITEM_SELECTED)).toBe(true);
      expect(shows(fb, TEXT.sensitivity, ITEM_IDLE)).toBe(true);
      expect(shows(fb, TEXT.volume, ITEM_IDLE)).toBe(true);
      expect(shows(fb, TEXT.back, ITEM_IDLE)).toBe(true);
    }
  });

  it('options: the slider fill grows with the value', () => {
    const [lo, hi] = OPTION_RANGES.gamma;
    const fills = [lo, 0.8, 1.0, 1.3, hi].map((gamma) => {
      const u = ui('options', { options: { ...DEFAULT_OPTIONS, gamma }, sel: 3 });
      const fb = frame();
      drawScreen(fb, u);
      return count(fb, SLIDER_FILL, layoutItems(u)[0]!.track!);
    });
    for (let i = 1; i < fills.length; i++) expect(fills[i]).toBeGreaterThan(fills[i - 1]!);
  });

  it('playing (no pointer lock): leaves the frame and draws the click-to-play line', () => {
    const fb = frame();
    drawScreen(fb, ui('playing'));
    expect(shows(fb, TEXT.clickToPlay, TEXT_INK)).toBe(true);
    expect(count(fb, VIEW_GREY)).toBeGreaterThan(SCREEN_W * VIEW_H * 0.9);
  });

  it('every string drawn lies wholly inside the framebuffer', () => {
    const cases: [Screen, Partial<UiState>][] = [
      ['title', {}], ['title', { hasSave: false }], ['intro', {}], ['playing', {}], ['paused', {}], ['dead', {}],
      ['summary', {}], ['options', {}], ['options', { optionsFrom: 'paused' }],
    ];
    for (const [s, over] of cases) {
      drawTextMock.mockClear();
      drawScreen(frame(), ui(s, over), { summary: SUMMARY });
      expect(drawTextMock.mock.calls.length, s).toBeGreaterThan(0);
      for (const [, x, y, str, , scale = 1] of drawTextMock.mock.calls) {
        expect(x, `${s}: ${str}`).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x + textWidth(str, scale), `${s}: ${str}`).toBeLessThanOrEqual(SCREEN_W);
        expect(y + (GLYPH_H + 1) * scale, `${s}: ${str}`).toBeLessThanOrEqual(s === 'title' || s === 'intro' || s === 'options' ? SCREEN_H : VIEW_H);
      }
    }
  });
});

describe('drawScreen: Tactical AI toggle and status', () => {
  const toggleOf = (u: UiState) => layoutItems(u).find((i) => i.id === 'tacticalAi')!;
  const statusRow = (u: UiState) => ({ x: 0, y: toggleOf(u).noteAt!.y, w: SCREEN_W, h: GLYPH_H + 1 });

  it('the toggle shows Off or On where the slider tracks are', () => {
    const off = frame();
    drawScreen(off, ui('options'));
    expect(shows(off, TEXT.tacticalAi, ITEM_IDLE)).toBe(true);
    expect(shows(off, TEXT.off, ITEM_IDLE)).toBe(true);
    const on = frame();
    drawScreen(on, ui('options', { options: { ...DEFAULT_OPTIONS, tacticalAi: true }, sel: 3 }));
    expect(shows(on, TEXT.tacticalAi, ITEM_SELECTED)).toBe(true);
    expect(shows(on, TEXT.on, ITEM_SELECTED)).toBe(true);
  });

  it('status line drawn for connected and absent for off', () => {
    const u = ui('options', { options: { ...DEFAULT_OPTIONS, tacticalAi: true } });
    const row = statusRow(u);
    const back = layoutItems(u).find((i) => i.id === 'back')!.box;
    expect(row.y >= toggleOf(u).box.y + toggleOf(u).box.h && row.y + row.h <= back.y).toBe(true);
    const ink = (info: ScreenInfo): number => {
      const fb = frame();
      drawScreen(fb, u, info);
      return count(fb, ITEM_DISABLED, row);
    };
    expect(ink({ tactics: 'connected' })).toBeGreaterThan(0);
    expect(ink({ tactics: 'off' })).toBe(0);
    expect(ink({})).toBe(0);
    const fb = frame();
    drawScreen(fb, u, { tactics: 'connected' });
    expect(shows(fb, TEXT.tacticsConnected, ITEM_DISABLED)).toBe(true);
  });

  it('every status text is ASCII, drawn on the options screen only and inside the framebuffer', () => {
    const texts = {
      checking: TEXT.tacticsChecking,
      connected: TEXT.tacticsConnected,
      noServer: TEXT.tacticsNoServer,
      denied: TEXT.tacticsDenied,
    };
    expect(Object.values(texts)).toEqual([
      'Looking for local AI',
      'Local AI connected',
      'No local AI server',
      'Browser blocked local access',
    ]);
    for (const [status, str] of Object.entries(texts)) {
      expect(/^[\x20-\x7e]+$/.test(str)).toBe(true);
      for (const from of ['title', 'paused'] as const) {
        drawTextMock.mockClear();
        const fb = frame();
        drawScreen(fb, ui('options', { optionsFrom: from }), { tactics: status as ScreenInfo['tactics'] });
        expect(shows(fb, str, ITEM_DISABLED), `${status} ${from}`).toBe(true);
        for (const [, x, , s, , scale = 1] of drawTextMock.mock.calls) {
          expect(x + textWidth(s, scale)).toBeLessThanOrEqual(SCREEN_W);
        }
      }
      const p = frame();
      drawScreen(p, ui('paused'), { tactics: status as ScreenInfo['tactics'] });
      expect(shows(p, str, ITEM_DISABLED)).toBe(false);
    }
  });
});

describe('wrapText', () => {
  it('breaks at spaces so every line fits and no word is lost', () => {
    for (const para of PROLOGUE.flatMap((p) => p.text)) {
      const lines = wrapText(para, 200);
      for (const l of lines) expect(textWidth(l)).toBeLessThanOrEqual(200);
      expect(lines.join(' ')).toBe(para);
    }
    expect(wrapText('short', 200)).toEqual(['short']);
  });
});

describe('drawScreen: Tactical AI toggle label (spec criterion 6)', () => {
  it('reads Off or On (local), and On (local) fits in the toggle row', () => {
    expect(TEXT.off).toBe('Off');
    expect(TEXT.on).toBe('On (local)');
    const u = ui('options', { options: { ...DEFAULT_OPTIONS, tacticalAi: true }, sel: 3 });
    const toggle = layoutItems(u).find((i) => i.id === 'tacticalAi')!;
    expect(toggle.valueAt!.x + textWidth(TEXT.on)).toBeLessThanOrEqual(toggle.box.x + toggle.box.w);
    const fb = frame();
    drawScreen(fb, u);
    expect(shows(fb, TEXT.on, ITEM_SELECTED)).toBe(true);
  });
});

describe('drawScreen: story pages', () => {
  const levels = Array.from({ length: 7 }, (_, i) => ({ ...BOSS_ARENA_LEVEL, id: `level${i + 1}` }));
  /** Every run of the campaign: New Game, the summaries of levels 1 to 6 and the epilogue. */
  const RUNS: StoryRun[] = [storyRuns(levels, null, null).newGame, ...levels.map((_, i) => storyRuns(levels, null, i).summary)];
  const PAGES = RUNS.flatMap((run) => run.pages.map((p, page) => ({ run, page, p })));

  it('all 13 pages: every line, hint and prompt inside the frame, no overlap', () => {
    expect(PAGES.map(({ p }) => p)).toEqual([...PROLOGUE, ...Object.values(LEVEL_PAGES), ...EPILOGUE]);
    expect(PAGES.length).toBe(13);
    for (const { run, page, p } of PAGES) {
      drawTextMock.mockClear();
      drawScreen(frame(), ui('intro', { story: { run, page } }));
      const drawn = drawTextMock.mock.calls.map(([, x, y, s, colour, scale = 1]) => ({ x, y, s, colour, scale }));
      const lines = p.text.flatMap((para) => wrapText(para, 280));
      const prompt = run.pages.length > 1 ? 'Any key: next    Esc: skip' : 'Press any key';
      // The text, then the hint, then the prompt, top to bottom, each string drawn once.
      expect(drawn.map((d) => d.s)).toEqual([...lines, ...(p.hint === undefined ? [] : [p.hint]), prompt]);
      drawn.forEach((d, n) => {
        const text = n < lines.length;
        expect(d.colour, d.s).toBe(text ? TEXT_INK : ITEM_IDLE);
        expect(d.scale, d.s).toBe(1);
        // The text keeps the 20 px margins of the 280 px column; the hint and the prompt are centred.
        expect(d.x, d.s).toBe(text ? 20 : (SCREEN_W - textWidth(d.s)) >> 1);
        expect(d.x + textWidth(d.s), d.s).toBeLessThanOrEqual(300);
        expect(d.y, d.s).toBeGreaterThanOrEqual(10);
        // GLYPH_H + 1 rows: descenders hang one row below the baseline.
        expect(d.y + GLYPH_H + 1, d.s).toBeLessThanOrEqual(SCREEN_H - 10);
        const above = drawn[n - 1];
        if (above) expect(d.y - (above.y + GLYPH_H + 1), `${above.s} / ${d.s}`).toBeGreaterThanOrEqual(text ? 1 : 5);
      });
      if (p.hint !== undefined) expect(drawn.at(-2)!.y).toBe(150);
    }
  });

  it('a hint is drawn dim and centred, apart from the text', () => {
    const page = LEVEL_PAGES.level1!;
    const fb = frame();
    drawScreen(fb, ui('intro', { story: { run: { pages: [page], then: 'playing' }, page: 0 } }));
    expect(shows(fb, page.hint!, ITEM_IDLE)).toBe(true);
    expect(shows(fb, page.hint!, TEXT_INK)).toBe(false);
  });
});
