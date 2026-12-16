import { describe, expect, it } from 'vitest';
import { DT } from '../../src/core/fixedStep';
import type { Vec2 } from '../../src/core/math';
import { LEVEL_1 } from '../../src/level/levels';
import { parseLevel } from '../../src/level/parse';
import { damageEnemy } from '../../src/sim/ai/combat';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../src/sim/world';

describe('LEVEL_1 boss arena (AI stage B)', () => {
  it('over 20 s of fight Ratzenhuber stays in his arena, shoots, and gets round to the other side of the player', () => {
    const w = createWorld(parseLevel(LEVEL_1), 4, DEFAULT_LOADOUT);
    const b = w.enemies.find((e) => e.kind === 'boss')!;
    const arena = b.boss!.arena;
    expect(arena).toEqual({ x0: 27, y0: 2, x1: 36, y1: 10 });
    w.player.god = true;
    // South-west of the central block (31-32,6), in the open.
    w.player.pos = { x: 30.5, y: 8.5 };
    const p = w.player.pos;
    damageEnemy(w, b.id, 1);
    const side = (q: Vec2): number => Math.atan2(q.y - p.y, q.x - p.x);
    const start = side(b.pos);
    let widest = 0;
    let shots = 0;
    for (let t = 0; t < Math.round(20 / DT); t++) {
      step(w, IDLE);
      for (const e of w.enemies) if (e.kind === 'dog' && e.state !== 'dead') damageEnemy(w, e.id, 999);
      for (const e of takeEvents(w)) if (e.t === 'shot' && e.by === b.id) shots++;
      const x = Math.floor(b.pos.x);
      const y = Math.floor(b.pos.y);
      expect(x >= arena.x0 && x <= arena.x1 && y >= arena.y0 && y <= arena.y1).toBe(true);
      expect(w.grid.tile(x, y)).toBe('empty');
      widest = Math.max(widest, Math.acos(Math.cos(side(b.pos) - start)));
    }
    // More than a quarter turn round the player: he changed sides at least once.
    expect((widest * 180) / Math.PI).toBeGreaterThan(90);
    expect(shots).toBeGreaterThanOrEqual(10);
  });
});
