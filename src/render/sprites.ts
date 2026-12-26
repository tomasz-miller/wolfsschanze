import { decorFrameHeight } from '../art/decor';
import type { DecorArt } from '../art/decor';
import { ITEM_SIZE } from '../art/items';
import type { ItemArt } from '../art/items';
import { PALETTE } from '../art/palette';
import type { Sprite, SpriteSet } from '../art/paperdoll';
import { angleTo, normAngle } from '../core/math';
import { DEFAULT_DECOR_FACING, FACING_ANGLE } from '../level/facing';
import type { DecorSprite, PickupKind } from '../level/types';
import type { Enemy, World } from '../sim/types';
import { VIEW_H } from './framebuffer';
import type { Framebuffer } from './framebuffer';
import { NOIR } from './lighting';
import { EYE_Z } from './raycast';
import type { Camera, ShadeFn } from './raycast';

export interface SpriteDraw {
  /** World position of the feet centre. */
  x: number;
  y: number;
  sprite: Sprite;
  /** Draw the sprite flipped horizontally. */
  mirror: boolean;
  /** 1 = full wall height. */
  scale: number;
  /** Skip lighting (muzzle flashes, lit items). */
  fullbright?: boolean;
  /** Lowest light this sprite is drawn with; defaults to NOIR.minSprite. Pickups use a higher floor (R15b1-2). */
  minLight?: number;
}

/**
 * Art used by the world renderer: one sprite set per enemy kind (`boss` is Ratzenhuber).
 * A kind without its own set is drawn with the guard set at guard height. `items` holds the pickup sprites and
 * `decor` the furniture.
 */
export interface SpriteArt {
  guard: SpriteSet;
  soldier?: SpriteSet;
  dog?: SpriteSet;
  /** Not drawn yet: the officer uses the guard set until he has his own. */
  officer?: SpriteSet;
  boss?: SpriteSet;
  /** Pickup sprites; without them no pickup is drawn. */
  items?: ItemArt;
  /** Decor sprites; without them no decor is drawn. */
  decor?: DecorArt;
}

/** World height of a guard in wall heights (R9d). */
export const GUARD_SCALE = 0.9;

/**
 * World height of each kind's sprite frame in wall heights (R15a-2). Chosen so a sprite pixel is about the same size
 * for every kind (48 px per 0.9): the 24 px dog frame is 0.45 high, a low animal and not a squashed man; the 56 px
 * boss frame would be 1.05 at that density, so it is capped just under the ceiling.
 */
export const ENEMY_SCALE: Readonly<Record<Enemy['kind'], number>> = {
  guard: GUARD_SCALE,
  soldier: 0.9,
  dog: 0.45,
  officer: 0.9,
  boss: 0.98,
};

/** Sprites closer than this perpendicular distance are skipped (avoids huge projections). */
const NEAR_CLIP = 0.1;

export type SpriteView = 'front' | 'side' | 'back';

/**
 * Chooses the view of an enemy as seen from the camera.
 * `toCamera` is the angle from the enemy to the camera; the enemy faces `enemyAngle` (0 = east, y grows down).
 * The side sprite is drawn facing screen-right; `mirror` is true when the enemy faces screen-left.
 */
export function pickView(enemyAngle: number, toCamera: number): { view: SpriteView; mirror: boolean } {
  const d = normAngle(toCamera - enemyAngle);
  const a = Math.abs(d);
  if (a <= Math.PI / 4) return { view: 'front', mirror: false };
  if (a >= (3 * Math.PI) / 4) return { view: 'back', mirror: false };
  return { view: 'side', mirror: d < 0 };
}

const PAL_R = new Float32Array(PALETTE.length);
const PAL_G = new Float32Array(PALETTE.length);
const PAL_B = new Float32Array(PALETTE.length);
PALETTE.forEach((c, i) => {
  PAL_R[i] = c[0] / 255;
  PAL_G[i] = c[1] / 255;
  PAL_B[i] = c[2] / 255;
});

interface Projected {
  item: SpriteDraw;
  /** Perpendicular distance (camera space depth). */
  depth: number;
  /** Screen x of the sprite centre. */
  sx: number;
}

/**
 * Depth-tested, lit sprite pass. Same projection as walls (column from cameraX in -1..1, height
 * VIEW_H / perpDist, horizon at VIEW_H/2, eye at cam.z), so feet sit on the floor. Far to near; palette index 0 is transparent;
 * a column is skipped where a wall is nearer than the sprite. Writes fb.pixDist so the fog pass covers sprites,
 * and fb.spriteDepth (reset here each frame) so lamp glows behind a sprite are hidden.
 */
export function drawSprites(
  fb: Framebuffer,
  items: readonly SpriteDraw[],
  cam: Camera,
  sampleLight: (x: number, y: number) => [number, number, number],
): void {
  const { w, rgb, pixDist, depth, spriteDepth } = fb;
  // Reset every frame, also when there are no sprites, so lamp glows never see stale occluders.
  spriteDepth.fill(Infinity);
  const invDet = 1 / (cam.planeX * cam.dirY - cam.dirX * cam.planeY);
  const half = VIEW_H / 2;
  const eye = cam.z ?? EYE_Z;

  const list: Projected[] = [];
  for (const item of items) {
    const rx = item.x - cam.pos.x;
    const ry = item.y - cam.pos.y;
    const ty = invDet * (-cam.planeY * rx + cam.planeX * ry);
    if (ty < NEAR_CLIP) continue;
    const tx = invDet * (cam.dirY * rx - cam.dirX * ry);
    list.push({ item, depth: ty, sx: ((tx / ty + 1) / 2) * w });
  }
  list.sort((a, b) => b.depth - a.depth);

  for (const { item, depth: ty, sx } of list) {
    const { sprite, mirror } = item;
    const spriteH = (item.scale * VIEW_H) / ty;
    const spriteW = (spriteH * sprite.w) / sprite.h;
    // Feet at height 0, the eye at `eye`: the floor row at this depth.
    const bottom = half + eye * (VIEW_H / ty);
    const top = bottom - spriteH;
    const left = sx - spriteW / 2;

    const x0 = Math.max(0, Math.ceil(left - 0.5));
    const x1 = Math.min(w - 1, Math.ceil(left + spriteW - 0.5) - 1);
    const y0 = Math.max(0, Math.ceil(top - 0.5));
    const y1 = Math.min(VIEW_H - 1, Math.ceil(bottom - 0.5) - 1);
    if (x0 > x1 || y0 > y1) continue;

    let lr = 1;
    let lg = 1;
    let lb = 1;
    if (!item.fullbright) {
      const l = sampleLight(item.x, item.y);
      const floor = item.minLight ?? NOIR.minSprite;
      lr = Math.max(l[0], floor);
      lg = Math.max(l[1], floor);
      lb = Math.max(l[2], floor);
    }

    for (let x = x0; x <= x1; x++) {
      if (depth[x]! < ty) continue;
      const cameraX = (2 * (x + 0.5)) / w - 1;
      const rl = Math.hypot(cam.dirX + cam.planeX * cameraX, cam.dirY + cam.planeY * cameraX);
      const dist = ty * rl;
      let col = Math.floor(((x + 0.5 - left) / spriteW) * sprite.w);
      col = Math.min(sprite.w - 1, Math.max(0, col));
      if (mirror) col = sprite.w - 1 - col;
      for (let y = y0; y <= y1; y++) {
        const row = Math.min(sprite.h - 1, Math.max(0, Math.floor(((y + 0.5 - top) / spriteH) * sprite.h)));
        const idx = sprite.px[row * sprite.w + col]!;
        if (idx === 0) continue;
        const p = y * w + x;
        const i = p * 3;
        pixDist[p] = dist;
        spriteDepth[p] = ty;
        rgb[i] = PAL_R[idx]! * lr;
        rgb[i + 1] = PAL_G[idx]! * lg;
        rgb[i + 2] = PAL_B[idx]! * lb;
      }
    }
  }
}

/** Tiles walked per walk-cycle frame. */
export const WALK_FRAME_DIST = 0.35;

/** Ticks the fire frame shows after an enemy shot or bite (R12j). */
export const ENEMY_FIRE_FRAME_TICKS = 6;

/** Ticks per death stage (about 0.13 s); the last stage is held (R12j). */
export const DEATH_FRAME_TICKS = 8;

/**
 * Sprites for all enemies, each from the set of its kind (R15a-2). Frame priority (R12j), first match wins:
 * 1. dead: death stage `floor((tick - deathTick) / DEATH_FRAME_TICKS)`, the last stage held;
 * 2. a shot or bite at most ENEMY_FIRE_FRAME_TICKS ticks ago: the fire frame, also after the enemy returned to chase;
 * 3. attack: the aim frame;
 * 4. pain: the pain frame;
 * 5. otherwise a walk frame chosen by the distance walked when the enemy moved this tick (frames 1..n-1 of the view),
 *    or the standing frame 0.
 * Shoot, pain and death frames are drawn from the front and never mirrored.
 * Once the player is dead (`world.status`, the frozen world under the death camera) steps 2 and 3 are skipped: nobody
 * keeps firing, aiming or biting at a dead hero (18d fix 1).
 */
export function enemySpriteDraws(world: World, cam: Camera, art: SpriteArt): SpriteDraw[] {
  const out: SpriteDraw[] = [];
  const heroDead = world.status === 'dead';
  for (const e of world.enemies) {
    const own = art[e.kind];
    const set = own ?? art.guard;
    let sprite: Sprite | undefined;
    let mirror = false;
    const sinceShot = world.tick - e.lastShotTick;
    if (e.state === 'dead') {
      const stage = Math.floor(Math.max(0, world.tick - e.deathTick) / DEATH_FRAME_TICKS);
      sprite = set.death[Math.min(set.death.length - 1, stage)];
    } else if (!heroDead && sinceShot >= 0 && sinceShot <= ENEMY_FIRE_FRAME_TICKS) {
      sprite = set.shoot[1];
    } else if (!heroDead && e.state === 'attack') {
      sprite = set.shoot[0];
    } else if (e.state === 'pain') {
      sprite = set.pain;
    } else {
      const v = pickView(e.angle, angleTo(e.pos, cam.pos));
      const frames = set.views[v.view];
      const walking = e.moved && frames.length > 1;
      sprite = frames[walking ? 1 + (Math.floor(e.walk / WALK_FRAME_DIST) % (frames.length - 1)) : 0];
      mirror = v.mirror;
    }
    if (!sprite) continue;
    out.push({ x: e.pos.x, y: e.pos.y, sprite, mirror, scale: own ? ENEMY_SCALE[e.kind] : GUARD_SCALE });
  }
  return out;
}

/** Wall heights per sprite pixel, the same for enemies and items: a 48 px guard is GUARD_SCALE high. */
const SPRITE_PIXEL = GUARD_SCALE / 48;

function pickupScale(kind: PickupKind): number {
  return ITEM_SIZE[kind][1] * SPRITE_PIXEL;
}

/** World height of each pickup's sprite frame in wall heights: its frame height at the pixel size of the enemies. */
export const PICKUP_SCALE: Readonly<Record<PickupKind, number>> = {
  medkit: pickupScale('medkit'),
  ration: pickupScale('ration'),
  ammo: pickupScale('ammo'),
  lmg: pickupScale('lmg'),
  hmg: pickupScale('hmg'),
  brassKey: pickupScale('brassKey'),
  ironKey: pickupScale('ironKey'),
};

/**
 * Lowest light a pickup is drawn with (R15b1-2). Above NOIR.minSprite, so an item in an unlit corner is still a
 * dim, coloured shape the player can find, and far below 1, so it never reads as a light source: it is lit like any
 * sprite, gets fog like any sprite, and casts no glow.
 */
export const PICKUP_MIN_LIGHT = 0.3;

/**
 * One draw per pickup that is not taken, standing on the floor at the pickup position. An enemy's ammo drop
 * (`Pickup.amount`) uses the ammo sprite. Items look the same from every side, so the camera does not matter yet.
 */
export function pickupSpriteDraws(world: World, _cam: Camera, items: ItemArt): SpriteDraw[] {
  const out: SpriteDraw[] = [];
  for (const p of world.pickups) {
    if (p.taken) continue;
    out.push({
      x: p.pos.x,
      y: p.pos.y,
      sprite: items[p.kind],
      mirror: false,
      scale: PICKUP_SCALE[p.kind],
      minLight: PICKUP_MIN_LIGHT,
    });
  }
  return out;
}

function decorScale(kind: DecorSprite): number {
  return decorFrameHeight(kind) * SPRITE_PIXEL;
}

/**
 * World height of each decor kind's frames in wall heights: the frame height at the pixel size of the enemies. All
 * views of a kind have the same height.
 */
export const DECOR_SCALE: Readonly<Record<DecorSprite, number>> = {
  table: decorScale('table'),
  barrel: decorScale('barrel'),
  locker: decorScale('locker'),
  bunk: decorScale('bunk'),
};

/**
 * One draw per decor object of the level, solid or not, standing on the floor at its position (R15b2-2). Decor is a
 * billboard lit like any sprite, with the default NOIR.minSprite floor, so furniture sits in the room's light like
 * the walls and does not stand out the way pickups do. Decor never moves, so it is read from the level source.
 * Table, locker and bunk show their front, side or back by `pickView` from the object's facing (default S) and the
 * angle from the object to the camera, like an enemy, with the side view mirrored on one side (R15b2b-3). The barrel
 * has one view and is never mirrored.
 */
export function decorSpriteDraws(world: World, cam: Camera, decor: DecorArt): SpriteDraw[] {
  const out: SpriteDraw[] = [];
  for (const o of world.level.source.objects) {
    if (o.type !== 'decor') continue;
    let sprite: Sprite;
    let mirror = false;
    if (o.sprite === 'barrel') {
      sprite = decor.barrel;
    } else {
      const v = pickView(FACING_ANGLE[o.facing ?? DEFAULT_DECOR_FACING], angleTo(o, cam.pos));
      sprite = decor[o.sprite][v.view];
      mirror = v.mirror;
    }
    out.push({ x: o.x, y: o.y, sprite, mirror, scale: DECOR_SCALE[o.sprite] });
  }
  return out;
}

/**
 * Every world sprite of a frame in one list, enemies, pickups and decor together, so drawSprites sorts and
 * depth-tests them against each other.
 */
export function worldSpriteDraws(world: World, cam: Camera, art: SpriteArt): SpriteDraw[] {
  const out = enemySpriteDraws(world, cam, art);
  if (art.items) for (const d of pickupSpriteDraws(world, cam, art.items)) out.push(d);
  if (art.decor) for (const d of decorSpriteDraws(world, cam, art.decor)) out.push(d);
  return out;
}

/** Light sampler for world sprites: the floor sample of the shade function at the sprite's feet (R9c). */
export function floorLightSampler(shade: ShadeFn): (x: number, y: number) => [number, number, number] {
  const out = new Float32Array(3);
  return (x, y) => {
    shade(x, y, 0, 0, 0, 1, out);
    return [out[0]!, out[1]!, out[2]!];
  };
}
