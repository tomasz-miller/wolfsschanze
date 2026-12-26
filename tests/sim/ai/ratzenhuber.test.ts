import { describe, expect, it } from 'vitest';
import { DT } from '../../../src/core/fixedStep';
import { parseLevel } from '../../../src/level/parse';
import { BOSS_ARENA_LEVEL } from '../../../src/level/levels';
import { switchAlarmOff, triggerAlarm } from '../../../src/sim/alarm';
import { damageEnemy } from '../../../src/sim/ai/combat';
import { canSee } from '../../../src/sim/ai/perception';
import { hashWorld } from '../../../src/sim/hash';
import { BOSS_DOG_INTERVAL, BOSS_DOGS_ALIVE, BOSS_DOGS_TOTAL, BOSS_PISTOL, DOOR_HOLD } from '../../../src/sim/tuning';
import type { Command, Enemy, SimEvent, World } from '../../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../../src/sim/world';

// Start room (1..3, 3..5), a door at (4,4), the arena (5..12, 1..7), the elevator at (13,4) behind the boss.
const GRID = [
  '##############',
  '#####........#',
  '#####........#',
  '#...#........#',
  '#...D........E',
  '#...#........#',
  '#####........#',
  '#####........#',
  '##############',
];
const ARENA = { x0: 5, y0: 1, x1: 12, y1: 7 };
const START = { x: 1.5, y: 4.5 };

function mk(seed = 4): World {
  const level = parseLevel({
    id: 't',
    name: 'T',
    grid: GRID,
    objects: [{ type: 'boss', id: 'ratzenhuber', x: 11.5, y: 4.5, facing: 'W', arena: ARENA }],
    player: { x: 1, y: 4, facing: 'E' },
  });
  return createWorld(level, seed, DEFAULT_LOADOUT);
}

function run(w: World, n: number, cmd: Command = IDLE): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    step(w, cmd);
    out.push(...takeEvents(w));
  }
  return out;
}

const boss = (w: World): Enemy => w.enemies.find((e) => e.kind === 'boss')!;
const dogsOf = (w: World): Enemy[] => w.enemies.filter((e) => e.owner === boss(w).id);
const aliveDogs = (w: World): Enemy[] => dogsOf(w).filter((e) => e.state !== 'dead');
const inArena = (p: { x: number; y: number }): boolean => {
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  return x >= ARENA.x0 && x <= ARENA.x1 && y >= ARENA.y0 && y <= ARENA.y1;
};
const ticks = (s: number): number => Math.round(s / DT);

/** Holds the door open with the player standing in it (a door never closes on an occupied tile). */
function openDoorWithPlayer(w: World): void {
  const d = w.doors[0]!;
  d.open = 1;
  d.state = 'open';
  d.timer = DOOR_HOLD;
  w.player.pos = { x: 4.5, y: 4.5 };
}

/** Puts the player in the arena's north-east corner, behind the boss (who faces west). */
function enterBehind(w: World): void {
  w.player.pos = { x: 12.5, y: 1.5 };
}

describe('Ratzenhuber activation (R16a)', () => {
  it('stands inactive, facing his spawn facing, until the player enters the arena', () => {
    const w = mk();
    const b = boss(w);
    const angle = b.angle;
    const ev = run(w, ticks(5));
    expect(ev).toEqual([]);
    expect(b.boss!.active).toBe(false);
    expect(b.state).toBe('stand');
    expect(b.pos).toEqual({ x: 11.5, y: 4.5 });
    expect(b.angle).toBe(angle);
    expect(w.enemies).toHaveLength(1);

    enterBehind(w);
    expect(canSee(w, b)).toBe(false);
    run(w, 1);
    expect(b.boss!.active).toBe(true);
    expect(b.state).not.toBe('stand');
  });

  it('activates when he sees the player outside the arena', () => {
    const w = mk();
    openDoorWithPlayer(w);
    expect(inArena(w.player.pos)).toBe(false);
    expect(canSee(w, boss(w))).toBe(true);
    run(w, 1);
    expect(boss(w).boss!.active).toBe(true);
  });

  it('activates when he hears a player shot', () => {
    const w = mk();
    const d = w.doors[0]!;
    d.open = 1;
    d.state = 'open';
    d.timer = DOOR_HOLD;
    // In the start room's north-west corner, facing away: no sight through the door, but the shot carries.
    w.player.pos = { x: 1.5, y: 3.5 };
    w.player.angle = Math.PI;
    run(w, 1);
    expect(boss(w).boss!.active).toBe(false);
    expect(canSee(w, boss(w))).toBe(false);
    const ev = run(w, 1, { ...IDLE, fire: true, firePressed: true });
    expect(ev.some((e) => e.t === 'shot' && e.by === 'player')).toBe(true);
    expect(boss(w).boss!.active).toBe(true);
  });

  it('activates when he takes damage, and never goes back to inactive', () => {
    const w = mk();
    w.player.god = true;
    damageEnemy(w, boss(w).id, 5);
    expect(boss(w).boss!.active).toBe(true);
    expect(boss(w).health).toBe(395);
    // The player hides in the closed start room for a long time.
    run(w, ticks(30));
    expect(boss(w).boss!.active).toBe(true);
    expect(boss(w).state).not.toBe('stand');
  });
});

describe('Ratzenhuber dogs (R16d)', () => {
  it('releases two dogs on activation, chasing, on free arena tiles near him', () => {
    const w = mk();
    enterBehind(w);
    const ev = run(w, 1);
    const dogs = dogsOf(w);
    expect(dogs).toHaveLength(BOSS_DOGS_ALIVE);
    expect(BOSS_DOGS_ALIVE).toBe(2);
    expect(dogs.map((d) => d.id)).toEqual([1, 2]);
    expect(w.stats.enemies).toBe(3);
    const tiles = new Set<string>();
    for (const d of dogs) {
      expect(d.kind).toBe('dog');
      expect(['chase', 'attack']).toContain(d.state);
      expect(inArena(d.pos)).toBe(true);
      expect(w.grid.tile(Math.floor(d.pos.x), Math.floor(d.pos.y))).toBe('empty');
      expect(Math.hypot(d.pos.x - 11.5, d.pos.y - 4.5)).toBeLessThan(1.6);
      tiles.add(`${Math.floor(d.pos.x)},${Math.floor(d.pos.y)}`);
      expect(ev).toContainEqual({ t: 'bark', enemy: d.id });
    }
    expect(tiles.size).toBe(2);
    expect(tiles.has('11,4')).toBe(false);
    expect(tiles.has('12,1')).toBe(false);
  });

  it('releases the next dog only after 12 s, while fewer than two of his dogs are alive', () => {
    expect(BOSS_DOG_INTERVAL).toBe(12);
    const w = mk();
    enterBehind(w);
    w.player.god = true;
    run(w, 1);
    damageEnemy(w, dogsOf(w)[0]!.id, 999);
    expect(aliveDogs(w)).toHaveLength(1);
    run(w, ticks(BOSS_DOG_INTERVAL) - 1);
    expect(dogsOf(w)).toHaveLength(2);
    expect(aliveDogs(w)).toHaveLength(1);
    const ev = run(w, 1);
    expect(dogsOf(w)).toHaveLength(3);
    expect(aliveDogs(w)).toHaveLength(2);
    expect(ev).toContainEqual({ t: 'bark', enemy: 3 });
    expect(w.stats.enemies).toBe(4);
  });

  it('never has more than two dogs alive and releases no more than six in total', () => {
    expect(BOSS_DOGS_TOTAL).toBe(6);
    const w = mk();
    enterBehind(w);
    w.player.god = true;
    let maxAlive = 0;
    for (let t = 0; t < ticks(100); t++) {
      run(w, 1);
      maxAlive = Math.max(maxAlive, aliveDogs(w).length);
      // Kill one of his dogs every 3 s.
      if (t % ticks(3) === 0 && aliveDogs(w).length > 0) damageEnemy(w, aliveDogs(w)[0]!.id, 999);
    }
    expect(maxAlive).toBe(2);
    expect(dogsOf(w)).toHaveLength(6);
    expect(w.stats.enemies).toBe(7);
  });

  it('his dogs keep fighting after his death', () => {
    const w = mk();
    enterBehind(w);
    w.player.god = true;
    run(w, 1);
    damageEnemy(w, boss(w).id, 1000);
    run(w, ticks(2));
    for (const d of dogsOf(w)) expect(['chase', 'attack']).toContain(d.state);
    run(w, ticks(20));
    expect(dogsOf(w)).toHaveLength(2);
  });
});

describe('Ratzenhuber fighting (R16b, R16c)', () => {
  it('shoots the player with his pistol: damage in [6, 12], at least 0.6 s between shots', () => {
    expect(BOSS_PISTOL).toEqual({ cooldown: 0.6, dmg: [6, 12] });
    const w = mk();
    w.player.pos = { x: 6.5, y: 4.5 };
    w.player.health = 1e6;
    run(w, 1);
    for (const d of dogsOf(w)) damageEnemy(w, d.id, 999);
    const shotTicks: number[] = [];
    const hits: number[] = [];
    for (let t = 0; t < ticks(10); t++) {
      const tick = w.tick;
      for (const e of run(w, 1)) {
        if (e.t === 'shot' && e.by === boss(w).id) {
          expect(e.weapon).toBe('pistol');
          shotTicks.push(tick);
        }
        if (e.t === 'hit' && e.target === 'player') hits.push(e.dmg);
      }
    }
    expect(shotTicks.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < shotTicks.length; i++) {
      expect(shotTicks[i]! - shotTicks[i - 1]!).toBeGreaterThanOrEqual(ticks(BOSS_PISTOL.cooldown));
    }
    expect(boss(w).lastShotTick).toBe(shotTicks[shotTicks.length - 1]);
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) {
      expect(h).toBeGreaterThanOrEqual(6);
      expect(h).toBeLessThanOrEqual(12);
    }
  });

  it('stays inside his arena over a long chase while the player is outside', () => {
    const w = mk();
    openDoorWithPlayer(w);
    w.player.god = true;
    let closest = Infinity;
    for (let t = 0; t < ticks(40); t++) {
      if (t === ticks(15)) w.player.pos = { x: 3.5, y: 5.5 };
      if (t === ticks(25)) w.player.pos = { x: 1.5, y: 3.5 };
      run(w, 1);
      const b = boss(w);
      expect(inArena(b.pos)).toBe(true);
      closest = Math.min(closest, Math.hypot(b.pos.x - w.player.pos.x, b.pos.y - w.player.pos.y));
    }
    // AI stage B Task 5 (spec criterion 11): he no longer comes to the edge of the arena nearest the player; with
    // the player outside he keeps BOSS_RANGE[0] (3 tiles) or more away.
    expect(closest).toBeGreaterThanOrEqual(3);
  });

  it('keeps to arena tiles even where the shortest way to his goal runs outside the arena', () => {
    // The arena (5..10, 1..3) is part of a larger room; a wall at x = 7 closes its rows 2..3, so inside the arena the
    // way west runs over row 1 and the shortcut over row 4 lies outside it.
    const level = parseLevel({
      id: 't',
      name: 'T',
      grid: ['##############', '#............#', '#......#.....#', '#......#.....#', '#............#', '##############'],
      objects: [{ type: 'boss', id: 'ratzenhuber', x: 9.5, y: 3.5, facing: 'W', arena: { x0: 5, y0: 1, x1: 10, y1: 3 } }],
      player: { x: 2, y: 3, facing: 'E' },
    });
    const w = createWorld(level, 4, DEFAULT_LOADOUT);
    w.player.god = true;
    const b = boss(w);
    damageEnemy(w, b.id, 1);
    const inside = (p: { x: number; y: number }) => p.x >= 5 && p.x < 11 && p.y >= 1 && p.y < 4;
    let west = Infinity;
    for (let t = 0; t < ticks(15); t++) {
      run(w, 1);
      expect(inside(b.pos)).toBe(true);
      west = Math.min(west, Math.floor(b.pos.x));
    }
    // He gets to the arena's west column, the one nearest the player; since AI stage B Task 5 he strikes from there
    // and runs back behind the wall to hide, so where he is depends on the moment.
    expect(west).toBe(5);
  });

  it('never enters pain; hits are applied normally', () => {
    const w = mk();
    enterBehind(w);
    w.player.god = true;
    run(w, 1);
    for (let i = 0; i < 30; i++) {
      damageEnemy(w, boss(w).id, 5);
      expect(boss(w).state).not.toBe('pain');
      run(w, 1);
      expect(boss(w).state).not.toBe('pain');
    }
    expect(boss(w).health).toBe(400 - 150);
  });

  it('is never backstabbed: the knife does normal damage to an inactive boss facing away', () => {
    const w = mk();
    const b = boss(w);
    w.player.pos = { x: 12.3, y: 4.5 };
    w.player.angle = Math.PI;
    expect(b.boss!.active).toBe(false);
    run(w, 1, { ...IDLE, select: 'knife', fire: true, firePressed: true });
    expect(b.state).not.toBe('dead');
    expect(b.health).toBeLessThan(400);
    expect(b.health).toBeGreaterThanOrEqual(400 - 18);
    expect(b.state).not.toBe('pain');
  });
});

describe('Ratzenhuber and the alarm (R16e)', () => {
  it('triggerAlarm and the switch-off leave him as he is, active or not', () => {
    const w = mk();
    triggerAlarm(w);
    expect(boss(w).state).toBe('stand');
    expect(boss(w).boss!.active).toBe(false);
    switchAlarmOff(w);

    enterBehind(w);
    run(w, 1);
    const state = boss(w).state;
    triggerAlarm(w);
    expect(boss(w).state).toBe(state);
    switchAlarmOff(w);
    expect(boss(w).state).toBe(state);
    expect(boss(w).boss!.active).toBe(true);
  });
});

describe('exit lock and death (R16f)', () => {
  it('the elevator is locked while he lives and works after his death; exactly one bossDown', () => {
    const w = mk();
    w.player.god = true;
    w.player.pos = { x: 12.5, y: 4.5 };
    w.player.angle = 0;
    const USE: Command = { ...IDLE, use: true };
    const locked = run(w, 1, USE);
    expect(locked.filter((e) => e.t === 'exitLocked')).toHaveLength(1);
    expect(locked.some((e) => e.t === 'levelComplete')).toBe(false);
    expect(w.status).toBe('playing');

    const pickups = w.pickups.length;
    damageEnemy(w, boss(w).id, 1000);
    damageEnemy(w, boss(w).id, 1000);
    const ev = [...takeEvents(w), ...run(w, 10)];
    expect(ev.filter((e) => e.t === 'bossDown')).toHaveLength(1);
    expect(ev).toContainEqual({ t: 'death', enemy: boss(w).id });
    expect(w.pickups).toHaveLength(pickups);
    expect(w.stats.kills).toBe(1);

    const done = run(w, 1, USE);
    expect(done).toContainEqual({ t: 'levelComplete' });
    expect(done.some((e) => e.t === 'exitLocked')).toBe(false);
    expect(w.status).toBe('complete');
  });
});

describe('dev arena', () => {
  function scripted(seed: number): World {
    const w = createWorld(parseLevel(BOSS_ARENA_LEVEL), seed, DEFAULT_LOADOUT);
    w.player.god = true;
    for (let i = 0; i < 1800; i++) {
      step(w, { forward: 1, strafe: 0, turn: Math.sin(i / 40) * 0.02, fire: i % 25 < 2, use: i % 30 === 0 });
      takeEvents(w);
    }
    return w;
  }

  it('is deterministic: same seed and commands give the same hash', () => {
    const a = scripted(11);
    const b = scripted(11);
    expect(boss(a).boss!.active).toBe(true);
    expect(dogsOf(a).length).toBeGreaterThan(0);
    expect(hashWorld(a)).toBe(hashWorld(b));
  });
});
