import type { WeaponId } from './types';

/** All simulation numbers live here. Distances in tiles, speeds in tiles per second. */
export const PLAYER_SPEED = 3.0;
/** Player speed while sneaking (Left Shift held). */
export const PLAYER_SNEAK_SPEED = 1.5;
export const PLAYER_RADIUS = 0.25;
/** Door tiles with `open` at or above this value no longer block the player. */
export const DOOR_PASSABLE_OPEN = 0.9;
/** Largest distance (tiles) moved in a single collision sub-step. */
export const MAX_SUBSTEP = 0.2;

export const ENEMY_HEALTH = { guard: 25, soldier: 45, dog: 15, boss: 400 } as const;

/** Door opening/closing speed in fraction per second (fully open in 0.5 s). */
export const DOOR_SPEED = 1 / 0.5;
/** Seconds a door stays fully open before it tries to close. */
export const DOOR_HOLD = 4.0;
/** Pushwall speed in tiles per second. */
export const PUSHWALL_SPEED = 1;
/** Distance in tiles a pushwall slides. */
export const PUSHWALL_DISTANCE = 2;
/** Maximum distance (tiles) from the player centre at which `use` reaches a tile. */
export const USE_RANGE = 1.0;
/** Enemy collision circle radius in tiles. */
export const ENEMY_RADIUS = 0.3;

/** Shared ammo pool cap. */
export const AMMO_MAX = 99;
/**
 * Player weapons (brief Task 10). `cooldown` in seconds, `ammo` per shot, `dmg` inclusive [min, max],
 * `spreadDeg` full cone width in degrees (stored as radians in sim/weapons.ts WEAPONS), `range` in tiles.
 */
export const WEAPON_STATS = {
  knife: { cooldown: 0.3, auto: false, ammo: 0, dmg: [10, 18], spreadDeg: 0, range: 1.0, silent: true },
  pistol: { cooldown: 0.25, auto: false, ammo: 1, dmg: [12, 20], spreadDeg: 1.5, range: 40, silent: false },
  lmg: { cooldown: 1 / 8, auto: true, ammo: 1, dmg: [10, 16], spreadDeg: 3, range: 40, silent: false },
  hmg: { cooldown: 1 / 14, auto: true, ammo: 1, dmg: [10, 16], spreadDeg: 4.5, range: 40, silent: false },
} as const;
/** Damage multiplier is 1 - min(DAMAGE_FALLOFF_MAX, d / DAMAGE_FALLOFF_DIST). */
export const DAMAGE_FALLOFF_DIST = 20;
export const DAMAGE_FALLOFF_MAX = 0.5;
/** A shot breaks a lamp when the ray passes within this many tiles of the lamp centre. */
export const LAMP_HIT_RADIUS = 0.08;

/**
 * Enemy walking speed in tiles per second (R11b). `boss` is Ratzenhuber's: his row in BOSS_TRAITS (sim/bossTraits.ts)
 * takes it, and the sim reads a boss's speed there.
 */
export const ENEMY_SPEED = { guard: 1.6, soldier: 1.6, boss: 1.4, dog: 4.5 } as const;
/**
 * Run speed in tiles per second of a guard or soldier in chase, running for the alarm or under a squad order (AI stage
 * A Task 2, ADR-006); see enemySpeed in sim/ai/fsm.ts. The officer's is in OFFICER; dogs have none, and the boss runs
 * by his own rules (`runSpeed` in sim/bossTraits.ts).
 */
export const ENEMY_RUN_SPEED = { guard: 2.6, soldier: 2.6 } as const;
/** Half-width of the enemy view cone: 60 degrees, stored in radians. */
export const VIEW_HALF_ANGLE = (60 * Math.PI) / 180;
/** Enemies see the player up to this many tiles away. */
export const VIEW_RANGE = 20;
/** Seconds between first sight and the chase, drawn uniformly from [min, max) with the world rng. */
export const REACTION = [0.4, 0.8] as const;
/** Minimum seconds between two path searches of one enemy. */
export const REPATH_INTERVAL = 0.5;
/** Enemies at most this far apart at level start become alert partners. */
export const PARTNER_DIST = 2;
/** A* gives up after expanding this many nodes. */
export const MAX_PATH_NODES = 2000;
/** Seconds an enemy looks around at the player's last known position before standing down. */
export const SEARCH_TIME = 4;
/** Turning speed while searching in radians per second: one full turn per SEARCH_TIME. */
export const SEARCH_TURN_SPEED = (2 * Math.PI) / SEARCH_TIME;
/** A chasing enemy stops advancing this close to a player it has line of sight to. */
export const CHASE_HOLD_DIST = 1.5;
/**
 * Seconds an enemy may be held up by another enemy before it looks for a way around, and seconds it may make no
 * progress along its path (a wall, a pushwall come to rest) before it plans a new one.
 */
export const BLOCKED_REPATH_TIME = 1.0;
/** Seconds an enemy backs away to clear a jam with an enemy of lower id (see sim/ai/fsm.ts). */
export const GIVE_WAY_TIME = 0.5;
/**
 * An enemy walking home after an alarm switch-off gives way at most this many times; then it stands where it is, so a
 * head-on jam in a 1-wide corridor cannot push it back all the way (Task 13b).
 */
export const RETURN_MAX_GIVE_WAYS = 2;

/** An enemy with a gun in chase opens fire on a player it sees within this many tiles (R12b). */
export const ENEMY_ATTACK_RANGE = 10;
/** Seconds an enemy stands still facing the player before its first shot of an attack. */
export const AIM_TIME = 0.3;
/** Seconds between the starts of two guard attacks, drawn uniformly from [min, max) with the world rng. */
export const GUARD_COOLDOWN = [1.0, 1.6] as const;
/** Soldier burst: `shots` shots `gap` seconds apart; a burst starts at most every `every` seconds. */
export const SOLDIER_BURST = { shots: 3, gap: 0.12, every: 1.8 } as const;
/** Damage one enemy shot or bite does to the player, inclusive [min, max]. */
export const ENEMY_DAMAGE = { guard: [4, 10], soldier: [3, 8], dog: [5, 9] } as const;
/**
 * Enemy hit chance: clamp(base - perTile * distance - (player moved this tick ? moving : 0) + hitBonus, min, max), with
 * the `hitBonus` of the kind (sim/enemyTraits.ts).
 */
export const HIT_CHANCE = { base: 0.85, perTile: 0.04, moving: 0.15, min: 0.15, max: 0.85 } as const;
/** A dog stops and bites within this many tiles of the player. */
export const DOG_MELEE_RANGE = 0.9;
/** Seconds between two dog bites. */
export const DOG_BITE_COOLDOWN = 0.8;
/** Chance that non-lethal damage puts an enemy in pain, and how many seconds the pain lasts. */
export const PAIN_CHANCE = 0.5;
export const PAIN_TIME = 0.25;
/** Rounds in the ammo pickup a dead guard, soldier or officer drops (Task 14 hands them out). */
export const ENEMY_AMMO_DROP = 4;
/**
 * The officer (campaign foundation step 2): a guard with a faster run and a surer pistol. `speed` and `runSpeed` in
 * tiles per second, `damage` inclusive [min, max], `cooldown` seconds between the starts of two attacks, drawn from
 * [min, max), `hitBonus` added to the hit chance before its clamp. His row in sim/enemyTraits.ts reads them.
 */
export const OFFICER = {
  health: 40,
  speed: 1.6,
  runSpeed: 2.9,
  damage: [5, 11],
  cooldown: [0.8, 1.2],
  hitBonus: 0.1,
} as const;

/** Ratzenhuber's pistol (Task 16): seconds between the starts of two attacks, damage per hit inclusive [min, max]. */
export const BOSS_PISTOL = { cooldown: 0.6, dmg: [6, 12] } as const;
/**
 * Ratzenhuber's dogs (R16d): at activation he releases dogs until BOSS_DOGS_ALIVE of his are alive; then every
 * BOSS_DOG_INTERVAL seconds after activation he releases one while fewer than that are alive; BOSS_DOGS_TOTAL in all.
 */
export const BOSS_DOG_INTERVAL = 12;
export const BOSS_DOGS_ALIVE = 2;
export const BOSS_DOGS_TOTAL = 6;
/**
 * Ratzenhuber keeps this far from the player, in tiles, inclusive [near, far] (AI stage B): nearer he backs away,
 * farther or without line of sight he comes closer. A starting value, to be tuned in play.
 */
export const BOSS_RANGE = [3, 6] as const;
/** Seconds between two of Ratzenhuber's moves to the far side of the player (AI stage B). A starting value. */
export const BOSS_FLANK_EVERY = 4;
/**
 * How far inside touching the player, in tiles, a planned step of Ratzenhuber's may pass and still count as a walk
 * past the player's side, not into him (AI stage B): the bodies slide past each other there. Without it a tile centre
 * a little to the player's side of his way out is refused, and against a wall he stands for good.
 */
export const BOSS_GRAZE = 0.05;

/**
 * Ratzenhuber runs at this speed, in tiles per second, to his hiding tile and on a strike (AI stage B Task 5); backing
 * off from a player nearer than BOSS_RANGE[0], and with no tile to hide on, he walks at ENEMY_SPEED.boss. A starting
 * value, to be tuned in play. His row in BOSS_TRAITS (sim/bossTraits.ts) takes both speeds, and the sim reads them there.
 */
export const BOSS_RUN_SPEED = 2.6;
/** Seconds Ratzenhuber stands hidden on his hiding tile before he strikes (AI stage B Task 5). A starting value. */
export const BOSS_HIDE_TIME = 0.6;
/**
 * A strike of Ratzenhuber's ends, and he runs back into hiding, once the player has had line of sight to him for this
 * many seconds since it began (AI stage B Task 5). A starting value.
 */
export const BOSS_STRIKE_TIME = 2;
/**
 * A strike of Ratzenhuber's lasts at most this many seconds in all, seen or not, so one that never brings him into the
 * player's sight still ends and he plans afresh from his hiding tile (AI stage B Task 5). A starting value.
 */
export const BOSS_STRIKE_MAX = 6;
/** A strike also ends once he has taken this much damage since it began (AI stage B Task 5). A starting value. */
export const BOSS_HURT = 40;
/**
 * Ratzenhuber's strike tile may be this much less far behind the player, in radians, than the tile farthest behind him
 * (the widest angle from the player's view direction): among those tiles he takes the one with the cheapest route
 * (strikeGoal in sim/ai/bosses/bossMove.ts). A starting value.
 */
export const BOSS_BEHIND_SLACK = (45 * Math.PI) / 180;
/**
 * Half-width, in radians, of what counts as the player's view for the routes of Ratzenhuber and his dogs (STEALTH_COST):
 * a tile within this angle of the player's facing that he has line of sight to is in his view. A starting value.
 */
export const PLAYER_VIEW_HALF_ANGLE = (45 * Math.PI) / 180;
/**
 * Route costs of Ratzenhuber and his dogs (sim/ai/bosses/stealth.ts, AI stage B Task 5). A step onto a tile costs its
 * length (1, or sqrt(2) on a diagonal) times 1 plus: `seen` if the player has line of sight to the tile's centre, plus
 * `view` if it also lies in his view (PLAYER_VIEW_HALF_ANGLE), plus `taken` if another living enemy stands on it, plus
 * `side` for a dog on the side of the player the first dog took (DOG_SIDE). Starting values.
 */
export const STEALTH_COST = { seen: 1, view: 4, taken: 8, side: 4 } as const;
/** Seconds a dog of Ratzenhuber's lurks out of sight at most before it charges on its own (AI stage B Task 5). */
export const DOG_LURK_MAX = 4;
/** A lurking dog of Ratzenhuber's charges once the player is within this many tiles of it (AI stage B Task 5). */
export const DOG_LURK_NEAR = 2.5;
/**
 * The second charging dog of Ratzenhuber's keeps off the side the first took (AI stage B Task 5): tiles within `dist`
 * tiles of the player whose bearing from him is within `angle` radians of the first dog's approach (the node of its
 * path nearest the player that is still `at` tiles from him, or the dog itself) cost STEALTH_COST.side more. Starting
 * values.
 */
export const DOG_SIDE = { angle: (75 * Math.PI) / 180, dist: 3, at: 2 } as const;

/** A player firearm shot is heard by enemies at most this many tiles away along passable tiles (R13a). */
export const NOISE_MAX_DIST = 20;
/**
 * The player's footsteps (walking, not sneaking) are heard by enemies on duty at most this many tiles away, along the
 * same flood as shots (AI stage A Task 3).
 */
export const STEP_NOISE_DIST = 3;
/**
 * An enemy on duty hears the player open a closed door at most this many tiles from the door tile, along the same flood
 * as shots (AI stage A Task 4); one that sees the door's centre notices it at any distance it can see.
 */
export const DOOR_NOISE_DIST = 6;
/** An alerted enemy that `raisesAlarm` runs for a switch only if the tile in front of it is at most this far (R13c). */
export const ALARM_SWITCH_MAX_PATH = 12;
/**
 * A runner works the switch within ALARM_TOUCH_REACH of its face, or within this many tiles while another actor
 * occupies the tile in front of it: held 0.6 off an enemy parked there (1.1 head-on, about 1.02 on the diagonal), it
 * still reaches.
 */
export const ENEMY_SWITCH_REACH = 1.2;
/**
 * With the tile in front of the switch free, a runner walks past that tile's centre to the point on the switch face's
 * centre line this far from the face (body radius plus a little), faces the switch and works it once its distance to
 * the face midpoint is at most ALARM_TOUCH_REACH (Task 13b fix 2: it walks right up to the switch).
 */
export const ALARM_TOUCH_DIST = ENEMY_RADIUS + 0.05;
export const ALARM_TOUCH_REACH = 0.45;
/** BURST_SHOTS player firearm shots within BURST_WINDOW seconds, one of them heard, trigger the alarm (R13d). */
export const BURST_SHOTS = 6;
export const BURST_WINDOW = 3;
/**
 * Shots of one weapon within BURST_WINDOW that make a burst (Task 15d). Owner-tuned (Tomasz tests and adjusts these):
 * automatic weapons need a longer burst, lmg 16 is 2 s and hmg 24 about 1.7 s of continuous fire. Each shot counts
 * BURST_SHOTS / threshold towards BURST_SHOTS, so mixed fire adds up; the pistol value must stay BURST_SHOTS.
 */
export const BURST_THRESHOLD: Readonly<Record<Exclude<WeaponId, 'knife'>, number>> = { pistol: 6, lmg: 16, hmg: 24 };
/** During the alarm a searching enemy wanders over tiles at most this many steps from where it began (R13f). */
export const ALARM_SEARCH_RADIUS = 8;
/** Seconds a wandering enemy pauses at each spot, drawn uniformly from [min, max) with the world rng. */
export const SEARCH_PAUSE = [0.5, 1.5] as const;

/** The player takes a pickup whose centre is at most this many tiles from the player centre (Task 14). */
export const PICKUP_RADIUS = 0.5;
/** Player health cap; health pickups are left lying at full health. */
export const HEALTH_MAX = 100;
/** The least health and ammo the player enters the next level with (Session.nextLevel); more is carried unchanged. */
export const CARRY_MIN = { health: 50, ammo: 16 } as const;
/** Health restored by a medkit and by a ration. */
export const MEDKIT_HEAL = 25;
export const RATION_HEAL = 10;
/** Rounds in a level-placed ammo pickup (an enemy drop carries its own `amount`, ENEMY_AMMO_DROP). */
export const AMMO_PICKUP = 8;
/** Rounds that come with a weapon pickup (lmg, hmg). */
export const WEAPON_PICKUP_AMMO = 10;

/** Seconds a squad order drawn from tactical advice lasts (sim/ai/tactics.ts). */
export const ORDER_TTL = 6;
/**
 * Chase hold distance factor per order aggression (cautious, normal, reckless): a `push` holds at
 * CHASE_HOLD_DIST × AGGR_HOLD[aggression], a `fallBack` that chases at the cautious one (Task 3a).
 */
export const AGGR_HOLD = [1.6, 1, 0.6] as const;
/** A `flank` spot lies this many tiles (tile centres, inclusive) from the centre of the `lastSeen` tile (Task 3b). */
export const FLANK_DIST = [2, 5] as const;
/**
 * Margin of the flank reachability flood (tiles): it enters only tiles whose centre lies within max(FLANK_DIST[1], the
 * enemy's distance from the lastSeen tile's centre) + this margin of that centre. A spot reachable only by a route that
 * bends farther out is not found; with no spot found the flank becomes a push.
 */
export const FLANK_FLOOD_MARGIN = 2;
/** An `ambush` uses an unlocked door at most this many 4-neighbour steps from the enemy's tile (Task 3b). */
export const AMBUSH_DOOR_STEPS = 8;
/** An ambusher waits this many tiles from its door along the door's axis (1 when that tile is taken). */
export const AMBUSH_WAIT_DIST = 2;
/**
 * A cover spot (sim/ai/cover.ts, AI stage B) lies at most this many 4-neighbour steps over walkable tiles from the
 * enemy's tile, so taking cover is a short dash, never a retreat across the room.
 */
export const COVER_STEPS = 4;
