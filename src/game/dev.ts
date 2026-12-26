import type { KeyValueStore } from '../platform/storage';
import { parseAb } from '../tactics/ab';
import { DEFAULT_PROMPT_ID } from '../tactics/prompts';
import { AMMO_MAX } from '../sim/tuning';
import type { Player } from '../sim/types';

/** Dev query flags: `?dev` (any value) enables dev codes, `?dev=sprites` also the sprite sheet. Pure: takes the search string. */
export function devFlags(search: string): { enabled: boolean; sprites: boolean } {
  const p = new URLSearchParams(search);
  return { enabled: p.has('dev'), sprites: p.get('dev') === 'sprites' };
}

/**
 * The store a session saves to and Continue reads from: `mem` (a page-lifetime memory store) when the page runs with a
 * dev loadout (`?give=all`), dev levels (`?level=boss`, `?level=2` to `7`) or `?dev`, so none of them reaches the real
 * autosave; `real` otherwise.
 */
export function sessionStoreFor(
  flags: { loadout: boolean; levels: boolean; dev: boolean },
  real: KeyValueStore,
  mem: KeyValueStore,
): KeyValueStore {
  return flags.loadout || flags.levels || flags.dev ? mem : real;
}

/**
 * The prompt versions a `?dev` page splits squads between (`PromptAssigner` arms): the pair of `?ab=v1,v2` when
 * `parseAb` accepts it, otherwise the default prompt alone. An `ab` parameter that is present but invalid is reported
 * once through `warn`.
 */
export function abArms(search: string, warn: (msg: string) => void = console.warn): string[] {
  const pair = parseAb(search);
  if (pair) return [...pair];
  const raw = new URLSearchParams(search).get('ab');
  if (raw !== null) {
    warn(`[dev] ignoring ab=${JSON.stringify(raw)}: it needs two different known prompt ids; using ${DEFAULT_PROMPT_ID} only`);
  }
  return [DEFAULT_PROMPT_ID];
}

export type DevCheat = 'giveAll' | 'god' | 'frameTime' | 'tacticsLog';

const CHEATS: Readonly<Record<string, DevCheat>> = { F1: 'giveAll', F2: 'god', F3: 'frameTime', F4: 'tacticsLog' };

/** The cheat of key `code`: F1-F4, and only when dev is enabled; null for every other key, or without `?dev`. */
export function devCheat(code: string, enabled: boolean): DevCheat | null {
  if (!enabled || !Object.hasOwn(CHEATS, code)) return null;
  return CHEATS[code]!;
}

/** What main.ts loads: the sprite sheet for `?dev=sprites`, the game for anything else (`?dev` plays with cheats). */
export function entryFor(search: string): 'sprites' | 'game' {
  return devFlags(search).sprites ? 'sprites' : 'game';
}

/**
 * F1 (dev only): every weapon in slot order and a full ammo pool; the weapon in hand stays. It mutates the player
 * outside `step`, which only a dev cheat may do.
 */
export function giveAll(p: Player): void {
  p.weapons = ['knife', 'pistol', 'lmg', 'hmg'];
  p.ammo = AMMO_MAX;
}

/** F2 (dev only): flips god mode and returns the new value. Mutates the player outside `step`, like giveAll. */
export function toggleGod(p: Player): boolean {
  p.god = !p.god;
  return p.god;
}

/** F3 readout: frame time smoothed over about ten frames; `prev` 0 starts at the first sample. */
export function smoothFrameMs(prev: number, ms: number): number {
  return prev === 0 ? ms : prev + (ms - prev) * 0.1;
}
