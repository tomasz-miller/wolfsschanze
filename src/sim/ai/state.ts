import { angleTo } from '../../core/math';
import type { Vec2 } from '../../core/math';
import { bossTraits } from '../bossTraits';
import { REACTION } from '../tuning';
import type { AiState, Enemy, World } from '../types';

/**
 * States in which an enemy is fighting (R2): the only ones in which it holds a squad order. Attack and pain are moments
 * of a fight, so an order survives them and is resumed in chase.
 */
export const FIGHTING_STATES: ReadonlySet<AiState> = new Set<AiState>(['alerted', 'chase', 'search', 'attack', 'pain']);

/**
 * Enters a state; any jam or stall bookkeeping (the give-way count `yields` included) from the previous state is
 * dropped, and so are the wander spot and pause (outside search). The alarm run target `runTo` survives only
 * runToAlarm and pain: a runner put in pain keeps its goal and holds the runner slot until the pain ends (see
 * updatePain); every other state, death included, clears it.
 * `returnHome` survives only search: any other state (chase on sight, alerted on a shot, the return itself) ends the
 * pending return to duty, so an enemy that later loses the player searches and stands as before (Task 13b).
 * A squad `order` survives only the fighting states (FIGHTING_STATES): death, a return to duty or a run for the alarm
 * ends it (Task 3a). The heard spot `investigate` survives only investigate (AI stage A Task 3). The `cover` spot
 * survives only chase, attack and pain, the states that fight from it (AI stage B Task 1).
 */
export function setState(e: Enemy, s: AiState): void {
  e.state = s;
  e.stateTime = 0;
  e.yields = 0;
  e.blocked = 0;
  e.blockedBy = undefined;
  e.giveWay = 0;
  delete e.aside;
  e.stall = 0;
  if (s !== 'runToAlarm' && s !== 'pain') e.runTo = undefined;
  if (s !== 'search') {
    e.wander = undefined;
    e.pause = 0;
    e.returnHome = false;
  }
  if (!FIGHTING_STATES.has(s)) delete e.order;
  if (s !== 'investigate') delete e.investigate;
  if (s !== 'chase' && s !== 'attack' && s !== 'pain') delete e.cover;
}

/**
 * True if the enemy is at its duty and not yet fighting: standing, patrolling, returning to its post after an alarm
 * switch-off (Task 13b), or investigating heard footsteps or a door the player opened (AI stage A Tasks 3-4). These
 * states react alike to sight, noise, hits, the knife backstab and the alarm.
 */
export function isOnDuty(e: Enemy): boolean {
  return e.state === 'stand' || e.state === 'patrol' || e.state === 'return' || e.state === 'investigate';
}

/**
 * The enemy heard footsteps or noticed a door the player opened (AI stage A Tasks 3-4) and checks `at`: it
 * investigates the spot.
 * - From any other state: enters investigate facing `at`, with no path and `repath` 0, so it plans at once.
 * - Already investigating a spot in the same tile as `at`: nothing changes (it keeps its path and facing).
 * - Already investigating, walking to another tile or looking around: `at` becomes the new spot, it faces it and drops
 *   its path, but `repath` is kept, so path searches stay at most one per REPATH_INTERVAL. Looking around, the
 *   look-around starts again once it has walked there.
 * - Already investigating and giving way (`giveWay` > 0): the jam bookkeeping (`giveWay`, `blocked`, `blockedBy`,
 *   `stall`) is kept, so it goes on backing away from the enemy it jammed with and that enemy still sees the jam; it
 *   heads for the new spot once the give-way is over. Otherwise the jam bookkeeping goes with the old path, as in
 *   dropPath. Entry from another state goes through setState, which clears all of it.
 * Once investigating, the give-way count `yields` is kept across new spots: the RETURN_MAX_GIVE_WAYS cap counts for the
 * whole investigation (setState zeroes it on entry).
 * The caller decides who notices (hearPlayerSteps, noticeDoor in sim/noise.ts); this draws no rng value and emits no
 * event.
 */
export function startInvestigating(world: World, e: Enemy, at: Vec2): void {
  const cur = e.investigate;
  if (
    e.state === 'investigate' &&
    cur !== undefined &&
    Math.floor(cur.x) === Math.floor(at.x) &&
    Math.floor(cur.y) === Math.floor(at.y)
  ) {
    return;
  }
  if (e.state !== 'investigate') {
    setState(e, 'investigate');
    e.repath = 0;
  }
  e.investigate = { x: at.x, y: at.y };
  e.angle = angleTo(e.pos, at);
  e.path = [];
  if (e.giveWay > 0) return;
  e.stall = 0;
  e.blocked = 0;
  e.blockedBy = undefined;
}

/**
 * Activates a boss once and for good (R16a): he chases, knows where the player is, emits `alert`, and owes his first
 * dogs, as many as his traits allow alive and none for a boss without dogs (released on his own tick, releaseDogs in
 * sim/ai/bosses/bossDogs.ts). Does nothing for any other enemy or a boss already active.
 */
export function activateBoss(world: World, e: Enemy): void {
  if (!e.boss || e.boss.active || e.state === 'dead') return;
  e.boss.active = true;
  e.boss.activeTick = world.tick;
  e.boss.flankTick = world.tick;
  e.boss.dogsOwed = bossTraits(e).dogs?.alive ?? 0;
  startChase(e);
  e.lastSeen = { x: world.player.pos.x, y: world.player.pos.y };
  world.events.push({ t: 'alert', enemy: e.id });
}

/** Enters chase with no path, so the next chase tick plans one at once. */
export function startChase(e: Enemy): void {
  setState(e, 'chase');
  e.path = [];
  e.repath = 0;
}

/**
 * First sight, a partner's alarm or a heard shot: face `at` (the player's position by default, the shot position for
 * a heard shot), remember it as `lastSeen`, draw the reaction delay and emit `alert` (and a dog's `bark`).
 */
export function becomeAlerted(world: World, e: Enemy, at: Vec2 = world.player.pos): void {
  setState(e, 'alerted');
  e.reaction = world.rng.range(REACTION[0], REACTION[1]);
  e.lastSeen = { x: at.x, y: at.y };
  e.angle = angleTo(e.pos, e.lastSeen);
  e.path = [];
  world.events.push({ t: 'alert', enemy: e.id });
  if (e.kind === 'dog') world.events.push({ t: 'bark', enemy: e.id });
}
