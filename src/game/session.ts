import { DT } from '../core/fixedStep';
import { parseLevel, type ParsedLevel } from '../level/parse';
import type { LevelSource } from '../level/types';
import type { KeyValueStore } from '../platform/storage';
import { CARRY_MIN } from '../sim/tuning';
import type { Loadout, World } from '../sim/types';
import { DEFAULT_LOADOUT, createWorld } from '../sim/world';
import { clearSave, writeSave, type SaveData } from './save';

/** One play-through of a campaign: the current level's world and what the player carried into it. */
export interface Session {
  world: World;
  levelIndex: number;
  /** The loadout the current level started with; a restart restores it. */
  startLoadout: Loadout;
  /** The same level again with `startLoadout` (keys, pickups, enemies and stats as at level start). */
  restartLevel(): void;
  /**
   * Saves and starts the next level with the player's current loadout, health and ammo raised to `CARRY_MIN`. After the
   * last level it only clears the save: the world stays the finished one, and the game drops the session.
   */
  nextLevel(): void;
  /** Seconds played in the current level (its ticks times DT). */
  readonly levelTimeSec: number;
}

export interface SessionOptions {
  /**
   * Dev only (`?give=all`): replaces the start loadout of the session's first level and of every restart. Use it
   * with a throwaway store, or the dev loadout ends up in the player's autosave.
   */
  devLoadout?: Loadout;
}

const copyLoadout = (l: Loadout): Loadout => ({ health: l.health, ammo: l.ammo, weapons: l.weapons.slice(), current: l.current });

/**
 * Creates a session (R14e). It starts at `from` when that names an existing level, otherwise at level 0 with
 * DEFAULT_LOADOUT. The autosave is written whenever a level is entered: at boot and by nextLevel. A restart enters
 * nothing new and writes nothing; finishing the last level clears the save (the episode is done). Each level is parsed
 * once and the ParsedLevel reused, so the renderer's light bake, cached per ParsedLevel, survives restarts.
 */
export function createSession(
  levels: LevelSource[],
  store: KeyValueStore,
  from: SaveData | null,
  seed: number,
  options: SessionOptions = {},
): Session {
  if (levels.length === 0) throw new Error('createSession: no levels');
  const parsed: (ParsedLevel | undefined)[] = [];
  const parsedAt = (i: number): ParsedLevel => (parsed[i] ??= parseLevel(levels[i]!));
  const dev = options.devLoadout;

  const boot = from && from.levelIndex >= 0 && from.levelIndex < levels.length ? from : null;
  let levelIndex = boot ? boot.levelIndex : 0;
  let startLoadout = copyLoadout(dev ?? boot?.loadout ?? DEFAULT_LOADOUT);
  let world = createWorld(parsedAt(levelIndex), seed, startLoadout);
  writeSave(store, { version: 1, levelIndex, loadout: copyLoadout(startLoadout) });

  function start(index: number, loadout: Loadout): void {
    levelIndex = index;
    startLoadout = copyLoadout(loadout);
    world = createWorld(parsedAt(index), seed, startLoadout);
  }

  return {
    get world() {
      return world;
    },
    get levelIndex() {
      return levelIndex;
    },
    get startLoadout() {
      return startLoadout;
    },
    get levelTimeSec() {
      return world.tick * DT;
    },
    restartLevel() {
      start(levelIndex, dev ?? startLoadout);
    },
    nextLevel() {
      const next = levelIndex + 1;
      if (next >= levels.length) {
        clearSave(store);
        return;
      }
      const p = world.player;
      const carried: Loadout = {
        health: Math.max(p.health, CARRY_MIN.health),
        ammo: Math.max(p.ammo, CARRY_MIN.ammo),
        weapons: p.weapons.slice(),
        current: p.current,
      };
      writeSave(store, { version: 1, levelIndex: next, loadout: carried });
      start(next, carried);
    },
  };
}
