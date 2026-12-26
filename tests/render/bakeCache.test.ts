import { describe, expect, it } from 'vitest';
import type { ParsedLevel } from '../../src/level/parse';
import { bakeLighting, type Baked } from '../../src/render/bake';
import { BakeCache } from '../../src/render/bakeCache';
import { levelOf } from './helpers';

const room = (): ParsedLevel => levelOf(['#####', '#...#', '#####'], [{ x: 1.5, y: 1.5 }]);

/** A cache over the real bake that records the levels it bakes. */
function counted() {
  const calls: ParsedLevel[] = [];
  const cache = new BakeCache((l) => {
    calls.push(l);
    return bakeLighting(l);
  });
  return { cache, calls };
}

describe('BakeCache', () => {
  it('the same level is baked once', () => {
    const { cache, calls } = counted();
    const level = room();
    cache.prepare(level);
    const baked = cache.get(level);
    cache.prepare(level);
    expect(cache.get(level)).toBe(baked);
    expect(calls).toEqual([level]);
  });

  it('another level is baked anew', () => {
    const { cache, calls } = counted();
    const a = room();
    const b = room();
    const bakedA = cache.get(a);
    expect(cache.get(b)).not.toBe(bakedA);
    expect(calls.length).toBe(2);
    expect(calls[1]).toBe(b);
    // Only the last level is kept, so the levels already played do not stay in memory.
    expect(cache.get(a)).not.toBe(bakedA);
    expect(calls.length).toBe(3);
  });

  it('by default it bakes exactly what the renderer drew with before: bakeLighting of the level', () => {
    const level = room();
    expect(new BakeCache().get(level)).toEqual(bakeLighting(level));
  });

  it('a bake that throws ahead of time is tried once and stays quiet; the world frame still reports it', () => {
    let calls = 0;
    const cache = new BakeCache((): Baked => {
      calls++;
      throw new Error('bad lamps');
    });
    const level = room();
    for (let frame = 0; frame < 3; frame++) expect(() => cache.prepare(level)).not.toThrow();
    expect(calls).toBe(1);
    expect(() => cache.get(level)).toThrow('bad lamps');
  });
});
