/** One story page. `text` holds its paragraphs; `hint` is a control the level teaches, shown apart from them. */
export interface StoryPage {
  text: readonly string[];
  hint?: string;
}

/** Pages shown one after another, then the screen that follows the last one. */
export interface StoryRun {
  pages: readonly StoryPage[];
  then: 'playing' | 'title';
}

/** The run behind each way into a story: New Game, Continue and the end of a level's summary. */
export interface StoryRuns {
  newGame: StoryRun;
  continue: StoryRun;
  summary: StoryRun;
}

const NO_PAGES: StoryRun = { pages: [], then: 'playing' };

/** No story at all: every way in goes straight into play. */
export const NO_RUNS: StoryRuns = { newGame: NO_PAGES, continue: NO_PAGES, summary: NO_PAGES };

/*
 * The texts are approved word for word: change them only together with the approved story. A page is at most 12 lines
 * of 280 px and 470 characters, and every character needs a glyph in render/font.ts (tests/ui/story.test.ts).
 */

/** Before level 1 of a new game. */
export const PROLOGUE: readonly StoryPage[] = [
  {
    text: [
      'June 1943. The village of Sochy.',
      'At dawn the Germans surrounded it. They shot men, women and children and burned the houses.',
      'Then planes attacked the village and the fields where people were hiding.',
      'Close to two hundred people died that morning.',
    ],
  },
  {
    text: [
      'By then the forest had an army of its own. Farmers, teachers, boys barely grown. Women served in it too, as nurses and couriers.',
      'Rifles were scarce. Every soldier swore an oath.',
      'Roman Mielnik took the name Dąb. Oak.',
    ],
  },
  {
    text: [
      'Spring 1944. A captured order gives an operation its name: Sturmwind. An army is coming for the forests.',
      'The plan lies far to the north, in the Wolfsschanze, with the man who wrote it: Erich Man von Stein.',
      'Dąb goes alone. In his pocket is a page with six names. The seventh line is empty.',
    ],
  },
];

/** The page before each level, by `LevelSource.id`. */
export const LEVEL_PAGES: Readonly<Record<string, StoryPage>> = {
  // Gatehouse
  level1: {
    text: [
      'For Wrona, seventeen years old. He knew every path in the forest and walked it without a sound.',
      'They shot him at a gate much like this one.',
      'The coal cellar is open. Go quietly.',
    ],
    hint: 'Hold Shift to move quietly.',
  },
  // Barracks
  level2: {
    text: [
      'For Klon. He fought in September 1939 and hid his rifle for the day it would be needed.',
      'They held him in a cell for a hundred days. He told them nothing. "Courage is easy," he used to say. "Patience is hard."',
      'The garrison is asleep. Let it sleep.',
    ],
  },
  // Stores
  level3: {
    text: [
      'For Iskra, a courier. For three winters she carried ammunition through their checkpoints, under loaves of bread. One morning they looked under the bread.',
      'What they took from the country ends up here, in crates: grain, paintings, church bells. Gierling counts it every night.',
      'The aisles are narrow, and he walks them with fire. Always know your way out.',
    ],
  },
  // Shelters
  level4: {
    text: [
      'For Kowal, a village smith. He built guns in his forge, out of pipes and ploughs. They came for him at the anvil.',
      'He told his apprentices that every plate has a seam, if you take the time to find it.',
      'Gudermann walks these shelters in steel. Do not meet him face to face.',
    ],
  },
  // Signals
  level5: {
    text: [
      'For Echo. He kept sending while they searched for him, street by street. They broke down the door. His last message got through.',
      'These are the rooms that will send out the order: Sturmwind.',
      'If the lights go out, keep moving. In the dark they see no better than you do.',
    ],
    hint: 'Space works the breakers on the walls.',
  },
  // Quarters
  level6: {
    text: [
      'For Profesor. They closed his school, so he taught in kitchens, five pupils at a time. History, poetry, the names of rivers. It cost him his life.',
      'The officers sleep among stolen books. Every door here can be heard, theirs and yours.',
      'Skarzeny has never lost a duel. Listen for him.',
    ],
  },
  // Command Bunker
  level7: {
    text: [
      'Six names. The seventh line is still empty.',
      'Behind the last door lies the plan, and the man who wrote it. No help is coming. None was ever promised.',
      'Dąb folds the page and puts it back in his pocket. He means to carry it home.',
    ],
  },
};

/** After the last level: two pages and the dedication. */
export const EPILOGUE: readonly StoryPage[] = [
  {
    text: [
      "Von Stein is dead. The plan is inside Dąb's coat.",
      'No one helped him in, and no one helps him out. It is still dark when he reaches the trees.',
      'More than four hundred kilometres home, on foot, by night. At the edge of his own forest he reads the six names aloud. Then he hands over the plan and goes back to his unit.',
    ],
  },
  {
    text: [
      'June 1944. Sturmwind comes all the same.',
      'In the Janów Forests many partisans break through the ring. Ten days later, in the forest to the east, others are trapped at Osuchy. Before dawn they attack across the river Sopot, into mines and machine-gun fire. Few get through.',
      'Roman Mielnik does not come home.',
      'Someone finds the page and fills in the seventh line.',
    ],
  },
  {
    text: [
      'Roman Mielnik, called Dąb, was a soldier of the Home Army. He fell at Osuchy in June 1944, fighting for a free Poland, and is buried there.',
      'Sochy, Sturmwind and the forest battles were real. The mission, von Stein, the page and its six names are invented. The papers on the walls were made from real records.',
      'For him. For the people of Sochy. For the soldiers of the Home Army and the Peasant Battalions. For all the partisans who never came home.',
    ],
  },
];
