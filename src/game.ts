import { createGameLoop } from './platform/loop';
import { createInput } from './platform/input';
import { computeViewport } from './platform/viewport';
import { CanvasRenderer } from './render/canvasRenderer';
import { HitConfirm } from './render/crosshair';
import { deathCam } from './render/deathCam';
import type { Framebuffer } from './render/framebuffer';
import { SCREEN_H, SCREEN_W } from './render/framebuffer';
import { WinceTracker } from './render/hud';
import { FlashTracker } from './render/lighting';
import { MessageTracker } from './render/messages';
import { drawFrameTime, drawScreen, drawTacticsHeader, type ScreenInfo } from './render/screens';
import { createFootsteps, createWebAudioSink, routeEvents } from './audio/audioSystem';
import { createEnemySteps } from './audio/enemySteps';
import { CAMPAIGN } from './level/levels';
import { devLevelsFromSearch } from './dev/level';
import { loadoutFromSearch } from './dev/loadout';
import { abArms, devCheat, devFlags, giveAll, sessionStoreFor, smoothFrameMs, toggleGod } from './game/dev';
import {
  FROZEN_SCREENS,
  framesShown,
  lockGranted,
  loopChange,
  screenChange,
  shouldPrepare,
  type Effect,
} from './game/flow';
import { loadOptions, saveOptions, type Options } from './game/options';
import { leavePlay, progress } from './game/progress';
import { loadSave } from './game/save';
import { createSession, type Session } from './game/session';
import { createTacticsHost } from './game/tactics';
import { browserStore, memoryStore } from './platform/storage';
import { squads } from './sim/ai/tactics';
import { DEFAULT_LOADOUT, step, takeEvents } from './sim/world';
import { PromptAssigner } from './tactics/ab';
import { TacticsAdvisor } from './tactics/advisor';
import { httpClient } from './tactics/client';
import { TacticsLog, type DecisionLogEntry } from './tactics/log';
import {
  TelemetryRecorder,
  createTelemetry,
  endRunOnPageHide,
  statusMessage,
  telemetrySessionId,
} from './tactics/telemetry';
import { initialUi, uiKey, uiPointer, type UiResult, type UiState } from './ui/menu';
import { summaryRows } from './ui/summary';
import { TEXT } from './ui/text';

const canvas = document.getElementById('game') as HTMLCanvasElement | null;
if (!canvas) throw new Error('#game canvas not found');

/** `?level=boss` plays the boss arena alone (Task 16), `?level=2` to `7` one campaign level; both go with `?give=all`. */
const DEV_LEVELS = devLevelsFromSearch(window.location.search);
/** Levels in play order: the campaign (level 1, Gatehouse), or the one level of `?level=`. */
const LEVELS = DEV_LEVELS ?? CAMPAIGN;
/** `?give=all` starts (and restarts) with every weapon and full ammo. */
const requested = loadoutFromSearch(window.location.search);
const DEV_LOADOUT = requested === DEFAULT_LOADOUT ? undefined : requested;
/** `?dev` (any value but `sprites`, which main.ts sends to the sprite sheet). */
const DEV = devFlags(window.location.search).enabled;

document.body.style.cssText = 'margin:0;background:#000;overflow:hidden;';
canvas.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);image-rendering:pixelated;';

function resize(): void {
  const v = computeViewport(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  canvas!.style.width = `${v.cssW}px`;
  canvas!.style.height = `${v.cssH}px`;
}
window.addEventListener('resize', resize);
resize();

// Options live in the real store, always. A `?give=all`, `?level=boss`, `?level=2` to `7` or `?dev` session saves to
// (and Continue reads from) a store that lives as long as the page, so neither a dev loadout nor a dev level reaches the
// player's autosave, and a dev level never starts from it.
const store = browserStore();
const sessionStore = sessionStoreFor(
  { loadout: DEV_LOADOUT !== undefined, levels: DEV_LEVELS !== undefined, dev: DEV },
  store,
  memoryStore(),
);

const input = createInput(canvas);
const renderer = new CanvasRenderer(canvas);
const sink = createWebAudioSink();
const footsteps = createFootsteps();
const enemySteps = createEnemySteps();
let flashes = new FlashTracker();
let hits = new HitConfirm();
let messages = new MessageTracker();
let wince = new WinceTracker();
/** Render time of the last frame: the clock messages and the wince run on (the sim step has none of its own). */
let renderTime = 0;
/** The play-through; created by New Game or Continue, dropped by Quit to title and at the end of the episode. */
let session: Session | null = null;
/** Set when a screen over a frozen frame opens: the next frame renders the world once more under it. */
let freezeNext = false;
/** Frames drawn since the current screen opened (`framesShown`). */
let screenFrames = 0;
/** Clock time (seconds, the render clock) Dąb's death was seen; drives the death camera. Null while alive. */
let deathAt: number | null = null;
/** Dev (F3): show the frame time, smoothed over the rendered frames. */
let showFrameTime = false;
let frameMs = 0;
let lastFrameSec = 0;
/** Dev (F4): show the one-line tactical AI status. */
let showTacticsLog = false;

/** Seconds on the clock the render time uses, for input event times. */
const now = (): number => performance.now() / 1000;
const atBoot = progress(LEVELS, sessionStore, session);
let ui: UiState = initialUi(loadOptions(store), atBoot.hasSave, now(), atBoot.runs);
/**
 * Tactical AI: squad advice from the local decision server. With the option Off (the default) the advisor is never
 * enabled, so nothing touches the network; the same in dev sessions.
 */
const tacticsLog = new TacticsLog();
const logDecision = (e: DecisionLogEntry): void => {
  tacticsLog.record(e);
  if (DEV) console.debug('[tactics]', e);
};
const client = httpClient();
/** `?dev` only: the prompt versions squads are split between (`?ab=`), v1 alone by default. */
const ARMS = DEV ? abArms(window.location.search) : [];
const tactics = createTacticsHost(
  new TacticsAdvisor(client, logDecision, {}, DEV ? new PromptAssigner(ARMS, Math.random) : undefined),
);
/**
 * `?dev` only: telemetry on the BroadcastChannel 'wolfsschanze-tactics' and, while the advisor is connected, to the
 * server's run log: decisions, their outcomes, enemy lifetimes, one summary per run, and the status once a second.
 */
const telemetry = DEV
  ? createTelemetry({
      channel: new BroadcastChannel('wolfsschanze-tactics'),
      client,
      status: () => tactics.status(),
      session: telemetrySessionId(),
    })
  : null;
const recorder = telemetry ? new TelemetryRecorder(telemetry) : null;
if (recorder) endRunOnPageHide(window, recorder);
/** Bumped with every level change, like the tactics host's advisor epoch, so decision ids match the advisor's. */
let levelEpoch = 0;
/** Set by readCommand, which the loop calls once per frame right before the frame's first sim step. */
let firstStepOfFrame = false;

function applyOptions(o: Options): void {
  renderer.gamma = o.gamma;
  sink.setVolume(o.volume);
  tactics.setEnabled(o.tacticalAi === true);
}
applyOptions(ui.options);

const locked = (): boolean => document.pointerLockElement === canvas;

/**
 * Asks for the pointer lock. It can throw or reject (no user activation, Esc is not one, or Chrome's ~1 s refusal after
 * the user left the lock); playing then stays unlocked, shows "Click to play", and a click asks again.
 */
function requestLock(): void {
  if (locked()) return;
  try {
    const r = canvas!.requestPointerLock() as unknown;
    if (r instanceof Promise) r.catch(() => undefined);
  } catch {
    // Refused: see above.
  }
}

/** Fresh per-level render and audio state, on every level change (restart, next level, new game, continue, quit). */
function resetLevelState(): void {
  flashes = new FlashTracker();
  hits = new HitConfirm();
  messages = new MessageTracker();
  wince = new WinceTracker();
  sink.loop('siren', false);
  footsteps.reset();
  enemySteps.reset();
  deathAt = null;
  tactics.levelChanged();
  recorder?.endRun('abandoned');
  recorder?.startLevel(++levelEpoch);
}

/** Runs effects from `screenChange` or `lockGranted`, in order. */
function run(effects: readonly Effect[]): void {
  for (const e of effects) {
    switch (e) {
      case 'newSession':
      case 'continueSession': {
        const from = e === 'continueSession' ? loadSave(sessionStore, LEVELS.length) : null;
        session = createSession(LEVELS, sessionStore, from, 1, { devLoadout: DEV_LOADOUT });
        break;
      }
      case 'dropSession':
        session = null;
        break;
      case 'restartLevel':
        session?.restartLevel();
        break;
      case 'nextLevel':
        session?.nextLevel();
        break;
      case 'resetLevel':
        resetLevelState();
        break;
      case 'applyOptions':
        applyOptions(ui.options);
        saveOptions(store, ui.options);
        break;
      case 'refreshSave':
        ui = { ...ui, ...progress(LEVELS, sessionStore, session) };
        break;
      case 'blur':
        input.onBlur();
        break;
      case 'freeze':
        freezeNext = true;
        break;
      case 'requestLock':
        requestLock();
        break;
      case 'exitLock':
        if (locked()) document.exitPointerLock();
        break;
      case 'muteLoops':
        sink.loop('siren', false);
        break;
      case 'resumeLoops':
        sink.loop('siren', session?.world.alarm.active === true);
        break;
    }
  }
}

/** Applies an input's result: the new state, then the effects `screenChange` and `loopChange` decide for it. */
function apply(r: UiResult): void {
  const prev = ui.screen;
  ui = r.ui;
  screenFrames = framesShown(screenFrames, prev, ui.screen);
  run([...screenChange(prev, ui.screen, r.action), ...loopChange(prev, ui.screen)]);
}

/**
 * The screen `ev` leads to from playing, at once (lock lost, blur, death, the elevator). Death starts the death camera;
 * its screen counts as appeared only when the camera is done (`leavePlay`).
 */
function leavePlaying(ev: 'esc' | 'died' | 'levelComplete'): void {
  if (ui.screen !== 'playing') return;
  const t = now();
  if (ev === 'died') deathAt = t;
  if (ev !== 'esc') recorder?.endRun(ev === 'died' ? 'died' : 'complete');
  apply({ ui: leavePlay(ui, ev, t, progress(LEVELS, sessionStore, session)), action: null });
}

/** Mouse position in framebuffer pixels. */
function fbPoint(e: MouseEvent): [number, number] {
  const r = canvas!.getBoundingClientRect();
  return [Math.floor(((e.clientX - r.left) * SCREEN_W) / r.width), Math.floor(((e.clientY - r.top) * SCREEN_H) / r.height)];
}

/**
 * Dev cheats (`devCheat`: F1-F4, only with `?dev`): F1 every weapon and full ammo, F2 god mode on/off (both confirmed
 * by a message, both need a session), F3 the frame-time readout, F4 the one-line tactical AI status. Returns true for a
 * cheat key, which then reaches neither the screens nor the browser.
 */
function devKey(e: KeyboardEvent): boolean {
  const cheat = devCheat(e.code, DEV);
  if (!cheat) return false;
  e.preventDefault();
  if (e.repeat) return true;
  const player = session?.world.player;
  if (cheat === 'frameTime') showFrameTime = !showFrameTime;
  else if (cheat === 'tacticsLog') showTacticsLog = !showTacticsLog;
  else if (player && cheat === 'giveAll') {
    giveAll(player);
    messages.show(TEXT.devAllWeapons, renderTime);
  } else if (player) messages.show(toggleGod(player) ? TEXT.devGodOn : TEXT.devGodOff, renderTime);
  return true;
}

// These listeners sit on window and are added after createInput, so the game input sees each event first and a
// screen change to or from playing (input.onBlur) clears whatever it took from the key or click that caused it.
window.addEventListener('keydown', (e) => {
  sink.unlock();
  if (devKey(e)) return;
  if (ui.screen === 'playing' && locked()) return;
  apply(uiKey(ui, e.code, e.repeat, now()));
});
window.addEventListener('mousemove', (e) => {
  if (!locked()) apply(uiPointer(ui, ...fbPoint(e), false, now()));
});
window.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  sink.unlock();
  if (ui.screen === 'playing' && locked()) return;
  apply(uiPointer(ui, ...fbPoint(e), true, now()));
});
document.addEventListener('pointerlockchange', () => {
  if (!locked()) leavePlaying('esc');
  else run(lockGranted(ui.screen));
});
window.addEventListener('blur', () => leavePlaying('esc'));

/** Screen extras: the summary's level name and rows, the Tactical AI status on the options screen. */
function screenInfo(): ScreenInfo {
  if (ui.screen === 'options') return { tactics: tactics.status() };
  if (ui.screen !== 'summary' || !session) return {};
  const world = session.world;
  return { summary: { name: world.level.source.name, rows: summaryRows(world.stats, session.levelTimeSec) } };
}
const drawDev = (fb: Framebuffer): void => {
  if (showFrameTime) drawFrameTime(fb, frameMs);
  if (DEV && showTacticsLog) {
    const fighting = session ? squads(session.world).length : 0;
    drawTacticsHeader(fb, { status: tactics.status(), squads: fighting, total: tacticsLog.total });
  }
};
const drawUi = (fb: Framebuffer): void => {
  drawScreen(fb, ui, screenInfo());
  drawDev(fb);
};

const loop = createGameLoop({
  readCommand: () => {
    firstStepOfFrame = true;
    return input.consumeCommand(ui.options.sensitivity);
  },
  step: (cmd) => {
    // Squad advice rides only on the first step of a frame, like the frame's other one-shot fields.
    const first = firstStepOfFrame;
    firstStepOfFrame = false;
    if (!session) return;
    const world = session.world;
    if (world.status === 'playing') {
      step(world, first ? tactics.withAdvice(cmd, world) : cmd);
      const events = takeEvents(world);
      flashes.trackFlashes(events, world.tick);
      hits.track(events);
      messages.track(events, renderTime);
      wince.track(events, renderTime);
      routeEvents(events, world, sink);
      const chosen = tacticsLog.track(events);
      recorder?.afterStep(events, world, chosen);
      footsteps.update(world, sink);
      enemySteps.update(world, sink);
      tactics.afterStep(world);
    }
    if (world.status !== 'playing') leavePlaying(world.status === 'dead' ? 'died' : 'levelComplete');
  },
  render: (_alpha, t) => {
    renderTime = t;
    if (lastFrameSec > 0) frameMs = smoothFrameMs(frameMs, (t - lastFrameSec) * 1000);
    lastFrameSec = t;
    const s = ui.screen;
    const world = session?.world;
    const overFrame = FROZEN_SCREENS.includes(s) || (s === 'options' && ui.optionsFrom === 'paused');
    if (world && s === 'dead' && deathAt !== null) {
      // Death camera: the world as it was at death (the sim no longer steps), drawn every frame from the falling eye,
      // with lamp flicker and the alarm pulse on render time; no hit marks or messages (renderView drops the muzzle
      // flashes and every firing frame). The death screen draws its text over it once the camera is done.
      const cam = deathCam(t - deathAt);
      const overlay = (fb: Framebuffer): void => {
        drawScreen(fb, ui, { deathCam: cam });
        drawDev(fb);
      };
      renderer.render(world, t, flashes.activeDynLights(world.tick), null, null, false, overlay, cam);
      freezeNext = false;
    } else if (world && (s === 'playing' || (freezeNext && overFrame))) {
      // Live play; without the lock the same frame with its click-to-play line. Right after play stops, one last world
      // frame (the death, the elevator) becomes the frozen frame under the screen.
      const overlay = s === 'playing' && locked() ? drawDev : drawUi;
      renderer.render(world, t, flashes.activeDynLights(world.tick), hits.sample(t), messages, wince.active(t), overlay);
      freezeNext = false;
    } else renderer.present(drawUi, overFrame);
    screenFrames++;
    // After the page is drawn, so nothing the bake does can keep it off the screen.
    if (session && shouldPrepare(ui, screenFrames)) renderer.prepare(session.world.level);
  },
  isPaused: () => !(session && ui.screen === 'playing' && locked()),
});
loop.start();

if (telemetry) {
  // Every second, on menus too (zeros without a session).
  setInterval(() => {
    telemetry.send(statusMessage(session?.world ?? null, tactics.status(), ARMS, telemetry.postErrors()));
  }, 1000);
}
