import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../../src/core/math';
import { BOSS_ARENA_LEVEL } from '../../../src/level/levels';
import { parseLevel } from '../../../src/level/parse';
import { bandTiles, bossGoal } from '../../../src/sim/ai/bosses/bossMove';
import { damageEnemy } from '../../../src/sim/ai/combat';
import { lineOfSight } from '../../../src/sim/ai/perception';
import { hashWorld } from '../../../src/sim/hash';
import { newEnemy } from '../../../src/sim/enemy';
import { BOSS_FLANK_EVERY, BOSS_RANGE } from '../../../src/sim/tuning';
import type { Enemy, World } from '../../../src/sim/types';
import { DEFAULT_LOADOUT, createWorld } from '../../../src/sim/world';
import { DT } from '../../../src/core/fixedStep';

// BOSS_ARENA_LEVEL: the arena is (5..12, 1..7) with pillars at (8,2) and (8,6); the boss starts on (11.5, 4.5).
const boss = (w: World): Enemy => w.enemies.find((e) => e.kind === 'boss')!;
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const key = (t: Vec2): string => `${Math.floor(t.x)},${Math.floor(t.y)}`;

function mk(player: Vec2): World {
  const w = createWorld(parseLevel(BOSS_ARENA_LEVEL), 4, DEFAULT_LOADOUT);
  w.player.pos = { x: player.x, y: player.y };
  return w;
}

describe('bandTiles', () => {
  it('lists reachable arena tiles 3 to 6 tiles from the player that see him, in row-major order with flood steps', () => {
    const w = mk({ x: 8.5, y: 4.5 });
    const b = boss(w);
    const band = bandTiles(w, b, b.boss!.arena);
    const keys = band.map((c) => key(c.tile));
    // (7,1), (9,1), (7,7) and (9,7) see the player only through the exact corner of a pillar, which blocks; (8,1) and
    // (8,7) are behind the pillars; the ring round the player is nearer than 3.
    expect(keys).toEqual([
      ...['5,1', '6,1', '10,1', '11,1', '12,1'],
      ...['5,2', '11,2', '12,2'],
      ...['5,3', '11,3', '12,3'],
      ...['5,4', '11,4', '12,4'],
      ...['5,5', '11,5', '12,5'],
      ...['5,6', '11,6', '12,6'],
      ...['5,7', '6,7', '10,7', '11,7', '12,7'],
    ]);
    for (const c of band) {
      const d = dist(c.tile, w.player.pos);
      expect(d).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
      expect(d).toBeLessThanOrEqual(BOSS_RANGE[1]);
      expect(lineOfSight(w, c.tile, w.player.pos)).toBe(true);
      expect(c.tile.x % 1).toBe(0.5);
      expect(c.tile.y % 1).toBe(0.5);
    }
    // His own tile (11,4) is 0 steps away, the tile across the arena 6 steps (the player is no obstacle to the flood).
    expect(band.find((c) => key(c.tile) === '11,4')!.steps).toBe(0);
    expect(band.find((c) => key(c.tile) === '12,3')!.steps).toBe(2);
    expect(band.find((c) => key(c.tile) === '5,4')!.steps).toBe(6);
  });

  it('leaves out tiles hidden from the player by a pillar', () => {
    // From (7.5, 2.5), right beside the pillar (8,2), the whole east of the arena is hidden: only the south-west is
    // left, and the boss's own tile (11,4) is not in it.
    const w = mk({ x: 7.5, y: 2.5 });
    const b = boss(w);
    const keys = bandTiles(w, b, b.boss!.arena).map((c) => key(c.tile));
    expect(keys).toEqual([
      ...['5,5', '6,5', '7,5', '8,5', '9,5'],
      ...['5,6', '6,6', '7,6', '9,6', '10,6'],
      ...['5,7', '6,7', '7,7', '10,7'],
    ]);
  });

  it("leaves out the tile of a living enemy, but not a dead one's", () => {
    const w = mk({ x: 8.5, y: 4.5 });
    const b = boss(w);
    const dog = newEnemy(1, 'dog', 12.5, 3.5, 0, 'chase', []);
    w.enemies.push(dog);
    expect(bandTiles(w, b, b.boss!.arena).map((c) => key(c.tile))).not.toContain('12,3');
    damageEnemy(w, dog.id, 999);
    expect(bandTiles(w, b, b.boss!.arena).map((c) => key(c.tile))).toContain('12,3');
  });

  it('is empty while the player hides behind the closed door, and never holds a tile outside the arena', () => {
    const w = mk({ x: 1.5, y: 3.5 });
    const b = boss(w);
    expect(bandTiles(w, b, b.boss!.arena)).toEqual([]);
    // In the open doorway (4,4), outside the arena: the band is arena tiles only.
    const d = w.doors[0]!;
    d.open = 1;
    d.state = 'open';
    w.player.pos = { x: 4.5, y: 4.5 };
    const band = bandTiles(w, b, b.boss!.arena);
    expect(band.length).toBeGreaterThan(0);
    for (const c of band) expect(c.tile.x).toBeGreaterThan(5);
  });
});

describe('bossGoal', () => {
  const FLANK_TICKS = Math.round(BOSS_FLANK_EVERY / DT);

  function active(player: Vec2): { w: World; b: Enemy } {
    const w = mk(player);
    w.player.god = true;
    const b = boss(w);
    b.boss!.active = true;
    return { w, b };
  }

  it('holds inside the band with line of sight, and draws no rng value', () => {
    const { w, b } = active({ x: 8.5, y: 4.5 });
    const before = hashWorld(w);
    expect(bossGoal(w, b, b.boss!)).toEqual(b.pos);
    expect(hashWorld(w)).toBe(before);
  });

  it('too near, it is the band tile fewest steps away', () => {
    const { w, b } = active({ x: 9.7, y: 4.5 });
    // (12,4) is 2.8 away and (12,3) 2.97: the nearest tiles 3 away are three steps off, (11,1) the first in row order.
    expect(bossGoal(w, b, b.boss!)).toEqual({ x: 11.5, y: 1.5 });
    expect(b.boss!.goal).toBeUndefined();
    expect('goal' in b.boss!).toBe(false);
  });

  it('when the time comes it is the band tile with the widest angle round the player, kept as his goal', () => {
    const { w, b } = active({ x: 8.5, y: 4.5 });
    w.tick = FLANK_TICKS - 1;
    expect(bossGoal(w, b, b.boss!)).toEqual(b.pos);
    w.tick = FLANK_TICKS;
    // Straight across the player from (11.5, 4.5).
    expect(bossGoal(w, b, b.boss!)).toEqual({ x: 5.5, y: 4.5 });
    expect(b.boss!.goal).toEqual({ x: 5.5, y: 4.5 });
    expect(b.boss!.flankTick).toBe(FLANK_TICKS);
    // Kept while he walks, also once the next time has come, as long as the tile is still in the band.
    b.pos = { x: 8.5, y: 1.5 };
    w.tick = 3 * FLANK_TICKS;
    expect(bossGoal(w, b, b.boss!)).toEqual({ x: 5.5, y: 4.5 });
    expect(b.boss!.flankTick).toBe(FLANK_TICKS);
  });

  it('a goal that left the band is dropped at once, replaced when the time has come, and dropped on arrival', () => {
    const { w, b } = active({ x: 8.5, y: 4.5 });
    w.tick = FLANK_TICKS;
    bossGoal(w, b, b.boss!);
    // The player walks up to the goal tile. Before the next time the goal is dropped with no new pick, and he holds
    // on his own tile, which is in the band (AI-B spec criterion 6: a goal is kept only while it lies in the band).
    w.player.pos = { x: 6.5, y: 4.5 };
    w.tick = 2 * FLANK_TICKS - 1;
    const back = bossGoal(w, b, b.boss!);
    expect('goal' in b.boss!).toBe(false);
    expect(b.boss!.flankTick).toBe(FLANK_TICKS);
    expect(bandTiles(w, b, b.boss!.arena).map((c) => key(c.tile))).toContain(key(back));
    expect(dist(back, w.player.pos)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(back).toEqual(b.pos);
    // Then a new far side is picked.
    w.tick = 2 * FLANK_TICKS;
    const next = bossGoal(w, b, b.boss!);
    expect(next).not.toEqual({ x: 5.5, y: 4.5 });
    expect(b.boss!.goal).toEqual(next);
    expect(b.boss!.flankTick).toBe(2 * FLANK_TICKS);
    // Standing on the goal tile ends it: in the band he holds, and the key is gone.
    b.pos = { x: next.x + 0.2, y: next.y };
    w.tick++;
    expect(bossGoal(w, b, b.boss!)).toEqual(b.pos);
    expect('goal' in b.boss!).toBe(false);
  });

  it('arriving restarts the wait: he holds BOSS_FLANK_EVERY on the far side, also after a walk longer than that', () => {
    const { w, b } = active({ x: 8.5, y: 4.5 });
    w.tick = FLANK_TICKS;
    expect(bossGoal(w, b, b.boss!)).toEqual({ x: 5.5, y: 4.5 });
    // He gets there long after the next time has come.
    const arrived = 3 * FLANK_TICKS + 7;
    b.pos = { x: 5.3, y: 4.6 };
    w.tick = arrived;
    expect(bossGoal(w, b, b.boss!)).toEqual(b.pos);
    expect('goal' in b.boss!).toBe(false);
    expect(b.boss!.flankTick).toBe(arrived);
    w.tick = arrived + FLANK_TICKS - 1;
    expect(bossGoal(w, b, b.boss!)).toEqual(b.pos);
    expect('goal' in b.boss!).toBe(false);
    // Then the far side again, from where he stands now.
    w.tick = arrived + FLANK_TICKS;
    expect(bossGoal(w, b, b.boss!)).toEqual({ x: 11.5, y: 4.5 });
    expect(b.boss!.flankTick).toBe(arrived + FLANK_TICKS);
  });

  it('with no band tile he heads for the arena tile nearest the player, as before', () => {
    const { w, b } = active({ x: 1.5, y: 3.5 });
    w.tick = FLANK_TICKS;
    expect(bossGoal(w, b, b.boss!)).toEqual({ x: 5.5, y: 3.5 });
    expect('goal' in b.boss!).toBe(false);
    // The move to the far side still waits for a band tile.
    expect(b.boss!.flankTick).toBe(0);
  });
});
