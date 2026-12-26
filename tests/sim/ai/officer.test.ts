import { describe, expect, it } from 'vitest';
import { buildEnemyArt } from '../../../src/art/enemies';
import type { Vec2 } from '../../../src/core/math';
import { parseLevel } from '../../../src/level/parse';
import type { EnemyKind, LevelObject } from '../../../src/level/types';
import type { Camera } from '../../../src/render/raycast';
import { ENEMY_SCALE, enemySpriteDraws } from '../../../src/render/sprites';
import { alarmRoute } from '../../../src/sim/alarm';
import { damageEnemy, enemyAttack, hitChance, tryStartAttack } from '../../../src/sim/ai/combat';
import { enemySpeed, usesCover } from '../../../src/sim/ai/fsm';
import { squadOf } from '../../../src/sim/ai/tactics';
import { ENEMY_TRAITS } from '../../../src/sim/enemyTraits';
import { OFFICER } from '../../../src/sim/tuning';
import type { SimEvent, World } from '../../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../../src/sim/world';
import { OutcomeTracker } from '../../../src/tactics/outcome';
import { PROMPTS } from '../../../src/tactics/prompts';
import { buildRequest, feasibleOrders } from '../../../src/tactics/state';

const HALL = ['##############', '#............#', '#............#', '#............#', '##############'];

const enemy = (kind: EnemyKind, x: number, y: number, facing: 'N' | 'E' | 'S' | 'W' = 'W'): LevelObject => ({
  type: 'enemy',
  kind,
  x,
  y,
  facing,
});

function mk(objects: LevelObject[], player: Vec2 = { x: 1.5, y: 2.5 }, grid = HALL): World {
  const level = parseLevel({ id: 't', name: 'T', grid, objects, player: { ...player, facing: 'E' } });
  return createWorld(level, 7, DEFAULT_LOADOUT);
}

/** Runs `f` with every rng value of `w` forced to `roll`. */
function rolling(w: World, roll: number, f: () => void): void {
  const { next, range } = w.rng;
  w.rng.next = () => roll;
  w.rng.range = (min, max) => min + roll * (max - min);
  try {
    f();
  } finally {
    w.rng.next = next;
    w.rng.range = range;
  }
}

const hitsOnPlayer = (ev: SimEvent[]) =>
  ev.filter((e): e is Extract<SimEvent, { t: 'hit' }> => e.t === 'hit' && e.target === 'player');

describe('officer (campaign foundation step 2)', () => {
  it('his row reads OFFICER, one pistol shot at a time', () => {
    expect(OFFICER).toEqual({
      health: 40,
      speed: 1.6,
      runSpeed: 2.9,
      damage: [5, 11],
      cooldown: [0.8, 1.2],
      hitBonus: 0.1,
    });
    expect(ENEMY_TRAITS.officer).toStrictEqual({
      ...OFFICER,
      attack: 'pistol',
      shots: 1,
      ammoDrop: 4,
      takesCover: true,
      raisesAlarm: true,
    });
    expect(mk([enemy('officer', 9.5, 2.5)]).enemies[0]!.health).toBe(40);
  });

  it('runs at 2.9 in chase', () => {
    const w = mk([enemy('officer', 12.5, 2.5)]);
    w.player.god = true;
    const e = w.enemies[0]!;
    expect(enemySpeed(e)).toBe(1.6); // on duty he walks
    e.state = 'chase';
    e.lastSeen = { ...w.player.pos };
    e.cooldown = 10; // no attack in between
    expect(enemySpeed(e)).toBe(2.9);
    const from = e.pos.x;
    for (let i = 0; i < 60; i++) step(w, IDLE);
    expect(from - e.pos.x).toBeCloseTo(2.9, 1);
  });

  it('hits 10 points more often than a guard at 8 tiles', () => {
    const bonus = ENEMY_TRAITS.officer.hitBonus;
    for (const moving of [false, true]) {
      expect(hitChance(8, moving, bonus) - hitChance(8, moving)).toBeCloseTo(0.1, 12);
      expect(hitChance(8, moving, 0)).toBe(hitChance(8, moving));
    }
    // The same roll, between the guard's 0.53 and the officer's 0.63, through the real attack.
    const shoot = (kind: EnemyKind, roll: number): SimEvent[] => {
      const w = mk([enemy(kind, 9.5, 2.5)]);
      rolling(w, roll, () => enemyAttack(w, w.enemies[0]!));
      return takeEvents(w);
    };
    expect(hitsOnPlayer(shoot('guard', 0.58))).toEqual([]);
    expect(hitsOnPlayer(shoot('officer', 0.58))).toEqual([{ t: 'hit', target: 'player', dmg: 9, by: 0 }]);
    expect(hitsOnPlayer(shoot('officer', 0.64))).toEqual([]);
    expect(shoot('officer', 0.64)).toEqual([{ t: 'shot', by: 0, weapon: 'pistol', pos: { x: 9.5, y: 2.5 } }]);
  });

  it('never above 0.85', () => {
    const bonus = ENEMY_TRAITS.officer.hitBonus;
    expect(hitChance(0, false, bonus)).toBe(0.85);
    expect(hitChance(1, false, bonus)).toBe(0.85);
    // Added before the clamp, so far away it lifts the raw chance and not the 0.15 floor.
    expect(hitChance(30, true, bonus)).toBe(0.15);
  });

  it('starts attacks 0.8 to 1.2 s apart', () => {
    const cooldown = (roll: number): number => {
      const w = mk([enemy('officer', 6.5, 2.5)]);
      const e = w.enemies[0]!;
      e.state = 'chase';
      rolling(w, roll, () => expect(tryStartAttack(w, e)).toBe(true));
      return e.cooldown;
    };
    expect(cooldown(0)).toBe(0.8);
    expect(cooldown(0.5)).toBeCloseTo(1, 12);
  });

  it('drops 4 rounds', () => {
    const w = mk([enemy('officer', 9.5, 2.5)]);
    damageEnemy(w, 0, 39);
    expect(w.enemies[0]!.state).not.toBe('dead');
    damageEnemy(w, 0, 1);
    expect(w.enemies[0]!.state).toBe('dead');
    expect(w.pickups).toEqual([{ kind: 'ammo', pos: { x: 9.5, y: 2.5 }, taken: false, amount: 4 }]);
  });

  // The player is sealed in at (1,5); the switch is in the hall's east wall.
  const SWITCH_HALL = ['############', '#..........#', '#..........#', '#..........A', '############', '#.##########', '############'];
  const SEALED_IN: Vec2 = { x: 1.5, y: 5.5 };

  it('takes cover, may run for the alarm', () => {
    const w = mk([enemy('officer', 6.5, 2.5)], SEALED_IN, SWITCH_HALL);
    const e = w.enemies[0]!;
    expect(usesCover(e)).toBe(true);
    expect(alarmRoute(w, e)).not.toBeNull();
    e.state = 'alerted';
    e.stateTime = 1;
    e.reaction = 0.5;
    e.lastSeen = { ...w.player.pos };
    step(w, IDLE);
    expect(e.state).toBe('runToAlarm');
    for (let i = 0; i < 300 && !w.alarm.active; i++) step(w, IDLE);
    expect(w.alarm.active).toBe(true);
  });

  it('alone in chase he may be ordered to raise the alarm', () => {
    const orders = (kind: EnemyKind, grid?: string[]) => {
      const w = mk([enemy(kind, 6.5, 2.5)], grid && SEALED_IN, grid);
      const e = w.enemies[0]!;
      e.state = 'chase';
      return feasibleOrders(w, squadOf(w, e));
    };
    expect(orders('officer', SWITCH_HALL)).toContain('raiseAlarm');
    // Not offered to everyone: a dog never runs, and the plain hall has no switch.
    expect(orders('dog', SWITCH_HALL)).not.toContain('raiseAlarm');
    expect(orders('officer')).not.toContain('raiseAlarm');
  });

  it('pairs with a guard two tiles away', () => {
    const w = mk([enemy('officer', 8.5, 2.5), enemy('guard', 10.5, 2.5)]);
    expect(w.enemies.map((e) => e.partner)).toEqual([1, 0]);
  });

  it('the tactics request reports his health in % of 40', () => {
    const w = mk([enemy('officer', 9.5, 2.5)]);
    const e = w.enemies[0]!;
    e.state = 'chase';
    e.health = 30;
    const { state } = buildRequest(w, squadOf(w, e), PROMPTS.v2);
    expect(state.members[0]).toMatchObject({ kind: 'officer', health: 30 });
    expect(state.situation).toContain('1 of 1 alive: officer 75% health.');
  });

  it('a decision outcome counts at most his 40 health as lost', () => {
    const w = mk([enemy('officer', 9.5, 2.5)]);
    const t = new OutcomeTracker();
    w.enemies[0]!.state = 'chase';
    damageEnemy(w, 0, 100);
    const batch = takeEvents(w);
    // No track() before the draw: the tracker rebuilds his health from the batch, capped at the row's health.
    t.open({ squad: 0, tick: 0, chosen: 'push' } as Parameters<OutcomeTracker['open']>[0], w);
    w.tick = 1;
    const done = [...t.track(batch, w), ...t.track([], w)];
    expect(done.find((m) => 'hpLost' in m)).toMatchObject({ hpLost: 40, deaths: 1 });
  });

  it('without his own art he draws with the guard frames at 0.9, in every state', () => {
    const art = buildEnemyArt();
    const cam: Camera = { pos: { x: 1.5, y: 2.5 }, dirX: 1, dirY: 0, planeX: -0, planeY: 0.66 };
    const w = mk([enemy('officer', 9.5, 2.5)]);
    w.tick = 100;
    const e = w.enemies[0]!;
    const draw = () => enemySpriteDraws(w, cam, art)[0]!;
    const { views, shoot, pain, death } = art.guard;
    expect(ENEMY_SCALE.officer).toBe(0.9);
    expect(draw()).toMatchObject({ scale: 0.9, mirror: false });
    expect(draw().sprite).toBe(views.front[0]);
    e.moved = true;
    expect(draw().sprite).toBe(views.front[1]);
    e.state = 'attack';
    expect(draw().sprite).toBe(shoot[0]);
    e.lastShotTick = w.tick - 1;
    expect(draw().sprite).toBe(shoot[1]);
    e.lastShotTick = -1e9;
    e.state = 'pain';
    expect(draw().sprite).toBe(pain);
    e.state = 'dead';
    e.deathTick = w.tick;
    expect(draw().sprite).toBe(death[0]);
    e.deathTick = w.tick - 1000;
    expect(draw()).toMatchObject({ scale: 0.9 });
    expect(draw().sprite).toBe(death[death.length - 1]);
  });
});
