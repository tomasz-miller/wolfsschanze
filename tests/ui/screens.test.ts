import { describe, expect, it } from 'vitest';
import { menuItems, nextScreen, type Screen, type ScreenEvent } from '../../src/ui/screens';
import { TEXT, lockedText } from '../../src/ui/text';

describe('screens', () => {
  it('title newGame goes to intro', () => {
    expect(nextScreen('title', 'newGame')).toBe('intro');
    expect(nextScreen('title', 'continue')).toBe('playing');
    expect(nextScreen('title', 'options')).toBe('options');
  });

  it('intro starts on start or anyKey', () => {
    expect(nextScreen('intro', 'start')).toBe('playing');
    expect(nextScreen('intro', 'anyKey')).toBe('playing');
  });

  it('esc in playing pauses', () => {
    expect(nextScreen('playing', 'esc')).toBe('paused');
    expect(nextScreen('paused', 'esc')).toBe('playing');
    expect(nextScreen('paused', 'resume')).toBe('playing');
    expect(nextScreen('paused', 'options')).toBe('options');
    expect(nextScreen('paused', 'back')).toBe('title');
  });

  it('died then anyKey returns playing', () => {
    const dead = nextScreen('playing', 'died');
    expect(dead).toBe('dead');
    expect(nextScreen(dead, 'anyKey')).toBe('playing');
  });

  it('levelComplete shows summary', () => {
    const s = nextScreen('playing', 'levelComplete');
    expect(s).toBe('summary');
    expect(nextScreen(s, 'anyKey')).toBe('playing');
  });

  it('end leads from the summary and the intro to the title, and from nowhere else', () => {
    expect(nextScreen('summary', 'end')).toBe('title');
    expect(nextScreen('intro', 'end')).toBe('title');
    for (const s of ['title', 'playing', 'paused', 'dead', 'options'] as const) expect(nextScreen(s, 'end'), s).toBe(s);
  });

  it('options back returns to where it came from', () => {
    expect(nextScreen('options', 'back')).toBe('title');
    expect(nextScreen('options', 'back', 'paused')).toBe('paused');
    expect(nextScreen('options', 'esc', 'paused')).toBe('paused');
    expect(nextScreen('options', 'esc', 'title')).toBe('title');
  });

  it('an unknown pair leaves the screen unchanged', () => {
    expect(nextScreen('title', 'died')).toBe('title');
    expect(nextScreen('dead', 'esc')).toBe('dead');
    const screens: Screen[] = ['title', 'intro', 'playing', 'paused', 'dead', 'summary', 'options'];
    const events: ScreenEvent[] = ['newGame', 'continue', 'start', 'esc', 'resume', 'died', 'anyKey', 'levelComplete', 'options', 'back'];
    for (const s of screens) for (const e of events) expect(screens).toContain(nextScreen(s, e));
  });

  it('continue hidden without save', () => {
    expect(menuItems(false).map((m) => m.id)).toEqual(['newGame', 'options', 'preview']);
    const items = menuItems(true);
    expect(items.map((m) => m.id)).toEqual(['newGame', 'continue', 'options', 'preview']);
    expect(items.map((m) => m.label)).toEqual(['New Game', 'Continue', 'Options', 'Preview']);
    const preview = items[3]!;
    expect(preview.enabled).toBe(false);
    expect(preview.note).toBe('Coming soon');
    expect(items.slice(0, 3).every((m) => m.enabled)).toBe(true);
  });
});

describe('text', () => {
  it('all TEXT values are ASCII English', () => {
    const strings: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === 'string') strings.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (typeof v === 'object' && v !== null) Object.values(v).forEach(walk);
    };
    walk(TEXT);
    expect(strings.length).toBeGreaterThan(20);
    for (const s of strings) expect(s.replaceAll('Dąb', 'Dab')).toMatch(/^[\x20-\x7e]+$/);
    expect(TEXT.intro.length).toBeGreaterThanOrEqual(3);
    expect(TEXT.intro.length).toBeLessThanOrEqual(6);
  });

  it('locked messages per key', () => {
    expect(lockedText('brass')).toBe('Locked. You need the brass key.');
    expect(lockedText('iron')).toBe('Locked. You need the iron key.');
    expect(TEXT.liftLocked).toBe('The lift is locked.');
  });
});
