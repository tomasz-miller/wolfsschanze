import { ORDER_IDS } from '../sim/ai/tactics';
import { traitsOf } from '../sim/enemyTraits';
import { ENEMY_HEALTH } from '../sim/tuning';
import type { OrderId } from '../sim/types';
import type { DecisionQuestion, MemberState, SquadState } from './state';

/**
 * One version of the text the decision model reads (AI-PROMPT): the situation summary and the two questions. The state
 * fields are the same for every version; only these texts differ, so versions can be compared A/B per squad.
 */
export interface PromptVersion {
  id: string;
  /** A short English summary of `s`; `total` is the squad's size including dead members. */
  situation(s: Omit<SquadState, 'situation'>, total: number): string;
  questions: Record<'order' | 'aggression', DecisionQuestion>;
}

/**
 * v1: the text before prompt versions existed, bit for bit (tools/tactics-server/fixtures/*.json pin it).
 * `order.criteria` keys are ORDER_IDS in that order (sim/ai/tactics.ts); `aggression.criteria` are levels 0 cautious,
 * 1 normal, 2 reckless.
 */
const V1: PromptVersion = {
  id: 'v1',
  situation(s, total) {
    if (s.members.length === 0) return 'No member alive.';
    const parts = [
      `${s.members.length} of ${total} alive`,
      s.playerSeenAt ? 'player in sight' : s.members.some((m) => m.lastSeen) ? 'player out of sight' : 'player never seen',
      `${s.heardShotsLast3s} shots heard`,
      `alarm ${s.alarm}`,
    ];
    if (s.alarmSwitchSteps !== null) parts.push(`switch ${s.alarmSwitchSteps} steps away`);
    parts.push(`${s.doorsWithin8} doors near`);
    return `${parts.join(', ')}.`;
  },
  questions: {
    order: {
      type: 'choice',
      instructions: 'Choose the squad order for the next few seconds of the gunfight.',
      criteria: {
        hold: 'Keep fighting as now: chase, shoot, search.',
        push: 'Close in on the player and press the attack.',
        flank: "Circle round to the player's last known spot from another side.",
        ambush: 'Wait beside the nearest door and shoot whoever comes through.',
        fallBack: 'Pull back to the partner or post and keep distance.',
        raiseAlarm: 'Run to the alarm switch and raise the alarm.',
      },
    },
    aggression: {
      type: 'score',
      instructions: 'How much risk the squad should take.',
      criteria: ['Cautious: keep distance, stay alive.', 'Normal: fight steadily.', 'Reckless: get close, ignore losses.'],
    },
  },
};

/** `n` and the noun, singular for exactly 1. */
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The smallest of `values`, or null for none. */
const nearest = (values: readonly (number | null)[]): number | null => {
  let best: number | null = null;
  for (const v of values) if (v !== null && (best === null || v < best)) best = v;
  return best;
};

/**
 * Distance from the nearest member that sees the player: its `distanceToLastSeen` (sight sets `lastSeen`), or, for a
 * member that sees him without a `lastSeen`, the distance from its tile to `playerSeenAt`.
 */
function sightDistance(s: Omit<SquadState, 'situation'>, at: [number, number]): number {
  const seeing = s.members.filter((m) => m.seesPlayer);
  return nearest(
    (seeing.length > 0 ? seeing : s.members).map(
      (m) => m.distanceToLastSeen ?? Math.round(Math.hypot(at[0] - m.tile[0], at[1] - m.tile[1]) * 10) / 10,
    ),
  )!;
}

/**
 * v2 (AI-PROMPT Task 8, text approved by Tomasz): the goal in the order instructions (kill the player, lose few
 * members), each member's health and the player's distance in the situation, and the survival cost of each order.
 * Same criteria keys in the same order as v1, same three aggression levels.
 */
const V2: PromptVersion = {
  id: 'v2',
  situation(s, total) {
    if (s.members.length === 0) return 'No member alive.';
    const full = (kind: MemberState['kind']): number => traitsOf(kind)?.health ?? ENEMY_HEALTH.boss;
    const health = s.members.map((m) => `${m.kind} ${Math.round((100 * m.health) / full(m.kind))}% health`);
    const sentences = [`${s.members.length} of ${total} alive: ${health.join(', ')}.`];
    const lastSeen = nearest(s.members.map((m) => m.distanceToLastSeen));
    if (s.playerSeenAt) {
      sentences.push(`Player in sight, ${sightDistance(s, s.playerSeenAt).toFixed(1)} tiles from the nearest member.`);
    } else if (lastSeen !== null) {
      sentences.push(`Player out of sight, last seen ${lastSeen.toFixed(1)} tiles away.`);
    } else {
      sentences.push('Player position unknown.');
    }
    sentences.push(`${count(s.heardShotsLast3s, 'shot', 'shots')} heard in the last 3 s.`);
    if (s.alarm === 'on') sentences.push('Alarm on.');
    else if (s.alarmSwitchSteps === null) sentences.push('Alarm off, no switch near.');
    else sentences.push(`Alarm off, switch ${s.alarmSwitchSteps} steps away.`);
    sentences.push(s.doorsWithin8 === 0 ? 'No doors near.' : `${count(s.doorsWithin8, 'door', 'doors')} near.`);
    return sentences.join(' ');
  },
  questions: {
    order: {
      type: 'choice',
      instructions:
        'Your squad wins by killing the player and losing as few members as possible. Choose the squad order for the next 6 seconds.',
      criteria: {
        hold: 'Keep fighting as now: chase, shoot, search. A safe default when the fight is even.',
        push: 'Close in and press the attack. Ends fights fast, but charging a player in sight costs lives.',
        flank: "Circle round to the player's last known spot from another side. Slower, but hits him where he does not look.",
        ambush: 'Wait beside the nearest door and shoot whoever comes through. Safest when the player has to come to you.',
        fallBack: 'Pull back to the partner or post and keep distance. Saves wounded members and gives up ground.',
        raiseAlarm:
          'Run to the alarm switch and raise the alarm. The runner does not shoot on the way; afterwards the whole garrison hunts the player.',
      },
    },
    aggression: {
      type: 'score',
      instructions: 'How much risk the squad should take. Wounded or outnumbered squads live longer when cautious.',
      criteria: ['Cautious: keep distance, stay alive.', 'Normal: fight steadily.', 'Reckless: get close, ignore losses.'],
    },
  },
};

/** Every prompt version, by id. */
export const PROMPTS = { v1: V1, v2: V2 } as const satisfies Readonly<Record<string, PromptVersion>>;

/** The version used without an A/B assignment. */
export const DEFAULT_PROMPT_ID = 'v1';

type Questions = PromptVersion['questions'];

/** Filtered questions per version's questions object and order subset, so equal subsets give the same object. */
const subsets = new WeakMap<Questions, Map<string, Questions>>();

/**
 * `questions` with the order question's criteria cut down to `orders` (AI-PROMPT Task 6b), keys in ORDER_IDS order and
 * texts as the version wrote them, so every version offers the same subset. With every order feasible it returns
 * `questions` itself; otherwise one cached object per subset. Never changes `questions`.
 */
export function questionsFor(questions: Questions, orders: readonly OrderId[]): Questions {
  const order = questions.order;
  if (order.type !== 'choice' || ORDER_IDS.every((id) => orders.includes(id))) return questions;
  const keep = ORDER_IDS.filter((id) => orders.includes(id));
  const key = keep.join(',');
  let cache = subsets.get(questions);
  if (!cache) subsets.set(questions, (cache = new Map()));
  let out = cache.get(key);
  if (!out) {
    const criteria: Partial<Record<OrderId, string>> = {};
    for (const id of keep) if (Object.hasOwn(order.criteria, id)) criteria[id] = order.criteria[id];
    out = { ...questions, order: { ...order, criteria } };
    cache.set(key, out);
  }
  return out;
}
