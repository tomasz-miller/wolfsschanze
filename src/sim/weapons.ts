import { DT } from '../core/fixedStep';
import { cos, sin } from '../core/trig';
import type { Vec2 } from '../core/math';
import { damageEnemy } from './ai/combat';
import { isOnDuty } from './ai/state';
import { doorAt } from './doors';
import { DAMAGE_FALLOFF_DIST, DAMAGE_FALLOFF_MAX, ENEMY_RADIUS, LAMP_HIT_RADIUS, WEAPON_STATS } from './tuning';
import type { Command, Enemy, Player, WeaponId, World } from './types';

export interface WeaponSpec {
  id: WeaponId;
  /** Seconds between attacks. */
  cooldown: number;
  /** True: fires while the trigger is held; false: one attack per press. */
  auto: boolean;
  /** Ammo used per attack. */
  ammo: 0 | 1;
  /** Inclusive damage roll range before distance falloff. */
  dmg: [number, number];
  /** Full width of the spread cone in radians. */
  spread: number;
  /** Reach in tiles. */
  range: number;
  /** Silent weapons emit no `shot` event (no noise, no muzzle flash). */
  silent: boolean;
}

export type HitscanResult =
  | { kind: 'enemy'; id: number; dist: number }
  | { kind: 'lamp'; id: number }
  | { kind: 'wall'; dist: number };

const DEG = Math.PI / 180;

function spec(id: WeaponId): WeaponSpec {
  const s = WEAPON_STATS[id];
  return {
    id,
    cooldown: s.cooldown,
    auto: s.auto,
    ammo: s.ammo,
    dmg: [s.dmg[0], s.dmg[1]],
    spread: s.spreadDeg * DEG,
    range: s.range,
    silent: s.silent,
  };
}

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  knife: spec('knife'),
  pistol: spec('pistol'),
  lmg: spec('lmg'),
  hmg: spec('hmg'),
};

/** Absorbs float drift in the cooldown countdown (e.g. 0.35 s minus 21 ticks of 1/60 s is ~5e-17, not 0). */
const COOLDOWN_EPS = 1e-9;

function isDoorTile(t: string): boolean {
  return t === 'door' || t === 'brassDoor' || t === 'ironDoor';
}

/**
 * Distance along the ray (dx, dy unit) to the door plane of tile (tx, ty), or null if the ray does not cross the
 * plane inside the tile. Same plane as the renderer: x = tx + 0.5 when both the N and S neighbours are non-empty,
 * otherwise y = ty + 0.5.
 */
function doorPlaneDist(world: World, tx: number, ty: number, from: Vec2, dx: number, dy: number): number | null {
  const { grid } = world;
  const alongX = grid.tile(tx, ty - 1) !== 'empty' && grid.tile(tx, ty + 1) !== 'empty';
  if (alongX) {
    if (dx === 0) return null;
    const t = (tx + 0.5 - from.x) / dx;
    if (t <= 0) return null;
    const hy = from.y + t * dy;
    return hy >= ty && hy < ty + 1 ? t : null;
  }
  if (dy === 0) return null;
  const t = (ty + 0.5 - from.y) / dy;
  if (t <= 0) return null;
  const hx = from.x + t * dx;
  return hx >= tx && hx < tx + 1 ? t : null;
}

/** Blocking distance of a door tile: its plane unless the door is fully open. */
function doorBlock(world: World, tx: number, ty: number, from: Vec2, dx: number, dy: number): number | null {
  const d = doorAt(world, tx, ty);
  if (d && d.open >= 1) return null;
  return doorPlaneDist(world, tx, ty, from, dx, dy);
}

/** Grid DDA: distance to the first solid tile, closed door plane or moving pushwall, capped at `range`. */
function wallDistance(world: World, from: Vec2, dx: number, dy: number, range: number): number {
  const { grid } = world;
  let tx = Math.floor(from.x);
  let ty = Math.floor(from.y);
  let best = range;

  // Standing inside a doorway: its plane may still be ahead.
  if (isDoorTile(grid.tile(tx, ty))) {
    const t = doorBlock(world, tx, ty, from, dx, dy);
    if (t !== null) best = Math.min(best, t);
  }

  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const deltaX = dx === 0 ? Infinity : Math.abs(1 / dx);
  const deltaY = dy === 0 ? Infinity : Math.abs(1 / dy);
  let tMaxX = dx === 0 ? Infinity : (dx > 0 ? tx + 1 - from.x : from.x - tx) * deltaX;
  let tMaxY = dy === 0 ? Infinity : (dy > 0 ? ty + 1 - from.y : from.y - ty) * deltaY;
  while (best === range) {
    let entry: number;
    if (tMaxX < tMaxY) {
      entry = tMaxX;
      tx += stepX;
      tMaxX += deltaX;
    } else {
      entry = tMaxY;
      ty += stepY;
      tMaxY += deltaY;
    }
    if (entry >= range) break;
    const tile = grid.tile(tx, ty);
    if (tile === 'empty') continue;
    if (isDoorTile(tile)) {
      const t = doorBlock(world, tx, ty, from, dx, dy);
      if (t !== null) best = Math.min(best, t);
      continue;
    }
    best = entry; // wall, pushwall, elevator, alarm switch
  }

  // Sliding pushwalls left the grid (their tile is 'empty' while they move): slab test against the moving block.
  for (const pw of world.pushwalls) {
    if (!pw.active) continue;
    const t = rayBox(from, dx, dy, pw.x + pw.dir.x * pw.offset, pw.y + pw.dir.y * pw.offset);
    if (t !== null && t < best) best = t;
  }
  return best;
}

/** Entry distance of the ray into the unit square at (bx, by), or null on a miss / box behind the origin. */
function rayBox(from: Vec2, dx: number, dy: number, bx: number, by: number): number | null {
  let t0 = -Infinity;
  let t1 = Infinity;
  for (const [o, d, lo] of [
    [from.x, dx, bx],
    [from.y, dy, by],
  ] as const) {
    if (d === 0) {
      if (o < lo || o > lo + 1) return null;
      continue;
    }
    const a = (lo - o) / d;
    const b = (lo + 1 - o) / d;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  if (t1 < Math.max(t0, 0)) return null;
  return Math.max(t0, 0);
}

/** Distance along the ray to a circle, or null on a miss; 0 when the origin is inside it. */
function rayCircle(from: Vec2, dx: number, dy: number, c: Vec2, r: number): number | null {
  const ox = from.x - c.x;
  const oy = from.y - c.y;
  const b = ox * dx + oy * dy;
  const cc = ox * ox + oy * oy - r * r;
  if (cc <= 0) return 0;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : null;
}

/**
 * Traces a shot from `from` along `angle` (0 = east, y grows south). Walls, pushwalls and closed doors (at their
 * plane, unless fully open) block. The nearest living enemy (circle of ENEMY_RADIUS) in front of the wall wins;
 * otherwise the nearest intact lamp whose centre lies within LAMP_HIT_RADIUS of the ray, ahead and before the wall.
 * Nothing within `range` gives `{ kind: 'wall', dist: range }`.
 */
export function hitscan(world: World, from: Vec2, angle: number, range: number): HitscanResult {
  const dx = cos(angle);
  const dy = sin(angle);
  const wall = wallDistance(world, from, dx, dy, range);

  let enemy: Enemy | undefined;
  let enemyDist = Infinity;
  for (const e of world.enemies) {
    if (e.state === 'dead') continue;
    const t = rayCircle(from, dx, dy, e.pos, ENEMY_RADIUS);
    if (t !== null && t <= wall && t < enemyDist) {
      enemy = e;
      enemyDist = t;
    }
  }
  if (enemy) return { kind: 'enemy', id: enemy.id, dist: enemyDist };

  let lamp = -1;
  let lampDist = Infinity;
  let i = 0;
  for (const o of world.level.source.objects) {
    if (o.type !== 'light') continue;
    const id = i++;
    if (world.lights[id]?.broken !== false) continue;
    const rx = o.x - from.x;
    const ry = o.y - from.y;
    const t = rx * dx + ry * dy;
    if (t <= 0 || t > wall || t >= lampDist) continue;
    if (Math.abs(rx * dy - ry * dx) <= LAMP_HIT_RADIUS) {
      lamp = id;
      lampDist = t;
    }
  }
  if (lamp >= 0) return { kind: 'lamp', id: lamp };
  return { kind: 'wall', dist: wall };
}

/** floor(uniform [min, max + 1)) scaled by distance falloff, rounded, at least 1. */
function rollDamage(world: World, spec: WeaponSpec, dist: number): number {
  const base = Math.floor(world.rng.range(spec.dmg[0], spec.dmg[1] + 1));
  return Math.max(1, Math.round(base * (1 - Math.min(DAMAGE_FALLOFF_MAX, dist / DAMAGE_FALLOFF_DIST))));
}

/** Unalerted enemy (on duty, see isOnDuty) with the player behind it. Never a boss, not even an inactive one (R16c). */
function isBackstab(p: Player, e: Enemy): boolean {
  if (e.kind === 'boss' || !isOnDuty(e)) return false;
  return cos(e.angle) * (p.pos.x - e.pos.x) + sin(e.angle) * (p.pos.y - e.pos.y) < 0;
}

function knifeAttack(world: World, spec: WeaponSpec): void {
  const p = world.player;
  const hit = hitscan(world, p.pos, p.angle, spec.range);
  if (hit.kind !== 'enemy') return; // lamps are out of reach of a melee swing
  const e = world.enemies.find((x) => x.id === hit.id);
  if (!e) return;
  damageEnemy(world, e.id, isBackstab(p, e) ? e.health : rollDamage(world, spec, hit.dist));
}

function fireArm(world: World, spec: WeaponSpec): void {
  const p = world.player;
  p.ammo -= spec.ammo;
  if (!spec.silent) world.events.push({ t: 'shot', by: 'player', weapon: spec.id, pos: { x: p.pos.x, y: p.pos.y } });
  const angle = p.angle + (spec.spread > 0 ? world.rng.range(-spec.spread / 2, spec.spread / 2) : 0);
  const hit = hitscan(world, p.pos, angle, spec.range);
  if (hit.kind === 'enemy') {
    damageEnemy(world, hit.id, rollDamage(world, spec, hit.dist));
  } else if (hit.kind === 'lamp') {
    const light = world.lights[hit.id];
    if (light) {
      light.broken = true;
      world.events.push({ t: 'lampBroken', light: hit.id });
    }
  }
  if (p.ammo <= 0) {
    p.ammo = 0;
    p.current = 'knife';
  }
}

/** Slot order of the player's weapons (keys 1-4); pickups insert at their slot, the wheel cycles through it. */
export const SLOT_ORDER: readonly WeaponId[] = ['knife', 'pistol', 'lmg', 'hmg'];

/** The next (`dir` 1) or previous (-1) owned weapon after the current one in slot order, wrapping around. */
export function cycleTarget(p: Player, dir: -1 | 1): WeaponId {
  const n = SLOT_ORDER.length;
  const at = SLOT_ORDER.indexOf(p.current);
  for (let k = 1; k < n; k++) {
    const id = SLOT_ORDER[(at + dir * k + n) % n]!;
    if (p.weapons.includes(id)) return id;
  }
  return p.current;
}

/**
 * Switches weapon unless it is not owned or is a firearm without ammo. A switch drops a buffered single-shot press.
 * Used by the `select` and `cycle` commands and by weapon pickups (sim/pickups.ts).
 */
export function selectWeapon(p: Player, id: WeaponId): void {
  if (!p.weapons.includes(id)) return;
  if (WEAPONS[id].ammo > p.ammo) return;
  if (p.current !== id) p.firePending = false;
  p.current = id;
}

/**
 * Weapon step for one tick: selection, cooldown countdown, then at most one attack.
 * Single-shot weapons attack on a press: `cmd.firePressed` (a click, even one shorter than a frame) or the rising
 * edge of `cmd.fire`. A press during cooldown is buffered in `firePending` and fires on the tick the weapon is
 * ready; only one press is kept, and a weapon switch drops it.
 * Automatic weapons ignore presses and the buffer: they attack every time the cooldown runs out while the trigger is
 * held.
 */
export function updatePlayerWeapon(world: World, cmd: Command): void {
  const p = world.player;
  if (cmd.select !== undefined) selectWeapon(p, cmd.select);
  else if (cmd.cycle !== undefined) selectWeapon(p, cycleTarget(p, cmd.cycle));
  const spec = WEAPONS[p.current];
  const pressed = cmd.firePressed === true || (cmd.fire && !p.fireHeld);
  p.fireHeld = cmd.fire;
  if (pressed && !spec.auto) p.firePending = true;

  const before = p.cooldown;
  const left = before - DT;
  const wants = spec.auto ? cmd.fire : p.firePending;
  if (!wants || left > COOLDOWN_EPS) {
    p.cooldown = Math.max(0, left);
    return;
  }
  p.firePending = false;
  if (spec.ammo > p.ammo) {
    // Firearm with an empty pool (e.g. a loadout without ammo): fall back to the knife instead of attacking.
    p.current = 'knife';
    p.cooldown = 0;
    return;
  }
  p.lastShotTick = world.tick;
  p.lastShotWeapon = spec.id;
  if (spec.id === 'knife') knifeAttack(world, spec);
  else fireArm(world, spec);
  // Keep the part of this tick after the weapon became ready, so held automatic fire holds its nominal rate
  // (1/14 s is not a whole number of ticks) and a buffered click fires exactly one cooldown after the last attack.
  // After an idle tick (before = 0) there is nothing to carry.
  p.cooldown = spec.cooldown + (before > 0 ? Math.min(0, left) : 0);
}
