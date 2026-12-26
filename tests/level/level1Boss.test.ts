import { describe, expect, it } from 'vitest';
import { DT } from '../../src/core/fixedStep';
import { LEVEL_1 } from '../../src/level/levels';
import { parseLevel } from '../../src/level/parse';
import { damageEnemy } from '../../src/sim/ai/combat';
import { lineOfSight } from '../../src/sim/ai/perception';
import { BOSS_RANGE } from '../../src/sim/tuning';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../src/sim/world';

describe('LEVEL_1 boss arena (AI stage B)', () => {
  it('over 20 s of fight Ratzenhuber stays in his arena, shoots, and goes out of sight and comes back', () => {
    const w = createWorld(parseLevel(LEVEL_1), 4, DEFAULT_LOADOUT);
    const b = w.enemies.find((e) => e.kind === 'boss')!;
    const arena = b.boss!.arena;
    expect(arena).toEqual({ x0: 27, y0: 2, x1: 36, y1: 10 });
    w.player.god = true;
    // South-west of the central block (31-32,6), in the open.
    w.player.pos = { x: 30.5, y: 8.5 };
    const p = w.player.pos;
    damageEnemy(w, b.id, 1);
    let unseen = 0;
    let returns = 0;
    let saw = lineOfSight(w, p, b.pos);
    let shots = 0;
    for (let t = 0; t < Math.round(20 / DT); t++) {
      step(w, IDLE);
      for (const e of w.enemies) if (e.kind === 'dog' && e.state !== 'dead') damageEnemy(w, e.id, 999);
      for (const e of takeEvents(w)) if (e.t === 'shot' && e.by === b.id) shots++;
      const x = Math.floor(b.pos.x);
      const y = Math.floor(b.pos.y);
      expect(x >= arena.x0 && x <= arena.x1 && y >= arena.y0 && y <= arena.y1).toBe(true);
      expect(w.grid.tile(x, y)).toBe('empty');
      const sees = lineOfSight(w, p, b.pos);
      if (!sees) unseen++;
      if (sees && !saw) returns++;
      saw = sees;
    }
    // AI stage B Task 5 (spec criteria 9 and 10, which override 6): against a still player he no longer walks round
    // to the far side every BOSS_FLANK_EVERY; he hides behind the block and the pillars and comes out to strike.
    expect(unseen * DT).toBeGreaterThan(4);
    expect(returns).toBeGreaterThanOrEqual(3);
    expect(shots).toBeGreaterThanOrEqual(10);
  });

  it('with the player in the antechamber behind the shut arena door he hides far from it, never at the door', () => {
    // AI stage B Task 5 (spec criterion 11). The door (33,11) is shut; the tile behind it is (33,10).
    const w = createWorld(parseLevel(LEVEL_1), 4, DEFAULT_LOADOUT);
    const b = w.enemies.find((e) => e.kind === 'boss')!;
    w.player.god = true;
    w.player.pos = { x: 33.5, y: 12.5 };
    const p = w.player.pos;
    damageEnemy(w, b.id, 1);
    for (let t = 0; t < Math.round(20 / DT); t++) {
      step(w, IDLE);
      // His dogs would come out for the player and open the door on their way, as any chasing dog does.
      for (const e of w.enemies) if (e.kind === 'dog' && e.state !== 'dead') damageEnemy(w, e.id, 999);
      takeEvents(w);
      expect(w.doors.find((d) => d.x === 33 && d.y === 11)!.open).toBe(0);
      expect(Math.hypot(b.pos.x - p.x, b.pos.y - p.y)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
      expect([Math.floor(b.pos.x), Math.floor(b.pos.y)]).not.toEqual([33, 10]);
    }
  });
});
