import type { Vec2 } from '../core/math';
import { traitsOf } from '../sim/enemyTraits';
import type { SimEvent, World } from '../sim/types';
import { DOG_DYING_SAMPLES, DYING_SAMPLES, loadSamples, type SampleId } from './samples';
import { RECIPES, type SfxId } from './sfx';

export type { SampleId } from './samples';
export type { SfxId } from './sfx';

export interface AudioSink {
  play(id: SfxId, gain: number, pan: number): void;
  /**
   * Plays a recorded sample at playback rate `rate`. While the sample is not decoded (or failed to load) the sink
   * plays the synthesized `fallback` instead.
   */
  playSample(id: SampleId, gain: number, pan: number, rate: number, fallback: SfxId): void;
  loop(id: 'siren', on: boolean): void;
  setVolume(v: number): void;
  /** Creates/resumes the AudioContext; must be called from a user gesture. */
  unlock(): void;
}

/** Distance the player travels per footstep, in tiles. */
export const STEP_DISTANCE = 0.55;
const TELEPORT_JUMP = 1;
/** Footstep gain while the player sneaks (`Player.sneaking`); normal steps play at 1. */
export const SNEAK_STEP_GAIN = 0.4;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Distance attenuation: 1 at the listener, falling off with distance (tiles). */
export function distanceGain(d: number): number {
  return 1 / (1 + 0.15 * d);
}

/** Stereo pan in [-1, 1]; the right vector (-sin a, cos a) is screen right (+y when facing east). */
export function panFor(listener: Vec2, angle: number, src: Vec2): number {
  const dx = src.x - listener.x;
  const dy = src.y - listener.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-6) return 0;
  return clamp((dx * -Math.sin(angle) + dy * Math.cos(angle)) / d, -1, 1);
}

function playAt(sink: AudioSink, world: World, id: SfxId, at: Vec2): void {
  const p = world.player;
  const d = Math.hypot(at.x - p.pos.x, at.y - p.pos.y);
  sink.play(id, distanceGain(d), panFor(p.pos, p.angle, at));
}

/** Playback-rate spread of the recorded death cries, so repeated kills differ. */
export const DYING_RATE_MIN = 0.94;
export const DYING_RATE_MAX = 1.06;

/** Position of the i-th light (world.lights[i] is the i-th `type === 'light'` object of the level). */
function lightPos(world: World, index: number): Vec2 | undefined {
  let i = 0;
  for (const o of world.level.source.objects) {
    if (o.type !== 'light') continue;
    if (i === index) return { x: o.x, y: o.y };
    i++;
  }
  return undefined;
}

/**
 * Mapping from sim events to sink calls. Deterministic except for the choice and playback rate of the recorded
 * death cry, which come from `rand`.
 */
export function routeEvents(events: SimEvent[], world: World, sink: AudioSink, rand: () => number = Math.random): void {
  const player = world.player.pos;
  const enemyPos = (id: number): Vec2 => world.enemies.find((e) => e.id === id)?.pos ?? player;
  for (const e of events) {
    switch (e.t) {
      case 'shot': {
        if (e.by === 'player') {
          playAt(sink, world, e.weapon, e.pos);
        } else {
          const kind = world.enemies.find((en) => en.id === e.by)?.kind;
          // The boss carries a pistol (R16g); a missing enemy sounds like one too.
          const attack = kind && traitsOf(kind)?.attack;
          playAt(sink, world, attack === 'lmg' ? 'enemyRifle' : 'enemyPistol', e.pos);
        }
        break;
      }
      case 'hit':
        if (e.target === 'player') playAt(sink, world, 'hurt', player);
        break;
      case 'door':
        playAt(sink, world, e.open ? 'doorOpen' : 'doorClose', { x: e.x + 0.5, y: e.y + 0.5 });
        break;
      case 'locked':
      case 'exitLocked':
        playAt(sink, world, 'locked', player);
        break;
      case 'pushwall':
        playAt(sink, world, 'pushwall', { x: e.x + 0.5, y: e.y + 0.5 });
        break;
      case 'pickup':
        playAt(sink, world, 'pickup', player);
        break;
      case 'alert':
        playAt(sink, world, 'alert', enemyPos(e.enemy));
        break;
      case 'death': {
        const at = enemyPos(e.enemy);
        const p = world.player;
        // Dead enemies stay in the list; a missing one keeps the human cries.
        const isDog = world.enemies.find((en) => en.id === e.enemy)?.kind === 'dog';
        const set = isDog ? DOG_DYING_SAMPLES : DYING_SAMPLES;
        const id = set[Math.min(set.length - 1, Math.floor(rand() * set.length))]!;
        const rate = DYING_RATE_MIN + rand() * (DYING_RATE_MAX - DYING_RATE_MIN);
        const d = Math.hypot(at.x - p.pos.x, at.y - p.pos.y);
        sink.playSample(id, distanceGain(d), panFor(p.pos, p.angle, at), rate, isDog ? 'bark' : 'death');
        break;
      }
      case 'bark':
        playAt(sink, world, 'bark', enemyPos(e.enemy));
        break;
      case 'alarm':
        sink.loop('siren', true);
        break;
      case 'alarmOff':
        // The player is at the switch, so the clunk plays at the player.
        sink.loop('siren', false);
        playAt(sink, world, 'switch', player);
        break;
      case 'levelComplete':
        playAt(sink, world, 'elevator', player);
        break;
      case 'playerDied':
        playAt(sink, world, 'playerDeath', player);
        break;
      case 'lampBroken': {
        const at = lightPos(world, e.light);
        if (at) playAt(sink, world, 'glass', at);
        break;
      }
      default:
        break; // bossDown, orderChosen: silent
    }
  }
}

/** Player footsteps from distance travelled; the simulation is not involved. */
export function createFootsteps(): { update(world: World, sink: AudioSink): void; reset(): void } {
  let last: Vec2 | null = null;
  let acc = 0;
  return {
    update(world, sink) {
      const pos = world.player.pos;
      if (last) {
        const d = Math.hypot(pos.x - last.x, pos.y - last.y);
        if (d > TELEPORT_JUMP) {
          acc = 0;
        } else {
          acc += d;
          while (acc >= STEP_DISTANCE) {
            acc -= STEP_DISTANCE;
            sink.play('step', world.player.sneaking ? SNEAK_STEP_GAIN : 1, 0);
          }
        }
      }
      last = { x: pos.x, y: pos.y };
    },
    reset() {
      last = null;
      acc = 0;
    },
  };
}

const SIREN_LEVEL = 0.18;

/** Web Audio sink. No AudioContext exists until unlock() (a user gesture). */
export function createWebAudioSink(): AudioSink {
  let ctx: AudioContext | null = null;
  let sfxBus: GainNode | null = null;
  let master: GainNode | null = null;
  let volume = 0.8;
  let wantSiren = false;
  let siren: { gain: GainNode; stop(): void } | null = null;
  const samples = new Map<SampleId, AudioBuffer>();

  function startSiren(c: AudioContext, bus: AudioNode): void {
    const osc = c.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 650;
    const lfo = c.createOscillator();
    lfo.type = 'triangle';
    lfo.frequency.value = 0.6;
    const depth = c.createGain();
    depth.gain.value = 200;
    lfo.connect(depth).connect(osc.frequency);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, c.currentTime);
    gain.gain.linearRampToValueAtTime(SIREN_LEVEL, c.currentTime + 0.2);
    osc.connect(lp).connect(gain).connect(bus);
    osc.start();
    lfo.start();
    siren = {
      gain,
      stop() {
        const t = c.currentTime;
        gain.gain.cancelScheduledValues(t);
        gain.gain.setValueAtTime(gain.gain.value, t);
        gain.gain.linearRampToValueAtTime(0.0001, t + 0.15);
        osc.stop(t + 0.2);
        lfo.stop(t + 0.2);
      },
    };
  }

  function syncSiren(): void {
    if (!ctx || !sfxBus) return;
    if (wantSiren && !siren) startSiren(ctx, sfxBus);
    else if (!wantSiren && siren) {
      siren.stop();
      siren = null;
    }
  }

  /** Per-voice gain and pan in front of the SFX bus; null while locked or for a silent voice. */
  function openVoice(gain: number, pan: number): GainNode | null {
    if (!ctx || !sfxBus || gain <= 0) return null;
    const voice = ctx.createGain();
    voice.gain.value = clamp(gain, 0, 1);
    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(pan, -1, 1);
    voice.connect(panner).connect(sfxBus);
    return voice;
  }

  return {
    unlock() {
      if (typeof AudioContext === 'undefined') return;
      if (!ctx) {
        try {
          ctx = new AudioContext();
        } catch {
          return;
        }
        master = ctx.createGain();
        master.gain.value = volume;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -10;
        comp.ratio.value = 6;
        sfxBus = ctx.createGain();
        sfxBus.connect(master).connect(comp).connect(ctx.destination);
        syncSiren();
        loadSamples(ctx, samples);
      }
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    },
    play(id, gain, pan) {
      const voice = openVoice(gain, pan);
      if (voice && ctx) RECIPES[id](ctx, voice, ctx.currentTime);
    },
    playSample(id, gain, pan, rate, fallback) {
      const voice = openVoice(gain, pan);
      if (!voice || !ctx) return;
      const buf = samples.get(id);
      if (!buf) {
        RECIPES[fallback](ctx, voice, ctx.currentTime);
        return;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = rate;
      src.connect(voice);
      src.start();
    },
    loop(_id, on) {
      wantSiren = on;
      syncSiren();
    },
    setVolume(v) {
      volume = clamp(v, 0, 1);
      if (master) master.gain.value = volume;
    },
  };
}
