import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioSink, SfxId } from '../../src/audio/audioSystem';
import { DOOR_MUFFLE, ENEMY_STEP_RANGE, createEnemySteps } from '../../src/audio/enemySteps';
import { RECIPES } from '../../src/audio/sfx';
import { parseLevel } from '../../src/level/parse';
import type { EnemyKind, LevelObject } from '../../src/level/types';
import { flood } from '../../src/sim/flood';
import { hashWorld } from '../../src/sim/hash';
import { DOOR_PASSABLE_OPEN } from '../../src/sim/tuning';
import type { Enemy, World } from '../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../src/sim/world';

// The real flood, counted.
vi.mock('../../src/sim/flood', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/sim/flood')>();
  return { ...real, flood: vi.fn(real.flood) };
});
const floodMock = vi.mocked(flood);

interface Played {
  id: SfxId;
  gain: number;
  pan: number;
}

function fakeSink(): AudioSink & { plays: Played[] } {
  const plays: Played[] = [];
  return {
    plays,
    play: (id, gain, pan) => void plays.push({ id, gain, pan }),
    playSample: () => undefined,
    loop: () => undefined,
    setVolume: () => undefined,
    unlock: () => undefined,
  };
}

const HALL = ['############', '#..........#', '#..........#', '#..........#', '############'];
/** Two rooms joined by an unlocked door at (6,2). */
const ROOMS = ['#############', '#.....#.....#', '#.....D.....#', '#.....#.....#', '#############'];
/** Three rooms in a row, doors at (3,1) and (6,1). */
const TWO_DOORS = ['##########', '#..D..D..#', '##########'];
/** The same two rooms with no door at all. */
const WALLED = ['#############', '#.....#.....#', '#.....#.....#', '#.....#.....#', '#############'];
/** A 20-tile corridor. */
const LONG = ['######################', '#....................#', '######################'];
/** (1,1) and (1,3) are 2 tiles apart in a straight line, 14 steps along the corridor. */
const U_TURN = ['#########', '#.......#', '#######.#', '#.......#', '#########'];
/** The same shape, short: (1,1) and (1,3) are 2 tiles apart, 6 steps round the corner. */
const CORNER = ['#####', '#...#', '###.#', '#...#', '#####'];

const enemy = (kind: EnemyKind, x: number, y: number): LevelObject => ({ type: 'enemy', kind, x, y, facing: 'E' });

function mk(grid: string[], objects: LevelObject[], player = { x: 1, y: 2 }): World {
  return createWorld(parseLevel({ id: 't', name: 'T', grid, objects, player: { ...player, facing: 'E' } }), 5, DEFAULT_LOADOUT);
}

/** Lets `steps` meet every enemy, then adds `dist` tiles to the enemy's walk and returns what the next update plays. */
function walkOn(w: World, e: Enemy, dist = 0.7): Played[] {
  const steps = createEnemySteps();
  const sink = fakeSink();
  steps.update(w, sink);
  expect(sink.plays).toEqual([]);
  e.walk += dist;
  steps.update(w, sink);
  return sink.plays;
}

const gainAt = (d: number): number => 1 / (1 + 0.15 * d);

describe('enemy footsteps', () => {
  it('a walking guard sounds every 0.55 tiles', () => {
    const w = mk(
      HALL,
      [{ type: 'enemy', kind: 'guard', x: 2.5, y: 3.5, facing: 'E', patrol: [{ x: 2, y: 3 }, { x: 10, y: 3 }] }],
      { x: 1, y: 1 },
    );
    const e = w.enemies[0]!;
    const steps = createEnemySteps();
    const sink = fakeSink();
    const at: number[] = [];
    for (let i = 0; i < 200; i++) {
      step(w, IDLE);
      takeEvents(w);
      const before = sink.plays.length;
      steps.update(w, sink);
      expect(sink.plays.length - before).toBeLessThanOrEqual(1);
      if (sink.plays.length > before) at.push(e.walk);
    }
    expect(e.walk).toBeGreaterThan(3);
    expect(at).toHaveLength(Math.floor(e.walk / 0.55));
    // Each one on the tick that crossed the next multiple of the stride.
    at.forEach((walk, i) => {
      expect(walk).toBeGreaterThanOrEqual((i + 1) * 0.55);
      expect(walk).toBeLessThan((i + 1) * 0.55 + 0.05);
    });
    expect(new Set(sink.plays.map((p) => p.id))).toEqual(new Set(['enemyStep']));
  });

  it('every kind has its stride, gain and sound', () => {
    const table = [
      ['guard', 0.55, 0.8, 'enemyStep'],
      ['soldier', 0.55, 1, 'enemyStep'],
      ['officer', 0.55, 0.9, 'enemyStep'],
      ['boss', 0.6, 1.1, 'enemyStep'],
      ['dog', 0.45, 0.5, 'pawStep'],
    ] as const;
    for (const [kind, stride, gain, id] of table) {
      const w = mk(HALL, [enemy('guard', 5.5, 2.5)]);
      const e = w.enemies[0]!;
      e.kind = kind;
      expect(walkOn(w, e, stride - 0.01)).toEqual([]);
      e.walk = 0;
      const plays = walkOn(w, e, stride + 0.01);
      expect(plays.map((p) => p.id)).toEqual([id]);
      expect(plays[0]!.gain).toBeCloseTo(gain * gainAt(4), 6);
    }
  });

  it('a standing or dead enemy is silent', () => {
    const w = mk(HALL, [enemy('guard', 5.5, 2.5)]);
    const e = w.enemies[0]!;
    const steps = createEnemySteps();
    const sink = fakeSink();
    e.walk = 1.09;
    for (let i = 0; i < 60; i++) steps.update(w, sink);
    expect(sink.plays).toEqual([]);
    e.walk = 1.2;
    e.state = 'dead';
    steps.update(w, sink);
    expect(sink.plays).toEqual([]);
  });

  it('a jump in walk plays one step, a lower walk none, and neither leaves a debt', () => {
    const w = mk(HALL, [enemy('guard', 5.5, 2.5)]);
    const e = w.enemies[0]!;
    const steps = createEnemySteps();
    const sink = fakeSink();
    steps.update(w, sink);
    e.walk = 10 * 0.55 + 0.1;
    steps.update(w, sink);
    steps.update(w, sink);
    expect(sink.plays).toHaveLength(1);
    e.walk = 0.1;
    steps.update(w, sink);
    steps.update(w, sink);
    expect(sink.plays).toHaveLength(1);
    e.walk = 0.6;
    steps.update(w, sink);
    expect(sink.plays).toHaveLength(2);
  });

  it('an enemy released later owes no step for what it walked before', () => {
    const w = mk(HALL, [enemy('guard', 5.5, 2.5), enemy('dog', 7.5, 2.5)]);
    const dog = w.enemies.pop()!;
    const steps = createEnemySteps();
    const sink = fakeSink();
    steps.update(w, sink);
    dog.walk = 3;
    w.enemies.push(dog);
    steps.update(w, sink);
    expect(sink.plays).toEqual([]);
    dog.walk += 0.45;
    steps.update(w, sink);
    expect(sink.plays.map((p) => p.id)).toEqual(['pawStep']);
  });

  it('pan follows the side he is on', () => {
    // Facing east, screen right is south (+y).
    const left = mk(HALL, [enemy('guard', 4.5, 1.5)], { x: 4, y: 2 });
    const right = mk(HALL, [enemy('guard', 4.5, 3.5)], { x: 4, y: 2 });
    const ahead = mk(HALL, [enemy('guard', 8.5, 2.5)], { x: 4, y: 2 });
    expect(walkOn(left, left.enemies[0]!)[0]!.pan).toBeCloseTo(-1, 6);
    expect(walkOn(right, right.enemies[0]!)[0]!.pan).toBeCloseTo(1, 6);
    expect(walkOn(ahead, ahead.enemies[0]!)[0]!.pan).toBeCloseTo(0, 6);
  });

  it('a closed door makes him quieter, an open one does not', () => {
    expect(DOOR_MUFFLE).toBe(0.35);
    const w = mk(ROOMS, [enemy('guard', 8.5, 2.5)]);
    const e = w.enemies[0]!;
    const d = w.doors[0]!;
    const clear = 0.8 * gainAt(7);
    const gain = (): number => {
      const plays = walkOn(w, e);
      expect(plays).toHaveLength(1);
      return plays[0]!.gain;
    };
    expect(gain()).toBeCloseTo(clear * DOOR_MUFFLE, 6);
    d.state = 'open';
    d.open = 1;
    expect(gain()).toBeCloseTo(clear, 6);
    d.state = 'closing';
    expect(gain()).toBeCloseTo(clear * DOOR_MUFFLE, 6);
    d.state = 'closed';
    d.open = 0;
    d.lock = 'brass';
    expect(gain()).toBeCloseTo(clear * DOOR_MUFFLE, 6);
  });

  it('an opening door muffles until it is passable', () => {
    const w = mk(ROOMS, [enemy('guard', 8.5, 2.5)]);
    const d = w.doors[0]!;
    d.state = 'opening';
    for (const [open, factor] of [[0, DOOR_MUFFLE], [DOOR_PASSABLE_OPEN - 0.01, DOOR_MUFFLE], [DOOR_PASSABLE_OPEN, 1]] as const) {
      d.open = open;
      expect(walkOn(w, w.enemies[0]!).map((p) => p.gain), `open ${open}`).toEqual([expect.closeTo(0.8 * gainAt(7) * factor, 6)]);
    }
  });

  it('round a corner the gain falls with the straight distance, not with the way', () => {
    const w = mk(CORNER, [enemy('guard', 1.5, 3.5)], { x: 1, y: 1 });
    expect(walkOn(w, w.enemies[0]!).map((p) => p.gain)).toEqual([expect.closeTo(0.8 * gainAt(2), 6)]);
  });

  it('two closed doors muffle once, and only the enemy behind them', () => {
    const w = mk(TWO_DOORS, [enemy('guard', 8.5, 1.5), enemy('guard', 2.5, 1.5)], { x: 1, y: 1 });
    const steps = createEnemySteps();
    const sink = fakeSink();
    steps.update(w, sink);
    for (const e of w.enemies) e.walk += 0.6;
    steps.update(w, sink);
    expect(sink.plays).toHaveLength(2);
    expect(sink.plays[0]!.gain).toBeCloseTo(0.8 * gainAt(7) * DOOR_MUFFLE, 6);
    expect(sink.plays[1]!.gain).toBeCloseTo(0.8 * gainAt(1), 6);
  });

  it('behind solid wall with no way round: silence', () => {
    const w = mk(WALLED, [enemy('guard', 8.5, 2.5)]);
    expect(walkOn(w, w.enemies[0]!)).toEqual([]);
  });

  it('a secret wall stops the sound', () => {
    const w = mk(['###########', '#..P.....##', '###########'], [enemy('guard', 7.5, 1.5)], { x: 1, y: 1 });
    expect(w.pushwalls).toHaveLength(1);
    expect(walkOn(w, w.enemies[0]!)).toEqual([]);
  });

  it('beyond 12 steps: silence', () => {
    expect(ENEMY_STEP_RANGE).toBe(12);
    const near = mk(LONG, [enemy('guard', 13.5, 1.5)], { x: 1, y: 1 });
    const far = mk(LONG, [enemy('guard', 14.5, 1.5)], { x: 1, y: 1 });
    expect(walkOn(near, near.enemies[0]!)).toHaveLength(1);
    expect(walkOn(far, far.enemies[0]!)).toEqual([]);
    // Counted along the way the sound takes, not in a straight line.
    const round = mk(U_TURN, [enemy('guard', 1.5, 3.5)], { x: 1, y: 1 });
    expect(walkOn(round, round.enemies[0]!)).toEqual([]);
  });

  it('floods only when it must: never without a step, once for an open way, twice for a shut one', () => {
    const w = mk(ROOMS, [enemy('guard', 4.5, 2.5), enemy('guard', 8.5, 2.5)]);
    const [near, behind] = w.enemies as [Enemy, Enemy];
    const steps = createEnemySteps();
    /** Floods of one update after `who` walked a stride each. */
    const floods = (...who: Enemy[]): number => {
      for (const e of who) e.walk += 0.56;
      floodMock.mockClear();
      steps.update(w, fakeSink());
      return floodMock.mock.calls.length;
    };
    expect(floods()).toBe(0);
    expect(floods()).toBe(0);
    expect(floods(near)).toBe(1);
    expect(floods(behind)).toBe(2);
    expect(floods(near, behind)).toBe(2);
  });

  it('no flood for a step too far away to be reached, and it is not owed later', () => {
    // 13 tiles along the corridor, and 7 + 6 across a hall.
    const wide = ['##########', ...Array.from({ length: 8 }, () => '#........#'), '##########'];
    for (const [grid, x, y] of [[LONG, 14.5, 1.5], [wide, 8.5, 7.5]] as const) {
      const w = mk(grid, [enemy('guard', x, y)], { x: 1, y: 1 });
      const e = w.enemies[0]!;
      const steps = createEnemySteps();
      const sink = fakeSink();
      // Met one tile nearer, in range, so a stride that went unremembered would sound on his return.
      e.pos.x -= 1;
      steps.update(w, sink);
      e.pos.x += 1;
      e.walk += 0.6;
      floodMock.mockClear();
      steps.update(w, sink);
      expect(floodMock).not.toHaveBeenCalled();
      e.pos.x -= 1;
      steps.update(w, sink);
      expect(sink.plays).toEqual([]);
      e.walk += 0.6;
      steps.update(w, sink);
      expect(sink.plays).toHaveLength(1);
      expect(floodMock).toHaveBeenCalledTimes(1);
    }
  });

  it('after reset no step is owed', () => {
    const w = mk(HALL, [enemy('guard', 5.5, 2.5)]);
    const e = w.enemies[0]!;
    const steps = createEnemySteps();
    const sink = fakeSink();
    e.walk = 0.5;
    steps.update(w, sink);
    steps.reset();
    e.walk = 2;
    steps.update(w, sink);
    expect(sink.plays).toEqual([]);
    e.walk = 2.3; // the next multiple, 2.2
    steps.update(w, sink);
    expect(sink.plays).toHaveLength(1);
    // The same ids in another world owe nothing either, even without a reset.
    const next = mk(HALL, [enemy('guard', 5.5, 2.5)]);
    next.enemies[0]!.walk = 9;
    steps.update(next, sink);
    expect(sink.plays).toHaveLength(1);
  });

  it('update leaves hashWorld unchanged', () => {
    const w = mk(ROOMS, [enemy('guard', 8.5, 2.5), enemy('dog', 4.5, 2.5)]);
    const steps = createEnemySteps();
    const sink = fakeSink();
    steps.update(w, sink);
    for (const e of w.enemies) e.walk += 0.6;
    const before = hashWorld(w);
    steps.update(w, sink);
    expect(sink.plays).toHaveLength(2);
    expect(hashWorld(w)).toBe(before);
    expect(w.events).toEqual([]);
  });
});

describe('enemy step recipes', () => {
  afterEach(() => void vi.restoreAllMocks());

  /** Records every oscillator's type and every value put on an oscillator's or a filter's frequency. */
  function record(id: SfxId): { types: string[]; freqs: number[][]; stops: number[] } {
    const types: string[] = [];
    const freqs: number[][] = [];
    const stops: number[] = [];
    const param = (log: number[] = []) => ({
      set value(v: number) {
        log.push(v);
      },
      setValueAtTime: (v: number) => void log.push(v),
      linearRampToValueAtTime: (v: number) => void log.push(v),
      exponentialRampToValueAtTime: (v: number) => void log.push(v),
    });
    const node = (extra: object = {}) => ({
      gain: param(),
      Q: param(),
      connect: (to: unknown) => to,
      start: () => undefined,
      stop: (t: number) => void stops.push(t),
      ...extra,
    });
    const pitched = () => {
      const log: number[] = [];
      freqs.push(log);
      return { frequency: param(log) };
    };
    const ctx = {
      sampleRate: 8000,
      createGain: () => node(),
      createBiquadFilter: () => node(pitched()),
      createOscillator: () => {
        const o = node(pitched());
        // Defined on the object itself: spreading it through node() would drop the setter.
        Object.defineProperty(o, 'type', { set: (v: string) => void types.push(v) });
        return o;
      },
      createBufferSource: () => node({ buffer: null }),
      createBuffer: (_c: number, len: number, rate: number) => ({ duration: len / rate, getChannelData: () => new Float32Array(len) }),
    };
    RECIPES[id](ctx as unknown as BaseAudioContext, node() as unknown as AudioNode, 0);
    return { types, freqs, stops };
  }

  it.each(['enemyStep', 'pawStep'] as const)('%s is short, has no saw or square and no pitch glide', (id) => {
    for (let i = 0; i < 20; i++) {
      const r = record(id);
      expect(r.types.filter((t) => t !== 'sine' && t !== 'triangle')).toEqual([]);
      expect(r.freqs.length).toBeGreaterThan(0);
      for (const f of r.freqs) expect(f).toHaveLength(1);
      expect(Math.max(...r.stops)).toBeLessThan(0.2);
    }
  });

  it.each(['enemyStep', 'pawStep'] as const)('%s has no frequency below 150 Hz, at either end of its jitter', (id) => {
    for (const random of [0, 0.5, 1 - 2 ** -53]) {
      vi.spyOn(Math, 'random').mockReturnValue(random);
      expect(Math.min(...record(id).freqs.flat()), `random ${random}`).toBeGreaterThanOrEqual(150);
    }
  });

  it('two steps in a row differ slightly', () => {
    for (const id of ['enemyStep', 'pawStep'] as const) expect(record(id).freqs).not.toEqual(record(id).freqs);
  });
});
