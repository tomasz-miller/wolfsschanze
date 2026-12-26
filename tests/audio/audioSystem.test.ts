import { afterEach, describe, expect, it } from 'vitest';
import {
  SNEAK_STEP_GAIN,
  STEP_DISTANCE,
  createFootsteps,
  createWebAudioSink,
  DYING_RATE_MAX,
  DYING_RATE_MIN,
  routeEvents,
  type AudioSink,
  type SampleId,
  type SfxId,
} from '../../src/audio/audioSystem';
import { RECIPES } from '../../src/audio/sfx';
import { noiseOffset } from '../../src/audio/synth';
import { TEST_LEVEL } from '../../src/level/levels';
import { parseLevel } from '../../src/level/parse';
import { DEFAULT_LOADOUT, createWorld, step } from '../../src/sim/world';
import type { Command, SimEvent, World } from '../../src/sim/types';

interface Played {
  id: SfxId;
  gain: number;
  pan: number;
}

interface PlayedSample {
  id: SampleId;
  gain: number;
  pan: number;
  rate: number;
  fallback: SfxId;
}

function fakeSink(): AudioSink & { plays: Played[]; samples: PlayedSample[]; loops: { id: 'siren'; on: boolean }[] } {
  const plays: Played[] = [];
  const samples: PlayedSample[] = [];
  const loops: { id: 'siren'; on: boolean }[] = [];
  return {
    plays,
    samples,
    loops,
    play: (id, gain, pan) => void plays.push({ id, gain, pan }),
    playSample: (id, gain, pan, rate, fallback) => void samples.push({ id, gain, pan, rate, fallback }),
    loop: (id, on) => void loops.push({ id, on }),
    setVolume: () => undefined,
    unlock: () => undefined,
  };
}

function newWorld(): World {
  return createWorld(parseLevel(TEST_LEVEL), 1, DEFAULT_LOADOUT);
}

const WALK: Command = { forward: 1, strafe: 0, turn: 0, fire: false, use: false };
const IDLE_CMD: Command = { forward: 0, strafe: 0, turn: 0, fire: false, use: false };

describe('audio routing', () => {
  it('shot routes to weapon sfx', () => {
    const w = newWorld();
    const sink = fakeSink();
    const ev: SimEvent[] = [{ t: 'shot', by: 'player', weapon: 'pistol', pos: { ...w.player.pos } }];
    routeEvents(ev, w, sink);
    expect(sink.plays.map((p) => p.id)).toEqual(['pistol']);
  });

  it('knife plays knife not shot', () => {
    const w = newWorld();
    const sink = fakeSink();
    routeEvents([{ t: 'shot', by: 'player', weapon: 'knife', pos: { ...w.player.pos } }], w, sink);
    expect(sink.plays.map((p) => p.id)).toEqual(['knife']);
  });

  it('far event quieter', () => {
    const w = newWorld();
    const sink = fakeSink();
    const p = w.player.pos;
    routeEvents([{ t: 'shot', by: 'player', weapon: 'pistol', pos: { x: p.x + 1, y: p.y } }], w, sink);
    routeEvents([{ t: 'shot', by: 'player', weapon: 'pistol', pos: { x: p.x + 10, y: p.y } }], w, sink);
    const [near, far] = sink.plays;
    expect(near!.gain).toBeCloseTo(1 / 1.15, 6);
    expect(far!.gain).toBeCloseTo(1 / 2.5, 6);
    expect(far!.gain).toBeLessThan(near!.gain);
  });

  it('left source pans left', () => {
    const w = newWorld();
    w.player.angle = 0; // facing east, screen right = south (+y)
    const sink = fakeSink();
    const p = w.player.pos;
    routeEvents([{ t: 'shot', by: 'player', weapon: 'pistol', pos: { x: p.x, y: p.y - 3 } }], w, sink);
    routeEvents([{ t: 'shot', by: 'player', weapon: 'pistol', pos: { x: p.x, y: p.y + 3 } }], w, sink);
    expect(sink.plays[0]!.pan).toBeCloseTo(-1, 6);
    expect(sink.plays[1]!.pan).toBeCloseTo(1, 6);
  });

  it('alarm starts siren loop', () => {
    const w = newWorld();
    const sink = fakeSink();
    routeEvents([{ t: 'alarm' }], w, sink);
    expect(sink.loops).toEqual([{ id: 'siren', on: true }]);
    expect(sink.plays).toEqual([]);
  });

  it('door open and close route to distinct sfx', () => {
    const w = newWorld();
    const sink = fakeSink();
    routeEvents(
      [
        { t: 'door', x: 7, y: 2, open: true },
        { t: 'door', x: 7, y: 2, open: false },
      ],
      w,
      sink,
    );
    expect(sink.plays.map((p) => p.id)).toEqual(['doorOpen', 'doorClose']);
  });

  it('elevator routes to elevator sfx', () => {
    const w = newWorld();
    const sink = fakeSink();
    routeEvents([{ t: 'levelComplete' }], w, sink);
    expect(sink.plays.map((p) => p.id)).toEqual(['elevator']);
  });

  it('routes enemy shots by kind and hurt only for player hits', () => {
    const w = newWorld();
    const sink = fakeSink();
    const pos = { ...w.player.pos };
    w.enemies.push(
      { id: 90, kind: 'soldier', pos, angle: 0, health: 10, state: 'idle' } as unknown as World['enemies'][number],
      { id: 91, kind: 'guard', pos, angle: 0, health: 10, state: 'idle' } as unknown as World['enemies'][number],
    );
    routeEvents(
      [
        { t: 'shot', by: 90, weapon: 'pistol', pos },
        { t: 'shot', by: 91, weapon: 'pistol', pos },
        { t: 'hit', target: 90, dmg: 5 },
        { t: 'hit', target: 'player', dmg: 5 },
        { t: 'lampBroken', light: 0 },
        { t: 'bossDown' },
      ],
      w,
      sink,
    );
    expect(sink.plays.map((p) => p.id)).toEqual(['enemyRifle', 'enemyPistol', 'hurt', 'glass']);
  });

  it('routes the boss pistol to enemyPistol (R16g)', () => {
    const w = newWorld();
    const sink = fakeSink();
    const pos = { ...w.player.pos };
    w.enemies.push({ id: 92, kind: 'boss', pos, angle: 0, health: 400, state: 'chase' } as unknown as World['enemies'][number]);
    routeEvents([{ t: 'shot', by: 92, weapon: 'pistol', pos }], w, sink);
    expect(sink.plays.map((p) => p.id)).toEqual(['enemyPistol']);
  });

  it('routes a shot by an enemy not in the world to enemyPistol', () => {
    const w = newWorld();
    const sink = fakeSink();
    routeEvents([{ t: 'shot', by: 999, weapon: 'lmg', pos: { ...w.player.pos } }], w, sink);
    expect(sink.plays.map((p) => p.id)).toEqual(['enemyPistol']);
  });
});

describe('death and glass routing', () => {
  function withEnemy(w: World, id: number, x: number, y: number): void {
    w.enemies.push({ id, kind: 'guard', pos: { x, y }, angle: 0, health: 0, state: 'dead' } as unknown as World['enemies'][number]);
  }

  it('enemy death routes to a recorded dying sample', () => {
    const w = newWorld();
    w.player.angle = 0;
    const p = w.player.pos;
    withEnemy(w, 90, p.x + 4, p.y + 3);
    const picked = new Set<SampleId>();
    for (const r of [0, 0.25, 0.5, 0.75, 0.999999]) {
      const sink = fakeSink();
      routeEvents([{ t: 'death', enemy: 90 }], w, sink, () => r);
      expect(sink.plays).toEqual([]); // not the synthesized recipe directly
      expect(sink.samples).toHaveLength(1);
      const s = sink.samples[0]!;
      picked.add(s.id);
      expect(s.fallback).toBe('death');
      expect(s.gain).toBeCloseTo(1 / (1 + 0.15 * 5), 6);
      expect(s.pan).toBeCloseTo(3 / 5, 6);
      expect(s.rate).toBeGreaterThanOrEqual(DYING_RATE_MIN);
      expect(s.rate).toBeLessThanOrEqual(DYING_RATE_MAX);
    }
    expect([...picked].sort()).toEqual(['dying1', 'dying2']);
    expect(DYING_RATE_MIN).toBeCloseTo(0.94, 6);
    expect(DYING_RATE_MAX).toBeCloseTo(1.06, 6);
  });

  it('a dog death plays a dog recording with the bark as fallback; a guard keeps the human cries', () => {
    const w = newWorld();
    const p = w.player.pos;
    w.enemies.push({ id: 91, kind: 'dog', pos: { x: p.x + 2, y: p.y }, angle: 0, health: 0, state: 'dead' } as unknown as World['enemies'][number]);
    withEnemy(w, 90, p.x + 2, p.y);
    const dogPicked = new Set<SampleId>();
    const humanPicked = new Set<SampleId>();
    for (const r of [0, 0.25, 0.5, 0.75, 0.999999]) {
      const dog = fakeSink();
      routeEvents([{ t: 'death', enemy: 91 }], w, dog, () => r);
      expect(dog.plays).toEqual([]);
      expect(dog.samples).toHaveLength(1);
      expect(dog.samples[0]!.fallback).toBe('bark');
      dogPicked.add(dog.samples[0]!.id);
      const guard = fakeSink();
      routeEvents([{ t: 'death', enemy: 90 }], w, guard, () => r);
      expect(guard.samples[0]!.fallback).toBe('death');
      humanPicked.add(guard.samples[0]!.id);
    }
    expect([...dogPicked].sort()).toEqual(['dogDying1', 'dogDying2']);
    expect([...humanPicked].sort()).toEqual(['dying1', 'dying2']);
  });

  it('a death of an enemy missing from the world keeps the human set', () => {
    const w = newWorld();
    const sink = fakeSink();
    routeEvents([{ t: 'death', enemy: 4040 }], w, sink, () => 0);
    expect(sink.samples[0]!.id).toBe('dying1');
    expect(sink.samples[0]!.fallback).toBe('death');
  });

  it('death playback rate varies with the random source', () => {
    const w = newWorld();
    withEnemy(w, 90, w.player.pos.x + 1, w.player.pos.y);
    const lo = fakeSink();
    const hi = fakeSink();
    routeEvents([{ t: 'death', enemy: 90 }], w, lo, () => 0);
    routeEvents([{ t: 'death', enemy: 90 }], w, hi, () => 0.999999);
    expect(lo.samples[0]!.rate).toBeCloseTo(DYING_RATE_MIN, 6);
    expect(hi.samples[0]!.rate).toBeCloseTo(DYING_RATE_MAX, 4);
  });

  it('playerDied does not use the enemy samples', () => {
    const w = newWorld();
    const sink = fakeSink();
    routeEvents([{ t: 'playerDied' }], w, sink);
    expect(sink.samples).toEqual([]);
    expect(sink.plays).toEqual([{ id: 'playerDeath', gain: 1, pan: 0 }]);
  });

  it('lampBroken routes to glass at the lamp position', () => {
    const w = newWorld();
    const lights = w.level.source.objects.filter((o) => o.type === 'light');
    expect(lights.length).toBe(w.lights.length);
    const index = lights.length - 2;
    const lamp = lights[index]!;
    w.player.pos = { x: lamp.x - 4, y: lamp.y - 3 };
    w.player.angle = 0; // facing east: +y is screen right
    const sink = fakeSink();
    routeEvents([{ t: 'lampBroken', light: index }], w, sink);
    expect(sink.plays).toHaveLength(1);
    expect(sink.plays[0]!.id).toBe('glass');
    expect(sink.plays[0]!.gain).toBeCloseTo(1 / (1 + 0.15 * 5), 6);
    expect(sink.plays[0]!.pan).toBeCloseTo(3 / 5, 6);
  });

  it('lampBroken for an unknown light is silent', () => {
    const w = newWorld();
    const sink = fakeSink();
    routeEvents([{ t: 'lampBroken', light: 999 }], w, sink);
    expect(sink.plays).toEqual([]);
  });
});

describe('footsteps', () => {
  it('walking emits footsteps every 0.55 tiles', () => {
    const w = newWorld();
    const sink = fakeSink();
    const fs = createFootsteps();
    fs.update(w, sink);
    const start = { ...w.player.pos };
    let dist = 0;
    let prev = { ...start };
    for (let i = 0; i < 50; i++) {
      step(w, WALK);
      dist += Math.hypot(w.player.pos.x - prev.x, w.player.pos.y - prev.y);
      prev = { ...w.player.pos };
      fs.update(w, sink);
    }
    expect(dist).toBeGreaterThan(2);
    expect(STEP_DISTANCE).toBe(0.55);
    expect(sink.plays.every((p) => p.id === 'step' && p.gain === 1 && p.pan === 0)).toBe(true);
    expect(Math.abs(sink.plays.length - Math.floor(dist / STEP_DISTANCE))).toBeLessThanOrEqual(1);
    expect(sink.plays.length).toBeGreaterThan(0);
  });

  it('sneaking footsteps play at SNEAK_STEP_GAIN, normal ones at 1', () => {
    expect(SNEAK_STEP_GAIN).toBe(0.4);
    const w = newWorld();
    const sink = fakeSink();
    const fs = createFootsteps();
    fs.update(w, sink);
    for (let i = 0; i < 30; i++) {
      step(w, { ...WALK, sneak: true });
      expect(w.player.sneaking).toBe(true);
      fs.update(w, sink);
    }
    expect(sink.plays.length).toBeGreaterThan(0);
    expect(sink.plays.every((p) => p.id === 'step' && p.gain === SNEAK_STEP_GAIN && p.pan === 0)).toBe(true);
    const sneakSteps = sink.plays.length;
    for (let i = 0; i < 30; i++) {
      step(w, WALK);
      fs.update(w, sink);
    }
    const walkPlays = sink.plays.slice(sneakSteps);
    expect(walkPlays.length).toBeGreaterThan(0);
    expect(walkPlays.every((p) => p.id === 'step' && p.gain === 1 && p.pan === 0)).toBe(true);
  });

  it('standing still emits no footsteps', () => {
    const w = newWorld();
    const sink = fakeSink();
    const fs = createFootsteps();
    for (let i = 0; i < 30; i++) {
      step(w, IDLE_CMD);
      fs.update(w, sink);
    }
    expect(sink.plays).toEqual([]);
  });

  it('teleport resets accumulator without a step', () => {
    const w = newWorld();
    const sink = fakeSink();
    const fs = createFootsteps();
    fs.update(w, sink);
    w.player.pos = { x: w.player.pos.x + 5, y: w.player.pos.y };
    fs.update(w, sink);
    expect(sink.plays).toEqual([]);
  });
});

describe('audio fixes', () => {
  it('source on the right pans right when facing south', () => {
    const w = newWorld();
    w.player.angle = Math.PI / 2;
    const sink = fakeSink();
    const p = w.player.pos;
    routeEvents([{ t: 'shot', by: 'player', weapon: 'pistol', pos: { x: p.x - 3, y: p.y } }], w, sink);
    expect(sink.plays[0]!.pan).toBeCloseTo(1, 6);
  });

  it('teleport resets the footstep accumulator', () => {
    const w = newWorld();
    const sink = fakeSink();
    const fs = createFootsteps();
    fs.update(w, sink);
    const x0 = w.player.pos.x;
    w.player.pos = { x: x0 + 0.5, y: w.player.pos.y };
    fs.update(w, sink);
    w.player.pos = { x: x0 + 5, y: w.player.pos.y };
    fs.update(w, sink);
    w.player.pos = { x: x0 + 5.3, y: w.player.pos.y };
    fs.update(w, sink);
    expect(sink.plays).toEqual([]);
  });

  it('noise offset keeps bursts inside the buffer', () => {
    for (const dur of [0.05, 0.5, 1.0, 1.5, 1.98, 3]) {
      for (const r of [0, 0.5, 0.999999]) {
        const off = noiseOffset(2, dur, () => r);
        expect(off).toBeGreaterThanOrEqual(0);
        expect(off + dur).toBeLessThanOrEqual(Math.max(2, dur));
      }
    }
  });
});

describe('web audio sink lifecycle', () => {
  const g = globalThis as { AudioContext?: unknown };
  const original = g.AudioContext;
  afterEach(() => {
    if (original === undefined) delete g.AudioContext;
    else g.AudioContext = original;
  });

  it('web audio sink creates no context before unlock and plays only after unlock', () => {
    const counts = { ctx: 0, osc: 0, src: 0, resume: 0 };
    const param = () => ({
      value: 0,
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      exponentialRampToValueAtTime() {},
      cancelScheduledValues() {},
    });
    const node = (extra: object = {}): Record<string, unknown> => {
      const n: Record<string, unknown> = {
        gain: param(), frequency: param(), Q: param(), pan: param(), threshold: param(), ratio: param(),
        type: '', start() {}, stop() {}, ...extra,
      };
      n.connect = (t: unknown) => t;
      return n;
    };
    class FakeCtx {
      state = 'suspended';
      currentTime = 0;
      sampleRate = 8000;
      destination = node();
      constructor() { counts.ctx++; }
      resume() { counts.resume++; this.state = 'running'; return Promise.resolve(); }
      createGain() { return node(); }
      createBiquadFilter() { return node(); }
      createDynamicsCompressor() { return node(); }
      createStereoPanner() { return node(); }
      createOscillator() { counts.osc++; return node(); }
      createBufferSource() { counts.src++; return node({ buffer: null }); }
      createBuffer(_c: number, len: number, rate: number) {
        return { duration: len / rate, getChannelData: () => new Float32Array(len) };
      }
    }
    g.AudioContext = FakeCtx;
    const sink = createWebAudioSink();
    sink.play('step', 1, 0);
    sink.loop('siren', true);
    expect(counts).toEqual({ ctx: 0, osc: 0, src: 0, resume: 0 });
    sink.unlock();
    sink.unlock();
    expect(counts.ctx).toBe(1);
    expect(counts.resume).toBe(1);
    expect(counts.osc).toBe(2); // pending siren request started on unlock: osc + lfo
    sink.loop('siren', true);
    sink.loop('siren', true);
    expect(counts.osc).toBe(2);
    sink.play('step', 1, 0);
    expect(counts.src).toBeGreaterThan(0);
  });
});

describe('elevator recipe', () => {
  it('elevator recipe has no low oscillators and no pitch glides', () => {
    const oscs: { start: number[]; ramps: number } [] = [];
    const param = (rec?: { start: number[]; ramps: number }) => ({
      value: 0,
      setValueAtTime(v: number) { rec?.start.push(v); },
      linearRampToValueAtTime() { if (rec) rec.ramps++; },
      exponentialRampToValueAtTime() { if (rec) rec.ramps++; },
    });
    const node = (extra: object = {}): Record<string, unknown> => {
      const n: Record<string, unknown> = { gain: param(), frequency: param(), Q: param(), type: '', start() {}, stop() {}, ...extra };
      n.connect = (t: unknown) => t;
      return n;
    };
    const ctx = {
      sampleRate: 8000,
      createGain: () => node(),
      createBiquadFilter: () => node(),
      createBufferSource: () => node({ buffer: null }),
      createBuffer: (_c: number, len: number, rate: number) => ({ duration: len / rate, getChannelData: () => new Float32Array(len) }),
      createOscillator: () => {
        const rec = { start: [] as number[], ramps: 0 };
        oscs.push(rec);
        return node({ frequency: param(rec) });
      },
    };
    RECIPES.elevator(ctx as unknown as BaseAudioContext, node() as unknown as AudioNode, 0);
    expect(oscs.length).toBeGreaterThan(0);
    for (const o of oscs) {
      expect(o.ramps).toBe(0);
      expect(o.start.length).toBeGreaterThan(0);
      for (const f of o.start) expect(f).toBeGreaterThanOrEqual(300);
    }
  });
});
