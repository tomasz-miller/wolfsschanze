import { describe, expect, it } from 'vitest';
import { GLYPH_H, GLYPH_W, drawText } from '../../src/render/font';
import { SCREEN_H, SCREEN_W, createFramebuffer } from '../../src/render/framebuffer';
import { wrapText } from '../../src/render/screens';
import { EPILOGUE, LEVEL_PAGES, PROLOGUE, type StoryPage } from '../../src/ui/story';

const ALL: readonly StoryPage[] = [...PROLOGUE, ...Object.values(LEVEL_PAGES), ...EPILOGUE];

/** The pixels `s` sets, as `x,y` relative to its top-left. */
function inked(s: string): string[] {
  const fb = createFramebuffer(SCREEN_W, SCREEN_H);
  drawText(fb, 10, 10, s, 0xffffffff);
  const out: string[] = [];
  fb.out.forEach((v, i) => {
    if (v !== 0) out.push(`${(i % SCREEN_W) - 10},${Math.floor(i / SCREEN_W) - 10}`);
  });
  return out;
}

describe('campaign story pages', () => {
  it('prologue 3, levels 7, epilogue 2 + dedication', () => {
    expect(PROLOGUE.length).toBe(3);
    expect(Object.keys(LEVEL_PAGES)).toEqual(['level1', 'level2', 'level3', 'level4', 'level5', 'level6', 'level7']);
    expect(EPILOGUE.length).toBe(3);
    expect(EPILOGUE[2]!.text[0]).toMatch(/^Roman Mielnik, called Dąb, was a soldier of the Home Army\./);
    for (const page of ALL) {
      expect(page.text.length).toBeGreaterThan(0);
      for (const para of page.text) expect(para).toMatch(/^\S.*\S$/);
    }
  });

  it('every character has a glyph', () => {
    const chars = new Set(ALL.flatMap((p) => [...p.text, p.hint ?? '']).join(''));
    chars.delete(' ');
    for (const ch of chars) expect(inked(ch).length, `glyph for ${JSON.stringify(ch)}`).toBeGreaterThan(0);
  });

  it('every page fits', () => {
    for (const page of ALL) {
      const lines = page.text.flatMap((p) => wrapText(p, 280));
      expect(lines.length, page.text[0]).toBeLessThanOrEqual(12);
      for (const line of lines) expect(line.length, line).toBeLessThanOrEqual(46);
      expect(page.text.join('').length, page.text[0]).toBeLessThanOrEqual(470);
      if (page.hint !== undefined) expect(wrapText(page.hint, 280)).toEqual([page.hint]);
    }
  });

  it('only levels 1 and 5 have a hint', () => {
    expect(ALL.filter((p) => p.hint !== undefined)).toEqual([LEVEL_PAGES.level1, LEVEL_PAGES.level5]);
  });

  it('"ó" is an "o" with a mark above it, inside its own cell', () => {
    const o = inked('o');
    const acute = inked('ó');
    expect(acute.length).toBeGreaterThan(o.length);
    expect(acute).toEqual(expect.arrayContaining(o));
    const top = Math.min(...o.map((p) => Number(p.split(',')[1])));
    for (const p of acute) {
      const [x, y] = p.split(',').map(Number) as [number, number];
      expect(x >= 0 && x < GLYPH_W && y >= 0 && y < GLYPH_H).toBe(true);
      if (!o.includes(p)) expect(y).toBeLessThan(top);
    }
  });
});
