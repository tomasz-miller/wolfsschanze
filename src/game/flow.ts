import type { UiAction, UiState } from '../ui/menu';
import type { Screen } from '../ui/screens';

/**
 * Side effects of an input result, run by game.ts in this order. Session: start a new one, continue the saved one,
 * drop it, restart its level, go to its next level (after the last one: only clear the save). `resetLevel`: fresh
 * FlashTracker, HitConfirm, MessageTracker, WinceTracker, footsteps, siren off. `applyOptions`: apply live and save.
 * `refreshSave`: reread whether Continue is offered, and the story runs. `blur`: input.onBlur(). `freeze`: render the
 * world once more as the frozen frame. Lock: request it, or release it if held. Loops (`loopChange`): `muteLoops`
 * silences the siren, `resumeLoops` sets it to the world's `alarm.active`.
 */
export type Effect =
  | 'newSession'
  | 'continueSession'
  | 'dropSession'
  | 'restartLevel'
  | 'nextLevel'
  | 'resetLevel'
  | 'applyOptions'
  | 'refreshSave'
  | 'blur'
  | 'freeze'
  | 'requestLock'
  | 'exitLock'
  | 'muteLoops'
  | 'resumeLoops';

/** Screens drawn over the frozen last frame of play. Death draws over the live death camera instead (game.ts, Task 18d). */
export const FROZEN_SCREENS: readonly Screen[] = ['paused', 'dead', 'summary'];
/**
 * Death and the summary keep the pointer lock, so a click goes on without asking for it again. The story pages after a
 * summary release it: under the lock the browser takes the first Esc for itself, and Esc must skip the pages.
 */
export const KEEPS_LOCK: readonly Screen[] = ['dead', 'summary'];

/**
 * The effects of going from `prev` to `next` with `action`. The action's own effects come first (every level change
 * also resets per-level state), then those of the screen change: the title rereads the save, entering or leaving play
 * drops held input (the sim starts or stops), leaving play for a frozen screen freezes the frame, play asks for the
 * lock and every other screen but death and the summary releases it. Turning a story page has no action and changes no
 * screen, so it has no effect.
 */
export function screenChange(prev: Screen, next: Screen, action: UiAction | null): Effect[] {
  const e: Effect[] = [];
  switch (action) {
    case 'newGame':
      e.push('newSession', 'resetLevel');
      break;
    case 'continue':
      e.push('continueSession', 'resetLevel');
      break;
    case 'quit':
      e.push('dropSession', 'resetLevel');
      break;
    case 'anyKey':
      if (prev === 'dead') e.push('restartLevel', 'resetLevel');
      else if (prev === 'summary') e.push('nextLevel', 'resetLevel');
      // The episode is over. After nextLevel, which clears the save, and before the title rereads it.
      if (next === 'title') e.push('dropSession');
      break;
    case 'options':
      e.push('applyOptions');
      break;
    default:
      break;
  }
  const changed = next !== prev;
  if (changed && next === 'title') e.push('refreshSave');
  if (changed && (prev === 'playing' || next === 'playing')) e.push('blur');
  if (changed && prev === 'playing' && FROZEN_SCREENS.includes(next)) e.push('freeze');
  if (next === 'playing' && (changed || action === 'lock')) e.push('requestLock');
  else if (changed && next !== 'playing' && !KEEPS_LOCK.includes(next)) e.push('exitLock');
  return e;
}

/**
 * The loop effects of going from `prev` to `next`, run after those of `screenChange` (so after a session or level
 * change): the siren is silent on every screen but `playing`, and comes back on entering play if the alarm is still on.
 * Kept apart from `screenChange` so its effect lists stay as they are. A lock grant changes no screen and needs none.
 */
export function loopChange(prev: Screen, next: Screen): Effect[] {
  if (prev === next) return [];
  if (next === 'playing') return ['resumeLoops'];
  return prev === 'playing' ? ['muteLoops'] : [];
}

/**
 * Frames drawn since the current screen opened, after an input took `prev` to `next`: a new screen starts at 0, staying
 * on one (turning a story page) keeps the count. game.ts adds one for each frame it draws.
 */
export function framesShown(frames: number, prev: Screen, next: Screen): number {
  return next === prev ? frames : 0;
}

/**
 * Bake the lighting of the session's level now? From the second frame drawn since the story pages opened (`frames`, see framesShown), so
 * the browser shows the page before the bake holds up a frame, and already on the first page, because Esc can skip the
 * rest. Only for a story that leads into play: after the epilogue nothing is played.
 */
export function shouldPrepare(ui: UiState, frames: number): boolean {
  return ui.screen === 'intro' && ui.story.run.then === 'playing' && frames >= 2;
}

/** The pointer lock was granted on `screen`: play starts with fresh input; a late grant elsewhere is released. */
export function lockGranted(screen: Screen): Effect[] {
  if (screen === 'playing') return ['blur'];
  return KEEPS_LOCK.includes(screen) ? [] : ['exitLock'];
}
