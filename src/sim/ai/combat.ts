import { DT } from '../../core/fixedStep';
import { angleTo } from '../../core/math';
import {
  AIM_TIME,
  BOSS_PISTOL,
  DOG_BITE_COOLDOWN,
  ENEMY_AMMO_DROP,
  ENEMY_ATTACK_RANGE,
  ENEMY_DAMAGE,
  GUARD_COOLDOWN,
  HIT_CHANCE,
  PAIN_CHANCE,
  PAIN_TIME,
  SOLDIER_BURST,
} from '../tuning';
import type { Enemy, World } from '../types';
import { lineOfSight } from './perception';
import { activateBoss, isOnDuty, setState, startChase } from './state';

/** Absorbs float drift in timers counted down or up in steps of DT. */
const TIME_EPS = 1e-9;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Chance that an enemy shot from `dist` tiles hits the player (R12b). */
export function hitChance(dist: number, playerMoving: boolean): number {
  const c = HIT_CHANCE;
  return clamp(c.base - dist * c.perTile - (playerMoving ? c.moving : 0), c.min, c.max);
}

/** Integer damage from an inclusive [min, max] range, drawn with the world rng. */
function rollDamage(world: World, [min, max]: readonly [number, number]): number {
  return Math.floor(world.rng.range(min, max + 1));
}

/**
 * Damages the player unless god mode is on or the game is no longer being played (R12f). At zero health the player
 * dies: health 0, status 'dead' and one `playerDied` event. `by` (the attacking enemy's id) goes into the `hit` event
 * only when given; the key is left out otherwise.
 */
export function damagePlayer(world: World, dmg: number, by?: number): void {
  const p = world.player;
  if (p.god || world.status !== 'playing') return;
  p.health -= dmg;
  world.events.push(by === undefined ? { t: 'hit', target: 'player', dmg } : { t: 'hit', target: 'player', dmg, by });
  if (p.health <= 0) {
    p.health = 0;
    world.status = 'dead';
    world.events.push({ t: 'playerDied' });
  }
}

/**
 * Damages enemy `id` (R12a, R12e). A lethal hit kills it once: `death`, one counted kill and, from a guard or a
 * soldier, an ammo pickup of ENEMY_AMMO_DROP rounds where it fell (Task 14 hands them out); `deathTick` records the
 * tick. A non-lethal hit puts it in pain with PAIN_CHANCE (interrupting an attack); otherwise an enemy that was not yet
 * fighting (on duty, see isOnDuty, or searching or alerted) starts chasing the player at once. Either way it learns
 * where the player is. A runner for the alarm keeps running: pain only holds it up for PAIN_TIME (see updatePain), and
 * a hit without pain does not stop it; only killing it ends the run. Dead enemies are ignored.
 * A boss (R16c, R16f) never enters pain: a hit activates him; his death also emits `bossDown` and drops nothing.
 */
export function damageEnemy(world: World, id: number, dmg: number): void {
  const e = world.enemies.find((x) => x.id === id);
  if (!e || e.state === 'dead') return;
  e.health -= dmg;
  world.events.push({ t: 'hit', target: e.id, dmg });
  // A hit ends a boss dog's lurking for good (sim/ai/bosses/bossDogs.ts): it charges, or it is dead.
  delete e.lurk;
  if (e.health <= 0) {
    e.health = 0;
    setState(e, 'dead');
    e.deathTick = world.tick;
    e.path = [];
    world.events.push({ t: 'death', enemy: e.id });
    world.stats.kills++;
    if (e.kind === 'guard' || e.kind === 'soldier') {
      world.pickups.push({ kind: 'ammo', pos: { x: e.pos.x, y: e.pos.y }, taken: false, amount: ENEMY_AMMO_DROP });
    }
    if (e.kind === 'boss') world.events.push({ t: 'bossDown' });
    if (e.boss) {
      // A dead boss keeps no movement goal, phase or aim (unset, never `undefined`-valued: hashWorld).
      delete e.boss.goal;
      delete e.boss.aimTick;
      delete e.boss.hideGoal;
      delete e.boss.hidSince;
      delete e.boss.strike;
      delete e.boss.close;
      delete e.boss.run;
    }
    return;
  }
  if (e.kind === 'boss') {
    activateBoss(world, e);
    return;
  }
  const p = world.player.pos;
  const pain = world.rng.next() < PAIN_CHANCE;
  if (pain || isOnDuty(e) || e.state === 'search' || e.state === 'alerted') {
    e.lastSeen = { x: p.x, y: p.y };
  }
  if (pain) {
    setState(e, 'pain');
    e.path = [];
  } else if (isOnDuty(e) || e.state === 'search' || e.state === 'alerted') {
    startChase(e);
  }
}

/**
 * One attack of `e` on the player, with no range or sight checks (the callers make them). A guard or a soldier fires
 * one shot (a `shot` event, then a hit roll with hitChance); a dog bites, which always hits. Damage per ENEMY_DAMAGE.
 * The boss fires his pistol like a guard, with BOSS_PISTOL damage (R16b). A hit names `e` as its `by`.
 * Either way `lastShotTick` records the tick for the renderer's fire frame.
 */
export function enemyAttack(world: World, e: Enemy): void {
  // Nobody attacks a player who died earlier this tick.
  if (world.status !== 'playing') return;
  const p = world.player;
  e.lastShotTick = world.tick;
  if (e.kind === 'dog') {
    damagePlayer(world, rollDamage(world, ENEMY_DAMAGE.dog), e.id);
    return;
  }
  world.events.push({
    t: 'shot',
    by: e.id,
    weapon: e.kind === 'soldier' ? 'lmg' : 'pistol',
    pos: { x: e.pos.x, y: e.pos.y },
  });
  const d = Math.hypot(p.pos.x - e.pos.x, p.pos.y - e.pos.y);
  const dmg = e.kind === 'boss' ? BOSS_PISTOL.dmg : ENEMY_DAMAGE[e.kind];
  if (world.rng.next() < hitChance(d, p.moved)) damagePlayer(world, rollDamage(world, dmg), e.id);
}

/** True if the enemy's attack cooldown has run out. */
export function attackReady(e: Enemy): boolean {
  return e.cooldown <= TIME_EPS;
}

/**
 * Called by chase for a guard or a soldier that sees the player (R12b): with the cooldown ready and the player within
 * ENEMY_ATTACK_RANGE it stops and starts an attack. The cooldown is set when the attack starts, so attacks start one
 * cooldown apart: GUARD_COOLDOWN drawn with the rng for a guard, SOLDIER_BURST.every for a soldier. Returns true when
 * an attack started. The boss never comes here: he shoots on the move (shoot in bosses/ratzenhuber.ts).
 */
export function tryStartAttack(world: World, e: Enemy): boolean {
  if (e.kind === 'dog' || !attackReady(e)) return false;
  const p = world.player.pos;
  if (Math.hypot(p.x - e.pos.x, p.y - e.pos.y) > ENEMY_ATTACK_RANGE) return false;
  setState(e, 'attack');
  e.angle = angleTo(e.pos, p);
  e.shots = 0;
  e.cooldown = e.kind === 'soldier' ? SOLDIER_BURST.every : world.rng.range(GUARD_COOLDOWN[0], GUARD_COOLDOWN[1]);
  return true;
}

/**
 * Attack state tick: the enemy stands still and faces the player while it has line of sight. AIM_TIME after the
 * attack started it fires; a soldier fires SOLDIER_BURST.shots shots SOLDIER_BURST.gap apart. Without line of sight
 * when a shot is due it does not fire and goes back to chase, as it does after the last shot.
 */
export function updateAttack(world: World, e: Enemy): void {
  const p = world.player.pos;
  const los = lineOfSight(world, e.pos, p);
  if (los) {
    e.angle = angleTo(e.pos, p);
    e.lastSeen = { x: p.x, y: p.y };
  }
  // stateTime counts the ticks before this one; the shot is due once this tick reaches the aim time.
  const due = AIM_TIME + e.shots * SOLDIER_BURST.gap;
  if (e.stateTime + DT < due - TIME_EPS) return;
  if (!los) {
    startChase(e);
    return;
  }
  enemyAttack(world, e);
  e.shots++;
  const shots = e.kind === 'soldier' ? SOLDIER_BURST.shots : 1;
  if (e.shots >= shots) startChase(e);
}

/** A dog in bite range with line of sight bites whenever its cooldown is ready (R12c). */
export function dogBite(world: World, e: Enemy): void {
  if (!attackReady(e)) return;
  enemyAttack(world, e);
  e.cooldown = DOG_BITE_COOLDOWN;
}

/**
 * Pain state tick: no movement and no attack; after PAIN_TIME the enemy chases the player (R12e). A runner for the
 * alarm switch (it still has `runTo`) runs on instead, planning a new path at once, unless the alarm went on in the
 * meantime: then it chases, as any enemy in pain does after triggerAlarm (R13e).
 */
export function updatePain(world: World, e: Enemy): void {
  if (e.stateTime + DT < PAIN_TIME - TIME_EPS) return;
  if (e.runTo !== undefined && !world.alarm.active) {
    setState(e, 'runToAlarm');
    e.path = [];
    e.repath = 0;
    return;
  }
  startChase(e);
}
