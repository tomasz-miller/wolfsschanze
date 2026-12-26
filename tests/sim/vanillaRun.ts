import { angleTo, normAngle } from '../../src/core/math';
import type { Vec2 } from '../../src/core/math';
import { createRng } from '../../src/core/rng';
import { LEVEL_1, TEST_LEVEL } from '../../src/level/levels';
import { parseLevel } from '../../src/level/parse';
import type { LevelSource } from '../../src/level/types';
import { damageEnemy } from '../../src/sim/ai/combat';
import { lineOfSight } from '../../src/sim/ai/perception';
import { hashWorld } from '../../src/sim/hash';
import type { Command, Loadout, SimEvent, SquadAdvice, World } from '../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../src/sim/world';

/**
 * Pinned hashes of vanilla play (no tactical advice), first taken at the branch's merge-base with main (256af0d), before
 * any change to the sim. Re-pinned deliberately in AI stage A Task 2 because guards and soldiers now run in chase,
 * alarm runs and orders (decision ADR-006); before: level1 'dcc956b0', test 'cde9fdcc'.
 * Re-pinned in AI stage B Task 2 because guards and soldiers now fight from cover between shots (ADR-006); only the
 * TEST_LEVEL run takes cover, the level1 run never does and keeps its hash; before: test 'd6f36138'.
 * Re-pinned in AI stage B Task 3 because Ratzenhuber fights on the move and his BossState gains `flankTick`, which
 * hashWorld serializes even while he is inactive (ADR-006); TEST_LEVEL has no boss and keeps its hash; before: level1
 * 'b73b0954'.
 * Re-pinned after AI stage B because the sim's sin, cos and atan2 now come from src/core/trig.ts, the same on every CPU;
 * the native ones gave this hash on x64 (CI) and another on arm64; level1 is unchanged; before: test 'e8946a7c'.
 */
export const GOLDEN_HASH: Record<'level1' | 'test', string> = {
  level1: '9e325ed9',
  test: '568bbcad',
};

export const VANILLA_TICKS = 3600;
const SEED = 7;
const CMD_SEED = 20261203;

export interface VanillaRun {
  world: World;
  /** Some enemy was in `chase` after any tick. */
  sawChase: boolean;
  /** `world.alarm.active` was true after any tick. */
  sawAlarm: boolean;
}

/**
 * Fixed command script: an opening that walks east (opening doors, firing steadily) so the shots alert the first
 * enemies, then a seeded random mix of moves, turns, shots and `use`. Deterministic: own seeded Rng, no Math.random.
 */
function* commands(which: 'level1' | 'test'): Generator<Command> {
  const r = createRng(CMD_SEED);
  const opening = which === 'level1' ? 900 : 300;
  for (let i = 0; ; i++) {
    if (i < opening) {
      yield { forward: i % 40 < 30 ? 1 : 0, strafe: 0, turn: 0, fire: true, firePressed: i % 8 === 0, use: i % 20 === 0 };
    } else {
      const pick = (): -1 | 0 | 1 => (Math.floor(r.next() * 3) - 1) as -1 | 0 | 1;
      const fire = r.next() < 0.3;
      yield { forward: pick(), strafe: pick(), turn: (r.next() - 0.5) * 0.2, fire, firePressed: fire && r.next() < 0.5, use: r.next() < 0.1 };
    }
  }
}

export interface VanillaOptions {
  /** Called before every step; its result goes into the command as `tactics` (the field is set even when undefined). */
  tactics?: (world: World, tick: number) => SquadAdvice[] | undefined;
  /** Called after every step with the tick's drained events (the one array `takeEvents` returned). */
  onEvents?: (events: SimEvent[], world: World) => void;
}

/** One vanilla run, stepped one tick at a time by runVanilla and runVanillaAsync. */
function vanillaRunner(which: 'level1' | 'test', opts: VanillaOptions) {
  const world = createWorld(parseLevel(which === 'level1' ? LEVEL_1 : TEST_LEVEL), SEED, DEFAULT_LOADOUT);
  // God mode keeps the player alive for all ticks, so the whole script runs.
  world.player.god = true;
  const cmds = commands(which);
  let sawChase = false;
  let sawAlarm = false;
  return {
    step(i: number): void {
      const cmd = cmds.next().value as Command;
      step(world, opts.tactics ? { ...cmd, tactics: opts.tactics(world, i) } : cmd);
      const events = takeEvents(world);
      opts.onEvents?.(events, world);
      if (world.enemies.some((e) => e.state === 'chase')) sawChase = true;
      if (world.alarm.active) sawAlarm = true;
    },
    result: (): VanillaRun => ({ world, sawChase, sawAlarm }),
  };
}

export function runVanilla(which: 'level1' | 'test', opts: VanillaOptions = {}): VanillaRun {
  const run = vanillaRunner(which, opts);
  for (let i = 0; i < VANILLA_TICKS; i++) run.step(i);
  return run.result();
}

/**
 * runVanilla that awaits `between()` after every tick, so promise callbacks and timers (a TacticsAdvisor's answers,
 * rejections and timeouts) run between ticks as they do between frames in the game.
 */
export async function runVanillaAsync(
  which: 'level1' | 'test',
  opts: VanillaOptions,
  between: () => Promise<void>,
): Promise<VanillaRun> {
  const run = vanillaRunner(which, opts);
  for (let i = 0; i < VANILLA_TICKS; i++) {
    run.step(i);
    await between();
  }
  return run.result();
}

export function vanillaHash(which: 'level1' | 'test'): string {
  return hashWorld(runVanilla(which).world);
}

/**
 * Pinned hash of runRatzenhuberFight, under the same rule as GOLDEN_HASH: it changes only in a task that changes the
 * fight on purpose, in its own commit, with the old value and the reason kept here. The vanilla runs never reach
 * Ratzenhuber, so they pin nothing about him. First taken in the campaign foundation, with the same value at 017e132,
 * before the traits table and the boss registry.
 */
export const RATZENHUBER_HASH = 'cfd58071';

export interface BossFightOptions {
  seed: number;
  loadout: Loadout;
  /** Where the player starts. */
  player: Vec2;
  god?: boolean;
  ticks: number;
  command: (world: World, tick: number) => Command;
  /** Called after every step with the tick's drained events. */
  onEvents?: (events: SimEvent[], world: World) => void;
}

/** A fight against the boss of `level` alone (every other enemy starts dead); one point of damage activates him first. */
export function runBossFight(level: LevelSource, o: BossFightOptions): World {
  const w = createWorld(parseLevel(level), o.seed, o.loadout);
  for (const e of w.enemies) if (e.kind !== 'boss') e.state = 'dead';
  w.player.pos = { ...o.player };
  if (o.god) w.player.god = true;
  damageEnemy(w, w.enemies.find((e) => e.kind === 'boss')!.id, 1);
  for (let t = 0; t < o.ticks; t++) {
    step(w, o.command(w, t));
    const events = takeEvents(w);
    o.onEvents?.(events, w);
  }
  return w;
}

/**
 * 30 s in Ratzenhuber's arena of LEVEL_1: the player walks to and fro, turns to the nearest of the boss and his dogs in
 * line of sight and shoots at it with the pistol. Health enough to live through it instead of god mode, so the damage
 * he takes is in the hash too.
 */
export function runRatzenhuberFight(onEvents?: BossFightOptions['onEvents']): World {
  const command = (w: World, t: number): Command => {
    const { pos, angle } = w.player;
    const far = (p: Vec2): number => Math.hypot(p.x - pos.x, p.y - pos.y);
    const target = w.enemies
      .filter((e) => (e.kind === 'boss' || e.owner !== undefined) && e.state !== 'dead' && lineOfSight(w, pos, e.pos))
      .sort((a, b) => far(a.pos) - far(b.pos))[0];
    return {
      ...IDLE,
      forward: t % 240 < 60 ? 1 : t % 240 < 120 ? -1 : 0,
      strafe: t % 180 < 90 ? 1 : -1,
      turn: target ? normAngle(angleTo(pos, target.pos) - angle) : 0.03,
      firePressed: target !== undefined && t % 30 === 0,
    };
  };
  const loadout: Loadout = { ...DEFAULT_LOADOUT, health: 10_000, ammo: 99 };
  return runBossFight(LEVEL_1, { seed: 11, loadout, player: { x: 30.5, y: 8.5 }, ticks: 1800, command, onEvents });
}
