import { describe, expect, it } from 'vitest';
import { DT } from '../../../src/core/fixedStep';
import type { Vec2 } from '../../../src/core/math';
import { BOSS_ARENA_LEVEL, LEVEL_1 } from '../../../src/level/levels';
import { parseLevel } from '../../../src/level/parse';
import type { LevelSource } from '../../../src/level/types';
import { makeWay } from '../../../src/sim/ai/bosses/bossDogs';
import { hidden } from '../../../src/sim/ai/bosses/stealth';
import { damageEnemy } from '../../../src/sim/ai/combat';
import { findPath } from '../../../src/sim/ai/pathfind';
import { lineOfSight } from '../../../src/sim/ai/perception';
import { hashWorld } from '../../../src/sim/hash';
import { BOSS_DOGS_ALIVE, DOG_LURK_MAX, DOG_LURK_NEAR, DOG_MELEE_RANGE } from '../../../src/sim/tuning';
import type { Enemy, SimEvent, World } from '../../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../../src/sim/world';

// BOSS_ARENA_LEVEL: the arena is (5..12, 1..7) with pillars at (8,2) and (8,6); the boss starts on (11.5, 4.5).
const ticks = (s: number): number => Math.round(s / DT);
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const centre = (p: Vec2): Vec2 => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 });
const key = (p: Vec2): string => `${Math.floor(p.x)},${Math.floor(p.y)}`;
const boss = (w: World): Enemy => w.enemies.find((e) => e.kind === 'boss')!;
const dogsOf = (w: World): Enemy[] => w.enemies.filter((e) => e.owner === boss(w).id);

/** A god-mode player at `player` facing `angle`, every other enemy of the level dead, the boss activated by a hit. */
function fight(src: LevelSource, player: Vec2, angle = 0, seed = 4): World {
  const w = createWorld(parseLevel(src), seed, DEFAULT_LOADOUT);
  for (const e of w.enemies) {
    if (e.kind === 'boss') continue;
    e.state = 'dead';
    e.health = 0;
  }
  w.player.god = true;
  w.player.pos = { x: player.x, y: player.y };
  w.player.angle = angle;
  damageEnemy(w, boss(w).id, 1);
  takeEvents(w);
  return w;
}

function tick(w: World): SimEvent[] {
  step(w, IDLE);
  return takeEvents(w);
}

describe("Ratzenhuber's dogs lurk (AI stage B Task 5)", () => {
  it('are released on two tiles hidden from the player, as near him as such tiles are, and wait there', () => {
    const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 });
    const ev = tick(w);
    const dogs = dogsOf(w);
    expect(dogs).toHaveLength(BOSS_DOGS_ALIVE);
    // The hidden tiles nearest (11.5, 4.5): behind the north pillar and behind the south one.
    expect(dogs.map((d) => key(d.pos))).toEqual(['11,1', '11,7']);
    expect(w.stats.enemies).toBe(3);
    for (const d of dogs) {
      expect(ev).toContainEqual({ t: 'bark', enemy: d.id });
      expect(d.state).toBe('chase');
      expect(d.lurk).toEqual({ since: w.tick - 1, tile: centre(d.pos) });
      expect(hidden(w, centre(d.pos))).toBe(true);
    }
    // Until the boss strikes they stay out of the player's sight and do not come nearer.
    const b = boss(w);
    const from = dogs.map((d) => dist(d.pos, w.player.pos));
    while (b.boss!.strike === undefined && w.tick < ticks(3.9)) {
      tick(w);
      if (b.boss!.strike !== undefined) break;
      dogs.forEach((d, i) => {
        expect(d.lurk).toBeDefined();
        expect(lineOfSight(w, w.player.pos, d.pos)).toBe(false);
        expect(dist(d.pos, w.player.pos)).toBeGreaterThanOrEqual(from[i]! - 1e-9);
      });
    }
    expect(b.boss!.strike).toBeDefined();
    // The boss did not take a tile a dog waits on.
    expect(dogs.map((d) => key(d.pos))).not.toContain(key(b.pos));
  });

  it('charge together, on the tick the striking boss comes into sight of the player, and bite', () => {
    const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 });
    tick(w);
    const b = boss(w);
    const dogs = dogsOf(w);
    let charged = -1;
    let struck = -1;
    for (let t = 0; t < ticks(DOG_LURK_MAX) - 2 && charged < 0; t++) {
      tick(w);
      if (struck < 0 && b.boss!.strike !== undefined && lineOfSight(w, b.pos, w.player.pos)) struck = w.tick;
      if (dogs.some((d) => d.lurk === undefined)) charged = w.tick;
    }
    expect(struck).toBeGreaterThan(0);
    expect(charged).toBe(struck);
    for (const d of dogs) expect('lurk' in d).toBe(false);
    // They run at the player and bite him: nothing sends them back to lurk.
    w.player.god = false;
    w.player.health = 1e6;
    let bites = 0;
    for (let t = 0; t < ticks(4); t++) {
      for (const e of tick(w)) if (e.t === 'hit' && e.target === 'player' && dogs.some((d) => d.id === e.by)) bites++;
      for (const d of dogs) expect('lurk' in d).toBe(false);
    }
    expect(bites).toBeGreaterThanOrEqual(2);
    for (const d of dogs) expect(dist(d.pos, w.player.pos)).toBeLessThanOrEqual(DOG_MELEE_RANGE + 0.6);
  });

  it('come at the player from two sides: more than 60 degrees apart at 2 tiles from him', () => {
    for (const [src, at] of [
      [BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 }],
      [BOSS_ARENA_LEVEL, { x: 8.5, y: 4.5 }],
      [LEVEL_1, { x: 30.5, y: 8.5 }],
    ] as [LevelSource, Vec2][]) {
      const w = fight(src, at);
      tick(w);
      const dogs = dogsOf(w);
      const bearing = new Map<number, number>();
      for (let t = 0; t < ticks(DOG_LURK_MAX + 4) && bearing.size < 2; t++) {
        tick(w);
        for (const d of dogs) {
          if (!bearing.has(d.id) && dist(d.pos, at) <= 2) bearing.set(d.id, Math.atan2(d.pos.y - at.y, d.pos.x - at.x));
        }
      }
      expect(bearing.size).toBe(2);
      const [a, b] = [...bearing.values()];
      const apart = (Math.acos(Math.cos(a! - b!)) * 180) / Math.PI;
      expect(apart).toBeGreaterThan(60);
    }
  });

  it('charge on their own after DOG_LURK_MAX when the boss cannot strike', () => {
    // LEVEL_1, the player in the antechamber behind the shut arena door (33,11): no band tile, so no strike.
    const w = fight(LEVEL_1, { x: 33.5, y: 13.5 }, -Math.PI / 2);
    tick(w);
    const dogs = dogsOf(w);
    expect(dogs).toHaveLength(2);
    const since = dogs[0]!.lurk!.since;
    while (w.tick < since + ticks(DOG_LURK_MAX)) {
      for (const d of dogs) expect(d.lurk).toBeDefined();
      tick(w);
    }
    tick(w);
    for (const d of dogs) expect('lurk' in d).toBe(false);
    expect(boss(w).boss!.strike).toBeUndefined();
  });

  it('charge at once when hit, when the player sees them and when he comes within DOG_LURK_NEAR', () => {
    const hit = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 });
    tick(hit);
    const [a, b] = dogsOf(hit);
    damageEnemy(hit, a!.id, 1);
    expect('lurk' in a!).toBe(false);
    expect(b!.lurk).toBeDefined();

    const seen = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 });
    tick(seen);
    // The player steps to where he sees the north dog on (11,1) along row 1, but not the south one behind the
    // pillar (8,2).
    seen.player.pos = { x: 7.5, y: 1.5 };
    const [n, s] = dogsOf(seen);
    expect(lineOfSight(seen, seen.player.pos, n!.pos)).toBe(true);
    expect(lineOfSight(seen, seen.player.pos, s!.pos)).toBe(false);
    tick(seen);
    expect('lurk' in n!).toBe(false);
    expect(s!.lurk).toBeDefined();

    const near = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 });
    tick(near);
    const [, south] = dogsOf(near);
    // DOG_LURK_NEAR away or nearer (in this arena that is always in sight of it too).
    near.player.pos = { x: south!.pos.x - DOG_LURK_NEAR + 0.1, y: south!.pos.y };
    tick(near);
    expect('lurk' in south!).toBe(false);
  });

  it('never hold their master up: with the dogs alive he does not stand still for 1.5 s in sight of the player', () => {
    // Regression. LEVEL_1, the player south of the central block: a charging dog and the boss met head-on between a
    // pillar and the wall and held each other for good (27 s of 30). On the dev arena, the player in its north-east:
    // two dogs in a row pinned him against the wall. A dog now backs off from him at once (makeWay).
    const cases: [LevelSource, Vec2, number][] = [
      [LEVEL_1, { x: 31.5, y: 8.5 }, Math.PI / 2],
      [LEVEL_1, { x: 35.5, y: 2.5 }, Math.PI],
      [BOSS_ARENA_LEVEL, { x: 12.5, y: 1.5 }, Math.PI],
    ];
    for (const [src, player, angle] of cases) {
      const w = fight(src, player, angle);
      const b = boss(w);
      let still = 0;
      let longest = 0;
      for (let t = 0; t < ticks(30); t++) {
        const from = { ...b.pos };
        tick(w);
        // His dogs cannot be killed here, so they stay in his way all the time.
        for (const d of dogsOf(w)) d.health = 15;
        still = dist(from, b.pos) < 1e-6 && lineOfSight(w, w.player.pos, b.pos) ? still + 1 : 0;
        longest = Math.max(longest, still);
      }
      expect(longest * DT).toBeLessThanOrEqual(1.5);
    }
  });

  it('a dog penned in between a wall and its master is freed: he steps back from it after one stall', () => {
    // Regression (fix round 1). LEVEL_1, north wall of the arena: the dog flush against the wall, the boss touching it
    // from the south-west and walking east past it. The dog could not back off, he kept sending it back, and neither
    // moved again (300 ticks and more).
    const w = fight(LEVEL_1, { x: 35.27, y: 6.49 });
    const b = boss(w);
    tick(w);
    const [dog, other] = dogsOf(w);
    b.pos = { x: 32.44, y: 2.84 };
    dog!.pos = { x: 32.7, y: 2.3 };
    other!.pos = { x: 28.5, y: 9.5 };
    b.path = [{ x: 33.5, y: 2.5 }];
    b.repath = 0.5;
    const at = { ...b.pos };
    const dogAt = { ...dog!.pos };
    let still = 0;
    let longest = 0;
    let stepped = false;
    let far = 0;
    for (let t = 0; t < ticks(5); t++) {
      const from = { ...b.pos };
      tick(w);
      for (const d of dogsOf(w)) d.health = 15;
      if (b.giveWay > 0) stepped = true;
      far = Math.max(far, dist(b.pos, at));
      still = dist(from, b.pos) < 1e-6 ? still + 1 : 0;
      longest = Math.max(longest, still);
      const a = b.boss!.arena;
      expect(b.pos.x >= a.x0 && b.pos.x < a.x1 + 1 && b.pos.y >= a.y0 && b.pos.y < a.y1 + 1).toBe(true);
    }
    expect(stepped).toBe(true);
    expect(b.giveWay).toBe(0);
    expect(longest * DT).toBeLessThanOrEqual(1.5);
    expect(far).toBeGreaterThan(0.5);
    expect(dist(dog!.pos, dogAt)).toBeGreaterThan(0.5);
    for (const d of dogsOf(w)) if (d.giveWay === 0) expect('aside' in d).toBe(false);
  });

  it('a dog that cannot back straight away from him steps aside along the wall', () => {
    // The dog in the north-west corner of the dev arena, he south-east of it: straight back is into the corner.
    const w = fight(BOSS_ARENA_LEVEL, { x: 12.5, y: 7.5 }, Math.PI);
    const b = boss(w);
    tick(w);
    const [dog, other] = dogsOf(w);
    other!.pos = { x: 12.5, y: 1.5 };
    b.pos = { x: 5.9, y: 1.9 };
    b.path = [];
    b.repath = 1;
    dog!.pos = { x: 5.3, y: 1.3 };
    const from = { ...dog!.pos };
    makeWay(dog!, b.id);
    for (let t = 0; t < 6; t++) tick(w);
    expect(dist(dog!.pos, from)).toBeGreaterThan(0.1);
  });

  it('once the boss is dead his dog gives way like any enemy: straight back, never aside', () => {
    // Fix round 2 (spec criterion 12). The corner of the test above, but the boss dead and the other dog in his place.
    const w = fight(BOSS_ARENA_LEVEL, { x: 12.5, y: 7.5 }, Math.PI);
    tick(w);
    const [dog, other] = dogsOf(w);
    damageEnemy(w, boss(w).id, 1000);
    takeEvents(w);
    other!.pos = { x: 5.95, y: 1.95 };
    dog!.pos = { x: 5.3, y: 1.3 };
    const from = { ...dog!.pos };
    makeWay(dog!, other!.id);
    for (let t = 0; t < 6; t++) {
      tick(w);
      for (const d of dogsOf(w)) d.health = 15;
      expect('aside' in dog!).toBe(false);
    }
    expect(dist(dog!.pos, from)).toBeLessThan(1e-6);
  });

  it('are plain dogs again once the boss is dead: no lurking, the shortest path', () => {
    const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 });
    tick(w);
    const dogs = dogsOf(w);
    for (const d of dogs) expect(d.lurk).toBeDefined();
    damageEnemy(w, boss(w).id, 1000);
    takeEvents(w);
    const want = dogs.map((d) => findPath(w, d.pos, w.player.pos)!);
    tick(w);
    dogs.forEach((d, i) => {
      expect('lurk' in d).toBe(false);
      expect(d.state).toBe('chase');
      // One tick along the path findPath gives: the same nodes, less any already reached.
      expect(want[i]!.slice(want[i]!.length - d.path.length)).toEqual(d.path);
      expect(d.path.length).toBeGreaterThan(0);
    });
    // A dog killed while it lurks keeps no field either.
    const k = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 });
    tick(k);
    const dog = dogsOf(k)[0]!;
    damageEnemy(k, dog.id, 999);
    expect(dog.state).toBe('dead');
    expect('lurk' in dog).toBe(false);
  });

  it('the store dogs of LEVEL_1, which have no owner, never lurk', () => {
    const w = createWorld(parseLevel(LEVEL_1), 4, DEFAULT_LOADOUT);
    w.player.god = true;
    // In the store (16-22 / 12-17), in sight of both dogs.
    w.player.pos = { x: 21.5, y: 16.5 };
    const dogs = w.enemies.filter((e) => e.kind === 'dog');
    expect(dogs).toHaveLength(2);
    let chased = false;
    for (let t = 0; t < ticks(4); t++) {
      tick(w);
      for (const d of dogs) {
        expect('lurk' in d).toBe(false);
        expect(d.owner).toBeUndefined();
        if (d.state === 'chase') chased = true;
      }
    }
    expect(chased).toBe(true);
  });

  it('same seed and commands give the same hash', () => {
    const run = (): World => {
      const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 }, 0, 11);
      w.player.god = false;
      w.player.health = 1e6;
      for (let t = 0; t < ticks(15); t++) {
        step(w, { ...IDLE, turn: 0.02 });
        takeEvents(w);
        // One dog dies, so a third is released at 12 s.
        if (t === ticks(5)) damageEnemy(w, dogsOf(w)[0]!.id, 999);
      }
      return w;
    };
    const a = run();
    expect(dogsOf(a).length).toBeGreaterThanOrEqual(3);
    expect(hashWorld(a)).toBe(hashWorld(run()));
  });
});
