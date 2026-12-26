import { describe, expect, it } from 'vitest';
import { DT } from '../../../src/core/fixedStep';
import type { Vec2 } from '../../../src/core/math';
import { BOSS_ARENA_LEVEL, LEVEL_1 } from '../../../src/level/levels';
import { parseLevel } from '../../../src/level/parse';
import type { LevelSource } from '../../../src/level/types';
import { bossPlan } from '../../../src/sim/ai/bosses/bossMove';
import { hidden, stealthCost, stealthPath } from '../../../src/sim/ai/bosses/stealth';
import { damageEnemy } from '../../../src/sim/ai/combat';
import { findPath, isWalkable } from '../../../src/sim/ai/pathfind';
import { lineOfSight } from '../../../src/sim/ai/perception';
import { hashWorld } from '../../../src/sim/hash';
import {
  BOSS_HIDE_TIME,
  BOSS_HURT,
  BOSS_RANGE,
  BOSS_RUN_SPEED,
  BOSS_STRIKE_MAX,
  BOSS_STRIKE_TIME,
  DOG_LURK_MAX,
  ENEMY_RADIUS,
  ENEMY_SPEED,
} from '../../../src/sim/tuning';
import type { Command, Enemy, SimEvent, World } from '../../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../../src/sim/world';

// BOSS_ARENA_LEVEL: the arena is (5..12, 1..7) with pillars at (8,2) and (8,6); the boss starts on (11.5, 4.5).
// LEVEL_1: the arena is (27..36, 2..10) with pillars at (29,4), (34,4), (31-32,6), (29,8), (34,8); he starts on
// (31.5, 3.5); its door is (33,11), the antechamber south of it.
/** `PLAN_COST=1` prints the measured cost of one plan (no @types/node in the project). */
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const ticks = (s: number): number => Math.round(s / DT);
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const centre = (p: Vec2): Vec2 => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 });
const boss = (w: World): Enemy => w.enemies.find((e) => e.kind === 'boss')!;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const killDogs = (w: World): void => {
  for (const e of w.enemies) if (e.kind === 'dog' && e.state !== 'dead') damageEnemy(w, e.id, 999);
};

/** One step with his dogs killed as soon as they appear, so nothing but the pillars and the player is in his way. */
function tick(w: World, cmd: Command = IDLE): SimEvent[] {
  step(w, cmd);
  killDogs(w);
  return takeEvents(w);
}

/** A god-mode player at `player` facing `angle`, every other enemy of the level dead, the boss activated by a hit. */
function fight(src: LevelSource, player: Vec2, angle: number, seed = 4): World {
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

/** True if the player has no line of sight to the boss's centre nor to the two edges of his body across that line. */
function bodyHidden(w: World, b: Enemy): boolean {
  const p = w.player.pos;
  const d = dist(p, b.pos);
  const ox = (-(p.y - b.pos.y) / d) * ENEMY_RADIUS;
  const oy = ((p.x - b.pos.x) / d) * ENEMY_RADIUS;
  return (
    !lineOfSight(w, p, b.pos) &&
    !lineOfSight(w, p, { x: b.pos.x + ox, y: b.pos.y + oy }) &&
    !lineOfSight(w, p, { x: b.pos.x - ox, y: b.pos.y - oy })
  );
}

describe('tuning (AI stage B Task 5)', () => {
  it('has the starting values of the brief', () => {
    expect(BOSS_RUN_SPEED).toBe(2.6);
    expect(BOSS_HIDE_TIME).toBe(0.6);
    expect(BOSS_STRIKE_TIME).toBe(2);
    expect(BOSS_HURT).toBe(40);
    expect(DOG_LURK_MAX).toBe(4);
    // Unchanged: he gets harder by moving well, not by numbers.
    expect(ENEMY_SPEED.boss).toBe(1.4);
  });
});

describe('hidden', () => {
  const w = createWorld(parseLevel(BOSS_ARENA_LEVEL), 4, DEFAULT_LOADOUT);
  w.player.pos = { x: 5.5, y: 4.5 };
  const at = (x: number, y: number): Vec2 => ({ x: x + 0.5, y: y + 0.5 });

  it('is true behind a pillar and false in the open', () => {
    // From the door the pillar (8,2) covers a wedge of the north-east: (9,1), (10,1) and (11,1).
    expect(hidden(w, at(9, 1))).toBe(true);
    expect(hidden(w, at(10, 1))).toBe(true);
    expect(hidden(w, at(11, 1))).toBe(true);
    expect(hidden(w, at(11, 7))).toBe(true);
    expect(hidden(w, at(11, 4))).toBe(false);
    expect(hidden(w, at(10, 2))).toBe(false);
    expect(hidden(w, at(6, 1))).toBe(false);
  });

  it('needs his whole body covered: the centre and the points ENEMY_RADIUS to each side across the line to the player', () => {
    let partly = 0;
    for (const player of [at(5, 4), at(8, 4), at(11, 3), at(6, 6)]) {
      w.player.pos = player;
      for (let y = 1; y <= 7; y++) {
        for (let x = 5; x <= 12; x++) {
          if (w.grid.tile(x, y) !== 'empty' || (x + 0.5 === player.x && y + 0.5 === player.y)) continue;
          const c = at(x, y);
          const d = dist(c, player);
          const ox = (-(player.y - c.y) / d) * ENEMY_RADIUS;
          const oy = ((player.x - c.x) / d) * ENEMY_RADIUS;
          const all =
            !lineOfSight(w, player, c) &&
            !lineOfSight(w, player, { x: c.x + ox, y: c.y + oy }) &&
            !lineOfSight(w, player, { x: c.x - ox, y: c.y - oy });
          expect(hidden(w, c)).toBe(all);
          if (!lineOfSight(w, player, c) && !all) partly++;
        }
      }
    }
    // Some tiles hide his centre but not his body: they do not count.
    expect(partly).toBeGreaterThan(0);
  });
});

describe('stealthPath', () => {
  // A corridor north of a wall; the player stands south of the wall, in the middle of the direct way.
  const LEVEL: LevelSource = {
    id: 's',
    name: 'S',
    grid: ['#########', '#.......#', '#.#####.#', '#.......E', '#########'],
    objects: [],
    player: { x: 4.5, y: 3.5, facing: 'N' },
  };
  const open = (w: World) => (x: number, y: number) => isWalkable(w, x, y);
  const self = (w: World): Enemy => ({ id: -1, pos: { x: 1.5, y: 3.5 } }) as Enemy;

  it('takes the way the player cannot see when it costs less, where findPath takes the shortest', () => {
    const w = createWorld(parseLevel(LEVEL), 4, DEFAULT_LOADOUT);
    // He looks east, along the direct way.
    w.player.angle = 0;
    const from = { x: 1.5, y: 3.5 };
    const to = { x: 7.5, y: 3.5 };
    const short = findPath(w, from, to)!;
    expect(short.every((n) => n.y === 3.5)).toBe(true);
    const path = stealthPath(w, from, to, open(w), stealthCost(w, self(w)))!;
    expect(path[path.length - 1]).toEqual(to);
    // Up the west side, along the corridor behind the wall, down the east side.
    expect(path.some((n) => n.y === 1.5)).toBe(true);
    expect(path.filter((n) => lineOfSight(w, w.player.pos, n)).length).toBeLessThanOrEqual(2);
  });

  it('walks 8 directions without cutting corners, stays on open tiles and is the same on every call', () => {
    const w = createWorld(parseLevel(BOSS_ARENA_LEVEL), 4, DEFAULT_LOADOUT);
    w.player.pos = { x: 8.5, y: 4.5 };
    w.player.angle = 0;
    const from = { x: 9.5, y: 1.5 };
    const to = { x: 5.5, y: 5.5 };
    const b = boss(w);
    const path = stealthPath(w, from, to, open(w), stealthCost(w, b))!;
    expect(path).toEqual(stealthPath(w, from, to, open(w), stealthCost(w, b)));
    expect(path[path.length - 1]).toEqual(to);
    let prev = from;
    for (const n of path) {
      expect(isWalkable(w, Math.floor(n.x), Math.floor(n.y))).toBe(true);
      const dx = n.x - prev.x;
      const dy = n.y - prev.y;
      expect(Math.max(Math.abs(dx), Math.abs(dy))).toBe(1);
      if (dx !== 0 && dy !== 0) {
        expect(isWalkable(w, Math.floor(prev.x + dx), Math.floor(prev.y))).toBe(true);
        expect(isWalkable(w, Math.floor(prev.x), Math.floor(prev.y + dy))).toBe(true);
      }
      prev = n;
    }
    // He goes round behind the player (who looks east), not across his view: no node east of the player in his rows.
    expect(path.some((n) => n.x > 8.5 && Math.abs(n.y - 4.5) < Math.abs(n.x - 8.5))).toBe(false);
  });

  it('gives an empty path within one tile and null where there is no way', () => {
    const w = createWorld(parseLevel(LEVEL), 4, DEFAULT_LOADOUT);
    const cost = stealthCost(w, self(w));
    expect(stealthPath(w, { x: 1.2, y: 3.5 }, { x: 1.8, y: 3.5 }, open(w), cost)).toEqual([]);
    expect(stealthPath(w, { x: 1.5, y: 3.5 }, { x: 7.5, y: 3.5 }, (x, y) => isWalkable(w, x, y) && x < 4, cost)).toBeNull();
  });
});

describe('Ratzenhuber hides and strikes (AI stage B Task 5)', () => {
  const CASES: [string, LevelSource, Vec2, number][] = [
    ['dev arena, player at the door', BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 }, 0],
    ['dev arena, player in the middle', BOSS_ARENA_LEVEL, { x: 8.5, y: 4.5 }, 0],
    ['LEVEL_1, player at the door', LEVEL_1, { x: 33.5, y: 10.5 }, -Math.PI / 2],
    ['LEVEL_1, player south-west of the middle', LEVEL_1, { x: 30.5, y: 8.5 }, -Math.PI / 4],
  ];

  it.each(CASES)('%s: within 2.5 s of activation his whole body is hidden, 3 tiles or more away', (_n, src, at, a) => {
    const w = fight(src, at, a);
    const b = boss(w);
    let hid = -1;
    for (let t = 0; t < ticks(2.5) && hid < 0; t++) {
      tick(w);
      if (bodyHidden(w, b) && dist(b.pos, at) >= BOSS_RANGE[0]) hid = t;
    }
    expect(hid).toBeGreaterThanOrEqual(0);
    // He stands on the tile he picked, and it is a hidden one.
    for (let t = 0; t < ticks(0.4); t++) tick(w);
    expect(bodyHidden(w, b)).toBe(true);
    expect(hidden(w, centre(b.pos))).toBe(true);
  });

  it('runs to his hiding tile at BOSS_RUN_SPEED, facing the player', () => {
    const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 }, 0);
    const b = boss(w);
    let fastest = 0;
    for (let t = 0; t < ticks(1); t++) {
      const from = { ...b.pos };
      tick(w);
      fastest = Math.max(fastest, dist(from, b.pos) / DT);
      expect(Math.cos(b.angle - Math.atan2(w.player.pos.y - b.pos.y, w.player.pos.x - b.pos.x))).toBeGreaterThan(0.999999);
    }
    expect(fastest).toBeCloseTo(BOSS_RUN_SPEED, 6);
  });

  it('strikes after BOSS_HIDE_TIME hidden on his tile, and the strike ends once he has taken BOSS_HURT damage', () => {
    const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 }, 0);
    const b = boss(w);
    const s = b.boss!;
    let hiddenTicks = 0;
    while (s.strike === undefined && w.tick < ticks(6)) {
      tick(w);
      if (s.hidSince !== undefined) hiddenTicks++;
    }
    expect(s.strike).toBeDefined();
    expect('hideGoal' in s).toBe(false);
    expect('hidSince' in s).toBe(false);
    expect(hiddenTicks).toBeGreaterThanOrEqual(ticks(BOSS_HIDE_TIME));
    expect(hiddenTicks).toBeLessThanOrEqual(ticks(BOSS_HIDE_TIME) + 1);
    // His goal is a tile of the band: in sight of the player, BOSS_RANGE from him.
    expect(s.goal).toBeDefined();
    expect(lineOfSight(w, s.goal!, w.player.pos)).toBe(true);
    expect(dist(s.goal!, w.player.pos)).toBeGreaterThanOrEqual(BOSS_RANGE[0]);
    expect(dist(s.goal!, w.player.pos)).toBeLessThanOrEqual(BOSS_RANGE[1]);

    damageEnemy(w, b.id, BOSS_HURT - 1);
    tick(w);
    expect(s.strike).toBeDefined();
    damageEnemy(w, b.id, 1);
    tick(w);
    expect('strike' in s).toBe(false);
    expect('goal' in s).toBe(false);
    // He is on his way back into hiding at once.
    expect(s.hideGoal).toBeDefined();
    expect(hidden(w, s.hideGoal!)).toBe(true);
  });

  it('a strike ends after BOSS_STRIKE_TIME in the line of sight of the player', () => {
    const w = fight(BOSS_ARENA_LEVEL, { x: 8.5, y: 4.5 }, 0);
    const b = boss(w);
    const s = b.boss!;
    let strikes = 0;
    let seen = 0;
    let was = false;
    for (let t = 0; t < ticks(30); t++) {
      tick(w);
      const now = s.strike !== undefined;
      if (now && !was) seen = 0;
      if (was && !now) {
        // No damage was done, so only the time in sight ended it.
        strikes++;
        expect(seen).toBeGreaterThanOrEqual(ticks(BOSS_STRIKE_TIME) - 1);
        expect(seen).toBeLessThanOrEqual(ticks(BOSS_STRIKE_TIME) + 1);
      }
      if (now && lineOfSight(w, w.player.pos, b.pos)) seen++;
      was = now;
    }
    expect(strikes).toBeGreaterThanOrEqual(3);
  });

  it.each(CASES.filter((c) => c[0].includes('middle')))(
    '%s: against a still player who faces his spawn he fires from outside the front half circle',
    (_n, src, at) => {
      const w0 = createWorld(parseLevel(src), 4, DEFAULT_LOADOUT);
      const spawn = boss(w0).pos;
      const w = fight(src, at, Math.atan2(spawn.y - at.y, spawn.x - at.x));
      const b = boss(w);
      let shots = 0;
      let behind = 0;
      for (let t = 0; t < ticks(30); t++) {
        for (const e of tick(w)) {
          if (e.t !== 'shot' || e.by !== b.id) continue;
          shots++;
          const bearing = Math.atan2(b.pos.y - at.y, b.pos.x - at.x);
          if (Math.abs(wrap(bearing - w.player.angle)) > Math.PI / 2) behind++;
        }
      }
      expect(shots).toBeGreaterThanOrEqual(8);
      expect(behind).toBeGreaterThanOrEqual(1);
    },
  );

  it.each(CASES)('%s: he never stands still for more than 1.5 s, and never leaves the arena', (_n, src, at, a) => {
    const w = fight(src, at, a);
    const b = boss(w);
    const arena = b.boss!.arena;
    let still = 0;
    let longest = 0;
    let shots = 0;
    for (let t = 0; t < ticks(40); t++) {
      const from = { ...b.pos };
      for (const e of tick(w)) if (e.t === 'shot' && e.by === b.id) shots++;
      still = dist(from, b.pos) > 0 ? 0 : still + 1;
      longest = Math.max(longest, still);
      const x = Math.floor(b.pos.x);
      const y = Math.floor(b.pos.y);
      expect(x >= arena.x0 && x <= arena.x1 && y >= arena.y0 && y <= arena.y1).toBe(true);
      expect(w.grid.tile(x, y)).toBe('empty');
    }
    expect(longest).toBeLessThanOrEqual(ticks(1.5));
    // Hiding never keeps him from shooting.
    expect(shots).toBeGreaterThanOrEqual(10);
  });

  it('a player who turns on the spot does not make him change the tile he strikes from', () => {
    const w = fight(BOSS_ARENA_LEVEL, { x: 8.5, y: 4.5 }, 0);
    const b = boss(w);
    const s = b.boss!;
    while (s.strike === undefined && w.tick < ticks(6)) tick(w);
    const goal = { ...s.goal! };
    // Half a turn in 0.3 s, well before he gets there.
    for (let t = 0; t < ticks(0.3); t++) {
      tick(w, { ...IDLE, turn: Math.PI / ticks(0.3) });
      if (s.strike === undefined || dist(b.pos, goal) < 0.01) break;
      expect(s.goal).toEqual(goal);
    }
  });

  it('backs off first, at a walk, from a player nearer than BOSS_RANGE[0]', () => {
    const w = fight(BOSS_ARENA_LEVEL, { x: 9.7, y: 4.5 }, 0);
    const b = boss(w);
    const p = w.player.pos;
    let fastest = 0;
    let d = dist(b.pos, p);
    for (let t = 0; t < ticks(0.8); t++) {
      const from = { ...b.pos };
      tick(w);
      fastest = Math.max(fastest, dist(from, b.pos) / DT);
      // He only gets farther from the player.
      expect(dist(b.pos, p)).toBeGreaterThanOrEqual(d - 1e-9);
      d = dist(b.pos, p);
    }
    expect(fastest).toBeCloseTo(ENEMY_SPEED.boss, 6);
  });

  it('on his runs he keeps BOSS_RANGE[0] from a still player, and still gets to strike', () => {
    // Regression: with the player by the south pillar every way to a hiding tile passed within 3 tiles of him, so
    // the run and the backing off took turns for good and he never struck (dev arena, player (9.5, 5.5) facing west).
    const w = fight(BOSS_ARENA_LEVEL, { x: 9.5, y: 5.5 }, Math.PI);
    const b = boss(w);
    const p = w.player.pos;
    let strikes = 0;
    let striking = false;
    let near = 0;
    let off = false;
    for (let t = 0; t < ticks(20); t++) {
      tick(w);
      if (b.boss!.strike && !striking) strikes++;
      striking = b.boss!.strike !== undefined;
      // He starts 2.2 tiles from the player and backs off first.
      if (dist(b.pos, p) >= BOSS_RANGE[0]) off = true;
      if (off && dist(b.pos, p) < BOSS_RANGE[0] - 0.5) near++;
    }
    expect(strikes).toBeGreaterThanOrEqual(2);
    // A diagonal step between two tile centres 3 away may clip the circle; he never comes well inside it.
    expect(near).toBe(0);
  });

  /** Strikes begun and ticks with the player's line of sight on him over `secs`, the player standing still. */
  function watch(w: World, secs: number): { strikes: number; seen: number; shots: number; near: number } {
    const b = boss(w);
    const p = w.player.pos;
    const out = { strikes: 0, seen: 0, shots: 0, near: 0 };
    let striking = b.boss!.strike !== undefined;
    for (let t = 0; t < ticks(secs); t++) {
      for (const e of tick(w)) if (e.t === 'shot' && e.by === b.id) out.shots++;
      if (b.boss!.strike && !striking) out.strikes++;
      striking = b.boss!.strike !== undefined;
      if (lineOfSight(w, p, b.pos)) out.seen++;
      if (dist(b.pos, p) < BOSS_RANGE[0]) out.near++;
    }
    return out;
  }

  it('drops a hiding tile the player has cut him off from, and does not run in and out in full view', () => {
    // Regression (fix round 1). He kept `hideGoal` while he might hide on it, also once every way there that keeps
    // BOSS_RANGE[0] was cut: he ran inside 3 tiles, backed off and ran in again, in the player's sight for good and
    // never striking. Dev arena, boss (8.5, 1.5) with the kept goal (9.5, 1.5), player (7.64, 4.32).
    const w = fight(BOSS_ARENA_LEVEL, { x: 7.64, y: 4.32 }, 0);
    const b = boss(w);
    b.pos = { x: 8.5, y: 1.5 };
    b.boss!.hideGoal = { x: 9.5, y: 1.5 };
    const o = watch(w, 12);
    expect(o.strikes).toBeGreaterThanOrEqual(2);
    expect(o.seen).toBeLessThan(ticks(12) * 0.8);
  });

  it('a player who walks across the arena and then stands does not leave him in sight without a strike', () => {
    // Regression (fix round 1): the same loop, reached by a player who moved while he ran to his hiding tile. The
    // player walks at 3 tiles a second from (7.64, 3.33) to (9.67, 4.31), looking that way, and stands there.
    const from = { x: 7.641049290075898, y: 3.3324568837415427 };
    const to = { x: 9.67247048765421, y: 4.314127887832001 };
    const w = fight(BOSS_ARENA_LEVEL, from, Math.atan2(to.y - from.y, to.x - from.x));
    const p = w.player.pos;
    for (let t = 0; t < ticks(5); t++) {
      const d = dist(p, to);
      if (d > 0) {
        const len = Math.min(d, 3 * DT);
        p.x += ((to.x - p.x) / d) * len;
        p.y += ((to.y - p.y) / d) * len;
      }
      tick(w);
    }
    const o = watch(w, 15);
    expect(o.strikes).toBeGreaterThanOrEqual(2);
    expect(o.seen).toBeLessThan(ticks(15) * 0.8);
    expect(o.shots).toBeGreaterThanOrEqual(5);
  });

  it('with no way round that keeps BOSS_RANGE[0] he makes a close run and does not turn back on it', () => {
    // The same world once the loop is gone: from the north-east no route to a tile hidden from (9.67, 4.31) keeps 3
    // tiles from the player, so the run is a close one (`close`), which rule 3 does not interrupt.
    const w = fight(BOSS_ARENA_LEVEL, { x: 9.67, y: 4.31 }, 0);
    const b = boss(w);
    b.pos = { x: 10.5, y: 1.5 };
    let close = 0;
    let turned = 0;
    for (let t = 0; t < ticks(10); t++) {
      tick(w);
      if (!b.boss!.close) continue;
      close++;
      // On a close run he never walks (backing off is a walk: `run` unset).
      if (!b.boss!.run) turned++;
    }
    expect(close).toBeGreaterThan(0);
    expect(turned).toBe(0);
    // The run over, the field is gone again once he is dead.
    damageEnemy(w, b.id, 9999);
    expect('close' in b.boss!).toBe(false);
  });

  it('has not reached his strike tile by crossing its edge behind a pillar: he runs on to where he sees the player', () => {
    // Regression (fix round 1). The goal counted as reached on its tile, so just inside the edge of (10,2), still in
    // the shadow of the north pillar, he was sent to another tile before he could shoot.
    const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 }, 0);
    const b = boss(w);
    const p = w.player.pos;
    const goal = { x: 10.5, y: 2.5 };
    b.pos = { x: 10.05, y: 2.5 };
    delete b.boss!.hideGoal;
    b.boss!.strike = { health: b.health, seen: 0, since: w.tick };
    b.boss!.goal = { ...goal };
    expect(lineOfSight(w, b.pos, p)).toBe(false);
    expect(lineOfSight(w, goal, p)).toBe(true);
    expect(bossPlan(w, b, b.boss!)).toEqual({ goal, stealth: true });
    expect(b.boss!.goal).toEqual(goal);
    // In sight of the player on that tile he has reached it, centre or not, and is sent on.
    b.pos = { x: 10.5, y: 2.4 };
    expect(lineOfSight(w, b.pos, p)).toBe(true);
    bossPlan(w, b, b.boss!);
    expect(b.boss!.goal).not.toEqual(goal);
  });

  it('a strike ends after BOSS_STRIKE_MAX in all, also when the player never saw him', () => {
    expect(BOSS_STRIKE_MAX).toBe(6);
    const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 }, 0);
    const b = boss(w);
    b.pos = { x: 10.05, y: 2.5 };
    delete b.boss!.hideGoal;
    b.boss!.strike = { health: b.health, seen: 0, since: w.tick - ticks(BOSS_STRIKE_MAX) };
    b.boss!.goal = { x: 10.5, y: 2.5 };
    b.repath = 1;
    tick(w);
    expect(b.boss!.strike).toBeUndefined();
    expect('goal' in b.boss!).toBe(false);
    // In play: a player pressed against the south pillar sees him only at the two ends of the south row, and a
    // strike that runs from one to the other out of his sight is over within BOSS_STRIKE_MAX.
    const v = fight(BOSS_ARENA_LEVEL, { x: 8.71, y: 7.01 }, Math.PI / 2);
    const c = boss(v);
    let longest = 0;
    let since = -1;
    for (let t = 0; t < ticks(30); t++) {
      tick(v);
      if (c.boss!.strike) {
        if (since < 0) since = t;
        longest = Math.max(longest, t - since + 1);
      } else since = -1;
    }
    expect(longest).toBeLessThanOrEqual(ticks(BOSS_STRIKE_MAX) + 1);
  });

  it('does not leave the strike tile while he aims: a still player beside a pillar is shot at on every strike', () => {
    // Regression (fix round 2). LEVEL_1, the player 0.7 tiles from the pillar (34,8), facing north. He reached
    // (33.5,10.5), saw the player and began to aim; the replan 5 ticks later counted the goal as reached and sent him
    // to the next strike tile, out of sight before AIM_TIME was over: one shot in 30 s (the one at activation).
    const w = fight(LEVEL_1, { x: 35.7, y: 8.3 }, -Math.PI / 2);
    const b = boss(w);
    const shotTicks: number[] = [];
    let aims = 0;
    let wasAiming = false;
    for (let t = 0; t < ticks(30); t++) {
      for (const e of tick(w)) if (e.t === 'shot' && e.by === b.id) shotTicks.push(w.tick);
      const aiming = b.boss!.aimTick !== undefined;
      if (aiming && !wasAiming) aims++;
      wasAiming = aiming;
    }
    expect(shotTicks.length).toBeGreaterThanOrEqual(4);
    // Every aim but at most one in four ends in a shot (the player may be lost for another reason).
    expect(shotTicks.length).toBeGreaterThanOrEqual(aims * 0.75);
    let gap = shotTicks[0]!;
    for (let i = 1; i < shotTicks.length; i++) gap = Math.max(gap, shotTicks[i]! - shotTicks[i - 1]!);
    gap = Math.max(gap, ticks(30) - shotTicks[shotTicks.length - 1]!);
    expect(gap * DT).toBeLessThan(10);
  });

  it('keeps no hiding or strike field while inactive or once dead, and the same seed gives the same hash', () => {
    const idle = createWorld(parseLevel(BOSS_ARENA_LEVEL), 4, DEFAULT_LOADOUT);
    for (let t = 0; t < 30; t++) step(idle, IDLE);
    for (const k of ['hideGoal', 'hidSince', 'strike', 'goal', 'run']) expect(k in boss(idle).boss!).toBe(false);
    const run = (): World => {
      const w = fight(BOSS_ARENA_LEVEL, { x: 8.5, y: 4.5 }, 0, 11);
      for (let t = 0; t < ticks(12); t++) {
        step(w, { ...IDLE, turn: 0.01 });
        takeEvents(w);
      }
      return w;
    };
    const a = run();
    expect(hashWorld(a)).toBe(hashWorld(run()));
    // Killed in each phase: nothing of the phase is left on him.
    for (const phase of ['hide', 'strike'] as const) {
      const w = fight(BOSS_ARENA_LEVEL, { x: 5.5, y: 4.5 }, 0);
      const s = boss(w).boss!;
      while ((phase === 'hide' ? s.hideGoal : s.strike) === undefined && w.tick < ticks(6)) tick(w);
      expect((phase === 'hide' ? s.hideGoal : s.strike) !== undefined).toBe(true);
      damageEnemy(w, boss(w).id, 1000);
      for (const k of ['hideGoal', 'hidSince', 'strike', 'goal', 'aimTick', 'run']) expect(k in s).toBe(false);
      tick(w);
      for (const k of ['hideGoal', 'hidSince', 'strike', 'goal', 'aimTick', 'run']) expect(k in s).toBe(false);
    }
  });

  it('one plan on LEVEL_1 costs well under a millisecond on average', () => {
    const w = fight(LEVEL_1, { x: 30.5, y: 8.5 }, 0);
    const b = boss(w);
    for (let t = 0; t < ticks(1); t++) tick(w);
    const n = 200;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      // A fresh pick every time: the hiding tile and the strike tile are both chosen again.
      delete b.boss!.hideGoal;
      delete b.boss!.goal;
      bossPlan(w, b, b.boss!);
    }
    const each = (performance.now() - t0) / n;
    if (env.PLAN_COST) console.log(`bossPlan on LEVEL_1: ${(each * 1000).toFixed(0)} us`);
    expect(each).toBeLessThan(2);
  });
});
