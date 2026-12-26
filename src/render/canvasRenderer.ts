import { FP_H, buildFpWeapons } from '../art/fpWeapons';
import type { FpWeaponArt } from '../art/fpWeapons';
import { buildDecor } from '../art/decor';
import { buildEnemyArt } from '../art/enemies';
import { buildItems } from '../art/items';
import type { ParsedLevel } from '../level/parse';
import type { World } from '../sim/types';
import type { Baked } from './bake';
import { BakeCache } from './bakeCache';
import { drawCrosshair } from './crosshair';
import type { HitMark } from './crosshair';
import { darkenView, rollView } from './deathCam';
import type { DeathCam } from './deathCam';
import { drawLampFixtures } from './fixtures';
import { SCREEN_H, SCREEN_W, createFramebuffer } from './framebuffer';
import type { Framebuffer } from './framebuffer';
import { applyFogPass, drawLampGlows, frameLights, makeShade, scatterLights } from './lighting';
import type { DynLight } from './lighting';
import { drawHud, portraitGaze } from './hud';
import type { MessageTracker } from './messages';
import { postProcess } from './post';
import { cameraFromPlayer, drawWorldGeometry } from './raycast';
import { drawSprites, floorLightSampler, worldSpriteDraws } from './sprites';
import type { SpriteArt } from './sprites';
import { buildTextures } from './textures';
import { FP_SCALE, WeaponBob, drawWeaponView } from './weaponView';

export interface Renderer {
  render(
    world: World,
    timeSec: number,
    dyn?: readonly DynLight[],
    hit?: HitMark | null,
    messages?: MessageTracker | null,
    wince?: boolean,
    overlay?: (fb: Framebuffer) => void,
    death?: DeathCam | null,
  ): void;
  /** Shows `draw` over the last world frame (`frozen`) or over a frame `draw` clears itself. */
  present(draw: (fb: Framebuffer) => void, frozen: boolean): void;
}

/** First-person weapon for renderView: its sprites and the renderer-owned bob state. */
export interface WeaponViewInput {
  art: FpWeaponArt;
  bob: WeaponBob;
}

/** Crosshair for renderView: the hit confirm to show on it, if any. */
export interface CrosshairInput {
  hit: HitMark | null;
}

/** Screen pixels the weapon slides down when the death camera's weaponDrop reaches 1: its whole height. */
const WEAPON_DROP_PX = FP_H * FP_SCALE;
/** Dynamic lights under the death camera: none. */
const NO_DYN: readonly DynLight[] = [];

/**
 * The world part of a frame: geometry+shading -> sprites (enemies, pickups and decor in one list) -> lamp fixtures -> fog -> lamp glows -> weapon view -> tonemap/dither/pack
 * -> crosshair (view rows only). Without `weapon` no weapon is drawn; without `crosshair` no crosshair.
 * With `death` (the death camera, Task 18d) the eye is at `death.z`, `dyn` is ignored (no muzzle-flash light on a
 * frozen tick), the weapon slides down by `death.weaponDrop` of its height (none once it is 1), no crosshair is drawn,
 * and the packed view rows are rolled and darkened last.
 */
export function renderView(
  fb: Framebuffer,
  world: World,
  tex: ReturnType<typeof buildTextures>,
  baked: Baked,
  timeSec: number,
  dyn: readonly DynLight[],
  gamma: number,
  art: SpriteArt,
  weapon?: WeaponViewInput,
  crosshair?: CrosshairInput,
  death?: DeathCam,
): void {
  const shade = makeShade(world, baked, death ? NO_DYN : dyn, timeSec);
  const cam = cameraFromPlayer(world.player);
  if (death) cam.z = death.z;
  drawWorldGeometry(fb, world, tex, shade, cam);
  const sampleLight = floorLightSampler(shade);
  drawSprites(fb, worldSpriteDraws(world, cam, art), cam, sampleLight);
  const frame = frameLights(world, baked, timeSec);
  drawLampFixtures(fb, cam, baked.lights, frame, sampleLight);
  applyFogPass(fb, cam, scatterLights(cam, baked, frame, world.level.width));
  drawLampGlows(fb, cam, frame);
  const drop = death?.weaponDrop ?? 0;
  if (weapon && drop < 1) {
    const { pos } = world.player;
    const bob = weapon.bob.update(pos.x, pos.y, timeSec);
    const sway = drop > 0 ? { dx: bob.dx, dy: bob.dy + drop * WEAPON_DROP_PX } : bob;
    drawWeaponView(fb, world, weapon.art, sampleLight(pos.x, pos.y), sway);
  }
  postProcess(fb, gamma);
  // After the pack: drawn straight into the output for the weapon in hand, so it stays crisp.
  if (crosshair && !death) drawCrosshair(fb, world.player.current, crosshair.hit);
  if (death) {
    rollView(fb, death.roll);
    darkenView(fb, death.dark);
  }
}

export class CanvasRenderer implements Renderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly fb: Framebuffer;
  private readonly tex = buildTextures(1);
  private readonly art: SpriteArt = { ...buildEnemyArt(), items: buildItems(), decor: buildDecor() };
  private readonly weapon: WeaponViewInput = { art: buildFpWeapons(), bob: new WeaponBob() };
  private readonly image: ImageData;
  /** The last world frame without its overlay, for the screens drawn over a frozen frame. */
  private readonly frozen: Uint32Array;
  private readonly bakes = new BakeCache();
  /** Brightness exponent for postProcess (1 = neutral); the Brightness option sets it. */
  gamma = 1;
  /** Draws the crosshair (and its hit confirm) when true; an options toggle sets it later. */
  crosshair = true;
  /** Reused every frame, so render allocates nothing for the crosshair. */
  private readonly crosshairInput: CrosshairInput = { hit: null };

  constructor(canvas: HTMLCanvasElement) {
    canvas.width = SCREEN_W;
    canvas.height = SCREEN_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas not supported');
    ctx.imageSmoothingEnabled = false;
    this.ctx = ctx;
    this.fb = createFramebuffer(SCREEN_W, SCREEN_H);
    const bytes = new Uint8ClampedArray(
      this.fb.out.buffer as ArrayBuffer,
      this.fb.out.byteOffset,
      this.fb.out.byteLength,
    );
    this.image = new ImageData(bytes, SCREEN_W, SCREEN_H);
    this.frozen = new Uint32Array(this.fb.out.length);
  }

  /**
   * Bakes the lighting of `level` now, so its first world frame does not wait for it (level 1 takes tens of ms). Cheap
   * once baked; a level never prepared is baked by its first `render`.
   */
  prepare(level: ParsedLevel): void {
    this.bakes.prepare(level);
  }

  /**
   * The view, then the HUD and the current message, both in fixed colours straight into the packed output. `wince`
   * shows the portrait's wince frame (the player was just hit); his glances follow `timeSec`. The frame is kept for `present`, then `overlay` (a
   * screen line, the dev frame time) is drawn over it. `death` is the death camera's pose while Dąb is dead: no
   * crosshair then.
   */
  render(
    world: World,
    timeSec: number,
    dyn: readonly DynLight[] = [],
    hit: HitMark | null = null,
    messages: MessageTracker | null = null,
    wince = false,
    overlay?: (fb: Framebuffer) => void,
    death: DeathCam | null = null,
  ): void {
    const { fb } = this;
    this.crosshairInput.hit = hit;
    const crosshair = this.crosshair && !death ? this.crosshairInput : undefined;
    const baked = this.bakes.get(world.level);
    renderView(fb, world, this.tex, baked, timeSec, dyn, this.gamma, this.art, this.weapon, crosshair, death ?? undefined);
    drawHud(fb, world.player, wince, portraitGaze(timeSec));
    messages?.draw(fb, timeSec);
    this.frozen.set(fb.out);
    overlay?.(fb);
    this.ctx.putImageData(this.image, 0, 0);
  }

  present(draw: (fb: Framebuffer) => void, frozen: boolean): void {
    if (frozen) this.fb.out.set(this.frozen);
    draw(this.fb);
    this.ctx.putImageData(this.image, 0, 0);
  }
}
