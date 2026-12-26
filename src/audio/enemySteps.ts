import type { Vec2 } from '../core/math';
import { doorAt } from '../sim/doors';
import { flood } from '../sim/flood';
import { carriesSound } from '../sim/noise';
import type { Enemy, World } from '../sim/types';
import { distanceGain, panFor, type AudioSink, type SfxId } from './audioSystem';

/** Farthest an enemy's step is heard, in 4-neighbour tile steps along the way the sound takes. */
export const ENEMY_STEP_RANGE = 12;
/** Gain factor for a step that reaches the player only through a shut door, however many are on the way. */
export const DOOR_MUFFLE = 0.35;

/** Footstep of each kind: its sound, the distance walked per step (tiles) and its gain at the player's ear. */
const STEPS: Readonly<Record<Enemy['kind'], { id: SfxId; stride: number; gain: number }>> = {
  guard: { id: 'enemyStep', stride: 0.55, gain: 0.8 },
  soldier: { id: 'enemyStep', stride: 0.55, gain: 1 },
  officer: { id: 'enemyStep', stride: 0.55, gain: 0.9 },
  boss: { id: 'enemyStep', stride: 0.6, gain: 1.1 },
  dog: { id: 'pawStep', stride: 0.45, gain: 0.5 },
};

/** False when even the shortest 4-neighbour way between the two tiles is longer than ENEMY_STEP_RANGE. */
function inRange(a: Vec2, b: Vec2): boolean {
  const dx = Math.floor(a.x) - Math.floor(b.x);
  const dy = Math.floor(a.y) - Math.floor(b.y);
  return Math.abs(dx) + Math.abs(dy) <= ENEMY_STEP_RANGE;
}

/**
 * True for each enemy the sound over `open` tiles reaches from the player within ENEMY_STEP_RANGE (sound takes the
 * same way in both directions).
 */
function heardOver(world: World, open: (x: number, y: number) => boolean): (e: Enemy) => boolean {
  const dist = flood(world, world.player.pos, ENEMY_STEP_RANGE, open);
  const { width, height } = world.grid;
  return (e) => {
    const x = Math.floor(e.pos.x);
    const y = Math.floor(e.pos.y);
    return x >= 0 && y >= 0 && x < width && y < height && dist[y * width + x]! >= 0;
  };
}

/**
 * Enemy footsteps, for the player's ear only: the simulation is not involved and nothing is written to the world. Call
 * `update` once per tick after the step. A living enemy steps on the tick its `Enemy.walk` passes the next multiple of
 * its stride, at most once per tick; one seen for the first time is only remembered, so it owes nothing for what it
 * walked before. The gain falls with the straight distance like every other sound; whether the step is heard at all goes
 * by the way round (carriesSound, as enemies hear), through shut doors only when there is no open way.
 */
export function createEnemySteps(): { update(world: World, sink: AudioSink): void; reset(): void } {
  // Strides each enemy has completed. Weak and keyed by the enemy itself: an old world takes its entries with it, and
  // the same id in the next level is another enemy.
  let strides = new WeakMap<Enemy, number>();
  return {
    update(world, sink) {
      const { pos, angle } = world.player;
      let clear: ((e: Enemy) => boolean) | undefined;
      let throughDoors: ((e: Enemy) => boolean) | undefined;
      for (const e of world.enemies) {
        if (e.state === 'dead') continue;
        const { id, stride, gain } = STEPS[e.kind];
        const n = Math.floor(e.walk / stride);
        const last = strides.get(e);
        if (n === last) continue;
        strides.set(e, n);
        if (last === undefined || n < last || !inRange(pos, e.pos)) continue;
        let muffle = 1;
        clear ??= heardOver(world, (x, y) => carriesSound(world, x, y));
        if (!clear(e)) {
          throughDoors ??= heardOver(world, (x, y) => carriesSound(world, x, y) || doorAt(world, x, y) !== undefined);
          if (!throughDoors(e)) continue;
          muffle = DOOR_MUFFLE;
        }
        const d = Math.hypot(e.pos.x - pos.x, e.pos.y - pos.y);
        sink.play(id, gain * muffle * distanceGain(d), panFor(pos, angle, e.pos));
      }
    },
    reset() {
      strides = new WeakMap();
    },
  };
}
