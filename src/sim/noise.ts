import { angleTo } from '../core/math';
import type { Vec2 } from '../core/math';
import { isWalkable } from './ai/pathfind';
import { canSee, seesPoint } from './ai/perception';
import { activateBoss, becomeAlerted, isOnDuty, startInvestigating } from './ai/state';
import { doorAt, isPassable } from './doors';
import { flood } from './flood';
import { BURST_SHOTS, BURST_THRESHOLD, DOOR_NOISE_DIST, NOISE_MAX_DIST, STEP_NOISE_DIST } from './tuning';
import type { Door, Enemy, WeaponId, World } from './types';

/**
 * Sound passes a tile that is passable (isPassable: not solid, not under a moving pushwall, a door open at least
 * DOOR_PASSABLE_OPEN) unless it is a door that is closed or closing.
 */
export function carriesSound(world: World, x: number, y: number): boolean {
  if (!isPassable(world, x, y)) return false;
  if (world.grid.tile(x, y) === 'empty') return true;
  const d = doorAt(world, x, y);
  return d !== undefined && d.state !== 'closed' && d.state !== 'closing';
}

/**
 * Ids (in id order) of the living enemies that hear a noise at `at` (R13a): a 4-neighbour flood over tiles that
 * carry sound (see carriesSound), at most `maxDist` steps from the tile of `at`. Solid decor does not block sound.
 */
export function propagateNoise(world: World, at: Vec2, maxDist: number = NOISE_MAX_DIST): number[] {
  const dist = flood(world, at, maxDist, (x, y) => carriesSound(world, x, y));
  const { width, height } = world.grid;
  const ids: number[] = [];
  for (const e of world.enemies) {
    if (e.state === 'dead') continue;
    const x = Math.floor(e.pos.x);
    const y = Math.floor(e.pos.y);
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    if (dist[y * width + x]! >= 0) ids.push(e.id);
  }
  return ids;
}

/**
 * Enemies react to a player shot fired at `at` (R13a), before the AI tick so the reaction shows in the same tick.
 * An enemy on duty (isOnDuty: stand, patrol, return, investigate) or searching that hears it turns to the shot, takes
 * it as `lastSeen` and becomes alerted (normal reaction delay, `alert`, a dog's `bark`); its partner is alarmed the
 * same way afterwards, as with sight. Any other living enemy only takes the shot as `lastSeen`, and only while it
 * cannot see the player. A boss that hears it is activated instead (R16e); an active one only takes it as `lastSeen`
 * like the rest. Every shot is recorded in `playerShots` for the burst alarm, with its burst weight unless that is 1
 * (Task 15d).
 */
function hearShot(world: World, at: Vec2, weapon: WeaponId): void {
  const ids = propagateNoise(world, at);
  const heard = ids.length > 0;
  const weight = weapon === 'knife' ? 1 : BURST_SHOTS / BURST_THRESHOLD[weapon];
  world.playerShots.push(weight === 1 ? { tick: world.tick, heard } : { tick: world.tick, heard, weight });
  const partners: Enemy[] = [];
  for (const id of ids) {
    const e = world.enemies.find((x) => x.id === id);
    if (!e) continue;
    if (e.boss && !e.boss.active) {
      activateBoss(world, e);
    } else if (e.kind !== 'boss' && (isOnDuty(e) || e.state === 'search')) {
      becomeAlerted(world, e, at);
      const p = e.partner === undefined ? undefined : world.enemies.find((x) => x.id === e.partner);
      if (p) partners.push(p);
    } else if (!canSee(world, e)) {
      e.lastSeen = { x: at.x, y: at.y };
    }
  }
  for (const p of partners) {
    if (isOnDuty(p) || p.state === 'search') becomeAlerted(world, p, at);
  }
}

/**
 * Processes the player firearm shots among `world.events` from index `from` on (the events of this tick's weapon
 * step). The knife is silent and emits no `shot`; enemy shots (`by` an enemy id) make no noise.
 */
export function hearPlayerShots(world: World, from: number): void {
  const end = world.events.length;
  for (let i = from; i < end; i++) {
    const ev = world.events[i]!;
    if (ev.t === 'shot' && ev.by === 'player') hearShot(world, ev.pos, ev.weapon);
  }
}

/**
 * The player's footsteps this tick (AI stage A Task 3; step() calls it after the move, only when the player moved
 * without sneaking). Every enemy on duty (isOnDuty: stand, patrol, return, investigate) that hears them within
 * STEP_NOISE_DIST (propagateNoise: closed doors block, decor does not) investigates the player's position
 * (startInvestigating). A boss, even an inactive one, and a boss's dogs (`owner`) never hear steps. No `alert`, no
 * event, no rng value: the enemy only turns and walks there; sight does the rest.
 */
export function hearPlayerSteps(world: World): void {
  const at = world.player.pos;
  for (const id of propagateNoise(world, at, STEP_NOISE_DIST)) {
    const e = world.enemies.find((x) => x.id === id);
    if (!e || e.kind === 'boss' || e.owner !== undefined || !isOnDuty(e)) continue;
    startInvestigating(world, e, at);
  }
}

/**
 * The tile an enemy checks after a door opened (AI stage A Task 4): the centre of the door's neighbour on the passage
 * axis, on the enemy's side. The axis is E-W when both the N and S neighbours are not empty (the renderer's door plane
 * x = tx + 0.5), else N-S. The enemy's side is the neighbour it reaches in fewer steps without crossing the door: a
 * 4-neighbour flood from its tile over walkable tiles (isWalkable, as enemies path) with the door tile left out, as
 * ambushSpot picks its side. The flood is bounded only by the grid size, not by DOOR_NOISE_DIST: hearing ignores solid
 * decor but walking does not, so a heard enemy may need a longer detour. When neither neighbour is reached (no route
 * to either without the door) or both at the same count, the side is the sign of the enemy's offset from the door
 * centre along the axis; an offset of exactly 0 takes the negative side (W or N). Pure geometry, no rng.
 */
function doorFront(world: World, d: Door, from: Vec2): Vec2 {
  const { width, height } = world.grid;
  const ew = world.grid.tile(d.x, d.y - 1) !== 'empty' && world.grid.tile(d.x, d.y + 1) !== 'empty';
  const [ax, ay] = ew ? [1, 0] : [0, 1];
  const open = (x: number, y: number): boolean => !(x === d.x && y === d.y) && isWalkable(world, x, y);
  const reach = flood(world, from, width * height, open);
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= height ? -1 : reach[y * width + x]!;
  const neg = at(d.x - ax, d.y - ay);
  const pos = at(d.x + ax, d.y + ay);
  let side: number;
  if (neg >= 0 && (pos < 0 || neg < pos)) side = -1;
  else if (pos >= 0 && (neg < 0 || pos < neg)) side = 1;
  else side = (ew ? from.x - (d.x + 0.5) : from.y - (d.y + 0.5)) > 0 ? 1 : -1;
  return { x: d.x + side * ax + 0.5, y: d.y + side * ay + 0.5 };
}

/**
 * The player started opening the closed door `d` (AI stage A Task 4; tryUse calls it only then, never for a door an
 * enemy opens, a closing one reopened or one already open). Every enemy on duty (isOnDuty: stand, patrol, return,
 * investigate) that sees the door's centre (seesPoint) or hears it within DOOR_NOISE_DIST (propagateNoise from the
 * door tile, which the flood always includes, so it spreads to both sides) investigates the tile in front of the door
 * on its side (doorFront, startInvestigating; one already investigating is retargeted). If both members of an alert
 * pair notice, only the one nearer its own target (straight line; a tie goes to the lower id) investigates; the other
 * only turns to the door's centre and keeps its state, path and the rest. A boss, even an inactive one, a boss's dogs
 * (`owner`) and an enemy whose centre is in the door tile itself never notice. No `alert`, no event, no rng value.
 */
export function noticeDoor(world: World, d: Door): void {
  const centre = { x: d.x + 0.5, y: d.y + 0.5 };
  const heard = new Set(propagateNoise(world, centre, DOOR_NOISE_DIST));
  const noticing: { e: Enemy; target: Vec2; dist: number }[] = [];
  for (const e of world.enemies) {
    if (e.kind === 'boss' || e.owner !== undefined || !isOnDuty(e)) continue;
    // An enemy in the door tile itself has no side to go to (unreachable in play: a door never closes on anyone).
    if (Math.floor(e.pos.x) === d.x && Math.floor(e.pos.y) === d.y) continue;
    if (!heard.has(e.id) && !seesPoint(world, e, centre)) continue;
    const target = doorFront(world, d, e.pos);
    noticing.push({ e, target, dist: Math.hypot(target.x - e.pos.x, target.y - e.pos.y) });
  }
  // Decided from the positions before anyone changes; startInvestigating and the turn move no one.
  for (const n of noticing) {
    const p = n.e.partner === undefined ? undefined : noticing.find((m) => m.e.id === n.e.partner);
    if (p && (p.dist < n.dist || (p.dist === n.dist && p.e.id < n.e.id))) {
      n.e.angle = angleTo(n.e.pos, centre);
    } else {
      startInvestigating(world, n.e, n.target);
    }
  }
}
