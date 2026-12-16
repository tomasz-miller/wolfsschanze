import { describe, expect, it } from 'vitest';
import { LEVEL_1 } from '../../src/level/levels';
import { parseLevel } from '../../src/level/parse';
import { lineOfSight } from '../../src/sim/ai/perception';
import { CHASE_HOLD_DIST } from '../../src/sim/tuning';
import type { Enemy } from '../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../src/sim/world';

describe('LEVEL_1 gate hall cover (AI stage B Task 2)', () => {
  it('a soldier that has fired stands in a tile with no line of sight to the player', () => {
    const w = createWorld(parseLevel(LEVEL_1), 7, DEFAULT_LOADOUT);
    w.player.god = true;
    // North of the pillar (31,24), in front of the armoury door: the patrolling soldier sees him from row 26.
    w.player.pos = { x: 29.5, y: 22.5 };
    let shooter: Enemy | undefined;
    for (let i = 0; i < 600 && !shooter; i++) {
      step(w, IDLE);
      const shot = takeEvents(w).find((x) => x.t === 'shot');
      if (shot?.t === 'shot') shooter = w.enemies.find((e) => e.id === shot.by);
    }
    expect(shooter?.kind).toBe('soldier');
    const e = shooter!;
    // The rest of its burst.
    for (let i = 0; i < 60 && e.state === 'attack'; i++) {
      step(w, IDLE);
      takeEvents(w);
    }
    expect(e.state).toBe('chase');

    // Within a second it is in cover, and it stays put there while its cooldown runs.
    let still = 0;
    let prev = { ...e.pos };
    for (let i = 0; i < 60 && still < 10; i++) {
      step(w, IDLE);
      takeEvents(w);
      still = e.pos.x === prev.x && e.pos.y === prev.y ? still + 1 : 0;
      prev = { ...e.pos };
    }
    expect(still).toBe(10);
    expect(e.state).toBe('chase');
    expect(e.cover).toBeDefined();
    expect(e.pos).toEqual(e.cover!.tile);
    expect(lineOfSight(w, e.pos, w.player.pos)).toBe(false);
    expect(Math.hypot(e.pos.x - w.player.pos.x, e.pos.y - w.player.pos.y)).toBeGreaterThan(CHASE_HOLD_DIST);
  });
});
