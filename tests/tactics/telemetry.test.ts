import { describe, expect, it } from 'vitest';
import { DT } from '../../src/core/fixedStep';
import { BOSS_ARENA_LEVEL, TEST_LEVEL } from '../../src/level/levels';
import { parseLevel } from '../../src/level/parse';
import type { LevelObject } from '../../src/level/types';
import { ORDER_TTL } from '../../src/sim/tuning';
import type { AiState, Enemy, OrderId, SimEvent, World } from '../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, createWorld, step, takeEvents } from '../../src/sim/world';
import { HttpStatusError, type TacticsStatus } from '../../src/tactics/client';
import { TacticsLog, type DecisionLogEntry } from '../../src/tactics/log';
import type { DecisionOutcome } from '../../src/tactics/outcome';
import { buildRequest } from '../../src/tactics/state';
import {
  TelemetryRecorder,
  createTelemetry,
  statusMessage,
  type RunSummary,
  type TelemetryMessage,
  type TelemetryPayload,
} from '../../src/tactics/telemetry';

// Guards 0 and 1 are alert partners (squad 0); guard 2 stands alone far east (squad 2).
const HALL = ['##############', '#............#', '#............#', '#............#', '##############'];
const GUARDS: LevelObject[] = [
  { type: 'enemy', kind: 'guard', x: 2.5, y: 1.5, facing: 'S' },
  { type: 'enemy', kind: 'guard', x: 3.5, y: 1.5, facing: 'S' },
  { type: 'enemy', kind: 'guard', x: 11.5, y: 3.5, facing: 'W' },
];

function mk(seed = 5): World {
  const level = parseLevel({ id: 't', name: 'Hall', grid: HALL, objects: GUARDS, player: { x: 6, y: 2, facing: 'E' } });
  return createWorld(level, seed, DEFAULT_LOADOUT);
}

const TTL_TICKS = Math.round(ORDER_TTL / DT);
const request = buildRequest(createWorld(parseLevel(TEST_LEVEL), 1, DEFAULT_LOADOUT), 0);
const enemy = (w: World, id: number): Enemy => w.enemies.find((e) => e.id === id)!;
const setStates = (w: World, states: Record<number, AiState>): void => {
  for (const [id, s] of Object.entries(states)) enemy(w, Number(id)).state = s;
};

function entry(squad: number, tick: number, chosen: OrderId, prompt?: string): DecisionLogEntry & { chosen: OrderId } {
  return {
    tick,
    squad,
    latencyMs: 100,
    request,
    probs: { squad, order: { [chosen]: 1 }, aggression: [0, 1, 0] },
    ...(prompt === undefined ? {} : { prompt, answer: { raw: true } }),
    chosen,
    vanilla: [],
  };
}

/** The entry as the advisor logs it: no order drawn yet. */
function unchosen(squad: number, tick: number, prompt?: string): DecisionLogEntry {
  const { chosen: _drawn, ...rest } = entry(squad, tick, 'hold', prompt);
  return rest;
}

/** A sink that keeps what the recorder sends. */
function sink() {
  const sent: TelemetryPayload[] = [];
  return { send: (m: TelemetryPayload) => void sent.push(m), sent };
}

const ofType = <T extends TelemetryPayload['type']>(sent: TelemetryPayload[], type: T) =>
  sent.filter((m): m is Extract<TelemetryPayload, { type: T }> => m.type === type);

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('createTelemetry (AI-PROMPT Task 4)', () => {
  function setup(status: TacticsStatus, log: (m: unknown) => Promise<void> = () => Promise.resolve()) {
    const posted: unknown[] = [];
    const logged: unknown[] = [];
    let current = status;
    const t = createTelemetry({
      channel: { postMessage: (m) => void posted.push(m) },
      client: {
        log: (m) => {
          logged.push(m);
          return log(m);
        },
      },
      status: () => current,
      session: 'abc-123',
    });
    return { t, posted, logged, set: (s: TacticsStatus) => void (current = s) };
  }

  it('always posts to the channel, with v 1 and the session', () => {
    const { t, posted } = setup('off');
    t.send({ type: 'status', status: 'off', arms: ['v1'], squads: 0, playerHealth: 0, enemiesAlive: 0, enemiesTotal: 0, postErrors: 0 });
    expect(posted).toEqual([
      {
        v: 1,
        session: 'abc-123',
        type: 'status',
        status: 'off',
        arms: ['v1'],
        squads: 0,
        playerHealth: 0,
        enemiesAlive: 0,
        enemiesTotal: 0,
        postErrors: 0,
      },
    ]);
  });

  it('posts to the server only while the advisor is connected', () => {
    const { t, posted, logged, set } = setup('checking');
    const run: RunSummary = {
      level: 'Hall',
      result: 'died',
      ticks: 10,
      playerDamageTaken: 0,
      damageByPrompt: {},
      decisionsByPrompt: {},
    };
    for (const s of ['off', 'checking', 'noServer', 'denied'] as const) {
      set(s);
      t.send({ type: 'run', run });
    }
    expect(logged).toEqual([]);
    set('connected');
    t.send({ type: 'run', run });
    expect(posted).toHaveLength(5);
    expect(logged).toEqual([{ v: 1, session: 'abc-123', type: 'run', run }]);
    expect(logged[0]).toEqual(posted[4]);
  });

  it('a rejected or throwing POST counts in postErrors and never throws', async () => {
    let mode: 'reject' | 'http' | 'throw' | 'ok' = 'reject';
    const { t, posted } = setup('connected', () => {
      if (mode === 'throw') throw new Error('sync failure');
      if (mode === 'http') return Promise.reject(new HttpStatusError(507));
      if (mode === 'reject') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve();
    });
    const msg = (): TelemetryPayload => ({ type: 'lifetime', lifetime: { enemy: 1, kind: 'guard', squad: 0, prompt: null, firstContactTick: 1, endTick: 2, died: true } });
    expect(t.postErrors()).toBe(0);
    expect(() => t.send(msg())).not.toThrow();
    mode = 'http';
    expect(() => t.send(msg())).not.toThrow();
    mode = 'throw';
    expect(() => t.send(msg())).not.toThrow();
    mode = 'ok';
    t.send(msg());
    await flush();
    expect(t.postErrors()).toBe(3);
    expect(posted).toHaveLength(4);
  });

  it('a channel that throws loses that copy only: the POST still goes and send does not throw', () => {
    const logged: unknown[] = [];
    const t = createTelemetry({
      channel: {
        postMessage: () => {
          throw new Error('closed');
        },
      },
      client: {
        log: (m) => {
          logged.push(m);
          return Promise.resolve();
        },
      },
      status: () => 'connected',
      session: 's',
    });
    expect(() => t.send({ type: 'run', run: { level: 'x', result: 'complete', ticks: 1, playerDamageTaken: 0, damageByPrompt: {}, decisionsByPrompt: {} } })).not.toThrow();
    expect(logged).toHaveLength(1);
  });
});

describe('statusMessage (AI-PROMPT Task 4)', () => {
  it('is all zeros without a world', () => {
    expect(statusMessage(null, 'off', ['v1'], 0)).toEqual({
      type: 'status',
      status: 'off',
      arms: ['v1'],
      squads: 0,
      playerHealth: 0,
      enemiesAlive: 0,
      enemiesTotal: 0,
      postErrors: 0,
    });
  });

  it("counts squads in a fight, the player's health and every enemy but the boss's dogs", () => {
    const w = mk();
    setStates(w, { 0: 'chase' });
    enemy(w, 2).state = 'dead';
    w.player.health = 73;
    // A boss dog (owner set) is never counted, alive or dead.
    const dog = { ...enemy(w, 1), id: 9, kind: 'dog', owner: 0, state: 'chase' } as Enemy;
    w.enemies.push(dog);
    const arms = ['v1', 'vT'];
    expect(statusMessage(w, 'connected', arms, 4)).toEqual({
      type: 'status',
      status: 'connected',
      arms: ['v1', 'vT'],
      squads: 1,
      playerHealth: 73,
      enemiesAlive: 2,
      enemiesTotal: 3,
      postErrors: 4,
    });
  });
});

describe('TacticsLog.track return (AI-PROMPT Task 4)', () => {
  it('returns the entries that got their chosen order in this call, and only those', () => {
    const log = new TacticsLog();
    log.record(entry(1, 10, 'hold'));
    log.record(unchosen(2, 11));
    log.record(unchosen(1, 12));
    const got = log.track([
      { t: 'orderChosen', squad: 1, order: 'flank' },
      { t: 'orderChosen', squad: 7, order: 'push' },
    ]);
    expect(got.map((e) => [e.tick, e.squad, e.chosen])).toEqual([[12, 1, 'flank']]);
    expect(log.track([{ t: 'alarm' }])).toEqual([]);
  });
});

describe('TelemetryRecorder (AI-PROMPT Task 4)', () => {
  it('sends a decision per drawn order with its id, then its outcome, then the run with lifetimes at the end', () => {
    const w = mk();
    const s = sink();
    const rec = new TelemetryRecorder(s);
    const log = new TacticsLog();
    rec.startLevel(3);
    w.player.god = true;
    setStates(w, { 0: 'chase' });
    enemy(w, 0).lastSeen = { ...w.player.pos };
    const start = w.tick;
    log.record(unchosen(0, start, 'v1'));
    step(w, { ...IDLE, tactics: [{ squad: 0, order: { push: 1 }, aggression: [0, 1, 0] }] });
    const ev = takeEvents(w);
    rec.afterStep(ev, w, log.track(ev));

    const [d] = ofType(s.sent, 'decision');
    expect(ofType(s.sent, 'decision')).toHaveLength(1);
    expect(d!.entry).toMatchObject({ tick: start, squad: 0, chosen: 'push', prompt: 'v1', decision: `3:0:${start}` });
    expect(d!.entry.answer).toEqual({ raw: true });

    for (let i = 1; i < TTL_TICKS + 5; i++) {
      step(w, IDLE);
      const e = takeEvents(w);
      rec.afterStep(e, w, log.track(e));
    }
    const outs = ofType(s.sent, 'outcome').map((m) => m.outcome);
    expect(outs).toHaveLength(1);
    expect(outs[0]).toMatchObject({ decision: `3:0:${start}`, prompt: 'v1', reason: 'ttl' });
    expect(ofType(s.sent, 'run')).toEqual([]);

    const before = s.sent.length;
    rec.endRun('abandoned');
    const tail = s.sent.slice(before);
    // Guard 0 was in contact and lives: its lifetime comes out at the run end, before the run, which comes last.
    expect(tail.map((m) => m.type).slice(-1)).toEqual(['run']);
    expect(new Set(tail.slice(0, -1).map((m) => m.type))).toEqual(new Set(['lifetime']));
    const lives = ofType(tail, 'lifetime').map((m) => m.lifetime);
    expect(lives.find((l) => l.enemy === 0)).toMatchObject({ died: false, prompt: 'v1', endTick: w.tick });
    expect((tail.at(-1) as { run: RunSummary }).run).toEqual({
      level: 'Hall',
      result: 'abandoned',
      ticks: w.tick,
      playerDamageTaken: 0,
      damageByPrompt: {},
      decisionsByPrompt: { v1: 1 },
      damageByKind: {},
    });

    // A second end before the next level sends nothing.
    const after = s.sent.length;
    rec.endRun('died');
    expect(s.sent).toHaveLength(after);
  });

  it('every message survives JSON and structured cloning unchanged', () => {
    const w = mk();
    const s = sink();
    const rec = new TelemetryRecorder(s);
    rec.startLevel(1);
    setStates(w, { 0: 'chase', 1: 'chase' });
    w.tick = 100;
    rec.afterStep([{ t: 'orderChosen', squad: 0, order: 'push' }], w, [entry(0, 99, 'push', 'v1')]);
    rec.endRun('complete');
    expect(s.sent.map((m) => m.type)).toEqual(['decision', 'outcome', 'lifetime', 'lifetime', 'run']);
    for (const m of s.sent) {
      expect(JSON.parse(JSON.stringify(m))).toEqual(m);
      expect(structuredClone(m)).toEqual(m);
    }
  });

  it('an entry without a prompt is sent and counted as the default prompt', () => {
    const w = mk();
    const s = sink();
    const rec = new TelemetryRecorder(s);
    rec.startLevel(1);
    setStates(w, { 2: 'chase' });
    w.tick = 50;
    rec.afterStep([], w, [entry(2, 49, 'hold')]);
    rec.endRun('died');
    const [d] = ofType(s.sent, 'decision');
    expect(d!.entry.decision).toBe('1:2:49');
    expect(ofType(s.sent, 'run')[0]!.run.decisionsByPrompt).toEqual({ v1: 1 });
  });

  it('buckets player damage by the prompt of the hitting squad, none without one', () => {
    const w = mk();
    const s = sink();
    const rec = new TelemetryRecorder(s);
    rec.startLevel(2);
    setStates(w, { 0: 'chase', 1: 'chase', 2: 'chase' });
    // A boss (kind) and a boss dog (owner) never belong to a squad.
    w.enemies.push({ ...enemy(w, 2), id: 7, kind: 'boss' } as Enemy);
    w.enemies.push({ ...enemy(w, 2), id: 8, kind: 'dog', owner: 7 } as Enemy);
    w.tick = 10;
    // Guard 2 hits before any decision of its squad: 'none'. Guard 1 hits in the batch its squad's order was drawn.
    rec.afterStep(
      [
        { t: 'orderChosen', squad: 0, order: 'push' },
        { t: 'hit', target: 'player', dmg: 7, by: 1 },
        { t: 'hit', target: 'player', dmg: 3, by: 2 },
        { t: 'hit', target: 'player', dmg: 2 },
        { t: 'hit', target: 'player', dmg: 11, by: 7 },
        { t: 'hit', target: 'player', dmg: 13, by: 8 },
        { t: 'hit', target: 0, dmg: 50 },
      ],
      w,
      [entry(0, 9, 'push', 'vT')],
    );
    w.tick = 20;
    rec.afterStep([{ t: 'orderChosen', squad: 2, order: 'hold' }], w, [entry(2, 19, 'hold', 'v1')]);
    w.tick = 30;
    rec.afterStep(
      [
        { t: 'hit', target: 'player', dmg: 5, by: 2 },
        { t: 'hit', target: 'player', dmg: 4, by: 0 },
        { t: 'hit', target: 'player', dmg: 1, by: 99 },
      ],
      w,
      [],
    );
    w.player.health = 0;
    w.tick = 31;
    rec.afterStep([{ t: 'hit', target: 'player', dmg: 20, by: 1 }, { t: 'playerDied' }], w, []);
    rec.endRun('died');
    const runs = ofType(s.sent, 'run');
    expect(runs).toHaveLength(1);
    expect(runs[0]!.run).toEqual({
      level: 'Hall',
      result: 'died',
      ticks: 31,
      playerDamageTaken: 7 + 3 + 2 + 11 + 13 + 5 + 4 + 1 + 20,
      damageByPrompt: { vT: 7 + 4 + 20, none: 3 + 2 + 11 + 13 + 1, v1: 5 },
      decisionsByPrompt: { vT: 1, v1: 1 },
      damageByKind: { guard: 7 + 3 + 5 + 4 + 20, none: 2 + 1, boss: 11, dog: 13 },
    });
  });

  it('endRun before any step of the level sends nothing; startLevel starts a fresh run and epoch', () => {
    const w = mk();
    const s = sink();
    const rec = new TelemetryRecorder(s);
    rec.startLevel(1);
    rec.endRun('abandoned');
    expect(s.sent).toEqual([]);

    setStates(w, { 0: 'chase' });
    w.tick = 5;
    rec.afterStep([{ t: 'hit', target: 'player', dmg: 9, by: 0 }], w, [entry(0, 4, 'push', 'v1')]);
    rec.endRun('died');
    rec.startLevel(2);
    rec.endRun('abandoned');
    const n = s.sent.length;

    const w2 = mk();
    setStates(w2, { 2: 'chase' });
    w2.tick = 3;
    rec.afterStep([], w2, [entry(2, 2, 'hold', 'v1')]);
    rec.endRun('complete');
    const fresh = s.sent.slice(n);
    expect(ofType(fresh, 'decision')[0]!.entry.decision).toBe('2:2:2');
    expect(ofType(fresh, 'run').map((m) => m.run)).toEqual([
      { level: 'Hall', result: 'complete', ticks: 3, playerDamageTaken: 0, damageByPrompt: {}, decisionsByPrompt: { v1: 1 }, damageByKind: {} },
    ]);
  });

  it('endRun reports the last world it stepped, even once the game has moved on to a new one', () => {
    const w = mk();
    const s = sink();
    const rec = new TelemetryRecorder(s);
    rec.startLevel(1);
    setStates(w, { 2: 'search' });
    w.tick = 42;
    rec.afterStep([], w, []);
    // The session swaps in a new world before resetLevel runs; the recorder never sees it.
    rec.endRun('abandoned');
    expect(s.sent.map((m) => m.type)).toEqual(['lifetime', 'run']);
    expect(ofType(s.sent, 'lifetime')[0]!.lifetime).toMatchObject({ enemy: 2, endTick: 42, died: false });
    expect(ofType(s.sent, 'run')[0]!.run).toMatchObject({ ticks: 42, level: 'Hall' });
  });

  it('outcome records keep their shape: an outcome is sent as outcome, a lifetime as lifetime', () => {
    const w = mk();
    const s = sink();
    const rec = new TelemetryRecorder(s);
    rec.startLevel(1);
    setStates(w, { 2: 'chase' });
    w.tick = 10;
    rec.afterStep([], w, [entry(2, 9, 'push', 'v1')]);
    enemy(w, 2).state = 'dead';
    enemy(w, 2).health = 0;
    w.tick = 11;
    const events: SimEvent[] = [
      { t: 'hit', target: 2, dmg: 100 },
      { t: 'death', enemy: 2 },
    ];
    rec.afterStep(events, w, []);
    const out = ofType(s.sent, 'outcome').map((m) => m.outcome as DecisionOutcome);
    const life = ofType(s.sent, 'lifetime').map((m) => m.lifetime);
    expect(out.map((o) => [o.decision, o.reason])).toEqual([['1:2:9', 'wiped']]);
    expect(life.map((l) => [l.enemy, l.died])).toEqual([[2, true]]);
  });
});

describe('TelemetryRecorder run tuning fields (AI-B Task 4)', () => {
  const runOf = (s: ReturnType<typeof sink>): RunSummary => {
    const runs = ofType(s.sent, 'run');
    expect(runs).toHaveLength(1);
    return runs[0]!.run;
  };

  it("damageByKind sums hits by the hitter's kind", () => {
    const w = mk();
    const s = sink();
    const rec = new TelemetryRecorder(s);
    rec.startLevel(1);
    w.enemies.push({ ...enemy(w, 2), id: 5, kind: 'soldier' } as Enemy);
    w.enemies.push({ ...enemy(w, 2), id: 7, kind: 'boss' } as Enemy);
    w.enemies.push({ ...enemy(w, 2), id: 8, kind: 'dog', owner: 7 } as Enemy);
    w.tick = 10;
    rec.afterStep(
      [
        { t: 'hit', target: 'player', dmg: 7, by: 0 },
        { t: 'hit', target: 'player', dmg: 3, by: 2 },
        { t: 'hit', target: 'player', dmg: 9, by: 5 },
        { t: 'hit', target: 'player', dmg: 11, by: 7 },
        { t: 'hit', target: 'player', dmg: 13, by: 8 },
        { t: 'hit', target: 'player', dmg: 2 },
        { t: 'hit', target: 'player', dmg: 1, by: 99 },
        // A hit on an enemy is not damage to the player.
        { t: 'hit', target: 0, dmg: 50 },
      ],
      w,
      [],
    );
    w.tick = 11;
    rec.afterStep([{ t: 'hit', target: 'player', dmg: 4, by: 5 }], w, []);
    rec.endRun('died');
    const run = runOf(s);
    expect(run.damageByKind).toEqual({ guard: 7 + 3, soldier: 9 + 4, boss: 11, dog: 13, none: 2 + 1 });
    expect(run.playerDamageTaken).toBe(7 + 3 + 9 + 11 + 13 + 2 + 1 + 4);

    // Always present: a run without a hit on the player has an empty record.
    const s2 = sink();
    const rec2 = new TelemetryRecorder(s2);
    rec2.startLevel(2);
    rec2.afterStep([], mk(), []);
    rec2.endRun('abandoned');
    expect(runOf(s2).damageByKind).toEqual({});
  });

  it('bossFightTicks runs from activation to bossDown', () => {
    const w = createWorld(parseLevel(BOSS_ARENA_LEVEL), 4, DEFAULT_LOADOUT);
    const boss = w.enemies.find((e) => e.kind === 'boss')!;
    const s = sink();
    const rec = new TelemetryRecorder(s);
    rec.startLevel(1);
    w.tick = 50;
    rec.afterStep([], w, []);
    boss.boss!.active = true;
    boss.boss!.activeTick = 100;
    w.tick = 101;
    rec.afterStep([], w, []);
    boss.state = 'dead';
    boss.health = 0;
    w.tick = 400;
    rec.afterStep([{ t: 'death', enemy: boss.id }, { t: 'bossDown' }], w, []);
    w.tick = 500;
    rec.afterStep([], w, []);
    rec.endRun('complete');
    expect(runOf(s).bossFightTicks).toBe(300);

    // Still alive at the run's end: up to its end tick. A restart forgets the earlier bossDown.
    const w2 = createWorld(parseLevel(BOSS_ARENA_LEVEL), 4, DEFAULT_LOADOUT);
    const boss2 = w2.enemies.find((e) => e.kind === 'boss')!;
    const s2 = sink();
    const rec2 = new TelemetryRecorder(s2);
    rec2.startLevel(1);
    w.tick = 400;
    rec2.afterStep([{ t: 'bossDown' }], w, []);
    rec2.endRun('complete');
    rec2.startLevel(2);
    boss2.boss!.active = true;
    boss2.boss!.activeTick = 100;
    w2.tick = 250;
    rec2.afterStep([], w2, []);
    rec2.endRun('died');
    const runs = ofType(s2.sent, 'run').map((m) => m.run);
    expect(runs.map((r) => r.bossFightTicks)).toEqual([300, 150]);
  });

  it('no bossFightTicks without an active boss', () => {
    // A level with no boss, and one whose boss never woke up.
    for (const w of [mk(), createWorld(parseLevel(BOSS_ARENA_LEVEL), 4, DEFAULT_LOADOUT)]) {
      const s = sink();
      const rec = new TelemetryRecorder(s);
      rec.startLevel(1);
      w.tick = 90;
      rec.afterStep([], w, []);
      rec.endRun('abandoned');
      const run = runOf(s);
      expect('bossFightTicks' in run).toBe(false);
      expect(JSON.parse(JSON.stringify(run))).toEqual(run);
    }
  });
});

/** Type-level check: a full message is a payload plus v and session. */
const _typed: TelemetryMessage = {
  v: 1,
  session: 's',
  type: 'run',
  run: { level: 'x', result: 'complete', ticks: 0, playerDamageTaken: 0, damageByPrompt: {}, decisionsByPrompt: {} },
};
void _typed;
