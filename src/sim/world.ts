import type { Vec2 } from '../core/math';
import { createRng } from '../core/rng';
import { Grid } from '../level/grid';
import type { ParsedLevel } from '../level/parse';
import { FACING_ANGLE } from '../level/facing';
import { updateAlarm } from './alarm';
import { assignPartners, updateEnemies } from './ai/fsm';
import { applyAdvice } from './ai/tactics';
import { bossTraits } from './bossTraits';
import { updateDoors } from './doors';
import { movePlayer } from './movement';
import { hearPlayerShots, hearPlayerSteps } from './noise';
import { updatePickups } from './pickups';
import { updatePushwalls } from './pushwalls';
import { tryUse } from './use';
import { updatePlayerWeapon } from './weapons';
import { NEVER_SHOT, newEnemy } from './enemy';
import type { Command, Door, Enemy, LightState, Loadout, Pickup, Pushwall, SimEvent, World } from './types';

export const IDLE: Command = { forward: 0, strafe: 0, turn: 0, fire: false, use: false };

export const DEFAULT_LOADOUT: Loadout = { health: 100, ammo: 16, weapons: ['knife', 'pistol'], current: 'pistol' };

const tileCentre = (p: Vec2): Vec2 => ({ x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 });

export function createWorld(level: ParsedLevel, seed: number, loadout: Loadout): World {
  const grid = new Grid(level);
  const { source } = level;

  const doors: Door[] = [];
  const pushwalls: Pushwall[] = [];
  for (let y = 0; y < level.height; y++) {
    for (let x = 0; x < level.width; x++) {
      const t = grid.tile(x, y);
      if (t === 'door' || t === 'brassDoor' || t === 'ironDoor') {
        const lock = t === 'brassDoor' ? 'brass' : t === 'ironDoor' ? 'iron' : 'none';
        doors.push({ x, y, lock, open: 0, state: 'closed', timer: 0 });
      } else if (t === 'pushwall') {
        pushwalls.push({ x, y, dir: { x: 0, y: 0 }, offset: 0, active: false, done: false });
      }
    }
  }

  const enemies: Enemy[] = [];
  const lights: LightState[] = [];
  const pickups: Pickup[] = [];
  for (const o of source.objects) {
    if (o.type === 'enemy') {
      // Waypoints name tiles (as in level/validate.ts); enemies walk to the tile centres.
      const patrol = (o.patrol ?? []).map(tileCentre);
      enemies.push(newEnemy(enemies.length, o.kind, o.x, o.y, FACING_ANGLE[o.facing], patrol.length >= 1 ? 'patrol' : 'stand', patrol));
    } else if (o.type === 'boss') {
      const boss = newEnemy(enemies.length, 'boss', o.x, o.y, FACING_ANGLE[o.facing], 'stand', []);
      boss.bossId = o.id;
      boss.health = bossTraits(boss).health;
      boss.boss = { arena: { ...o.arena }, active: false, activeTick: 0, dogsOwed: 0, dogsReleased: 0, flankTick: 0 };
      enemies.push(boss);
    } else if (o.type === 'light') {
      lights.push({ id: lights.length, broken: o.mode === 'broken' });
    } else if (o.type === 'pickup') {
      pickups.push({ kind: o.kind, pos: { x: o.x, y: o.y }, taken: false });
    }
  }

  assignPartners(enemies);

  return {
    tick: 0,
    rng: createRng(seed),
    level,
    grid,
    player: {
      pos: { x: Math.floor(source.player.x) + 0.5, y: Math.floor(source.player.y) + 0.5 },
      angle: FACING_ANGLE[source.player.facing],
      health: loadout.health,
      ammo: loadout.ammo,
      weapons: loadout.weapons.slice(),
      current: loadout.current,
      keys: { brass: false, iron: false },
      cooldown: 0,
      fireHeld: false,
      firePending: false,
      lastShotTick: NEVER_SHOT,
      lastShotWeapon: loadout.current,
      god: false,
      moved: false,
    },
    enemies,
    doors,
    pushwalls,
    pickups,
    lights,
    alarm: { active: false, tick: 0 },
    playerShots: [],
    events: [],
    status: 'playing',
    stats: { kills: 0, enemies: enemies.length, secrets: 0, secretsTotal: pushwalls.length },
  };
}

/**
 * Advances the simulation by one fixed tick. Does nothing unless the game is still playing. Order: squad advice
 * (only when `cmd.tactics` is non-empty, so vanilla play draws no extra rng value) → move → footsteps (only a move
 * made without sneaking, AI stage A Task 3) → pickups (what the player walked onto this tick, R14b) → weapon → noise
 * (enemies react to this tick's player shot before the AI runs, R13b) → enemies → alarm → use → doors → pushwalls.
 */
export function step(world: World, cmd: Command): void {
  if (world.status !== 'playing') return;
  if (cmd.tactics && cmd.tactics.length > 0) applyAdvice(world, cmd.tactics);
  movePlayer(world, cmd);
  if (world.player.moved && !cmd.sneak) hearPlayerSteps(world);
  updatePickups(world);
  const weaponEvents = world.events.length;
  updatePlayerWeapon(world, cmd);
  hearPlayerShots(world, weaponEvents);
  updateEnemies(world);
  updateAlarm(world);
  if (cmd.use) tryUse(world);
  updateDoors(world);
  updatePushwalls(world);
  world.tick++;
}

/** Returns the pending events and replaces the list with an empty one. */
export function takeEvents(world: World): SimEvent[] {
  const events = world.events;
  world.events = [];
  return events;
}
