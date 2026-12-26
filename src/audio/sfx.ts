import { jitter, noiseBurst, tone, voice, type Formants } from './synth';

export type SfxId =
  | 'knife'
  | 'pistol'
  | 'lmg'
  | 'hmg'
  | 'enemyPistol'
  | 'enemyRifle'
  | 'doorOpen'
  | 'doorClose'
  | 'locked'
  | 'pushwall'
  | 'pickup'
  | 'alert'
  | 'death'
  | 'playerDeath'
  | 'glass'
  | 'bark'
  | 'hurt'
  | 'siren'
  | 'switch'
  | 'step'
  | 'enemyStep'
  | 'pawStep'
  | 'elevator';

/** Schedules one voice into `out` starting at `t0`. Peaks stay well below 1 per recipe. */
export type Recipe = (ctx: BaseAudioContext, out: AudioNode, t0: number) => void;

const VOWEL_A: Formants = [730, 1090, 2440];
const VOWEL_O: Formants = [450, 800, 2600];

/** Death-cry variants ("aaaaoo..."): start pitch, end pitch, length, and the vowels the formants glide between. */
const DEATH_CRIES: readonly { f0: number; f0End: number; dur: number; from: Formants; to: Formants }[] = [
  { f0: 265, f0End: 160, dur: 0.9, from: VOWEL_A, to: VOWEL_O },
  { f0: 228, f0End: 150, dur: 0.75, from: VOWEL_A, to: [400, 760, 2500] },
  { f0: 298, f0End: 170, dur: 1.0, from: [800, 1220, 2500], to: VOWEL_O },
];

export const RECIPES: Record<SfxId, Recipe> = {
  // Swish: band-passed noise sweeping down.
  knife: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.16, peak: 0.35, attack: 0.03, filter: 'bandpass', freq: 3500, freqEnd: 900, q: 1.2 });
  },
  // Sharp crack plus short low thump.
  pistol: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.14, peak: 0.55, filter: 'lowpass', freq: 5000, freqEnd: 700 });
    tone(c, o, t, { dur: 0.1, peak: 0.4, freq: 170, freqEnd: 55 });
  },
  // Lighter, snappier crack, fired in bursts so it must stay short.
  lmg: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.09, peak: 0.5, filter: 'bandpass', freq: 2600, freqEnd: 900, q: 0.8 });
    tone(c, o, t, { dur: 0.08, peak: 0.4, freq: 120, freqEnd: 50 });
  },
  // Heavy boom with a longer tail.
  hmg: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.22, peak: 0.6, filter: 'lowpass', freq: 3000, freqEnd: 250 });
    tone(c, o, t, { dur: 0.2, peak: 0.55, type: 'triangle', freq: 90, freqEnd: 35 });
  },
  // Thinner, higher pistol report.
  enemyPistol: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.12, peak: 0.45, filter: 'bandpass', freq: 3200, freqEnd: 1000, q: 0.7 });
    tone(c, o, t, { dur: 0.08, peak: 0.25, freq: 220, freqEnd: 80 });
  },
  // Rifle: sharp crack with a short echo-like second burst.
  enemyRifle: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.18, peak: 0.5, filter: 'lowpass', freq: 4500, freqEnd: 500 });
    tone(c, o, t, { dur: 0.14, peak: 0.35, freq: 140, freqEnd: 45 });
    noiseBurst(c, o, t, { dur: 0.2, peak: 0.1, filter: 'lowpass', freq: 900, delay: 0.09 });
  },
  // Heavy metal slide: low-passed noise rising, with low rumble, ~0.5 s.
  doorOpen: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.5, peak: 0.3, attack: 0.15, filter: 'bandpass', freq: 400, freqEnd: 1100, q: 2 });
    tone(c, o, t, { dur: 0.5, peak: 0.25, type: 'sawtooth', freq: 45, freqEnd: 70, attack: 0.2, lowpass: 200 });
  },
  // Slide then a solid clunk.
  doorClose: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.4, peak: 0.28, attack: 0.1, filter: 'bandpass', freq: 1100, freqEnd: 400, q: 2 });
    tone(c, o, t, { dur: 0.4, peak: 0.2, type: 'sawtooth', freq: 70, freqEnd: 45, attack: 0.1, lowpass: 200 });
    tone(c, o, t, { dur: 0.18, peak: 0.55, freq: 95, freqEnd: 40, delay: 0.38 });
    noiseBurst(c, o, t, { dur: 0.1, peak: 0.35, filter: 'lowpass', freq: 1500, delay: 0.38 });
  },
  // Dry rattle then a clunk.
  locked: (c, o, t) => {
    for (let i = 0; i < 3; i++) {
      noiseBurst(c, o, t, { dur: 0.04, peak: 0.3, filter: 'bandpass', freq: 1800 * jitter(0.1), q: 3, delay: i * 0.05 });
    }
    tone(c, o, t, { dur: 0.1, peak: 0.4, type: 'square', freq: 130, freqEnd: 80, delay: 0.16, lowpass: 600 });
  },
  // Long stone grind, ~1 s.
  pushwall: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 1.0, peak: 0.4, attack: 0.15, filter: 'lowpass', freq: 500, freqEnd: 250, q: 1.5 });
    noiseBurst(c, o, t, { dur: 1.0, peak: 0.12, attack: 0.3, filter: 'bandpass', freq: 1400, q: 4 });
    tone(c, o, t, { dur: 1.0, peak: 0.25, type: 'triangle', freq: 38, freqEnd: 32, attack: 0.2 });
  },
  // Two quick rising chimes.
  pickup: (c, o, t) => {
    tone(c, o, t, { dur: 0.1, peak: 0.25, type: 'triangle', freq: 660 });
    tone(c, o, t, { dur: 0.16, peak: 0.25, type: 'triangle', freq: 990, delay: 0.08 });
  },
  // Short sharp shout: harsh rising tone with noise.
  alert: (c, o, t) => {
    tone(c, o, t, { dur: 0.22, peak: 0.28, type: 'sawtooth', freq: 280, freqEnd: 420, lowpass: 1500 });
    noiseBurst(c, o, t, { dur: 0.2, peak: 0.12, filter: 'bandpass', freq: 1200, q: 1 });
  },
  // Vocal death cry "aaaaoo...": breathy onset, formant voice falling in pitch, gurgling tail. One of three variants.
  // Enemy deaths normally play a recorded sample; this is the fallback while the samples are not decoded.
  death: (c, o, t) => {
    const v = DEATH_CRIES[Math.floor(Math.random() * DEATH_CRIES.length)]!;
    const dur = v.dur * jitter(0.08);
    const p = jitter(0.05);
    noiseBurst(c, o, t, { dur: 0.09, peak: 0.16, filter: 'bandpass', freq: 1800, q: 0.8 });
    voice(c, o, t, { dur, peak: 0.42, f0: v.f0 * p, f0End: v.f0End * p, from: v.from, to: v.to, gurgle: 0.6 });
  },
  // The hero's own death: a short, lower grunt "ugh", clearly not one of the enemy cries.
  playerDeath: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.07, peak: 0.14, filter: 'bandpass', freq: 1500, q: 0.8 });
    voice(c, o, t, { dur: 0.4, peak: 0.42, f0: 200 * jitter(0.04), f0End: 150, from: [600, 1000, 2400], to: [380, 760, 2400], gurgle: 0.3 });
  },
  // Glass shatter: a bright crack, a hiss of falling shards, and a handful of random high tinkles (~0.5 s).
  glass: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.07, peak: 0.5, filter: 'highpass', freq: 4500, q: 0.7 });
    noiseBurst(c, o, t, { dur: 0.45, peak: 0.16, attack: 0.01, filter: 'highpass', freq: 3000, freqEnd: 7000, q: 0.7 });
    const n = 6 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const delay = 0.015 + Math.random() * 0.38;
      tone(c, o, t, { dur: 0.04 + Math.random() * 0.09, peak: 0.07 + Math.random() * 0.06, freq: 2600 + Math.random() * 4400, delay });
    }
  },
  // Dog bark: two quick formant-ish bursts.
  bark: (c, o, t) => {
    for (let i = 0; i < 2; i++) {
      tone(c, o, t, { dur: 0.11, peak: 0.28, type: 'sawtooth', freq: 420, freqEnd: 240, lowpass: 1200, delay: i * 0.16 });
      noiseBurst(c, o, t, { dur: 0.09, peak: 0.15, filter: 'bandpass', freq: 900, q: 1.5, delay: i * 0.16 });
    }
  },
  // Dull impact with a low grunt.
  hurt: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.12, peak: 0.4, filter: 'lowpass', freq: 900 });
    tone(c, o, t, { dur: 0.2, peak: 0.35, type: 'sawtooth', freq: 190, freqEnd: 100, lowpass: 700 });
  },
  // The siren is a loop voice owned by the sink; this one-shot is a short wail for completeness.
  siren: (c, o, t) => {
    tone(c, o, t, { dur: 0.8, peak: 0.15, type: 'sawtooth', freq: 500, freqEnd: 800, lowpass: 2000, attack: 0.1 });
  },
  // Alarm lever thrown: a bright metal snap, then the lever's clunk against its stop with a faint ring (~0.2 s).
  // Fixed pitches only (no glides), sine and triangle, nothing below 150 Hz.
  switch: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.03, peak: 0.32, filter: 'bandpass', freq: 3400, q: 4 });
    tone(c, o, t, { dur: 0.05, peak: 0.07, freq: 2100 });
    noiseBurst(c, o, t, { dur: 0.09, peak: 0.4, filter: 'lowpass', freq: 1300, q: 0.8, delay: 0.07 });
    tone(c, o, t, { dur: 0.11, peak: 0.28, type: 'triangle', freq: 180, delay: 0.07 });
    tone(c, o, t, { dur: 0.14, peak: 0.06, freq: 1320, delay: 0.07 });
  },
  // Soft boot-on-concrete thud, varied per step (+-8% pitch, +-15% gain). Kept quiet.
  step: (c, o, t) => {
    const p = jitter(0.08);
    const g = jitter(0.15);
    noiseBurst(c, o, t, { dur: 0.07, peak: 0.12 * g, filter: 'lowpass', freq: 700 * p, q: 0.5 });
    tone(c, o, t, { dur: 0.09, peak: 0.16 * g, freq: 85 * p, freqEnd: 50 * p });
  },
  // Enemy's nailed boot on concrete, harder and drier than the player's own step: a bright heel crack with a short
  // knock, then the lighter sole 45 ms later. Fixed pitches only (no glides), nothing below 150 Hz; varied per step
  // like the player's.
  enemyStep: (c, o, t) => {
    const p = jitter(0.08);
    const g = jitter(0.15);
    noiseBurst(c, o, t, { dur: 0.035, peak: 0.3 * g, attack: 0.001, filter: 'bandpass', freq: 2200 * p, q: 1 });
    tone(c, o, t, { dur: 0.045, peak: 0.12 * g, type: 'triangle', freq: 190 * p, attack: 0.002 });
    noiseBurst(c, o, t, { dur: 0.03, peak: 0.14 * g, attack: 0.001, filter: 'bandpass', freq: 1500 * p, q: 1, delay: 0.045 });
  },
  // Dog's paw: two quick light claw clicks, no thud.
  pawStep: (c, o, t) => {
    const p = jitter(0.1);
    const g = jitter(0.2);
    noiseBurst(c, o, t, { dur: 0.014, peak: 0.3 * g, attack: 0.001, filter: 'bandpass', freq: 3800 * p, q: 1.5 });
    noiseBurst(c, o, t, { dur: 0.012, peak: 0.2 * g, attack: 0.001, filter: 'bandpass', freq: 4600 * p, q: 1.5, delay: 0.028 });
  },
  // Elevator: latch clank with an inharmonic metallic ring, a gate clank, a steady
  // motor/cable whirr (no pitch glide), then an arrival ding.
  elevator: (c, o, t) => {
    noiseBurst(c, o, t, { dur: 0.06, peak: 0.35, filter: 'bandpass', freq: 2600, q: 5 });
    tone(c, o, t, { dur: 0.35, peak: 0.12, freq: 523 });
    tone(c, o, t, { dur: 0.25, peak: 0.08, freq: 1307 });
    tone(c, o, t, { dur: 0.18, peak: 0.05, freq: 2210 });
    noiseBurst(c, o, t, { dur: 0.05, peak: 0.25, filter: 'bandpass', freq: 1900, q: 6, delay: 0.14 });
    tone(c, o, t, { dur: 0.25, peak: 0.08, freq: 698, delay: 0.14 });
    noiseBurst(c, o, t, { dur: 0.9, peak: 0.1, attack: 0.25, filter: 'bandpass', freq: 750, q: 3, delay: 0.25 });
    tone(c, o, t, { dur: 0.9, peak: 0.05, type: 'triangle', freq: 330, attack: 0.25, delay: 0.25, lowpass: 900 });
    tone(c, o, t, { dur: 0.7, peak: 0.16, freq: 1046, delay: 1.1 });
    tone(c, o, t, { dur: 0.5, peak: 0.06, freq: 2637, delay: 1.1 });
  },
};
