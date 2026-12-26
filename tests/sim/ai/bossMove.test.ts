import { describe, expect, it } from 'vitest';
import { DT } from '../../../src/core/fixedStep';
import { angleTo } from '../../../src/core/math';
import type { Vec2 } from '../../../src/core/math';
import { BOSS_ARENA_LEVEL } from '../../../src/level/levels';
import { parseLevel } from '../../../src/level/parse';
import type { LevelSource } from '../../../src/level/types';
import { damageEnemy } from '../../../src/sim/ai/combat';
import { lineOfSight } from '../../../src/sim/ai/perception';
import { hashWorld } from '../../../src/sim/hash';
import { AIM_TIME, BLOCKED_REPATH_TIME, BOSS_FLANK_EVERY, BOSS_PISTOL, BOSS_RANGE, REPATH_INTERVAL } from '../../../src/sim/tuning';
import type { Command, Enemy, SimEvent, World } from '../../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../../src/sim/world';

// BOSS_ARENA_LEVEL: the arena is (5..12, 1..7) with pillars at (8,2) and (8,6); the boss starts on (11.5, 4.5).
const ARENA = { x0: 5, y0: 1, x1: 12, y1: 7 };
const ticks = (s: number): number => Math.round(s / DT);
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const boss = (w: World): Enemy => w.enemies.find((e) => e.kind === 'boss')!;
const inArena = (p: Vec2): boolean =>
  Math.floor(p.x) >= ARENA.x0 && Math.floor(p.x) <= ARENA.x1 && Math.floor(p.y) >= ARENA.y0 && Math.floor(p.y) <= ARENA.y1;
/** Angle at `c` between `a` and `b`, in degrees, 0..180. */
function angleAround(c: Vec2, a: Vec2, b: Vec2): number {
  const ax = a.x - c.x;
  const ay = a.y - c.y;
  const bx = b.x - c.x;
  const by = b.y - c.y;
  return (Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by) * 180) / Math.PI;
}
const killDogs = (w: World): void => {
  for (const e of w.enemies) if (e.kind === 'dog' && e.state !== 'dead') damageEnemy(w, e.id, 999);
};

/** One step with his dogs killed as soon as they appear, so nothing but the pillars and the player is in his way. */
function tick(w: World, cmd: Command = IDLE): SimEvent[] {
  step(w, cmd);
  killDogs(w);
  return takeEvents(w);
}

/**
 * The dev arena without its two pillars. Nothing hides him from a player inside it, so he keeps the band and far-side
 * rhythm of bossGoal: all he did before AI stage B Task 5, and what he falls back on with no tile to hide on.
 */
const OPEN: LevelSource = {
  ...BOSS_ARENA_LEVEL,
  grid: BOSS_ARENA_LEVEL.grid.map((r, y) => (y === 2 || y === 6 ? `${r.slice(0, 8)}.${r.slice(9)}` : r)),
};

/** The dev arena with a god-mode player at `player` and the boss, optionally moved to `at`, activated by a hit. */
function fight(player: Vec2, at?: Vec2, seed = 4, level: LevelSource = BOSS_ARENA_LEVEL): World {
  const w = createWorld(parseLevel(level), seed, DEFAULT_LOADOUT);
  w.player.god = true;
  w.player.pos = { x: player.x, y: player.y };
  if (at) boss(w).pos = { x: at.x, y: at.y };
  damageEnemy(w, boss(w).id, 1);
  takeEvents(w);
  return w;
}

describe('Ratzenhuber on the move (AI stage B)', () => {
  it('uses the tuning values of the spec', () => {
    expect(BOSS_RANGE).toEqual([3, 6]);
    expect(BOSS_FLANK_EVERY).toBe(4);
  });

  it('backs away when the player comes within 3 tiles, still facing the player', () => {
    const w = fight({ x: 9.7, y: 4.5 });
    const b = boss(w);
    const p = w.player.pos;
    const start = dist(b.pos, p);
    expect(start).toBeLessThan(BOSS_RANGE[0]);
    let movedTicks = 0;
    for (let t = 0; t < ticks(3); t++) {
      const from = { ...b.pos };
      tick(w);
      if (dist(from, b.pos) > 0) {
        movedTicks++;
        expect(Math.cos(b.angle - angleTo(b.pos, p))).toBeGreaterThan(0.999999);
      }
      expect(inArena(b.pos)).toBe(true);
    }
    expect(movedTicks).toBeGreaterThan(10);
    expect(dist(b.pos, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(lineOfSight(w, b.pos, p)).toBe(true);
  });

  it('approaches when the player is beyond 6 tiles', () => {
    const w = fight({ x: 5.5, y: 1.5 }, undefined, 4, OPEN);
    const b = boss(w);
    const p = w.player.pos;
    expect(dist(b.pos, p)).toBeGreaterThan(BOSS_RANGE[1]);
    for (let t = 0; t < ticks(3); t++) tick(w);
    const at = { ...b.pos };
    for (let t = 0; t < ticks(0.5); t++) tick(w);
    const d = dist(b.pos, p);
    expect(d).toBeLessThanOrEqual(BOSS_RANGE[1]);
    // He stops in the band: he does not walk up to the player.
    expect(d).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(b.pos).toEqual(at);
    expect(lineOfSight(w, b.pos, p)).toBe(true);
  });

  it('approaches when the player is out of sight behind a pillar', () => {
    const w = fight({ x: 7.5, y: 2.5 });
    const b = boss(w);
    const p = w.player.pos;
    const from = { ...b.pos };
    expect(lineOfSight(w, b.pos, p)).toBe(false);
    expect(dist(b.pos, p)).toBeLessThan(BOSS_RANGE[1]);
    for (let t = 0; t < ticks(3.5); t++) tick(w);
    expect(dist(b.pos, from)).toBeGreaterThan(0.5);
    expect(lineOfSight(w, b.pos, p)).toBe(true);
    expect(dist(b.pos, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(dist(b.pos, p)).toBeLessThanOrEqual(BOSS_RANGE[1]);
  });

  it('fires while moving: shots at least BOSS_PISTOL.cooldown apart, and he moved between aim start and shot', () => {
    const w = fight({ x: 8.5, y: 4.5 });
    const b = boss(w);
    const shotTicks: number[] = [];
    let aimPos: Vec2 | undefined;
    let aimTick = -1;
    let movingShots = 0;
    let state = b.state;
    for (let t = 0; t < ticks(12); t++) {
      const at = w.tick;
      const ev = tick(w);
      if (b.state === 'attack' && state !== 'attack') {
        aimPos = { ...b.pos };
        aimTick = at;
      }
      state = b.state;
      for (const e of ev) {
        if (e.t !== 'shot' || e.by !== b.id) continue;
        shotTicks.push(at);
        expect(e.weapon).toBe('pistol');
        expect(aimPos).toBeDefined();
        // He aims for AIM_TIME, as before.
        expect(at - aimTick).toBe(ticks(AIM_TIME));
        if (dist(aimPos!, b.pos) > 0.2) movingShots++;
      }
    }
    expect(shotTicks.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < shotTicks.length; i++) {
      expect(shotTicks[i]! - shotTicks[i - 1]!).toBeGreaterThanOrEqual(ticks(BOSS_PISTOL.cooldown));
    }
    expect(movingShots).toBeGreaterThanOrEqual(3);
    // In the open he shoots at his full rate, moving or not.
    expect(shotTicks[1]! - shotTicks[0]!).toBe(ticks(BOSS_PISTOL.cooldown));
  });

  it('every BOSS_FLANK_EVERY he heads for the far side of the player', () => {
    const w = fight({ x: 8.5, y: 4.5 }, undefined, 4, OPEN);
    const b = boss(w);
    const p = w.player.pos;
    // In the band with line of sight he first holds his ground.
    for (let t = 0; t < ticks(BOSS_FLANK_EVERY) - 1; t++) tick(w);
    const before = { ...b.pos };
    expect(dist(before, { x: 11.5, y: 4.5 })).toBeLessThan(0.01);
    let widest = 0;
    for (let t = 0; t < ticks(BOSS_FLANK_EVERY); t++) {
      tick(w);
      expect(inArena(b.pos)).toBe(true);
      // He walks round the player, never through him.
      expect(dist(b.pos, p)).toBeGreaterThan(1.5);
      widest = Math.max(widest, angleAround(p, before, b.pos));
    }
    expect(widest).toBeGreaterThan(90);
  });

  it('after each move to the far side he holds for BOSS_FLANK_EVERY before the next', () => {
    const w = fight({ x: 8.5, y: 4.5 }, undefined, 4, OPEN);
    const b = boss(w);
    // Per tick: did he move? Two moves to the far side and the hold between them fit in 30 s.
    const moving: boolean[] = [];
    for (let t = 0; t < ticks(30); t++) {
      const from = { ...b.pos };
      tick(w);
      moving.push(dist(from, b.pos) > 0);
    }
    // Runs of standing still that lie between two walks.
    const holds: number[] = [];
    let run = 0;
    let walked = false;
    for (const m of moving) {
      if (!m) run++;
      else {
        if (walked && run > 0) holds.push(run);
        walked = true;
        run = 0;
      }
    }
    expect(holds.length).toBeGreaterThanOrEqual(2);
    // The goal is asked for every REPATH_INTERVAL (0.5 s), so a hold is BOSS_FLANK_EVERY give or take that.
    for (const h of holds) {
      expect(h).toBeGreaterThanOrEqual(ticks(BOSS_FLANK_EVERY - 0.5));
      expect(h).toBeLessThanOrEqual(ticks(BOSS_FLANK_EVERY + 0.5));
    }
  });

  it('cornered with the player beside him he neither freezes nor leaves the arena, and keeps shooting', () => {
    const w = fight({ x: 11.5, y: 1.5 }, { x: 12.5, y: 1.5 });
    const b = boss(w);
    const p = w.player.pos;
    const from = { ...b.pos };
    let shots = 0;
    for (let t = 0; t < ticks(4); t++) {
      for (const e of tick(w)) if (e.t === 'shot' && e.by === b.id) shots++;
      expect(inArena(b.pos)).toBe(true);
    }
    expect(dist(b.pos, from)).toBeGreaterThan(1.5);
    expect(dist(b.pos, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(shots).toBeGreaterThanOrEqual(4);
  });

  it('gives up a far-side goal the player steps onto, and never walks up to him', () => {
    const w = fight({ x: 8.5, y: 4.5 }, undefined, 4, OPEN);
    const b = boss(w);
    const s = b.boss!;
    const p = w.player.pos;
    // The first far-side pick, straight across the player.
    while (s.goal === undefined && w.tick < ticks(BOSS_FLANK_EVERY + 1)) tick(w);
    expect(s.goal).toEqual({ x: 5.5, y: 4.5 });
    const picked = s.flankTick;
    // The player is on the goal tile from now on (moved by hand: the boss always knows where he is).
    p.x = 5.5;
    p.y = 4.5;
    for (let t = 0; t <= ticks(REPATH_INTERVAL); t++) tick(w);
    // Within one REPATH_INTERVAL the goal is gone, with no new pick, and he walks to a tile of the band.
    expect('goal' in s).toBe(false);
    expect(s.flankTick).toBe(picked);
    const to = b.path[b.path.length - 1] ?? b.pos;
    expect(dist(to, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(dist(to, p)).toBeLessThanOrEqual(BOSS_RANGE[1]);
    let min = dist(b.pos, p);
    for (let t = 0; t < ticks(4); t++) {
      tick(w);
      min = Math.min(min, dist(b.pos, p));
      if (s.goal) expect(dist(s.goal, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    }
    // Before, he kept walking to the player's tile until the next flank time and got within 1.81 tiles.
    expect(min).toBeGreaterThanOrEqual(BOSS_RANGE[0] - 1);
  });

  it('with a still player right beside him he backs off round the player instead of pushing into him', () => {
    // Regression: his nearest band tiles are south of the player, and the last-resort path went through the
    // player's tile, so he pushed into a player who stood still for good (each aim reset his stall timer).
    const w = fight({ x: 6.5, y: 2.5 }, { x: 6.5, y: 1.5 }, 4, OPEN);
    const b = boss(w);
    const p = w.player.pos;
    // The shortest way out of BOSS_RANGE[0] is 2.83 tiles along the north wall, 2.02 s at his 1.4 tiles a second.
    let min = Infinity;
    for (let t = 0; t < ticks(3); t++) {
      tick(w);
      expect(inArena(b.pos)).toBe(true);
      min = Math.min(min, dist(b.pos, p));
    }
    // He never closes in on the player: he starts 1 tile away and only gets farther.
    expect(min).toBeGreaterThanOrEqual(1);
    expect(dist(b.pos, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(lineOfSight(w, b.pos, p)).toBe(true);
  });

  it('touching a still player who stands between him and his way out, he leaves by another way', () => {
    // Both in tile (9,4), the player south-west of him, where the shortest way to his far-side goal starts.
    // Walking on into the player held him there for good.
    const w = fight({ x: 9.16, y: 4.62 }, { x: 9.43, y: 4.14 }, 4, OPEN);
    const b = boss(w);
    const p = w.player.pos;
    b.boss!.goal = { x: 5.5, y: 6.5 };
    let moved = 0;
    for (let t = 0; t < ticks(8); t++) {
      const from = { ...b.pos };
      tick(w);
      expect(inArena(b.pos)).toBe(true);
      if (t < ticks(1)) moved += dist(from, b.pos);
    }
    // He is on his way within the first second (he walks 1.4 tiles a second).
    expect(moved).toBeGreaterThan(0.5);
    expect(dist(b.pos, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    // He stands on the far-side tile he was walking to, reached the long way round the player.
    expect([Math.floor(b.pos.x), Math.floor(b.pos.y)]).toEqual([5, 6]);
    expect('goal' in b.boss!).toBe(false);
  });

  it('against a wall with a still player touching him, he slips out along the wall', () => {
    // He stands against the north wall of the arena, the player right below him, 0.56 away. East and west along the
    // wall are free, but the first nodes that way are tile centres 0.2 south of him, so the walk there passes the
    // player at 0.549, a hair inside touching: taken for a walk into the player, it left him with no path for good.
    const w = fight({ x: 7.5, y: 1.86 }, { x: 7.5, y: 1.3 }, 4, OPEN);
    const b = boss(w);
    const p = w.player.pos;
    let pushing = 0;
    for (let t = 0; t < ticks(4); t++) {
      tick(w);
      expect(inArena(b.pos)).toBe(true);
      if (b.path.length > 0 && b.stall > 0) pushing++;
      // On his way within the first second.
      if (t === ticks(1)) expect(dist(b.pos, { x: 7.5, y: 1.3 })).toBeGreaterThan(0.5);
    }
    expect(dist(b.pos, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(lineOfSight(w, b.pos, p)).toBe(true);
    // He slides past the player's side, he does not push into him.
    expect(pushing).toBeLessThanOrEqual(ticks(REPATH_INTERVAL));
  });

  it('under a pillar corner that turns his step into a still player, he takes another way', () => {
    // He stands under the south pillar, its corner above him, the player touching him to the south-west. His way out
    // starts north-west: the straight line leads away from the player, but the pillar stops the step north and what
    // is left of it goes west, into the player. He kept that path and pushed for good; east along the pillar is free.
    const w = fight({ x: 7.5, y: 7.7 }, { x: 7.9, y: 7.3 });
    const b = boss(w);
    const p = w.player.pos;
    let pushing = 0;
    // One stall of pushing, then 2.6 tiles east along the south wall at his 1.4 tiles a second: out of reach by 3 s.
    for (let t = 0; t < ticks(3.5); t++) {
      tick(w);
      expect(inArena(b.pos)).toBe(true);
      if (b.path.length > 0 && b.stall > 0) pushing++;
    }
    // Held up at most until the stall drops the path: the new plan tries the first step and finds the player.
    expect(pushing).toBeLessThanOrEqual(ticks(BLOCKED_REPATH_TIME + REPATH_INTERVAL));
    // Out of reach, he goes on with his hide and strike cycle (AI stage B Task 5), in sight of the player or not.
    expect(dist(b.pos, p)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
  });

  /** Two halves joined by a one-tile gap at (4,2); the arena is both. */
  const GAP: LevelSource = {
    id: 'gap',
    name: 'Gap',
    grid: ['#########', '#...#...#', '#.......E', '#...#...#', '#########'],
    objects: [{ type: 'boss', id: 'ratzenhuber', x: 2.5, y: 2.5, facing: 'W', arena: { x0: 1, y0: 1, x1: 7, y1: 3 } }],
    player: { x: 1.5, y: 2.5, facing: 'E' },
  };

  it('keeps the stall of a blocked walk across his aims, so it reaches BLOCKED_REPATH_TIME while he shoots', () => {
    // A guard stands in the gap with his back to the player and never notices him; the boss's goal is beyond the
    // gap (his only tiles out of the player's sight are there), so the guard holds him up for good while he shoots at
    // the player behind him.
    const w = createWorld(
      parseLevel({ ...GAP, objects: [...GAP.objects, { type: 'enemy', kind: 'guard', x: 4.5, y: 2.5, facing: 'E' }] }),
      4,
      DEFAULT_LOADOUT,
    );
    w.player.god = true;
    const b = boss(w);
    const guard = w.enemies.find((e) => e.kind === 'guard')!;
    damageEnemy(w, b.id, 1);
    takeEvents(w);
    let shots = 0;
    let longest = 0;
    let replans = 0;
    let stall = 0;
    for (let t = 0; t < ticks(5); t++) {
      for (const e of tick(w)) if (e.t === 'shot' && e.by === b.id) shots++;
      longest = Math.max(longest, b.stall);
      // The stall timer starts again only when the path was dropped for a new plan.
      if (b.stall < stall) replans++;
      stall = b.stall;
      if (b.stall > 0) expect(b.blockedBy).toBe(guard.id);
    }
    expect(guard.state).toBe('stand');
    // AI stage B Task 5: what he wants beyond the gap is now the tile he hides on, out of the player's sight.
    expect(b.boss!.hideGoal!.x).toBeGreaterThan(4);
    expect(shots).toBeGreaterThanOrEqual(3);
    expect(longest).toBeGreaterThan(BLOCKED_REPATH_TIME - 2 * DT);
    expect(replans).toBeGreaterThanOrEqual(2);
    expect(replans).toBeLessThanOrEqual(4);
  });

  it('with the player in the only gap to his goal he walks up to him and stops, without pushing', () => {
    const w = createWorld(parseLevel(GAP), 4, DEFAULT_LOADOUT);
    w.player.god = true;
    w.player.pos = { x: 4.5, y: 2.5 };
    const b = boss(w);
    b.pos = { x: 1.5, y: 2.5 };
    damageEnemy(w, b.id, 1);
    takeEvents(w);
    b.boss!.goal = { x: 7.5, y: 2.5 };
    const p = w.player.pos;
    let pushing = 0;
    for (let t = 0; t < ticks(6); t++) {
      tick(w);
      // Held up by the player: a path, and no progress along it.
      if (b.path.length > 0 && b.stall > 0) pushing++;
    }
    // The last-resort path through the player's tile brings him up to the player; touching him, every way on is
    // through the player and he stands. He pushes at most until the next REPATH_INTERVAL plan.
    expect(dist(b.pos, p)).toBeLessThan(1.5);
    expect(b.path).toEqual([]);
    expect(pushing).toBeLessThanOrEqual(ticks(REPATH_INTERVAL));
  });

  // Through the door, round the arena past both pillars, across its middle and back out to the start room.
  const ROUTE: Vec2[] = [
    { x: 6.5, y: 4.5 },
    { x: 6.5, y: 1.5 },
    { x: 11.5, y: 1.5 },
    { x: 11.5, y: 7.5 },
    { x: 6.5, y: 7.5 },
    { x: 6.5, y: 4.5 },
    { x: 11.5, y: 4.5 },
    { x: 9.5, y: 2.5 },
    { x: 5.5, y: 4.5 },
    { x: 2.5, y: 4.5 },
  ];

  /** The player runs ROUTE, steering by his own position, opening doors and firing now and then. */
  function scripted(seed: number, each?: (w: World) => void): World {
    const w = createWorld(parseLevel(BOSS_ARENA_LEVEL), seed, DEFAULT_LOADOUT);
    w.player.god = true;
    let leg = 0;
    for (let i = 0; i < ticks(40); i++) {
      const p = w.player;
      const to = ROUTE[leg % ROUTE.length]!;
      if (dist(p.pos, to) < 0.3) leg++;
      const turn = Math.atan2(Math.sin(angleTo(p.pos, to) - p.angle), Math.cos(angleTo(p.pos, to) - p.angle));
      step(w, { forward: 1, strafe: 0, turn, fire: i % 25 < 2, use: i % 30 === 0 });
      takeEvents(w);
      each?.(w);
    }
    expect(leg).toBeGreaterThanOrEqual(ROUTE.length);
    return w;
  }

  it('never leaves the arena', () => {
    let moved = 0;
    let last: Vec2 | undefined;
    const w = scripted(11, (x) => {
      const b = boss(x);
      expect(inArena(b.pos)).toBe(true);
      expect(x.grid.tile(Math.floor(b.pos.x), Math.floor(b.pos.y))).toBe('empty');
      if (last) moved += dist(last, b.pos);
      last = { ...b.pos };
    });
    expect(boss(w).boss!.active).toBe(true);
    expect(moved).toBeGreaterThan(5);
  });

  it('same seed and commands give the same hash', () => {
    const a = scripted(11);
    const b = scripted(11);
    expect(boss(a).boss!.active).toBe(true);
    expect(hashWorld(a)).toBe(hashWorld(b));
  });
});
