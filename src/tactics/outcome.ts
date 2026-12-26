import { DT } from '../core/fixedStep';
import type { EnemyKind } from '../level/types';
import { FIGHTING_STATES } from '../sim/ai/state';
import { squadOf } from '../sim/ai/tactics';
import { ENEMY_TRAITS } from '../sim/enemyTraits';
import { ORDER_TTL } from '../sim/tuning';
import type { Enemy, OrderId, SimEvent, World } from '../sim/types';
import type { DecisionLogEntry } from './log';
import { DEFAULT_PROMPT_ID } from './prompts';

/** Points per killed player and per dead squad member in `score`. */
export const SCORE_WEIGHTS = { killPlayer: 100, death: 50 } as const;

/** A window lasts at most as long as the order it scores. */
const TTL_TICKS = Math.round(ORDER_TTL / DT);

/** Why a decision window closed. */
export type OutcomeReason = 'ttl' | 'replaced' | 'wiped' | 'playerDied' | 'levelEnd';

/** What one squad decision led to, from the tick its order was drawn until its window closed. */
export interface DecisionOutcome {
  /** `decisionId(epoch, squad, entry tick)`. */
  decision: string;
  squad: number;
  /** Prompt version the decision was asked with (DEFAULT_PROMPT_ID when the entry has none). */
  prompt: string;
  order: OrderId;
  startTick: number;
  endTick: number;
  reason: OutcomeReason;
  /** Damage the window's members did to the player. */
  dmgDealt: number;
  /** A member landed the hit that killed the player. */
  killedPlayer: boolean;
  /** Health the window's members actually lost (no overkill). */
  hpLost: number;
  /** Members living at open that died in the window. */
  deaths: number;
  score: number;
}

/** One enemy's fight, from its first contact (first tracked tick in FIGHTING_STATES) to its death or the level end. */
export interface Lifetime {
  enemy: number;
  kind: EnemyKind;
  squad: number;
  /** Latest prompt a decision of its squad was opened with this epoch, at the time the record is emitted. */
  prompt: string | null;
  firstContactTick: number;
  endTick: number;
  died: boolean;
}

export type OutcomeRecord = DecisionOutcome | Lifetime;

/** The id of one decision: `${epoch}:${squad}:${tick}`. */
export function decisionId(epoch: number, squad: number, tick: number): string {
  return `${epoch}:${squad}:${tick}`;
}

/** dmgDealt + 100 if the squad killed the player - hpLost - 50 per death (SCORE_WEIGHTS). */
export function score(o: Pick<DecisionOutcome, 'dmgDealt' | 'killedPlayer' | 'hpLost' | 'deaths'>): number {
  return o.dmgDealt + SCORE_WEIGHTS.killPlayer * (o.killedPlayer ? 1 : 0) - o.hpLost - SCORE_WEIGHTS.death * o.deaths;
}

/** The boss and his dogs never join a squad (sim/ai/tactics.ts), so they are never scored or tracked. */
const inSquads = (e: Enemy): boolean => e.kind !== 'boss' && e.owner === undefined;

interface Member {
  /** Health left to lose; hits beyond it are overkill and do not count. */
  remaining: number;
  /** Starting health of its kind: enemies never heal, so health at open is never above it. */
  max: number;
  /** Alive when the order was drawn (before the open batch); only these count. */
  counted: boolean;
  dead: boolean;
}

interface Window {
  decision: string;
  squad: number;
  prompt: string;
  order: OrderId;
  startTick: number;
  members: Map<number, Member>;
  /** False until the first track(), which gets the batch the order was drawn in. */
  primed: boolean;
  dmgDealt: number;
  hpLost: number;
  deaths: number;
}

interface Contact {
  kind: EnemyKind;
  squad: number;
  firstContactTick: number;
  emitted: boolean;
}

/**
 * Scores each squad decision and records each enemy's fight (AI-PROMPT). Outside the sim: it reads the world and the
 * drained events and never writes either.
 *
 * Contract per sim step, in this order: `TacticsLog.track(events)`, then `open(entry, world)` for each log entry that
 * just got its `chosen`, then `track(events, world)` with the same events. So `open` sees the world after the step that
 * drew the order, and the first `track` after it is that step's batch, which the window counts: a member's health at
 * open is its health at the end of the previous `track` (see `prime`), and a member killed in that batch is still
 * counted as living at open. Outcomes of windows closed by `open` (`replaced`) come out of the next `track` or
 * `endLevel`.
 *
 * Members of a window are the squad's members (squadOf, never the boss or his dogs) alive when the order was drawn,
 * whatever their state. A window closes on the first of: a `playerDied` (every window; `killedPlayer` is true only for
 * the squad of the enemy that landed the last player hit before it), all members dead (`wiped`), ORDER_TTL after the
 * decision tick (`ttl`), a new decision of the same squad (`replaced`) or `endLevel` (`levelEnd`).
 */
export class OutcomeTracker {
  private epoch = 0;
  private readonly windows = new Map<number, Window>();
  private readonly prompts = new Map<number, string>();
  private readonly contacts = new Map<number, Contact>();
  /** Health of every living squad-eligible enemy at the end of the latest track(): its health before the next step. */
  private readonly lastHealth = new Map<number, number>();
  private pending: OutcomeRecord[] = [];

  /** A new level (or restart) with this advisor epoch: forgets every window, prompt and contact. */
  startLevel(epoch: number): void {
    this.epoch = epoch;
    this.windows.clear();
    this.prompts.clear();
    this.contacts.clear();
    this.lastHealth.clear();
    this.pending = [];
  }

  /** The prompt of the squad's latest decision opened this level (DEFAULT_PROMPT_ID for one without), null before one. */
  promptOfSquad(squad: number): string | null {
    return this.prompts.get(squad) ?? null;
  }

  /** Opens the window of a decision whose order was just drawn; closes the squad's previous window as `replaced`. */
  open(entry: DecisionLogEntry & { chosen: OrderId }, world: World): void {
    const prev = this.windows.get(entry.squad);
    if (prev) this.pending.push(this.close(prev, world, 'replaced', false));
    const prompt = entry.prompt ?? DEFAULT_PROMPT_ID;
    this.prompts.set(entry.squad, prompt);
    const members = new Map<number, Member>();
    for (const e of world.enemies) {
      if (!inSquads(e) || squadOf(world, e) !== entry.squad) continue;
      const alive = e.state !== 'dead';
      const max = ENEMY_TRAITS[e.kind as EnemyKind].health;
      members.set(e.id, { remaining: Math.max(0, e.health), max, counted: alive, dead: !alive });
    }
    this.windows.set(entry.squad, {
      decision: decisionId(this.epoch, entry.squad, entry.tick),
      squad: entry.squad,
      prompt,
      order: entry.chosen,
      startTick: entry.tick,
      members,
      primed: false,
      dmgDealt: 0,
      hpLost: 0,
      deaths: 0,
    });
  }

  /** Feeds one step's drained events; returns the outcomes and lifetimes that ended with it. */
  track(events: readonly SimEvent[], world: World): OutcomeRecord[] {
    const out = this.pending;
    this.pending = [];

    // The enemy whose hit killed the player this batch: the last player hit before `playerDied`.
    let killer: number | undefined;
    let playerDied = false;
    let lastBy: number | undefined;
    for (const ev of events) {
      if (ev.t === 'hit' && ev.target === 'player') lastBy = ev.by;
      else if (ev.t === 'playerDied' && !playerDied) {
        playerDied = true;
        killer = lastBy;
      }
    }

    for (const w of this.openWindows()) {
      if (!w.primed) this.prime(w, events);
      for (const ev of events) {
        if (ev.t === 'hit') {
          if (ev.target === 'player') {
            if (ev.by !== undefined && w.members.get(ev.by)?.counted) w.dmgDealt += ev.dmg;
            continue;
          }
          const m = w.members.get(ev.target);
          if (!m?.counted) continue;
          const lost = Math.min(ev.dmg, m.remaining);
          w.hpLost += lost;
          m.remaining -= lost;
        } else if (ev.t === 'death') {
          const m = w.members.get(ev.enemy);
          if (!m?.counted || m.dead) continue;
          m.dead = true;
          w.deaths++;
        }
      }
      const counted = [...w.members.values()].filter((m) => m.counted);
      if (playerDied) {
        out.push(this.close(w, world, 'playerDied', killer !== undefined && w.members.get(killer)?.counted === true));
      } else if (counted.every((m) => m.dead)) {
        out.push(this.close(w, world, 'wiped', false));
      } else if (world.tick - w.startTick >= TTL_TICKS) {
        out.push(this.close(w, world, 'ttl', false));
      }
    }

    for (const e of world.enemies) {
      if (!inSquads(e) || this.contacts.has(e.id) || !FIGHTING_STATES.has(e.state)) continue;
      this.contacts.set(e.id, {
        kind: e.kind as EnemyKind,
        squad: squadOf(world, e),
        firstContactTick: world.tick,
        emitted: false,
      });
    }
    for (const ev of events) {
      if (ev.t !== 'death') continue;
      const c = this.contacts.get(ev.enemy);
      if (c && !c.emitted) out.push(this.lifetime(ev.enemy, c, world, true));
    }

    this.lastHealth.clear();
    for (const e of world.enemies) {
      if (inSquads(e) && e.state !== 'dead') this.lastHealth.set(e.id, Math.max(0, e.health));
    }
    return out;
  }

  /**
   * The level ends (exit, restart, quit): closes every window as `levelEnd` and emits a lifetime (died false) for
   * every living enemy in contact that has none yet. A second call returns [].
   */
  endLevel(world: World): OutcomeRecord[] {
    const out = this.pending;
    this.pending = [];
    for (const w of this.openWindows()) out.push(this.close(w, world, 'levelEnd', false));
    for (const e of world.enemies) {
      const c = this.contacts.get(e.id);
      if (c && !c.emitted && e.state !== 'dead') out.push(this.lifetime(e.id, c, world, false));
    }
    return out;
  }

  /**
   * First track after open: the batch the order was drawn in. Hits on a member in it happened after the draw, so its
   * health at the draw is its health before that step: the `lastHealth` snapshot of the previous track(). Without one
   * (the first step of a level) it is rebuilt as its health after the step plus their damage, at most its kind's
   * full health, which can over-count the overkill of a killing hit on an already wounded member. The batch's hits
   * are then capped against that health in track() like any other. A member that died in the batch was alive at the
   * draw.
   */
  private prime(w: Window, events: readonly SimEvent[]): void {
    w.primed = true;
    for (const [id, m] of w.members) {
      const before = this.lastHealth.get(id);
      if (before !== undefined) m.remaining = before;
    }
    for (const ev of events) {
      if (ev.t === 'hit' && typeof ev.target === 'number') {
        const m = w.members.get(ev.target);
        if (m && !this.lastHealth.has(ev.target)) m.remaining = Math.min(m.max, m.remaining + ev.dmg);
      } else if (ev.t === 'death') {
        const m = w.members.get(ev.enemy);
        if (m && !m.counted) {
          m.counted = true;
          m.dead = false;
        }
      }
    }
  }

  /** A copy of the open windows by squad id, so outcomes closed together come out in squad order. */
  private openWindows(): Window[] {
    return [...this.windows.values()].sort((a, b) => a.squad - b.squad);
  }

  private close(w: Window, world: World, reason: OutcomeReason, killedPlayer: boolean): DecisionOutcome {
    this.windows.delete(w.squad);
    const o = {
      decision: w.decision,
      squad: w.squad,
      prompt: w.prompt,
      order: w.order,
      startTick: w.startTick,
      endTick: world.tick,
      reason,
      dmgDealt: w.dmgDealt,
      killedPlayer,
      hpLost: w.hpLost,
      deaths: w.deaths,
    };
    return { ...o, score: score(o) };
  }

  private lifetime(enemy: number, c: Contact, world: World, died: boolean): Lifetime {
    c.emitted = true;
    return {
      enemy,
      kind: c.kind,
      squad: c.squad,
      prompt: this.prompts.get(c.squad) ?? null,
      firstContactTick: c.firstContactTick,
      endTick: world.tick,
      died,
    };
  }
}
