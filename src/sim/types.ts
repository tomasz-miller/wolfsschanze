import type { Vec2 } from '../core/math';
import type { Rng } from '../core/rng';
import type { Grid } from '../level/grid';
import type { BossId, EnemyKind, PickupKind } from '../level/types';
import type { ParsedLevel } from '../level/parse';

export type WeaponId = 'knife' | 'pistol' | 'lmg' | 'hmg';

export interface Command {
  forward: -1 | 0 | 1;
  /** +1 = right. */
  strafe: -1 | 0 | 1;
  /** Radians added to the player angle this tick. */
  turn: number;
  /** Trigger held: drives automatic weapons and the held-state press edge of single-shot weapons. */
  fire: boolean;
  /** Edge-triggered click since the last command (set only when true); single-shot weapons attack or buffer on it. */
  firePressed?: boolean;
  use: boolean;
  select?: WeaponId;
  /** Mouse wheel step: 1 = next owned weapon in slot order, -1 = previous, wrapping. Ignored when `select` is set. */
  cycle?: -1 | 1;
  /** Left Shift held: move at PLAYER_SNEAK_SPEED. Set only when true, so vanilla commands and hashes are unchanged. */
  sneak?: true;
  /** Squad advice from the tactical model (sim/ai/tactics.ts); absent or empty changes nothing, not even the rng. */
  tactics?: SquadAdvice[];
}

/** Squad orders, in the order of ORDER_IDS (sim/ai/tactics.ts), which the order draw follows. */
export type OrderId = 'hold' | 'push' | 'flank' | 'ambush' | 'fallBack' | 'raiseAlarm';
/** 0 cautious, 1 normal, 2 reckless. */
export type Aggression = 0 | 1 | 2;

/** Probabilities for one squad's next order and aggression; validated and normalised by applyAdvice. */
export interface SquadAdvice {
  squad: number;
  order: Partial<Record<OrderId, number>>;
  aggression: [number, number, number];
}

/** An order drawn from squad advice, held by each fighting member until tick `until`. */
export interface ActiveOrder {
  kind: OrderId;
  aggression: Aggression;
  /** Computed by the FSM (Task 3); unset until then. */
  target?: Vec2;
  /** Where an `ambush` faces once at its target: the centre of its door tile (Task 3b). */
  face?: Vec2;
  /** World tick at which the order expires. */
  until: number;
}

export interface Loadout {
  health: number;
  ammo: number;
  weapons: WeaponId[];
  current: WeaponId;
}

export interface Player {
  pos: Vec2;
  /** 0 = +x (east), PI/2 = +y (south, grid rows grow downwards). */
  angle: number;
  health: number;
  ammo: number;
  weapons: WeaponId[];
  current: WeaponId;
  keys: { brass: boolean; iron: boolean };
  /** Seconds until the current weapon may attack again; never stored below 0. */
  cooldown: number;
  /** `cmd.fire` of the previous tick, for press-edge detection of single-shot weapons. */
  fireHeld: boolean;
  /** A single-shot press arrived during cooldown and fires as soon as the weapon is ready (at most one is kept). */
  firePending: boolean;
  /** Tick of the last attack (knife included); drives the weapon view's fire frame. */
  lastShotTick: number;
  /** Weapon of the last attack; differs from `current` after the last bullet switched to the knife. */
  lastShotWeapon: WeaponId;
  /** God mode: enemies do no damage. */
  god: boolean;
  /** True if the player actually moved this tick (set by the movement step); lowers enemy hit chance. */
  moved: boolean;
  /** True only on a tick where the player moved with `Command.sneak`; deleted otherwise (never false). */
  sneaking?: true;
}

export interface Door {
  x: number;
  y: number;
  lock: 'none' | 'brass' | 'iron';
  /** 0 = closed, 1 = fully open. */
  open: number;
  state: 'closed' | 'opening' | 'open' | 'closing';
  timer: number;
}

export interface Pushwall {
  x: number;
  y: number;
  dir: Vec2;
  /** Distance moved, 0..2 tiles. */
  offset: number;
  active: boolean;
  done: boolean;
}

export type AiState =
  | 'stand'
  | 'patrol'
  | 'alerted'
  | 'chase'
  | 'attack'
  | 'runToAlarm'
  | 'search'
  /** Walking back to the spawn position after an alarm switch-off, then stand (Task 13b). */
  | 'return'
  /**
   * On duty but heard footsteps or noticed a door the player opened (AI stage A Tasks 3-4): walks to the spot
   * (`investigate`), looks around there for SEARCH_TIME, then returns to duty.
   */
  | 'investigate'
  | 'pain'
  | 'dead';

// Later tasks add fields here; hashWorld covers them automatically.
export interface Enemy {
  id: number;
  kind: EnemyKind | 'boss';
  pos: Vec2;
  angle: number;
  health: number;
  state: AiState;
  /** Seconds spent in `state`; 0 on the tick the state was entered. */
  stateTime: number;
  /** Patrol waypoints as tile centres, walked in a loop. Empty for standing enemies. */
  patrol: Vec2[];
  patrolIdx: number;
  /** Direction the patrol loop is walked in: 1 in list order, -1 reversed (after turning round in a corridor). */
  patrolDir: 1 | -1;
  /** Remaining path nodes (tile centres); replaced by a new array on every path search. */
  path: Vec2[];
  /** Where the player was last seen (or reported by a partner). */
  lastSeen?: Vec2;
  /** Reaction delay in seconds drawn on the last alert. */
  reaction: number;
  /** Seconds until the next attack may start (an aim, a burst or a bite); counts down in every state. */
  cooldown: number;
  /** Shots fired in the current attack (soldiers fire bursts). */
  shots: number;
  /** Id of the alert partner. */
  partner?: number;
  /** Boss only: which boss he is; read through bossIdOf (sim/bossTraits.ts), where a missing id means Ratzenhuber. */
  bossId?: BossId;
  /** Seconds until the next path search is allowed. */
  repath: number;
  /** Seconds this enemy has been held up by another enemy. */
  blocked: number;
  /** Id of the enemy that held it up on the last tick, if any. */
  blockedBy?: number;
  /** Seconds left backing away to clear a jam. */
  giveWay: number;
  /** Seconds the enemy has made no progress along its path without another actor in the way. */
  stall: number;
  /** Total distance walked in tiles (drives the walk animation). */
  walk: number;
  /** True if the enemy moved this tick. */
  moved: boolean;
  /** Tick of the last shot or bite; drives the renderer's fire frame (R12j). */
  lastShotTick: number;
  /** Tick of the killing hit; drives the renderer's death stages (R12j). */
  deathTick: number;
  /** runToAlarm: centre of the tile in front of the alarm switch the enemy runs to (R13c). */
  runTo?: Vec2;
  /**
   * investigate: the spot to check (where footsteps were heard, or the tile in front of a door the player opened),
   * while the enemy still walks there; deleted on arrival (it then looks around) and outside investigate (see
   * setState).
   */
  investigate?: Vec2;
  /** Alarm-mode search: centre of the tile the enemy wanders around; unset while it still heads for `lastSeen` (R13f). */
  wander?: Vec2;
  /** Alarm-mode search: seconds left pausing at the current spot. */
  pause: number;
  /** The enemy's duty as createWorld set it, never changed: spawn position, facing and patrol route. */
  home: { pos: Vec2; angle: number; patrol: Vec2[] };
  /**
   * Set on the enemies that were searching when the player switched the alarm off: their search ends in a return to
   * duty (see `home`) instead of stand. Only search keeps it (see setState).
   */
  returnHome: boolean;
  /** Times the enemy has given way in the current state (counted only in `return`, see RETURN_MAX_GIVE_WAYS). */
  yields: number;
  /** A dog released by a boss: the boss's id (Task 16). */
  owner?: number;
  /** Boss only: his arena and the dog bookkeeping (sim/ai/bosses/ratzenhuber.ts). */
  boss?: BossState;
  /** Squad order drawn by applyAdvice (sim/ai/tactics.ts); unset (never `undefined`-valued) when there is none. */
  order?: ActiveOrder;
  /**
   * Cover from `lastSeen` chosen by coverSpot (sim/ai/cover.ts, AI stage B); unset (never `undefined`-valued) when there
   * is none, and only chase, attack and pain keep it (see setState).
   */
  cover?: Cover;
  /**
   * A dog of a living boss that waits out of the player's sight (sim/ai/bosses/bossDogs.ts, AI stage B Task 5): the
   * tick it was released on and the centre of the tile it waits on. Deleted (never `undefined`-valued) for good when it
   * charges, is hit or its owner dies; no other enemy ever has it.
   */
  lurk?: { since: number; tile: Vec2 };
  /**
   * A boss's dog that gives way and cannot back straight off: the side it steps to instead, 1 the left of its way
   * back, -1 the right (packGiveWay in sim/ai/fsm.ts); unset (never `undefined`-valued) otherwise.
   */
  aside?: 1 | -1;
}

/** A cover spot (AI stage B): a tile hidden from the player's last known position and a neighbour that sees it. */
export interface Cover {
  /** Centre of the tile hidden from `lastSeen`. */
  tile: Vec2;
  /** Centre of the neighbouring tile the enemy steps to to shoot: it sees `lastSeen` within ENEMY_ATTACK_RANGE. */
  peek: Vec2;
}

/** State of a boss beyond the common enemy fields (Task 16). */
export interface BossState {
  /** Tiles he moves and fights on, inclusive bounds (the level's `arena`). */
  arena: { x0: number; y0: number; x1: number; y1: number };
  /** Activated once and for good (R16a); until then he stands and does nothing. */
  active: boolean;
  /** World tick of the activation; the periodic dog release counts from it. */
  activeTick: number;
  /** Dogs due for release that wait for a free tile. */
  dogsOwed: number;
  /** Dogs released so far. */
  dogsReleased: number;
  /**
   * World tick of his last move to the far side of the player (sim/ai/bosses/bossMove.ts, AI stage B); the activation
   * tick until the first one, 0 while inactive.
   */
  flankTick: number;
  /**
   * Centre of the band tile he is heading for: on a strike the tile behind the player (strikeGoal), with no tile to
   * hide on the far side of the player (bossGoal); unset (never `undefined`-valued) otherwise.
   */
  goal?: Vec2;
  /** World tick at which he started to aim his next shot; unset (never `undefined`-valued) when he is not aiming. */
  aimTick?: number;
  /** Set (never `undefined`-valued) while his last plan has him run (`runSpeed` of his bossTraits); unset, he walks. */
  run?: true;
  /**
   * Centre of the tile he hides on or runs to in the `hide` phase (bossMove.ts, AI stage B Task 5); unset (never
   * `undefined`-valued) on a strike, with no tile to hide on, while inactive and once dead.
   */
  hideGoal?: Vec2;
  /** World tick since which he has stood hidden on `hideGoal`; unset (never `undefined`-valued) otherwise. */
  hidSince?: number;
  /**
   * Set (never `undefined`-valued) while he strikes: his health when the strike began, the ticks the player has had
   * line of sight to him since, and the world tick it began at. Without it an active boss is in the `hide` phase.
   */
  strike?: { health: number; seen: number; since: number };
  /**
   * Set (never `undefined`-valued) while he runs to a hiding or strike tile that no route keeping BOSS_RANGE[0] leads
   * to (bossPlan rule 5): on that run he does not back off from a player nearer than that.
   */
  close?: true;
}

export interface LightState {
  id: number;
  broken: boolean;
}

export interface Pickup {
  kind: PickupKind;
  pos: Vec2;
  taken: boolean;
  /** Rounds in an ammo pickup dropped by an enemy (ENEMY_AMMO_DROP); level-placed pickups leave it unset (Task 14). */
  amount?: number;
}

export type SimEvent =
  | { t: 'shot'; by: 'player' | number; weapon: WeaponId; pos: Vec2 }
  /** `by`: the id of the enemy whose shot or bite hit the player; set only on hits on the player by an enemy attack. */
  | { t: 'hit'; target: 'player' | number; dmg: number; by?: number }
  | { t: 'door'; x: number; y: number; open: boolean }
  | { t: 'locked'; key: 'brass' | 'iron' }
  | { t: 'pushwall'; x: number; y: number }
  | { t: 'pickup'; kind: PickupKind }
  | { t: 'alert'; enemy: number }
  | { t: 'death'; enemy: number }
  | { t: 'bark'; enemy: number }
  | { t: 'alarm' }
  | { t: 'alarmOff' }
  | { t: 'lampBroken'; light: number }
  | { t: 'bossDown' }
  | { t: 'exitLocked' }
  | { t: 'levelComplete' }
  | { t: 'playerDied' }
  /** applyAdvice drew `order` for `squad` (hold included). No sound or view reacts to it. */
  | { t: 'orderChosen'; squad: number; order: OrderId };

export interface World {
  tick: number;
  rng: Rng;
  level: ParsedLevel;
  grid: Grid;
  player: Player;
  enemies: Enemy[];
  doors: Door[];
  pushwalls: Pushwall[];
  pickups: Pickup[];
  lights: LightState[];
  /**
   * `tick` is the tick of the latest trigger. `locked` (unset = false) means the player cannot switch the alarm off;
   * the boss task sets it, nothing does yet.
   */
  alarm: { active: boolean; tick: number; locked?: boolean };
  /**
   * Player firearm shots of the last BURST_WINDOW seconds and whether an enemy heard each (R13d). `weight` is what the
   * shot counts towards BURST_SHOTS, BURST_SHOTS / BURST_THRESHOLD[weapon] (Task 15d); omitted when it is 1 (pistol).
   */
  playerShots: { tick: number; heard: boolean; weight?: number }[];
  events: SimEvent[];
  status: 'playing' | 'dead' | 'complete';
  stats: { kills: number; enemies: number; secrets: number; secretsTotal: number };
}
