import { DT } from '../core/fixedStep';
import type { Vec2 } from '../core/math';
import { alarmRoute } from '../sim/alarm';
import { doorAt } from '../sim/doors';
import { traitsOf } from '../sim/enemyTraits';
import { flood } from '../sim/flood';
import { isWalkable } from '../sim/ai/pathfind';
import { canSee } from '../sim/ai/perception';
import { ORDER_IDS, squadOf } from '../sim/ai/tactics';
import { BURST_WINDOW } from '../sim/tuning';
import type { AiState, Enemy, OrderId, World } from '../sim/types';
import { PROMPTS, type PromptVersion, questionsFor } from './prompts';

/**
 * What a squad knows, for the tactical decision model (Task 4, spec criterion 2). Built only from the squad's own
 * perception: the player's position appears only as `playerSeenAt`, and only while a living member sees him; otherwise
 * the model gets each member's own `lastSeen`. Positions and distances are in tiles, rounded to 0.1. The sim has no
 * record of when `lastSeen` was set, so there is no `lastSeenAgeSec`.
 */
export interface SquadState {
  /** A short English summary of the fields below. */
  situation: string;
  /** Living members only, in id order. */
  members: MemberState[];
  /** The player's position, present only while a living member `canSee` him. */
  playerSeenAt?: [number, number];
  /**
   * Player firearm shots of the last 3 s (BURST_WINDOW) that any enemy heard, counts only, no positions. Garrison-wide
   * knowledge by design: a shot heard by an enemy of another squad counts too, as it does for the alarm burst.
   */
  heardShotsLast3s: number;
  alarm: 'on' | 'off';
  /**
   * BFS steps, over the tiles enemies plan with, from the nearest living member to the tile in front of the nearest
   * alarm switch; null without a switch or a route.
   */
  alarmSwitchSteps: number | null;
  /** Doors enemies can pass (unlocked, or locked but open) within DOOR_STEPS BFS steps of any living member. */
  doorsWithin8: number;
  /** An alert pair: whether both are alive; null for a lone enemy. */
  partnerAlive: boolean | null;
}

export interface MemberState {
  kind: Enemy['kind'];
  /** Rounded to an integer. */
  health: number;
  state: AiState;
  /** Position in tiles, rounded to 0.1. */
  tile: [number, number];
  seesPlayer: boolean;
  /** Where this member last saw (or heard, or was told of) the player; null if never. */
  lastSeen: [number, number] | null;
  distanceToLastSeen: number | null;
}

export type DecisionQuestion =
  /** `criteria` keys are order ids in ORDER_IDS order; a request lists only the squad's feasible orders. */
  | { type: 'choice'; instructions: string; criteria: Partial<Record<OrderId, string>> }
  | { type: 'score'; instructions: string; criteria: readonly [string, string, string] };

/** The body of a decision request: `{ state, questions }`. */
export interface DecisionRequest {
  state: SquadState;
  questions: Record<'order' | 'aggression', DecisionQuestion>;
}

/** The questions of prompt v1, kept under this name for existing callers (AI-PROMPT: the texts live in prompts.ts). */
export const QUESTIONS = PROMPTS.v1.questions;

/** BFS radius for `doorsWithin8`. */
const DOOR_STEPS = 8;
const HEARD_TICKS = Math.round(BURST_WINDOW / DT);

const r1 = (v: number): number => Math.round(v * 10) / 10;
const pos = (p: Vec2): [number, number] => [r1(p.x), r1(p.y)];

const isDoor = (world: World, x: number, y: number): boolean => {
  const t = world.grid.tile(x, y);
  return t === 'door' || t === 'brassDoor' || t === 'ironDoor';
};

/**
 * Squad BFS: where enemies plan to walk (isWalkable, as A*): solid decor blocks, unlocked doors pass, a locked door
 * only while it is open at least DOOR_PASSABLE_OPEN.
 */
const open = (world: World) => (x: number, y: number): boolean => isWalkable(world, x, y);

/** The boss and the dogs he releases never form or join a squad (as squads() in sim/ai/tactics.ts). */
const inSquads = (e: Enemy): boolean => e.kind !== 'boss' && e.owner === undefined;

/** Empty tiles 4-adjacent to an alarmSwitch tile, row-major. */
function switchFronts(world: World): number[] {
  const { width, height } = world.grid;
  const fronts: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (world.grid.tile(x, y) !== 'empty') continue;
      const sw = (nx: number, ny: number): boolean => world.grid.tile(nx, ny) === 'alarmSwitch';
      if (sw(x + 1, y) || sw(x, y + 1) || sw(x - 1, y) || sw(x, y - 1)) fronts.push(y * width + x);
    }
  }
  return fronts;
}

/** A squad's members in id order, all and living. */
function membersOf(world: World, squad: number): { all: Enemy[]; living: Enemy[] } {
  const all = world.enemies.filter((e) => inSquads(e) && squadOf(world, e) === squad).sort((a, b) => a.id - b.id);
  return { all, living: all.filter((e) => e.state !== 'dead') };
}

/**
 * True while `squad` knows something about the player (AI-PROMPT Task 6c): a living member `canSee` him (as for the
 * request's `playerSeenAt`) or has a `lastSeen` (set by sight and by a heard player shot, sim/noise.ts). An alarm
 * search alone sends the whole garrison into `search`, so `squads(world)` counts squads that know nothing; the advisor
 * asks the model only for squads in contact. The sim never clears `lastSeen`, so contact lasts while such a member
 * lives. Pure: reads the world, changes nothing, draws no rng.
 */
export function inContact(world: World, squad: number): boolean {
  return membersOf(world, squad).living.some((e) => e.lastSeen !== undefined || canSee(world, e));
}

/**
 * Doors enemies can pass within DOOR_STEPS squad-BFS steps of any of `living`: `all` is the request's `doorsWithin8`,
 * `unlocked` counts only those with lock 'none', the doors ambushSpot (sim/ai/tactics.ts) can use.
 */
function doorsNear(world: World, living: readonly Enemy[]): { all: number; unlocked: number } {
  const { width } = world.grid;
  const doors = new Set<number>();
  let unlocked = 0;
  for (const e of living) {
    const near = flood(world, e.pos, DOOR_STEPS, open(world));
    for (let i = 0; i < near.length; i++) {
      const x = i % width;
      const y = Math.floor(i / width);
      if (near[i]! < 0 || !isDoor(world, x, y) || doors.has(i)) continue;
      doors.add(i);
      if (doorAt(world, x, y)?.lock === 'none') unlocked++;
    }
  }
  return { all: doors.size, unlocked };
}

/** Fewest squad-BFS steps from any of `from` to any of `fronts`; Infinity if none is reached (`alarmSwitchSteps`). */
function stepsToSwitch(world: World, from: readonly Enemy[], fronts: readonly number[]): number {
  let best = Infinity;
  if (fronts.length === 0) return best;
  for (const e of from) {
    const dist = flood(world, e.pos, world.grid.width * world.grid.height, open(world));
    for (const f of fronts) if (dist[f]! >= 0) best = Math.min(best, dist[f]!);
  }
  return best;
}

/** Only a kind that `raisesAlarm` runs for the alarm (mayRunForAlarm in sim/ai/fsm.ts). */
const mayRun = (e: Enemy): boolean => traitsOf(e.kind)?.raisesAlarm === true;

/** True while some enemy holds the single runner slot: the same check as runnerActive in sim/ai/fsm.ts. */
const runnerActive = (world: World): boolean =>
  world.enemies.some((x) => x.state === 'runToAlarm' || (x.state === 'pain' && x.runTo !== undefined));

/** The orders `living` can carry out, given the squad's count of unlocked doors; see feasibleOrders. */
function feasibleFor(world: World, living: readonly Enemy[], unlockedDoors: number): OrderId[] {
  const raise =
    !world.alarm.active && !runnerActive(world) && living.some((e) => mayRun(e) && alarmRoute(world, e) !== null);
  return ORDER_IDS.filter((id) => (id === 'raiseAlarm' ? raise : id === 'ambush' ? unlockedDoors > 0 : true));
}

/**
 * The orders `squad` can carry out now, in ORDER_IDS order (AI-PROMPT Task 6b), so the model is never offered, and the
 * sim never draws, an order that would silently do nothing. hold, push, flank and fallBack always. ambush only with an
 * unlocked door (lock 'none', as ambushSpot) among the squad's `doorsWithin8` doors. raiseAlarm only as the sim would
 * let a member run: the alarm is off, no enemy holds the runner slot (runnerActive in sim/ai/fsm.ts) and a living
 * guard or soldier of the squad (dogs never run for it) has an alarmRoute (sim/alarm.ts: an 8-direction path of at most
 * ALARM_SWITCH_MAX_PATH to a switch's front tile). Pure: reads the world, changes nothing, draws no rng.
 */
export function feasibleOrders(world: World, squad: number): OrderId[] {
  const { living } = membersOf(world, squad);
  return feasibleFor(world, living, doorsNear(world, living).unlocked);
}

/**
 * The request for `squad` (squadOf id). Pure: reads the world, changes nothing, draws no rng. A squad with no living
 * member (or an unknown id) gives an empty `members` list; Task 5 decides whether to send it. `prompt` supplies the
 * situation text and the questions; the state fields do not depend on it. The order question lists only
 * `feasibleOrders` (in the prompt's own words, the same subset for every version).
 */
export function buildRequest(world: World, squad: number, prompt: PromptVersion = PROMPTS.v1): DecisionRequest {
  const { all, living } = membersOf(world, squad);

  let seen = false;
  const members = living.map((e): MemberState => {
    const sees = canSee(world, e);
    seen ||= sees;
    const ls = e.lastSeen;
    return {
      kind: e.kind,
      health: Math.round(e.health),
      state: e.state,
      tile: pos(e.pos),
      seesPlayer: sees,
      lastSeen: ls ? pos(ls) : null,
      distanceToLastSeen: ls ? r1(Math.hypot(ls.x - e.pos.x, ls.y - e.pos.y)) : null,
    };
  });

  // Garrison-wide: `heard` is set when any enemy heard the shot, not only a member of this squad.
  let heard = 0;
  for (const s of world.playerShots) if (s.heard && world.tick - s.tick < HEARD_TICKS) heard++;

  const fronts = living.length > 0 ? switchFronts(world) : [];
  const switchSteps = stepsToSwitch(world, living, fronts);
  const doors = doorsNear(world, living);

  const partnerAlive = all.length < 2 ? null : living.length === all.length;
  const state: Omit<SquadState, 'situation'> = {
    members,
    ...(seen ? { playerSeenAt: pos(world.player.pos) } : {}),
    heardShotsLast3s: heard,
    alarm: world.alarm.active ? 'on' : 'off',
    alarmSwitchSteps: Number.isFinite(switchSteps) ? switchSteps : null,
    doorsWithin8: doors.all,
    partnerAlive,
  };
  const questions = questionsFor(prompt.questions, feasibleFor(world, living, doors.unlocked));
  return { state: { situation: prompt.situation(state, all.length), ...state }, questions };
}
