/**
 * All UI and in-game text but the story pages (`ui/story.ts`). English only; the hero's name "Dąb" is the one non-ASCII
 * character.
 */
export const TEXT = {
  title: 'WOLFSSCHANZE',
  newGame: 'New Game',
  continue: 'Continue',
  options: 'Options',
  preview: 'Preview',
  comingSoon: 'Coming soon',
  back: 'Back',
  paused: 'Paused',
  resume: 'Resume',
  quit: 'Quit to title',
  clickToPlay: 'Click to play',
  died: 'You died. Press any key to retry.',
  levelComplete: 'Level complete',
  time: 'Time',
  kills: 'Kills',
  secrets: 'Secrets',
  pressAnyKey: 'Press any key',
  brightness: 'Brightness',
  sensitivity: 'Mouse sensitivity',
  volume: 'Volume',
  tacticalAi: 'Tactical AI',
  off: 'Off',
  on: 'On (local)',
  tacticsChecking: 'Looking for local AI',
  tacticsConnected: 'Local AI connected',
  tacticsNoServer: 'No local AI server',
  tacticsDenied: 'Browser blocked local access',
  liftLocked: 'The lift is locked.',
  lockedBrass: 'Locked. You need the brass key.',
  lockedIron: 'Locked. You need the iron key.',
  devAllWeapons: 'All weapons',
  devGodOn: 'God mode on',
  devGodOff: 'God mode off',
  devMs: 'ms',
  intro: [
    'Summer, 1944.',
    'Roman Mielnik, called Dąb, crosses the forest line in the dark.',
    'Ahead lies the Wolfsschanze, the headquarters in the woods.',
    'No orders, no backup. Only what he can carry.',
    'Find the way down, and do not be seen.',
  ],
} as const;

/** The message for a door that needs a key the player lacks. */
export function lockedText(kind: 'brass' | 'iron'): string {
  return kind === 'brass' ? TEXT.lockedBrass : TEXT.lockedIron;
}
