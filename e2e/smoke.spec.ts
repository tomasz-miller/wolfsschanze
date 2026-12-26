import { expect, test, type Page } from '@playwright/test';

/** Framebuffer size (src/render/framebuffer.ts) and the view rows above the HUD bar (src/render/hud.ts, HUD_H 24). */
const W = 320;
const H = 184;
const VIEW_H = 160;

/** What the test reads from the view rows (0..159) of the canvas. */
interface Frame {
  /** Distinct RGB colours in the view rows. */
  distinct: number;
  /** Fraction of view pixels with any channel above NON_BLACK_LEVEL. */
  nonBlack: number;
  /** FNV-1a of the view rows' RGB bytes, to tell two still frames apart. */
  hash: number;
}

const NON_BLACK_LEVEL = 8;

/**
 * Screen criterion, from the pixels alone (no test hook in the game). Title and story pages clear the frame to SCREEN_BG
 * and draw flat text: measured 6 and 2 distinct colours, 3 on a page with a hint. The lit, dithered world at the level 1 start: 57 to 58, with about
 * 97% of the view non-black. Both screens are fully non-black (SCREEN_BG is a dark steel, not black), so the colour
 * count tells them apart and the non-black fraction catches a blank or unlit canvas.
 */
const WORLD_MIN_DISTINCT = 24;
const WORLD_MIN_NON_BLACK = 0.5;
/** How long a live frame may take to change its view rows; it changes within about 100 ms (see the stay below). */
const LIVE_TIMEOUT_MS = 2000;
const isWorld = (f: Frame): boolean => f.distinct >= WORLD_MIN_DISTINCT && f.nonBlack >= WORLD_MIN_NON_BLACK;

async function readFrame(page: Page): Promise<Frame> {
  return page.evaluate(
    ({ w, viewH, level }) => {
      const canvas = document.getElementById('game') as HTMLCanvasElement;
      const data = canvas.getContext('2d')!.getImageData(0, 0, w, viewH).data;
      const colours = new Set<number>();
      let lit = 0;
      let hash = 0x811c9dc5;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i]!;
        const g = data[i + 1]!;
        const b = data[i + 2]!;
        colours.add((r << 16) | (g << 8) | b);
        if (r > level || g > level || b > level) lit++;
        hash = Math.imul(hash ^ r, 0x01000193);
        hash = Math.imul(hash ^ g, 0x01000193);
        hash = Math.imul(hash ^ b, 0x01000193);
      }
      return { distinct: colours.size, nonBlack: lit / (w * viewH), hash: hash >>> 0 };
    },
    { w: W, viewH: VIEW_H, level: NON_BLACK_LEVEL },
  );
}

/** A story page takes only a fresh key at least ANY_KEY_GUARD_SEC (src/ui/menu.ts, 0.5 s) after it appeared. */
const GUARD_MS = 500;

/**
 * Waits until the guard of the page now on screen is over, on the clock the game times it with (performance.now). The
 * page appeared before this call, when its key was handled, so the wait never ends too early on a slow machine.
 */
async function guardOver(page: Page): Promise<void> {
  const shown = await page.evaluate(() => performance.now());
  await page.waitForFunction((t) => performance.now() > t, shown + GUARD_MS);
}

/** The console and page errors of `page`, collected from now on. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  return errors;
}

/** Presses `key` and waits for the still screen it leads to: drawn, not the world, and unlike every one in `seen`. */
async function nextStill(page: Page, key: string, seen: number[]): Promise<void> {
  await page.keyboard.press(key);
  await expect.poll(async () => seen.includes((await readFrame(page)).hash)).toBe(false);
  const f = await readFrame(page);
  expect(isWorld(f)).toBe(false);
  expect(f.nonBlack).toBeGreaterThan(WORLD_MIN_NON_BLACK);
  seen.push(f.hash);
}

test('smoke: menu → New Game → 4 story pages → playing, canvas non-black and live, no console errors for 5 s', async ({ page }) => {
  const errors = collectErrors(page);

  await page.goto('/');
  const canvas = page.locator('#game');
  await expect(canvas).toHaveJSProperty('width', W);
  await expect(canvas).toHaveJSProperty('height', H);

  // Title: drawn (non-black) but not the world. A fresh context has no save, so New Game is the selected first item.
  await expect.poll(async () => (await readFrame(page)).nonBlack).toBeGreaterThan(WORLD_MIN_NON_BLACK);
  const title = await readFrame(page);
  expect(isWorld(title)).toBe(false);

  // New Game → the prologue's 3 pages and the page of level 1, one key each: four more still screens, all different.
  const seen = [title.hash];
  await nextStill(page, 'Enter', seen);
  for (let n = 1; n < 4; n++) {
    await guardOver(page);
    await nextStill(page, 'Enter', seen);
  }
  await guardOver(page);
  await page.keyboard.press('Enter');
  await expect.poll(async () => isWorld(await readFrame(page))).toBe(true);
  const first = await readFrame(page);

  // Stay in play for 5 s. Headless Chromium refuses the pointer lock, so this is unlocked play: the live world frame
  // plus "Click to play", the sim paused; with the lock granted the same criterion holds. The frame must stay live at
  // both ends of the stay: even with the sim paused, every lamp's intensity steps 14 times a second on render time
  // (flick, render/lighting.ts; steady lamps by up to 2.5%), and at the level 1 start that changes the view rows'
  // hash between any two samples 100 ms apart (measured: 50 distinct in 50). A frozen frame never changes.
  await expect.poll(async () => (await readFrame(page)).hash, { timeout: LIVE_TIMEOUT_MS }).not.toBe(first.hash);
  await page.waitForTimeout(5000);
  const later = await readFrame(page);
  expect(isWorld(later)).toBe(true);
  await expect.poll(async () => (await readFrame(page)).hash, { timeout: LIVE_TIMEOUT_MS }).not.toBe(later.hash);
  expect(errors).toEqual([]);
});

test('smoke: Esc on the first story page skips the rest and plays', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await expect.poll(async () => (await readFrame(page)).nonBlack).toBeGreaterThan(WORLD_MIN_NON_BLACK);
  await nextStill(page, 'Enter', [(await readFrame(page)).hash]);
  await guardOver(page);
  await page.keyboard.press('Escape');
  await expect.poll(async () => isWorld(await readFrame(page))).toBe(true);
  expect(errors).toEqual([]);
});
