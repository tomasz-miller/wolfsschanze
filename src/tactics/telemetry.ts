import { squadOf, squads } from '../sim/ai/tactics';
import type { Enemy, OrderId, SimEvent, World } from '../sim/types';
import type { TacticsClient, TacticsStatus } from './client';
import type { DecisionLogEntry } from './log';
import { OutcomeTracker, decisionId, type DecisionOutcome, type Lifetime, type OutcomeRecord } from './outcome';
import { DEFAULT_PROMPT_ID } from './prompts';

/** How a run (one play of a level, from its first step) ended. */
export type RunResult = 'died' | 'complete' | 'abandoned';

/** One run of a level, sent once when it ends. */
export interface RunSummary {
  /** `world.level.source.name`. */
  level: string;
  result: RunResult;
  /** `world.tick` at the end. */
  ticks: number;
  /** Sum of `dmg` of every hit on the player. */
  playerDamageTaken: number;
  /**
   * The same damage by the prompt of the hitting enemy's squad at the time of the hit (its latest decision this
   * level); 'none' for a hit without `by`, by the boss or his dogs, or by a squad with no decision yet.
   */
  damageByPrompt: Record<string, number>;
  /** Decision messages sent this run, by prompt id. */
  decisionsByPrompt: Record<string, number>;
  /**
   * The same damage by the hitting enemy's `kind` (guard, soldier, dog, boss; his dogs count as dog); 'none' for a hit
   * without `by` or by an id not in the world (AI stage B). `TelemetryRecorder` always sets it, possibly `{}`; optional
   * only because older run logs and the console's copy of a run (src/console/model.ts) do not carry it.
   */
  damageByKind?: Record<string, number>;
  /**
   * Ticks from the boss's activation (`BossState.activeTick`) to `world.tick` after the step that emitted `bossDown`,
   * or to the run's end (`ticks`) while he lives (AI stage B). Absent when no boss was active in the run.
   */
  bossFightTicks?: number;
}

/** What `send` takes: one telemetry message without its envelope. */
export type TelemetryPayload =
  | { type: 'decision'; entry: DecisionLogEntry & { decision: string } }
  | { type: 'outcome'; outcome: DecisionOutcome }
  | { type: 'lifetime'; lifetime: Lifetime }
  | { type: 'run'; run: RunSummary }
  | {
      type: 'status';
      status: TacticsStatus;
      arms: string[];
      squads: number;
      playerHealth: number;
      enemiesAlive: number;
      enemiesTotal: number;
      postErrors: number;
    };

/** One dev telemetry message as it leaves the game: version 1, the page's session id and the payload. */
export type TelemetryMessage = { v: 1; session: string } & TelemetryPayload;

export interface Telemetry {
  send(m: TelemetryPayload): void;
  /** Server POSTs that failed (rejected or threw) since this telemetry was made. */
  postErrors(): number;
}

/** The parts of `crypto` a session id needs; `randomUUID` is missing outside a secure context (plain-HTTP LAN host). */
export interface SessionCrypto {
  randomUUID?: (() => string) | undefined;
  /** Fills `array` in place (its return value is not used). */
  getRandomValues(array: Uint8Array<ArrayBuffer>): unknown;
}

/**
 * A fresh session id for this page's telemetry: `crypto.randomUUID()` when the page has it, otherwise 32 hex
 * characters from `crypto.getRandomValues` (available in every context). Both fit the server's session check
 * `^[A-Za-z0-9-]{1,64}$`.
 */
export function telemetrySessionId(c: SessionCrypto = globalThis.crypto): string {
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Dev telemetry (`?dev`): every message goes to `channel` (a BroadcastChannel in the game), and also to the decision
 * server's run log (`client.log`) while `status()` is 'connected'. A failed POST only counts in `postErrors`: it never
 * throws into the game and never touches the advisor or its status. A channel that throws loses that copy only.
 */
export function createTelemetry(deps: {
  channel: { postMessage(m: unknown): void };
  client: Pick<TacticsClient, 'log'>;
  status: () => TacticsStatus;
  session: string;
}): Telemetry {
  let errors = 0;
  return {
    send(payload) {
      const msg: TelemetryMessage = { v: 1, session: deps.session, ...payload };
      try {
        deps.channel.postMessage(msg);
      } catch {
        // A closed channel or an uncloneable value: the copy for the console is lost, the game goes on.
      }
      if (deps.status() !== 'connected') return;
      try {
        deps.client.log(msg).catch(() => {
          errors++;
        });
      } catch {
        errors++;
      }
    },
    postErrors: () => errors,
  };
}

/** The boss and his dogs never join a squad (sim/ai/tactics.ts). */
const inSquads = (e: Enemy): boolean => e.kind !== 'boss' && e.owner === undefined;

/**
 * The once-a-second status message: advisor status, A/B arms, squads in a fight, the player's health and the enemies
 * alive and in total (the boss counts, the dogs he releases do not). All zeros without a world (no session).
 */
export function statusMessage(
  world: World | null,
  status: TacticsStatus,
  arms: readonly string[],
  postErrors: number,
): Extract<TelemetryPayload, { type: 'status' }> {
  const counted = world ? world.enemies.filter((e) => e.owner === undefined) : [];
  return {
    type: 'status',
    status,
    arms: [...arms],
    squads: world ? squads(world).length : 0,
    playerHealth: world ? world.player.health : 0,
    enemiesAlive: counted.filter((e) => e.state !== 'dead').length,
    enemiesTotal: counted.length,
    postErrors,
  };
}

/** The `kind` of the enemy behind a hit on the player; 'none' without `by` or for an id not in the world. */
const kindOfHitter = (world: World, by: number | undefined): string =>
  (by === undefined ? undefined : world.enemies.find((e) => e.id === by)?.kind) ?? 'none';

const bump = (r: Record<string, number>, key: string, by: number): void => {
  r[key] = (r[key] ?? 0) + by;
};

/**
 * Turns each playing step into telemetry (dev only), so game.ts stays a few calls: decisions as their order is drawn,
 * their outcomes and the enemies' lifetimes (OutcomeTracker), and one summary per run. A run is one play of a level: it
 * opens at the first `afterStep` after `startLevel` and ends with the first `endRun`; a second `endRun` before the next
 * `startLevel` sends nothing. Outside the sim: it reads the world and the events and never writes them.
 *
 * It keeps the last world `afterStep` saw and ends the run on it, because the game's level reset runs after the session
 * has already swapped in the next level's world.
 */
export class TelemetryRecorder {
  private readonly outcomes = new OutcomeTracker();
  private epoch = 0;
  private run: 'idle' | 'open' | 'ended' = 'idle';
  private lastWorld: World | null = null;
  private damageTaken = 0;
  private damageByPrompt: Record<string, number> = {};
  private decisionsByPrompt: Record<string, number> = {};
  private damageByKind: Record<string, number> = {};
  /** `world.tick` after the step whose events held `bossDown`; null until then. */
  private bossDownTick: number | null = null;

  constructor(private readonly sink: Pick<Telemetry, 'send'>) {}

  /** A new level (or restart) with this epoch, the advisor's: a fresh run and fresh outcome tracking. */
  startLevel(epoch: number): void {
    this.epoch = epoch;
    this.outcomes.startLevel(epoch);
    this.run = 'idle';
    this.lastWorld = null;
    this.damageTaken = 0;
    this.damageByPrompt = {};
    this.decisionsByPrompt = {};
    this.damageByKind = {};
    this.bossDownTick = null;
  }

  /**
   * After every playing step, with the step's drained events and the log entries that just got their drawn order
   * (`TacticsLog.track` of the same events): one `decision` per entry, then the `outcome` and `lifetime` records the step
   * ended. Does nothing once the run has ended.
   */
  afterStep(events: readonly SimEvent[], world: World, chosen: readonly (DecisionLogEntry & { chosen: OrderId })[]): void {
    if (this.run === 'ended') return;
    this.run = 'open';
    this.lastWorld = world;
    for (const entry of chosen) {
      this.outcomes.open(entry, world);
      bump(this.decisionsByPrompt, entry.prompt ?? DEFAULT_PROMPT_ID, 1);
      this.sink.send({ type: 'decision', entry: { ...entry, decision: decisionId(this.epoch, entry.squad, entry.tick) } });
    }
    // After open: hits in the batch an order was drawn in came after the draw, so they count for its prompt.
    for (const ev of events) {
      if (ev.t === 'bossDown' && this.bossDownTick === null) this.bossDownTick = world.tick;
      if (ev.t !== 'hit' || ev.target !== 'player') continue;
      this.damageTaken += ev.dmg;
      bump(this.damageByPrompt, this.promptOfHitter(world, ev.by), ev.dmg);
      bump(this.damageByKind, kindOfHitter(world, ev.by), ev.dmg);
    }
    this.sendRecords(this.outcomes.track(events, world));
  }

  /** Ends the open run: the records `OutcomeTracker.endLevel` gives, then one `run`. Nothing without an open run. */
  endRun(result: RunResult): void {
    if (this.run !== 'open' || !this.lastWorld) return;
    this.run = 'ended';
    const world = this.lastWorld;
    this.sendRecords(this.outcomes.endLevel(world));
    const boss = world.enemies.find((e) => e.boss?.active);
    this.sink.send({
      type: 'run',
      run: {
        level: world.level.source.name,
        result,
        ticks: world.tick,
        playerDamageTaken: this.damageTaken,
        damageByPrompt: { ...this.damageByPrompt },
        decisionsByPrompt: { ...this.decisionsByPrompt },
        damageByKind: { ...this.damageByKind },
        ...(boss?.boss ? { bossFightTicks: (this.bossDownTick ?? world.tick) - boss.boss.activeTick } : {}),
      },
    });
  }

  private promptOfHitter(world: World, by: number | undefined): string {
    if (by === undefined) return 'none';
    const e = world.enemies.find((x) => x.id === by);
    if (!e || !inSquads(e)) return 'none';
    return this.outcomes.promptOfSquad(squadOf(world, e)) ?? 'none';
  }

  private sendRecords(records: readonly OutcomeRecord[]): void {
    for (const r of records) {
      if ('decision' in r) this.sink.send({ type: 'outcome', outcome: r });
      else this.sink.send({ type: 'lifetime', lifetime: r });
    }
  }
}

/**
 * `?dev`: a reload or a closed tab mid-level ends the open run as 'abandoned' on `pagehide`, so its outcomes, lifetimes
 * and run summary are sent (with keepalive) instead of lost. `endRun` sends nothing for a run already ended, so a run
 * that died or completed first, or a second `pagehide`, adds nothing.
 */
export function endRunOnPageHide(
  target: { addEventListener(type: 'pagehide', listener: () => void): void },
  recorder: Pick<TelemetryRecorder, 'endRun'>,
): void {
  target.addEventListener('pagehide', () => recorder.endRun('abandoned'));
}
