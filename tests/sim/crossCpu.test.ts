import { afterEach, describe, expect, it } from 'vitest';
import { BOSS_ARENA_LEVEL } from '../../src/level/levels/bossArena';
import { hashWorld } from '../../src/sim/hash';
import { DEFAULT_LOADOUT, IDLE } from '../../src/sim/world';
import { runBossFight, runRatzenhuberFight, runVanilla } from './vanillaRun';

/**
 * V8's Math.sin, Math.cos and Math.atan2 may differ in the last bit between CPUs (seen: arm64 and x64, the same Node),
 * and one such bit in a position changes hashWorld. The sim uses src/core/trig.ts instead. Here the native functions
 * err by about one bit, as another CPU's would.
 */
const NATIVE = { sin: Math.sin, cos: Math.cos, atan2: Math.atan2 };
const OFF = 1 + Number.EPSILON;

function otherCpu(): void {
  Math.sin = (x) => NATIVE.sin(x) * OFF;
  Math.cos = (x) => NATIVE.cos(x) * OFF;
  Math.atan2 = (y, x) => NATIVE.atan2(y, x) * OFF;
}

afterEach(() => {
  Object.assign(Math, NATIVE);
});

// tsconfig has no Node types: load node:fs the way tests/console/layout.test.ts does.
const NODE_FS = 'node:fs';
interface Fs {
  readFileSync(path: URL, encoding: 'utf8'): string;
  readdirSync(path: URL, options: { recursive: true; encoding: 'utf8' }): string[];
}

/** 20 s against the active boss and his dogs, the player turning and walking all the time. */
function bossFightHash(): string {
  const w = runBossFight(BOSS_ARENA_LEVEL, {
    seed: 5,
    loadout: DEFAULT_LOADOUT,
    player: { x: 6.5, y: 4.5 },
    god: true,
    ticks: 1200,
    command: (_, t) => ({ ...IDLE, forward: t % 120 < 60 ? 1 : -1, turn: 0.013 }),
  });
  return hashWorld(w);
}

describe('the sim plays the same on every CPU', () => {
  it.each(['level1', 'test'] as const)('vanilla %s run: the same hash with another native trigonometry', (which) => {
    const plain = hashWorld(runVanilla(which).world);
    otherCpu();
    expect(hashWorld(runVanilla(which).world)).toBe(plain);
  });

  it('boss fight: the same hash with another native trigonometry', () => {
    const plain = bossFightHash();
    otherCpu();
    expect(bossFightHash()).toBe(plain);
  });

  it('the pinned Ratzenhuber fight: the same hash with another native trigonometry', () => {
    const plain = hashWorld(runRatzenhuberFight());
    otherCpu();
    expect(hashWorld(runRatzenhuberFight())).toBe(plain);
  });

  // Math.hypot is a known exception: the same on every CPU in V8, but Firefox rounds it differently.
  it('no file in src/sim, src/level or src/core calls native trigonometry, exp, log or pow', async () => {
    const fs = (await import(/* @vite-ignore */ NODE_FS)) as Fs;
    const offenders: string[] = [];
    let files = 0;
    for (const dir of ['sim', 'level', 'core']) {
      const root = new URL(`../../src/${dir}/`, import.meta.url);
      for (const f of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
        if (!f.endsWith('.ts')) continue;
        files++;
        // Comments may name them.
        const code = fs.readFileSync(new URL(f, root), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
        if (/\bMath\.(sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|exp|expm1|log|log2|log10|log1p|pow|cbrt)\b/.test(code)) offenders.push(`${dir}/${f}`);
      }
    }
    expect(files).toBeGreaterThan(20);
    expect(offenders).toEqual([]);
  });
});
