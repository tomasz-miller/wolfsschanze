import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../../src/core/math';
import { parseLevel } from '../../../src/level/parse';
import type { LevelObject } from '../../../src/level/types';
import { usesCover } from '../../../src/sim/ai/fsm';
import { lineOfSight } from '../../../src/sim/ai/perception';
import { squadOf } from '../../../src/sim/ai/tactics';
import { hashWorld } from '../../../src/sim/hash';
import { BLOCKED_REPATH_TIME, CHASE_HOLD_DIST, ENEMY_RADIUS, ORDER_TTL, REPATH_INTERVAL } from '../../../src/sim/tuning';
import type { ActiveOrder, Command, Enemy, OrderId, SimEvent, World } from '../../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../../src/sim/world';

// A room (x 1..8, y 1..5) with a pillar at (5,3). Seen from the player at (7.5,3.5) the pillar hides (4,2), one step
// from the guard's post (4,1), and the tile east of it, (5,2), sees the player again: cover (4,2), peek (5,2).
const PILLAR = ['##########', '#........#', '#........#', '#....#...#', '#........#', '#........#', '##########'];
// The same room without the pillar.
const OPEN = ['##########', '#........#', '#........#', '#........#', '#........#', '#........#', '##########'];

const PLAYER = { x: 7.5, y: 3.5 };
const COVER = { tile: { x: 4.5, y: 2.5 }, peek: { x: 5.5, y: 2.5 } };
const REPATH_TICKS = Math.round(REPATH_INTERVAL * 60);
const BLOCKED_TICKS = Math.round(BLOCKED_REPATH_TIME * 60);
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

function mk(grid: string[], objects: LevelObject[], player: Vec2 = PLAYER, seed = 11): World {
  const level = parseLevel({ id: 't', name: 'T', grid, objects, player: { ...player, facing: 'W' } });
  const w = createWorld(level, seed, DEFAULT_LOADOUT);
  w.player.god = true;
  return w;
}

const guard = (x: number, y: number, facing: 'N' | 'E' | 'S' | 'W' = 'E'): LevelObject => ({
  type: 'enemy',
  kind: 'guard',
  x,
  y,
  facing,
});

const sameTile = (a: Vec2, b: Vec2): boolean => Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y);
const at = (e: Enemy, p: Vec2): boolean => Math.hypot(e.pos.x - p.x, e.pos.y - p.y) < 1e-6;
const shotsBy = (ev: SimEvent[], id: number) => ev.filter((x) => x.t === 'shot' && x.by === id);

function tick(w: World, cmd: Command = IDLE): SimEvent[] {
  step(w, cmd);
  return takeEvents(w);
}

/** Steps until `done` holds (at most `max` ticks), failing otherwise; returns the events of every tick stepped. */
function until(w: World, done: (ev: SimEvent[]) => boolean, max = 600): SimEvent[] {
  const all: SimEvent[] = [];
  for (let i = 0; i < max; i++) {
    const ev = tick(w);
    all.push(...ev);
    if (done(ev)) return all;
  }
  throw new Error(`condition not met within ${max} ticks`);
}

/** The PILLAR room with the guard at its post: steps through its first shot and returns the world. */
function afterFirstShot(objects: LevelObject[] = [guard(4.5, 1.5)]): { w: World; e: Enemy } {
  const w = mk(PILLAR, objects);
  const e = w.enemies[0]!;
  until(w, (ev) => shotsBy(ev, e.id).length > 0);
  return { w, e };
}

describe('cover in chase (AI stage B Task 2)', () => {
  it('after a shot a guard walks to its cover tile instead of closing to CHASE_HOLD_DIST', () => {
    const { w, e } = afterFirstShot();
    // Back in chase with the cooldown running, it picks the cover on the first tick it sees the player.
    tick(w);
    expect(e.state).toBe('chase');
    expect(e.cover).toEqual(COVER);
    until(w, () => at(e, COVER.tile), 60);
    // It hides: the cover tile has no line of sight to the player and the guard stays farther than the hold distance.
    expect(lineOfSight(w, e.pos, w.player.pos)).toBe(false);
    for (let i = 0; i < 20 && e.cooldown > 0.05; i++) {
      tick(w);
      expect(at(e, COVER.tile)).toBe(true);
      expect(Math.hypot(e.pos.x - PLAYER.x, e.pos.y - PLAYER.y)).toBeGreaterThan(CHASE_HOLD_DIST);
      // It faces the player's last known position.
      const want = Math.atan2(e.lastSeen!.y - e.pos.y, e.lastSeen!.x - e.pos.x);
      expect(e.angle).toBeCloseTo(want, 9);
    }
  });

  it('when its cooldown is ready it steps to the peek tile, fires, and returns to cover', () => {
    const { w, e } = afterFirstShot();
    until(w, () => at(e, COVER.tile), 90);
    // Hidden until the cooldown runs out: no shot, no move.
    const hidden = until(w, () => !at(e, COVER.tile), 200);
    expect(shotsBy(hidden, e.id)).toEqual([]);
    expect(e.cooldown).toBeLessThanOrEqual(1e-9);
    // Out towards the peek: it fires from between the cover tile's centre and the peek's, where it sees the player.
    let shotAt: Vec2 | undefined;
    until(
      w,
      (ev) => {
        if (shotsBy(ev, e.id).length > 0) shotAt = { ...e.pos };
        return shotAt !== undefined;
      },
      120,
    );
    expect(shotAt!.y).toBeCloseTo(COVER.tile.y, 9);
    expect(shotAt!.x).toBeGreaterThan(COVER.tile.x);
    expect(shotAt!.x).toBeLessThanOrEqual(COVER.peek.x + 1e-9);
    expect(lineOfSight(w, shotAt!, w.player.pos)).toBe(true);
    // Then back to the cover tile, with the cover kept.
    until(w, () => at(e, COVER.tile), 60);
    expect(e.cover).toEqual(COVER);
    expect(e.state).toBe('chase');
  });

  it('on the peek with its cooldown ready and no sight of the player it drops cover and chases to lastSeen', () => {
    const { w, e } = afterFirstShot();
    until(w, () => at(e, COVER.tile), 90);
    const seen = { ...e.lastSeen! };
    expect(seen).toEqual(PLAYER);
    // The player moves to (6.5,4.5), which the pillar hides from both the cover tile and the peek.
    w.player.pos = { x: 6.5, y: 4.5 };
    expect(lineOfSight(w, COVER.tile, w.player.pos)).toBe(false);
    expect(lineOfSight(w, COVER.peek, w.player.pos)).toBe(false);
    // It waits out its cooldown in cover, then walks to the peek without firing.
    const out = until(w, () => at(e, COVER.peek), 300);
    expect(shotsBy(out, e.id)).toEqual([]);
    expect(e.cover).toEqual(COVER);
    // On the peek it cannot see the player: cover goes and it chases on towards lastSeen in the same tick.
    tick(w);
    expect('cover' in e).toBe(false);
    expect(e.state).toBe('chase');
    expect(e.lastSeen).toEqual(seen);
    const d0 = Math.hypot(COVER.peek.x - seen.x, COVER.peek.y - seen.y);
    const d1 = Math.hypot(e.pos.x - seen.x, e.pos.y - seen.y);
    expect(d1).toBeLessThan(d0);
    // It keeps closing on lastSeen without taking cover again.
    for (let i = 0; i < 10; i++) {
      const before = Math.hypot(e.pos.x - seen.x, e.pos.y - seen.y);
      tick(w);
      expect('cover' in e).toBe(false);
      expect(e.state).toBe('chase');
      expect(Math.hypot(e.pos.x - seen.x, e.pos.y - seen.y)).toBeLessThan(before);
    }
  });

  it('arriving on the peek facing away, it turns to lastSeen and fires', () => {
    const { w, e } = afterFirstShot();
    until(w, () => at(e, COVER.tile), 90);
    // Put it on the peek with its cooldown ready and its back to the player: it cannot see him as it stands.
    e.pos = { ...COVER.peek };
    e.path = [];
    e.angle = Math.PI;
    e.cooldown = 0;
    tick(w);
    expect(e.state).toBe('attack');
    expect(e.cover).toEqual(COVER);
    expect(e.angle).toBeCloseTo(Math.atan2(PLAYER.y - COVER.peek.y, PLAYER.x - COVER.peek.x), 9);
    const ev = until(w, (x) => shotsBy(x, e.id).length > 0, 60);
    expect(shotsBy(ev, e.id).length).toBe(1);
  });

  it('with no cover in range it closes in as before', () => {
    const w = mk(OPEN, [guard(4.5, 1.5)]);
    const e = w.enemies[0]!;
    until(w, (ev) => shotsBy(ev, e.id).length > 0);
    let closest = Infinity;
    for (let i = 0; i < 120; i++) {
      tick(w);
      expect('cover' in e).toBe(false);
      closest = Math.min(closest, Math.hypot(e.pos.x - PLAYER.x, e.pos.y - PLAYER.y));
    }
    expect(closest).toBeLessThanOrEqual(CHASE_HOLD_DIST + 1e-9);
  });

  it('re-picks cover within REPATH_INTERVAL when the player walks round the pillar', () => {
    const { w, e } = afterFirstShot();
    until(w, () => at(e, COVER.tile), 90);
    // Keep the cooldown running so it stays in cover; the player steps out where the cover tile sees him.
    e.cooldown = 100;
    w.player.pos = { x: 7.5, y: 1.5 };
    const changed = w.tick;
    until(w, () => e.cover !== undefined && !sameTile(e.cover.tile, COVER.tile), REPATH_TICKS + 1);
    expect(w.tick - changed).toBeLessThanOrEqual(REPATH_TICKS + 1);
    expect(lineOfSight(w, e.cover!.tile, e.lastSeen!)).toBe(false);
    expect(lineOfSight(w, e.cover!.peek, e.lastSeen!)).toBe(true);

    // The player keeps stepping onto whatever cover tile the guard picks, so the cover is exposed at once: new covers
    // are still picked at least REPATH_INTERVAL apart.
    const picks: number[] = [];
    let last = e.cover;
    for (let i = 0; i < 300; i++) {
      if (e.cover) w.player.pos = { ...e.cover.tile };
      tick(w);
      if (e.cover !== undefined && e.cover !== last) picks.push(w.tick);
      last = e.cover;
    }
    expect(picks.length).toBeGreaterThan(2);
    for (let i = 1; i < picks.length; i++) expect(picks[i]! - picks[i - 1]!).toBeGreaterThanOrEqual(REPATH_TICKS);
  });

  it('drops cover and chases when its peek tile is taken by another enemy', () => {
    // A second guard far away, not a partner, facing away from the player.
    const { w, e } = afterFirstShot([guard(4.5, 1.5), guard(1.5, 5.5, 'W')]);
    until(w, () => at(e, COVER.tile), 90);
    const other = w.enemies[1]!;
    expect(other.state).toBe('stand');
    // It steps onto the peek tile, its back to the player.
    other.pos = { ...COVER.peek };
    other.angle = Math.PI;
    until(w, () => e.cooldown <= 1e-9, 200);
    tick(w);
    expect('cover' in e).toBe(false);
    expect(['chase', 'attack']).toContain(e.state);
    // It goes after the player round the pillar instead of waiting for the peek.
    const from = { ...e.pos };
    until(w, () => e.state === 'attack' || !sameTile(e.pos, from), 120);
    expect('cover' in e).toBe(false);
    expect(other.state).toBe('stand');
  });

  it('jammed on the way to its peek by an enemy with no way round, it drops cover and chases on', () => {
    // A second guard far away, not a partner, facing away from the player.
    const { w, e } = afterFirstShot([guard(4.5, 1.5), guard(1.5, 5.5, 'W')]);
    until(w, () => at(e, COVER.tile), 90);
    const other = w.enemies[1]!;
    // The player moves to (6.5,4.5), which the pillar hides from the cover tile and the peek: no shot on the way.
    w.player.pos = { x: 6.5, y: 4.5 };
    until(w, () => e.cooldown <= 1e-9, 200);
    // The cooldown has just run out and the guard has taken its first step to the peek. The other guard now stands in
    // the corner of the cover tile, right in that step: its centre is not on the peek tile (the goal now), so the
    // cover is not given up for a taken tile, and it shares the guard's tile, so there is no path round it.
    expect(e.pos.x - COVER.tile.x).toBeLessThan(0.05);
    other.pos = { x: e.pos.x + 0.45, y: 2.9 };
    other.angle = Math.PI;
    expect(sameTile(other.pos, COVER.tile)).toBe(true);
    expect(Math.hypot(other.pos.x - e.pos.x, other.pos.y - e.pos.y)).toBeGreaterThan(2 * ENEMY_RADIUS);
    // Held up, it keeps the cover for BLOCKED_REPATH_TIME, then gives it up as stuck.
    let held = 0;
    until(
      w,
      () => {
        if ('cover' in e) held++;
        return !('cover' in e);
      },
      BLOCKED_TICKS + 60,
    );
    expect(held).toBeGreaterThanOrEqual(BLOCKED_TICKS - 2);
    expect(e.state).toBe('chase');
    expect(sameTile(e.pos, COVER.tile)).toBe(true);
    expect(e.blockedBy).toBeUndefined();
    expect(other.state).toBe('stand');
    // The way free again, the chase goes on at once: it leaves the cover tile for the player's last known position.
    other.pos = { x: 1.5, y: 5.5 };
    until(w, () => !sameTile(e.pos, COVER.tile), 60);
    expect(e.state).toBe('chase');
    expect('cover' in e).toBe(false);
  });

  it('with no path to its cover tile it drops cover and chases in the same tick', () => {
    // The PILLAR room with a pocket (10,1) behind a locked brass door (9,1).
    const grid = ['############', '#........B.#', '#........###', '#....#...###', '#........###', '#........###', '############'];
    const w = mk(grid, [guard(4.5, 1.5)]);
    const e = w.enemies[0]!;
    until(w, (ev) => shotsBy(ev, e.id).length > 0);
    until(w, () => e.cover !== undefined, 5);
    until(w, () => e.repath <= 0, REPATH_TICKS + 1);
    expect(e.cooldown).toBeGreaterThan(0.1);
    // Its cover is now the pocket: hidden from the player, and behind the locked door there is no path to it.
    e.cover = { tile: { x: 10.5, y: 1.5 }, peek: { x: 8.5, y: 1.5 } };
    e.path = [];
    const from = { ...e.pos };
    tick(w);
    expect('cover' in e).toBe(false);
    expect(e.state).toBe('chase');
    // The vanilla chase ran in the same tick: it sees the player and closes in on him.
    expect(e.pos).not.toEqual(from);
    expect(dist(e.pos, PLAYER)).toBeLessThan(dist(from, PLAYER));
  });

  it('flank, fallBack, ambush and reckless push ignore cover; an order arriving deletes cover', () => {
    const w = mk(PILLAR, [guard(4.5, 1.5), { type: 'enemy', kind: 'dog', x: 1.5, y: 5.5, facing: 'W' }]);
    const [g, dog] = w.enemies as [Enemy, Enemy];
    const order = (kind: OrderId, aggression: 0 | 1 | 2 = 1): ActiveOrder => ({ kind, aggression, until: 1e9 });
    delete g.order;
    expect(usesCover(g)).toBe(true);
    for (const [o, want] of [
      [order('push', 0), true],
      [order('push', 1), true],
      [order('push', 2), false],
      [order('raiseAlarm'), true],
      [order('flank'), false],
      [order('fallBack'), false],
      [order('ambush'), false],
    ] as const) {
      g.order = o;
      expect(usesCover(g), `${o.kind} ${o.aggression}`).toBe(want);
    }
    delete g.order;
    expect(usesCover(dog)).toBe(false);

    // A reckless push arriving by advice while it hides deletes its cover on its next chase tick.
    const { w: w2, e } = afterFirstShot();
    until(w2, () => at(e, COVER.tile), 90);
    expect(e.cover).toEqual(COVER);
    const advice = { squad: squadOf(w2, e), order: { push: 1 }, aggression: [0, 0, 1] as [number, number, number] };
    tick(w2, { ...IDLE, tactics: [advice] });
    expect(e.order).toMatchObject({ kind: 'push', aggression: 2 });
    expect('cover' in e).toBe(false);
    expect(e.order!.until - w2.tick).toBeLessThanOrEqual(Math.round(ORDER_TTL * 60));

    // A flank set while it hides: cover goes on the next tick too.
    const { w: w3, e: e3 } = afterFirstShot();
    until(w3, () => at(e3, COVER.tile), 90);
    e3.order = order('flank');
    tick(w3);
    expect('cover' in e3).toBe(false);
  });

  it('a reckless push arriving on the way to cover drops the old path, so it never walks on away from the player', () => {
    // From (5,2) its cover (4,2) lies away from the player: the walk there takes it farther off.
    const w = mk(PILLAR, [guard(5.5, 2.5)]);
    const e = w.enemies[0]!;
    until(w, (ev) => shotsBy(ev, e.id).length > 0);
    tick(w);
    tick(w);
    expect(e.cover).toEqual(COVER);
    expect(sameTile(e.pos, COVER.tile)).toBe(false);
    const advice = { squad: squadOf(w, e), order: { push: 1 }, aggression: [0, 0, 1] as [number, number, number] };
    tick(w, { ...IDLE, tactics: [advice] });
    expect(e.order).toMatchObject({ kind: 'push', aggression: 2 });
    expect('cover' in e).toBe(false);
    let d = dist(e.pos, PLAYER);
    for (let i = 0; i < 10; i++) {
      tick(w);
      const now = dist(e.pos, PLAYER);
      expect(now, `tick ${i}`).toBeLessThanOrEqual(d + 1e-9);
      d = now;
    }
  });

  it('dogs never take cover', () => {
    const w = mk(PILLAR, [{ type: 'enemy', kind: 'dog', x: 4.5, y: 1.5, facing: 'E' }]);
    const dog = w.enemies[0]!;
    for (let i = 0; i < 600; i++) {
      tick(w);
      expect('cover' in dog).toBe(false);
    }
    // It closed in and bit (god mode emits no hit; the bite stamps lastShotTick).
    expect(dog.lastShotTick).toBeGreaterThan(0);
  });

  it('same seed and commands give the same hash', () => {
    const play = (): { hash: string; covered: boolean } => {
      const w = mk(PILLAR, [guard(4.5, 1.5), guard(1.5, 5.5, 'N')], PLAYER, 5);
      let covered = false;
      for (let i = 0; i < 900; i++) {
        const cmd: Command = { ...IDLE, strafe: Math.floor(i / 90) % 2 === 0 ? 1 : -1, turn: 0 };
        tick(w, cmd);
        if (w.enemies.some((x) => x.cover !== undefined)) covered = true;
      }
      return { hash: hashWorld(w), covered };
    };
    const a = play();
    const b = play();
    expect(a.covered).toBe(true);
    expect(b.hash).toBe(a.hash);
  });
});
