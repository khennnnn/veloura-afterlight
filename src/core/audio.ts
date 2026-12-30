// VELOURA: AFTERLIGHT — procedural audio engine (Vòng E).
//
// Everything here is synthesized live with WebAudio: no audio files, no
// sampled/copyrighted material, no external assets. The AudioContext is
// created ONLY from resume()/unlock(), which Game/main call from real user
// gestures (start buttons, sliders, interact key) — constructing this class,
// calling update(), or firing one-shots before that first gesture never
// creates a context and never makes sound (no autoplay).
//
// Voice chat ducking consumes ONLY two booleans (local/remote speaking) that
// VoiceChat already computes for its UI. This module never receives, records,
// analyses or stores conversation audio.

export type Vec3Like = { x: number; y: number; z: number };
export type MusicState = 'menu' | 'explore' | 'night' | 'mission' | 'activity' | 'tension';
export type DistrictKind = 'city' | 'market' | 'sea' | 'mountain' | 'port' | 'rural' | 'unknown';
export type SurfaceKind = 'concrete' | 'asphalt' | 'grass' | 'sand' | 'wood' | 'water' | 'indoor' | 'dirt';
export type UiCue = 'click' | 'hover' | 'back' | 'confirm' | 'error' | 'notify' | 'quest' | 'coin';
export type CinematicKind = 'intro' | 'outro';

export interface AudioSettings {
  master: number;   // 0..1
  music: number;    // 0..1
  sfx: number;      // 0..1
  ambient: number;  // 0..1
  muted: boolean;
}

export interface VehicleAudioState {
  on: boolean;
  kind?: string;        // VehicleKind from entities/vehicle, or 'boat'/'bicycle'/…
  rpm?: number;         // 0..1 normalised (Game's v.rpm)
  speed?: number;       // m/s, signed
  throttle?: number;    // -1..1
  gear?: number;
  skid?: number;        // 0..1 tyre scrub amount
  pos?: Vec3Like;       // world position for spatialisation
}

export interface MusicContext {
  mode?: string;            // 'menu' | 'solo' | 'online'
  playing?: boolean;
  paused?: boolean;
  inside?: boolean;
  runSource?: string;       // 'campaign' | 'job' | 'minigame' | 'event' | 'place' | …
  runState?: string;        // 'travel' | 'active' | 'countdown' | 'done' | …
  stageKind?: string;       // 'chase' | 'stealth' | 'checkpoints' | …
  timerRatio?: number;      // 0..1 time left on the stage timer (1 = plenty)
  combo?: number;
  speed?: number;           // m/s
  inVehicle?: boolean;
  wanted?: number;          // 0..5 truy nã (qa8h-r13: heat drives tension)
  pursuit?: boolean;        // police actively chasing right now
}

export interface TrafficEmitter {
  id: string;
  pos: Vec3Like;
  speed?: number;   // m/s
  kind?: string;
}

const SETTINGS_KEY = 'veloura-audio-settings-v1';
const clamp01 = (v: number, fallback = 0) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
// The 'inverse' distance model ignores maxDistance (spec: only
// 'linear' uses it), so a horn at 500 m still rendered at ref/500
// ≈ 1.2% and a partner's footsteps across the map ate voice-cap
// slots forever. Range fade: unity to 60% of maxDistance, smoothstep
// to exactly 0 at maxDistance (one-shots past it schedule no voices).
const rangeFade = (dist: number, maxDistance: number) => {
  const start = maxDistance * .6;
  if (!(dist > start)) return 1;
  const f = clamp((maxDistance - dist) / (maxDistance - start), 0, 1);
  return f * f * (3 - 2 * f);
};
// Real AudioParams throw on non-finite automation values, so a NaN
// entity position/speed must never reach the graph (it would break
// the caller's frame loop every tick until the entity recovered).
const isFiniteVec = (v: Vec3Like | undefined): v is Vec3Like =>
  !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
const UP_VEC: Vec3Like = { x: 0, y: 1, z: 0 };
// Small seeded PRNG so musical/ambient variation is lively but reproducible.
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const NOTE = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

interface LoopLayer { src: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode; level: number; connected: boolean; silentSince: number; lfo: OscillatorNode | null }
// One-shot spatial destinations (panner + reverb send, or a stereo pan)
// are reference-counted by the voices routed into them and disconnected
// when the last voice ends; a TTL reaps destinations that never got a
// voice (capped cue, ambient roll that fell through). Without this every
// footstep/horn/crash/ambient cue leaked a panner+send pair into the
// graph for the whole session (remote footsteps alone: 4/s).
interface SpatialDest { node: AudioNode; send: GainNode | null; extra: AudioNode | null; sendKind: 'sfx' | 'ambient' | 'engine'; refs: number; used: boolean; persistent: boolean; timer: number; silent?: boolean; range?: GainNode | null }
interface EngineVoice {
  kind: string;
  oscA: OscillatorNode; oscB: OscillatorNode; oscC: OscillatorNode;
  amOsc: OscillatorNode; amDepth: GainNode;
  filter: BiquadFilterNode; voiceGain: GainNode; out: GainNode;
  exhaust: AudioBufferSourceNode; exhaustFilter: BiquadFilterNode; exhaustGain: GainNode;
  wind: AudioBufferSourceNode; windFilter: BiquadFilterNode; windGain: GainNode;
  skid: AudioBufferSourceNode; skidFilter: BiquadFilterNode; skidGain: GainNode;
  panner: PannerNode | null;
  startedAt: number;
}
interface TrafficVoice {
  osc: OscillatorNode; noise: AudioBufferSourceNode; noiseGain: GainNode;
  filter: BiquadFilterNode; gain: GainNode; panner: PannerNode; lastSeen: number; kind: string;
  lastPos: Vec3Like | null; lastAt: number;
}

// Per-vehicle acoustic profile: idle/top firing frequency, cylinder-ish AM
// rate, brightness and level. Bicycles get chain/tyre noise instead of an
// engine; boats get a low putt + prop wash.
const ENGINE_PROFILES: Record<string, { idle: number; top: number; cyl: number; bright: number; level: number; wave: OscillatorType; horn: [number, number]; vmax: number; gears: number }> = {
  bicycle:   { idle: 0,   top: 0,   cyl: 0, bright: 900,  level: 0,    wave: 'triangle', horn: [1568, 2093], vmax: 9, gears: 5 },
  motorbike: { idle: 52,  top: 210, cyl: 1, bright: 2400, level: .16,  wave: 'sawtooth', horn: [660, 880], vmax: 27, gears: 5 },
  scooter:   { idle: 48,  top: 165, cyl: 1, bright: 1700, level: .12,  wave: 'sawtooth', horn: [622, 830], vmax: 25, gears: 5 },
  sportbike: { idle: 62,  top: 330, cyl: 4, bright: 4200, level: .17,  wave: 'sawtooth', horn: [740, 988], vmax: 48, gears: 5 },
  dirtbike:  { idle: 50,  top: 230, cyl: 1, bright: 2600, level: .17,  wave: 'square',   horn: [587, 784], vmax: 34, gears: 5 },
  sedan:     { idle: 38,  top: 150, cyl: 4, bright: 1300, level: .11,  wave: 'sawtooth', horn: [370, 466], vmax: 42, gears: 6 },
  hatchback: { idle: 40,  top: 160, cyl: 4, bright: 1500, level: .11,  wave: 'sawtooth', horn: [392, 494], vmax: 36, gears: 6 },
  suv:       { idle: 34,  top: 128, cyl: 6, bright: 1100, level: .13,  wave: 'sawtooth', horn: [349, 440], vmax: 40, gears: 6 },
  pickup:    { idle: 33,  top: 122, cyl: 6, bright: 1050, level: .14,  wave: 'sawtooth', horn: [330, 415], vmax: 38, gears: 6 },
  sportscar: { idle: 46,  top: 265, cyl: 8, bright: 3400, level: .16,  wave: 'sawtooth', horn: [440, 554], vmax: 58, gears: 6 },
  supercar:  { idle: 52,  top: 340, cyl: 10, bright: 4600, level: .17, wave: 'sawtooth', horn: [466, 587], vmax: 72, gears: 6 },
  truck:     { idle: 27,  top: 92,  cyl: 6, bright: 760,  level: .17,  wave: 'sawtooth', horn: [262, 330], vmax: 31, gears: 6 },
  delivery:  { idle: 32,  top: 118, cyl: 4, bright: 950,  level: .14,  wave: 'sawtooth', horn: [311, 392], vmax: 34, gears: 6 },
  boat:      { idle: 30,  top: 105, cyl: 3, bright: 820,  level: .15,  wave: 'triangle', horn: [220, 277], vmax: 24, gears: 6 },
};
const profileFor = (kind?: string) => ENGINE_PROFILES[kind || 'sedan'] || ENGINE_PROFILES.sedan;

/** Audible RPM from Game's speed-derived rpm + throttle. Game computes
 *  rpm=.18+((speed/max*gears)%1)*.72, which (a) sits at idle while the
 *  driver floors it from a standstill / in reverse, and (b) wraps back
 *  to .18 exactly at top speed (frac(1.0)=0) — the engine note collapsed
 *  to idle at vmax. Throttle revs at low road speed, and a top-gear
 *  near-vmax state with a wrapped-low rpm reads as near-redline. A
 *  legitimate mid-range upshift (lower gear / speed) still drops. */
export function effectiveEngineRpm(kind: string | undefined, rpm: number,
                                   speed: number, throttle: number,
                                   gear?: number): number {
  const p = profileFor(kind);
  let r = clamp01(rpm, .18);
  const spd = Number.isFinite(speed) ? Math.abs(speed) : 0;
  const thr = Number.isFinite(throttle) ? clamp(throttle, -1, 1) : 0;
  if ((gear ?? 0) >= p.gears && spd >= p.vmax * .9 && r < .35) r = .88;
  const lowSpeed = clamp(1 - spd / 9, 0, 1);
  if (thr > 0) r = Math.max(r, .18 + .42 * thr * lowSpeed);
  else if (thr < 0 && spd < 2.5) r = Math.max(r, .18 + .3 * -thr * lowSpeed);
  return clamp01(r);
}

// KVC intro/outro scores live in the shared AudioManager graph (below),
// not in a second AudioContext per cinematic: one context means skip,
// mute and master/music volume all act on the same audible path.
interface CinematicScore {
  pad: number[]; piano: [number, number, number][];
  whooshAt: number; shimmerAt: number; dur: number;
}
const CINEMATIC_SCORES: Record<CinematicKind, CinematicScore> = {
  intro: {
    pad: [110, 164.81, 246.94, 329.63],
    piano: [[440, 1.9, .5], [554.37, 2.45, .42], [659.25, 3.05, .55], [987.77, 3.9, .3]],
    whooshAt: 1.55, shimmerAt: 1.9, dur: 6.4,
  },
  outro: {
    pad: [146.83, 220, 293.66, 369.99],
    piano: [[587.33, .15, .5], [493.88, .85, .44], [440, 1.55, .5], [329.63, 2.35, .4], [220, 3.1, .34]],
    whooshAt: 0, shimmerAt: .15, dur: 5.2,
  },
};
// Fixed menu/night themes: 4 bars x 16 steps, semitone offset from
// the tonic (null = rest). Menu is a warm major-pentatonic rise and
// answer; night is the same contour darkened to minor. Original
// phrases, deliberately sparse so pad + soft bass stay audible.
const MENU_MOTIF: (number | null)[][] = [
  [12, null, null, null, 16, null, null, 19, null, null, 16, null, null, null, null, null],
  [21, null, null, null, 19, null, 16, null, null, null, 14, null, 12, null, null, null],
  [12, null, null, null, 16, null, null, 19, null, null, 24, null, 21, null, 19, null],
  [16, null, null, 14, null, null, 12, null, null, null, null, null, null, null, null, null],
];
const NIGHT_MOTIF: (number | null)[][] = [
  [12, null, null, null, null, null, 15, null, 19, null, null, null, 15, null, null, null],
  [22, null, null, null, 19, null, null, 15, null, null, 12, null, null, null, null, null],
  [12, null, null, null, null, null, 15, null, 19, null, null, 24, null, 22, null, 19],
  [15, null, null, null, 12, null, null, null, null, null, null, null, null, null, null, null],
];

// B phrases (bars 4-7): the A motif answered, not repeated — an 8-bar
// theme (~29 s menu / ~27 s night) instead of a 4-bar exact loop.
const MENU_MOTIF_B: (number | null)[][] = [
  [19, null, null, null, 21, null, null, 24, null, null, 21, null, null, null, null, null],
  [19, null, null, 16, null, null, 14, null, 16, null, null, null, null, null, null],
  [12, null, null, null, 14, null, 16, null, 19, null, null, 21, null, 19, null],
  [16, null, null, null, 14, null, null, null, 12, null, null, null, null, null, null],
];
const NIGHT_MOTIF_B: (number | null)[][] = [
  [19, null, null, null, null, null, 22, null, 24, null, null, null, 22, null, null, null],
  [19, null, null, null, 15, null, null, 19, null, null, 22, null, null, null, null, null],
  [24, null, null, null, null, null, 22, null, 19, null, null, 15, null, 12, null, null],
  [15, null, null, null, 10, null, null, null, 12, null, null, null, null, null, null, null],
];

// ------------------------------------------------------------ music planner
// Pure, deterministic bar planner: scheduleStep() only renders these
// events, so seeded sequence analysis in tests exercises the real
// composition (pitch variety, repetition period, gain bounds, no
// stuck/long notes) without a live AudioContext.
export type MusicRole = 'pad' | 'bass' | 'lead' | 'arp' | 'perc' | 'shimmer';
export interface MusicEvent {
  step: number; role: MusicRole; midi: number; gain: number; dur: number;
  wave: OscillatorType; attack: number;
  dest: 'music' | 'send' | 'delay';
  slideTo?: number; // midi
  noise?: { type: BiquadFilterType; freq: number; q?: number; buf: 'pink' | 'white'; sweepTo?: number };
}
export interface MusicBarOptions {
  mood: MusicState; district: DistrictKind; bar: number; intensity: number;
  seed: number; rain?: number; dawnDusk?: boolean; thin?: boolean; tempo?: number;
}

/** Original progressions (semitone offsets from the tonic, chord quality).
 *  District shifts the tonic so each area has its own colour; bars 4-7
 *  (phrase B) substitute chords so the loop is 8 bars, not 4. */
// Module-level (r55): musicProgression built this record + a chord
// factory closure on every call, and planMusicBar called it up to
// ~18x per bar (pitchOf per lead ordinal) inside one updateMusic
// frame — measured 328ns/call, most of the 8.7us tension-bar plan.
const TONIC_BY_DISTRICT: Record<DistrictKind, number> = {
  city: 50, market: 53, sea: 48, mountain: 55, port: 45, rural: 52, unknown: 50,
};
export function musicProgression(mood: MusicState, district: DistrictKind,
                                 bar = 0, dawnDusk = false) {
  const root = TONIC_BY_DISTRICT[district];
  const B = Math.floor(bar / 4) % 2 === 1;
  switch (mood) {
    case 'menu': return { root, tempo: 66, density: .25, chords: B
      ? [{ deg: 9, minor: true }, { deg: 5, minor: false }, { deg: 0, minor: false }, { deg: 7, minor: false }]
      : [{ deg: 0, minor: false }, { deg: 9, minor: true }, { deg: 5, minor: false }, { deg: 7, minor: false }] };
    case 'night': return { root: root - 2, tempo: 70, density: .3, chords: B
      ? [{ deg: 0, minor: true }, { deg: 5, minor: true }, { deg: 8, minor: false }, { deg: 7, minor: false }]
      : [{ deg: 0, minor: true }, { deg: 8, minor: false }, { deg: 3, minor: false }, { deg: 10, minor: false }] };
    case 'mission': return { root: root - 2, tempo: 104, density: .75, chords: B
      ? [{ deg: 0, minor: true }, { deg: 5, minor: true }, { deg: 8, minor: false }, { deg: 7, minor: false }]
      : [{ deg: 0, minor: true }, { deg: 0, minor: true }, { deg: 8, minor: false }, { deg: 10, minor: false }] };
    case 'activity': return { root: root + 2, tempo: 112, density: .85, chords: B
      ? [{ deg: 9, minor: true }, { deg: 5, minor: false }, { deg: 0, minor: false }, { deg: 7, minor: false }]
      : [{ deg: 0, minor: false }, { deg: 7, minor: false }, { deg: 9, minor: true }, { deg: 5, minor: false }] };
    case 'tension': return { root: root - 4, tempo: 122, density: .9, chords: B
      ? [{ deg: 0, minor: true }, { deg: 8, minor: false }, { deg: 1, minor: false }, { deg: 7, minor: false }]
      : [{ deg: 0, minor: true }, { deg: 1, minor: false }, { deg: 0, minor: true }, { deg: 10, minor: false }] };
    default: return { root, tempo: dawnDusk ? 78 : 84, density: .5, chords: B
      ? [{ deg: 9, minor: true }, { deg: 5, minor: false }, { deg: 0, minor: false }, { deg: 7, minor: false }]
      : [{ deg: 0, minor: false }, { deg: 9, minor: true }, { deg: 5, minor: false }, { deg: 7, minor: false }] };
  }
}

/** Mood tempo without building a progression (r49): updateMusic read
 *  musicProgression(...).tempo every rendered frame — a result object,
 *  4 chord objects, a tonic record and a closure per frame for one
 *  number. Must stay in sync with musicProgression's tempos. */
function tempoFor(mood: MusicState, dawnDusk: boolean): number {
  switch (mood) {
    case 'menu': return 66;
    case 'night': return 70;
    case 'mission': return 104;
    case 'activity': return 112;
    case 'tension': return 122;
    default: return dawnDusk ? 78 : 84;
  }
}

// Lead rhythm patterns (16th steps) per mood: phrased cells with rests,
// chosen per 2-bar phrase — not an iid coin flip per step.
const LEAD_RHYTHMS: Record<string, number[][]> = {
  explore: [[0, 4, 8, 12], [0, 6, 8, 14], [4, 8, 12], [0, 4, 10, 12, 14]],
  mission: [[0, 4, 6, 8, 12, 14], [0, 3, 6, 8, 11, 12], [0, 4, 8, 10, 12, 14], [2, 4, 8, 12, 14]],
  activity: [[0, 2, 4, 8, 10, 12, 14], [0, 4, 6, 8, 12, 14], [0, 3, 4, 8, 11, 12, 14]],
  tension: [[0, 2, 4, 6, 8, 10, 12, 14], [0, 3, 6, 8, 11, 14], [0, 2, 6, 8, 10, 14]],
};
const BASS_PATTERNS: Record<string, number[]> = {
  // Semitone offsets on steps 0/4/8/12: root-fifth-octave movement
  // instead of hammering the root on every beat.
  explore: [0, 7, 12, 7], mission: [0, 0, 7, 12],
  activity: [0, 7, 12, 7], tension: [0, 0, 10, 0],
};
// Static plan tables (r55): planMusicBar rebuilt these arrays (and
// forEach closures over them) on every bar plan, inside the frame
// that schedules the bar. Read-only by construction below.
const PAD_TAPER = [1, .9, .8, .5];
const BASS_STEPS = [0, 4, 8, 12];
const SCALE_MINOR = [0, 3, 5, 7, 10, 12, 15];
const SCALE_MAJOR = [0, 2, 4, 7, 9, 12, 14];
const CONTOUR_MOVES = [-2, -1, -1, 0, 1, 1, 2];
const ARP_STEPS_EXPLORE = [6, 14];
const ARP_STEPS_THIN = [0, 4, 8, 12];
const ARP_STEPS_FULL = [0, 2, 4, 6, 8, 10, 12, 14];

export function planMusicBar(o: MusicBarOptions): MusicEvent[] {
  const bar = Math.max(0, Math.floor(o.bar));
  const inten = clamp01(o.intensity);
  const rain = clamp01(o.rain ?? 0);
  const prog = musicProgression(o.mood, o.district, bar, !!o.dawnDusk);
  const tempo = o.tempo && o.tempo > 20 ? o.tempo : prog.tempo;
  const barDur = 240 / tempo;
  const chord = prog.chords[bar % 4];
  const chordRoot = prog.root + chord.deg;
  const third = chord.minor ? 3 : 4;
  const soft = o.mood === 'menu' || o.mood === 'night';
  const phraseB = Math.floor(bar / 4) % 2 === 1;
  // 16-bar form: section 3 is a breakdown (lead thins, arp/perc drop)
  // so long sessions breathe instead of looping at full density.
  const breakdown = Math.floor(bar / 4) % 4 === 3 && !soft;
  const ev: MusicEvent[] = [];
  const push = (e: MusicEvent) => ev.push(e);

  // Pad: tempo-scaled duration (the old fixed 3.4 s tail smeared the
  // previous chord ~1.4 s into the next at tension tempo — a semitone
  // clash on i->bII), rotating voicing, extension colour on phrase B,
  // and a lower level so the lead sits clearly on top of the bed.
  const padGain = .017 + inten * .010;
  // Only the chosen voicing is built (was all three + forEach closure).
  const voicing = bar % 3 === 0 ? [0, third, 7, 12]
    : bar % 3 === 1 ? [-5, 0, third, 12] : [third, 7, 12, 19];
  for (let i = 0; i < voicing.length; i++) {
    const midi = chordRoot + 12 + voicing[i];
    push({ step: 0, role: 'pad', midi, gain: padGain * PAD_TAPER[i], dur: barDur * 1.12,
      wave: 'triangle', attack: Math.min(.45, barDur * .16), dest: 'music' });
    if (!o.thin) push({ step: 0, role: 'pad', midi: midi + .05, gain: padGain * PAD_TAPER[i] * .38,
      dur: barDur * 1.12, wave: 'sine', attack: Math.min(.55, barDur * .2), dest: 'music' });
  }
  if (phraseB && bar % 4 === 1) // add9 colour, quiet
    push({ step: 0, role: 'pad', midi: chordRoot + 26, gain: padGain * .45,
      dur: barDur * 1.05, wave: 'sine', attack: Math.min(.5, barDur * .2), dest: 'send' });
  if (bar % 4 === 3) // seventh colour into the turnaround
    push({ step: 0, role: 'pad', midi: chordRoot + 12 + (chord.minor ? 10 : 11),
      gain: padGain * .5, dur: barDur * 1.05, wave: 'sine',
      attack: Math.min(.5, barDur * .2), dest: 'send' });
  push({ step: 0, role: 'pad', midi: chordRoot + 19, gain: padGain * .4,
    dur: barDur * 1.05, wave: 'sine', attack: Math.min(.6, barDur * .22), dest: 'send' });

  // Bass.
  if (soft) {
    // Soft root/fifth heartbeat; phrase B answers on the third.
    push({ step: 0, role: 'bass', midi: chordRoot - 12, gain: .036, dur: .9,
      wave: 'sine', attack: .01, dest: 'music' });
    push({ step: 8, role: 'bass', midi: chordRoot - 12 + (phraseB ? third : 7),
      gain: .032, dur: .9, wave: 'sine', attack: .01, dest: 'music' });
  } else if (inten > .24) {
    const pat = BASS_PATTERNS[o.mood] || BASS_PATTERNS.explore;
    const bassGain = .05 + inten * .03;
    for (let i = 0; i < BASS_STEPS.length; i++) {
      const step = BASS_STEPS[i];
      push({ step, role: 'bass', midi: chordRoot - 12 + pat[i], gain: bassGain,
        dur: .55, wave: 'sine', attack: .01, dest: 'music' });
      if (i === 0) push({ step, role: 'bass', midi: chordRoot, gain: .016,
        dur: .3, wave: 'triangle', attack: .01, dest: 'music' });
    }
    // Chromatic approach into the next bar's chord (drive, not drone).
    const next = musicProgression(o.mood, o.district, bar + 1, !!o.dawnDusk);
    const nextRoot = next.root + next.chords[(bar + 1) % 4].deg;
    if (nextRoot !== chordRoot && o.mood !== 'explore')
      push({ step: 14, role: 'bass', midi: nextRoot - 13, gain: .03, dur: .28,
        wave: 'sine', attack: .008, dest: 'music' });
    if (inten > .55)
      push({ step: 4, role: 'bass', midi: chordRoot - 5, gain: .035, dur: .35,
        wave: 'sine', attack: .01, dest: 'music' });
  }

  // Lead. Step occupancy as a 16-bit mask (r55): a Set per bar plan
  // for what the arp section only membership-tests.
  let leadMask = 0;
  if (soft) {
    const table = o.mood === 'menu'
      ? (phraseB ? MENU_MOTIF_B : MENU_MOTIF) : (phraseB ? NIGHT_MOTIF_B : NIGHT_MOTIF);
    // One breathing bar per 16 (pad+bass carry it) — arrangement air.
    const restBar = bar % 16 === 15;
    if (!restBar) {
      const motif = table[bar % 4];
      for (let step = 0; step < motif.length; step++) {
        const semi = motif[step];
        if (semi === null) continue;
        leadMask |= 1 << step;
        const midi = prog.root + 12 + semi;
        push({ step, role: 'lead', midi, gain: .058, dur: 1.1, wave: 'sine',
          attack: .008, dest: 'music' });
        if (!o.thin && midi <= 84) {
          push({ step, role: 'lead', midi: midi + 12, gain: .014, dur: .5,
            wave: 'sine', attack: .006, dest: 'music' });
          push({ step, role: 'lead', midi, gain: .03, dur: .9, wave: 'sine',
            attack: .008, dest: 'delay' });
        }
      }
    }
  } else {
    // Generative lead with a real contour: a seeded random walk in
    // scale-degree space over a 2-bar phrase (call, then a mirrored
    // answer resolving to a chord tone), phrased rhythm cells, no
    // three-in-a-row repeats, leaps bounded by the walk step.
    const scale = chord.minor ? SCALE_MINOR : SCALE_MAJOR;
    const phrase = Math.floor(bar / 2);
    const rng = mulberry((o.seed >>> 0) * 7919 + phrase * 104729 + 17);
    const rhythms = LEAD_RHYTHMS[o.mood] || LEAD_RHYTHMS.explore;
    const rhythm = rhythms[Math.floor(rng() * rhythms.length)];
    const total = rhythm.length * 2;
    const contour: number[] = [];
    let idx = 2 + Math.floor(rng() * 3);
    const moves = CONTOUR_MOVES;
    for (let i = 0; i < total; i++) {
      if (i >= rhythm.length) {
        // Answer bar: mirror the call around its start degree.
        idx = Math.max(0, Math.min(scale.length - 1, 2 * contour[0] - contour[i - rhythm.length]));
        if (i === total - 1) idx = rng() < .6 ? 0 : 2; // resolve
      } else if (i > 0) {
        let mv = moves[Math.floor(rng() * moves.length)];
        if (contour[i - 1] === idx && i > 1 && contour[i - 2] === idx && mv === 0)
          mv = idx >= scale.length - 1 ? -1 : 1; // never 3 repeats
        idx += mv;
        if (idx < 0) idx = -idx;
        if (idx >= scale.length) idx = 2 * (scale.length - 1) - idx;
        idx = Math.max(0, Math.min(scale.length - 1, idx));
      }
      contour.push(idx);
    }
    const bright = o.district === 'market' || o.mood === 'activity';
    const g = .04 + inten * .02;
    const half = bar % 2;
    // Pitch the whole phrase first (both bars' chords) so register
    // folding and repeat-breaking see across the bar line: raw
    // chordRoot+24+scale reached MIDI 100 in activity (shrill) and
    // chord changes could repeat a pitch three times despite the
    // contour walk moving.
    const phraseBar = phrase * 2;
    // The two phrase bars' progressions, built once (r55): pitchOf
    // rebuilt a full progression (record + 4 chord objects + closure)
    // on every ordinal — up to 16 builds per bar for two distinct
    // bars, inside the frame scheduling the bar. Same values.
    const progA = musicProgression(o.mood, o.district, phraseBar, !!o.dawnDusk);
    const progB = musicProgression(o.mood, o.district, phraseBar + 1, !!o.dawnDusk);
    const pitchOf = (ord: number, degIdx: number) => {
      const second = ord >= rhythm.length;
      const b = phraseBar + (second ? 1 : 0);
      const pr = second ? progB : progA;
      const cr = pr.root + pr.chords[b % 4].deg;
      const sc = pr.chords[b % 4].minor ? SCALE_MINOR : SCALE_MAJOR;
      let m = cr + 24 + sc[Math.max(0, Math.min(sc.length - 1, degIdx))];
      while (m > 90) m -= 12;
      while (m < 68) m += 12;
      return m;
    };
    const pitches: number[] = [];
    for (let ord = 0; ord < total; ord++) {
      let m = pitchOf(ord, contour[ord]);
      if (ord > 0 && m === pitches[ord - 1]) { // no two same pitches in a row
        contour[ord] = contour[ord] >= scale.length - 1
          ? contour[ord] - 1 : contour[ord] + 1;
        m = pitchOf(ord, contour[ord]);
      }
      // Voice-lead within the phrase: fold big chord-change leaps
      // back by an octave toward the previous note when in range.
      if (ord > 0 && Math.abs(m - pitches[ord - 1]) > 9) {
        const folded = m > pitches[ord - 1] ? m - 12 : m + 12;
        if (folded >= 66 && folded <= 92) m = folded;
      }
      pitches.push(m);
    }
    let lastKept = -1;
    for (let i = 0; i < rhythm.length; i++) {
      const step = rhythm[i];
      const ord = half * rhythm.length + i;
      if (breakdown && i % 2 === 1) continue;
      if (rain > .5 && i % 2 === 1) continue; // rain sparsens the lead
      if (o.mood === 'explore' && inten < .2 && i % 2 === 1) continue;
      leadMask |= 1 << step;
      // Filtering (breakdown/rain) can join equal pitches that were
      // separated in the full phrase; nudge the degree so the audible
      // line never repeats a pitch back-to-back within the bar.
      let midi = pitches[ord];
      if (midi === lastKept)
        midi = pitchOf(ord, contour[ord] >= scale.length - 1
          ? contour[ord] - 1 : contour[ord] + 1);
      lastKept = midi;
      push({ step, role: 'lead', midi, gain: g, dur: bright ? .5 : .9,
        wave: bright ? 'triangle' : 'sine', attack: .006, dest: 'music' });
      if (!o.thin && midi <= 84) push({ step, role: 'lead', midi: midi + 12, gain: g * .28,
        dur: .3, wave: 'sine', attack: .004, dest: 'music' });
    }
  }

  // Arp: chord-tone movement under the lead (absent before — pad+bass+
  // sparse pluck read as a static bed). Direction flips each bar;
  // explore gets a two-note figure, soft moods none (motif carries).
  if (!soft && !breakdown && rain <= .5) {
    const arpNotes = [0, third, 7, 12, 7, third];
    const steps = o.mood === 'explore' ? ARP_STEPS_EXPLORE
      : o.thin ? ARP_STEPS_THIN : ARP_STEPS_FULL;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const n = arpNotes[(bar % 2 ? arpNotes.length - 1 - (i % arpNotes.length)
        : i % arpNotes.length)];
      push({ step, role: 'arp', midi: chordRoot + 12 + n,
        gain: (o.mood === 'explore' ? .012 : .013 + inten * .009)
          * ((leadMask >> step) & 1 ? .55 : 1),
        dur: .24, wave: 'triangle', attack: .005, dest: 'music' });
    }
  }

  // Percussion for mission/activity/tension, with a phrase-B fill.
  if (inten > .52 && !soft) {
    const kick = (step: number) => push({ step, role: 'perc', midi: 43,
      slideTo: 31, gain: .05 * inten, dur: .16, wave: 'sine', attack: .004, dest: 'music' });
    kick(0); kick(8);
    if (!breakdown) {
      kick(4); kick(12);
      if (phraseB && (o.mood === 'mission' || o.mood === 'activity')) kick(10);
      push({ step: 4, role: 'perc', midi: 69, gain: .02 * inten, dur: .12,
        wave: 'sine', attack: .004, dest: 'music',
        noise: { type: 'bandpass', freq: 1800, buf: 'pink' } });
      push({ step: 12, role: 'perc', midi: 69, gain: .02 * inten, dur: .12,
        wave: 'sine', attack: .004, dest: 'music',
        noise: { type: 'bandpass', freq: 1800, buf: 'pink' } });
      if (!o.thin) for (let step = 1; step < 16; step += 2)
        push({ step, role: 'perc', midi: 69, gain: .008 * inten * (step % 4 === 3 ? 1.5 : 1),
          dur: .04, wave: 'sine', attack: .004, dest: 'music',
          noise: { type: 'highpass', freq: 6500, buf: 'white' } });
      if (o.mood === 'tension' && phraseB)
        for (const step of [2, 6, 10, 14])
          push({ step, role: 'perc', midi: chordRoot + 12, gain: .01, dur: .18,
            wave: 'square', attack: .004, dest: 'music' });
    }
  }

  // Occasional high shimmer at dawn/dusk and by the sea.
  const rngS = mulberry((o.seed >>> 0) * 31 + bar * 1299709);
  if ((o.dawnDusk || o.district === 'sea') && rngS() < .5)
    push({ step: 12, role: 'shimmer', midi: chordRoot + 31, gain: .012, dur: 1.6,
      wave: 'sine', attack: .3, dest: 'send' });
  return ev;
}

// ------------------------------------------------------------ ambient cues
export type AmbientCueKind = 'bird' | 'clink' | 'chatter' | 'horn' | 'clank'
  | 'dog' | 'gust' | 'wave' | 'bell' | 'cricket' | 'frog' | 'owl' | 'scooter'
  | 'drip' | 'patter';
/** Weighted one-shot table per district/time/weather. The old else-if
 *  chain let early branches swallow later ones: at the beach 32% of
 *  cues were wind gusts and only 4% waves; in the old town birds (34%)
 *  outnumbered market sounds. Weights sum <= 1; the remainder is a
 *  deliberate silent beat. */
export function ambientCueWeights(district: DistrictKind, night: boolean,
                                  rain: number): [AmbientCueKind, number][] {
  if (rain > .4) return [['drip', .34], ['patter', .3], ['gust', .16]];
  if (night) {
    switch (district) {
      case 'sea': return [['wave', .34], ['cricket', .3], ['frog', .12], ['gust', .1]];
      case 'port': return [['clank', .34], ['wave', .22], ['horn', .08], ['cricket', .1]];
      case 'market': return [['cricket', .26], ['scooter', .2], ['clink', .12], ['dog', .1]];
      case 'mountain': return [['owl', .24], ['gust', .26], ['cricket', .3], ['frog', .08]];
      case 'rural': return [['cricket', .44], ['frog', .18], ['owl', .14], ['dog', .08]];
      default: return [['cricket', .3], ['scooter', .26], ['horn', .06], ['dog', .06]];
    }
  }
  switch (district) {
    case 'sea': return [['wave', .38], ['bird', .2], ['gust', .14], ['bell', .06]];
    case 'port': return [['clank', .36], ['horn', .16], ['wave', .16], ['bell', .06]];
    case 'market': return [['clink', .3], ['chatter', .24], ['bird', .12], ['horn', .1], ['dog', .08]];
    case 'mountain': return [['gust', .3], ['bird', .26], ['bell', .1], ['owl', .04]];
    case 'rural': return [['bird', .36], ['dog', .14], ['gust', .12], ['bell', .06]];
    default: return [['bird', .24], ['horn', .14], ['clink', .12], ['scooter', .14], ['dog', .06]];
  }
}

/** Pass-by Doppler: radialSpeed > 0 = approaching the listener. */
export function dopplerFactor(radialSpeed: number): number {
  const v = clamp(Number.isFinite(radialSpeed) ? radialSpeed : 0, -40, 40);
  return clamp(343 / (343 - v), .88, 1.14);
}

interface CinematicVoice {
  kind: CinematicKind;
  gain: GainNode;
  sources: Set<AudioScheduledSourceNode>;
  timer: number;
}

export class AudioManager {
  ctx: AudioContext | null = null;
  master: GainNode | null = null;
  musicGain: GainNode | null = null;
  sfxGain: GainNode | null = null;
  ambientGain: GainNode | null = null;
  engineGain: GainNode | null = null;
  uiGain: GainNode | null = null;
  mood: MusicState = 'menu';
  settings: AudioSettings = { master: .85, music: .45, sfx: .7, ambient: .8, muted: false };
  /** Game hooks this to mirror settings into the save file. */
  onSettingsChanged: ((s: AudioSettings) => void) | null = null;

  private unlocked = false;
  private compressor: DynamicsCompressorNode | null = null;
  private musicDuck: GainNode | null = null;
  private ambientDuck: GainNode | null = null;
  private sfxDuck: GainNode | null = null;
  private ambientFilter: BiquadFilterNode | null = null;
  private reverb: ConvolverNode | null = null;
  private reverbGain: GainNode | null = null;
  private delay: DelayNode | null = null;
  private delayGain: GainNode | null = null;
  // Per-bus wet sends: the shared reverb/delay returns land on master, so
  // voices routed straight into them bypassed their bus volume AND the
  // voice duck (music slider at 0 still left pad/echo audible). Scaling
  // the send by bus volume x duck keeps one convolver (perf) and makes
  // volume 0 / ducking true for the wet path too.
  private musicSend: GainNode | null = null;
  private delaySend: GainNode | null = null;
  private uiSend: GainNode | null = null;
  private whiteBuf: AudioBuffer | null = null;
  private pinkBuf: AudioBuffer | null = null;
  private brownBuf: AudioBuffer | null = null;
  private layers = new Map<string, LoopLayer>();
  private engine: EngineVoice | null = null;
  private engineState: VehicleAudioState = { on: false };
  private traffic = new Map<string, TrafficVoice>();
  private spatialDests = new Map<AudioNode, SpatialDest>();
  private rand = mulberry(20261218);
  private activeVoices = 0;
  // Crackle guard: real frame time EMA (Game passes raw dt). When
  // frames run long the scheduler horizon grows, stale steps are
  // dropped instead of stacked, layers thin, and the voice cap
  // shrinks — melody/pad/bass always survive, so music stays
  // clearly audible instead of muting to dodge the problem.
  private frameEmaMs = 16;
  private nodesCreated = 0;
  private nodesWindowStart = 0;
  private nodesPerSec = 0;
  private voicesPeak = 0;
  private droppedSteps = 0;
  private lastListenerAt = 0;
  private lastEngineAt = 0;
  // Quantized engine-apply signature as numeric fields (r57): the
  // old template-string sig allocated + hashed a fresh string on
  // every 30Hz applyEngine while driving (169->9ns varying A/B).
  // kind '' never matches a real kind, so a fresh engine's first
  // apply always lands (startEngine resets kind).
  private lastEngineSig = { kind: '', rpm: -1, speed: -1, thr: -1,
    skid: -1, hasPos: false, x: 0, y: 0, z: 0 };
  // -Infinity, not 0: performance.now() is page age, so a 0 stamp
  // rate-limited the first crash/alarm/siren of a fast entry (intro
  // off, solo click, immediate impact) for up to 2.6s. Horn already
  // had this; the other three cues did not.
  private lastCrashAt = -Infinity;
  private lastHornAt = -Infinity;
  private lastAlarmAt = -Infinity;
  private lastSirenAt = -Infinity;
  private stepSide = 1;
  private chainTimer = 0;

  // Environment / music state (set from Game each fixed tick; cheap).
  private weather = 'nắng nhẹ';
  // String-scan caches (r49): setEnvironment/refreshMood run at 10Hz
  // and rainLevel/districtKind re-lowercased + substring-scanned the
  // same weather/district strings on every call (rainLevel alone is
  // read by refreshMood, applyEnvironment, update and snapshot).
  private rainCacheFor = ''; private rainCache = 0;
  private districtCacheFor: string | null = null;
  private districtCache: DistrictKind = 'city';
  // Last ambientFilter/reverbGain automation values (r49): apply-
  // Environment runs 4Hz and re-wrote both setTargetAtTime timelines
  // even when the environment had not changed for minutes.
  private envCutoff = NaN; private envWet = NaN;
  private district: DistrictKind = 'city';
  private districtName = '';
  private hour = 17.35;
  private inside = false;
  private playerPos: Vec3Like = { x: 0, y: 0, z: 40 };
  private listenerPos: Vec3Like = { x: 0, y: 8, z: 48 };
  private envTimer = 0;
  private ambientCueTimer = 2.5;
  private thunderTimer = 18;
  private externalThunder = false; // Game syncs thunder to the visual flash
  setExternalThunder(v: boolean) { this.externalThunder = v; }
  private musicCtx: MusicContext = { mode: 'menu', playing: false };
  private pendingMood: MusicState = 'menu';
  private intensity = 0;        // smoothed 0..1
  private rainSmooth = 0;       // rain level ramped into the music planner
  private intensityTarget = 0;
  private musicDistrict: DistrictKind = 'city'; // tonic changes on bar lines only
  private tempoSmooth = 0;           // glides to the mood tempo (no jump cuts)
  private musicStep = 0;             // 16th-note step in the bar
  private bar = 0;
  private nextStepAt = 0;
  private melodySeed = 7;
  // Whole-bar plan cache (r49): scheduleStep runs per 16th step but
  // planMusicBar plans the entire bar (24-57 event objects), so the
  // old code planned 16x per bar and discarded 15/16 of the events
  // (~6-10us + ~400-900 short-lived objects per bar on this VM).
  // Keyed on bar/mood/district/seed plus bucketed continuous inputs
  // (intensity .1, rain .25, tempo 4bpm, thin/dawn flags): steady
  // state is one plan per bar, a thin/dawn flip replans at most once
  // more, and gains move by <=.001 inside a bucket (inaudible).
  private planCache: { bar: number; mood: MusicState; district: DistrictKind;
    seed: number; inten: number; rain: number; tempo: number;
    thin: boolean; dawn: boolean; events: MusicEvent[] } | null = null;
  private lastUiCueAt: Partial<Record<UiCue, number>> = {};
  // Per-cue rate limits for the one-shots that had none (success/
  // pickup/fail/door/jump/land/splash/thunder): E/F/
  // Space spam stacked identical tones phase-loud and ate the shared
  // voice cap. -Infinity semantics via ?? below: first cue always plays.
  private lastCueAt = new Map<string, number>();
  private lastAutoResumeAt = -Infinity;
  /** True when this cue fired too recently. Inaudible cues (bus at 0)
   *  do not consume the limit, matching horn/crash/alarm/siren. */
  private cueThrottled(key: string, gapMs: number, audible = true): boolean {
    const now = performance.now();
    if (now - (this.lastCueAt.get(key) ?? -Infinity) < gapMs) return true;
    if (audible) this.lastCueAt.set(key, now);
    return false;
  }

  // Voice ducking (booleans only — see header).
  private voiceLocal = false;
  private voiceRemote = false;
  private duckHoldUntil = 0;
  private ducked = false;
  // Pause/LUMA/settings (and other play overlays) duck through the same
  // gains as voice chat, plus a hard engine cut: Game.fixedUpdate stops
  // while paused, so without this the last engine/music state kept
  // sounding at full level behind the overlay.
  private overlayDucked = false;
  private cinematic: CinematicVoice | null = null;
  private pendingCinematic: CinematicKind | null = null;
  private onVisibility = () => {
    if (!this.ctx || !this.unlocked) return;
    if (document.hidden) void this.ctx.suspend().catch(() => {});
    else void this.ctx.resume().then(() => this.flushPendingCinematic()).catch(() => {});
  };

  /** A cinematic queued while the context was suspended (autoplay
   *  policy / OS interruption) starts on the first resume that
   *  actually reaches 'running' — a resume() promise can resolve
   *  with the context still suspended, and clearing the pending
   *  motif there lost the outro silently with no later replay. */
  private flushPendingCinematic() {
    const kind = this.pendingCinematic;
    if (!kind || this.ctx?.state !== 'running') return;
    // Muted/zero-volume at unlock: keep the motif pending instead of
    // dropping it into startCinematic's silent return — configure()
    // flushes it on the unmute/slider-up that makes it audible.
    if (this.settings.muted || this.settings.master <= 0
      || this.settings.music <= 0) return;
    this.pendingCinematic = null;
    this.startCinematic(kind);
  }

  constructor() {
    // Read persisted settings only — deliberately no AudioContext here.
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) this.settings = { ...this.settings, ...this.sanitize(JSON.parse(raw)) };
    } catch { /* private mode / no storage: defaults stand */ }
  }

  private sanitize(p: Partial<AudioSettings> | null | undefined): Partial<AudioSettings> {
    if (!p || typeof p !== 'object') return {};
    const out: Partial<AudioSettings> = {};
    if (p.master !== undefined) out.master = clamp01(p.master, this.settings.master);
    if (p.music !== undefined) out.music = clamp01(p.music, this.settings.music);
    if (p.sfx !== undefined) out.sfx = clamp01(p.sfx, this.settings.sfx);
    if (p.ambient !== undefined) out.ambient = clamp01(p.ambient, this.settings.ambient);
    if (p.muted !== undefined) out.muted = !!p.muted;
    return out;
  }

  /** Merge settings (e.g. from the save file) without making sound. */
  configure(p: Partial<AudioSettings>, persist = true) {
    this.settings = { ...this.settings, ...this.sanitize(p) };
    this.applyVolumes();
    // Muting/zeroing SFX from a settings overlay (fixedUpdate paused,
    // so setVehicle/setTrafficEmitters stop being called) must still
    // stop the continuous engine/traffic graphs now, not on resume.
    if (!this.busAudible('sfx')) {
      this.stopEngine();
      for (const id of [...this.traffic.keys()]) this.removeTraffic(id);
    }
    // Muting (or zeroing master/music) mid-cinematic must silence a
    // PLAYING motif now, not at the end of its scheduled tail — but
    // it must not cancel a PENDING one: stopCinematic clears the
    // queue, so muting before unlock used to drop the outro for good
    // even after unmute. Preserve the pending kind across the stop.
    if (this.settings.muted || this.settings.master <= 0 || this.settings.music <= 0) {
      const pending = this.pendingCinematic;
      this.stopCinematic(.08);
      this.pendingCinematic = pending;
    } else if (this.cinematic && this.ctx)
      // Cinematic gain carries the music slider itself (it bypasses the
      // overlay-ducked music bus), so a live slider move must retarget it.
      this.cinematic.gain.gain.setTargetAtTime(.55 * this.settings.music,
        this.ctx.currentTime, .05);
    // Unmute/slider-up with the context already running is the flush
    // point for a motif queued while suspended+muted (no later
    // resume/visibility event may ever come).
    this.flushPendingCinematic();
    if (persist) this.persistSettings();
  }

  private persistSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)); } catch { /* ignore */ }
    this.onSettingsChanged?.({ ...this.settings });
  }

  get isUnlocked() { return this.unlocked; }
  get isMuted() { return this.settings.muted; }

  /**
   * The ONLY entry point that creates/resumes the context. Call it from a
   * user gesture. Safe to call repeatedly.
   */
  resume(): boolean {
    if (!this.ctx) {
      try {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return false;
        this.ctx = new Ctor({ latencyHint: 'interactive' });
        this.buildGraph();
        this.buildAmbientLayers();
        // Duck/overlay requested before the context existed was only
        // recorded; apply it to the fresh graph now or the first
        // overlay/voice state would sound at full level.
        if (this.voiceLocal || this.voiceRemote) this.ducked = true;
        this.refreshDuckGains(.01);
        this.musicDistrict = this.district;
        this.tempoSmooth = tempoFor(this.mood, this.isDawnDusk);
        this.nextStepAt = this.ctx.currentTime + .08;
        document.addEventListener('visibilitychange', this.onVisibility);
        // Output-device switch/unplug or an OS audio interruption
        // suspends/interrupts the context while the tab stays visible:
        // without this the game stayed silent until the next click/key
        // gesture (mouse-only driving never produces one). Recover in
        // place, throttled so a flapping device cannot ping-pong, and
        // never fight the intentional hidden-tab suspend above.
        const ctx = this.ctx;
        ctx.onstatechange = () => {
          if (this.ctx !== ctx || !this.unlocked || document.hidden) return;
          if (ctx.state !== 'suspended' && ctx.state !== 'interrupted') return;
          const now = performance.now();
          if (now - this.lastAutoResumeAt < 1000) return;
          this.lastAutoResumeAt = now;
          void ctx.resume().then(() => this.flushPendingCinematic()).catch(() => {});
        };
      } catch { this.ctx = null; return false; }
    }
    this.unlocked = true;
    if (this.ctx.state !== 'running')
      void this.ctx.resume().then(() => this.flushPendingCinematic()).catch(() => {});
    else this.flushPendingCinematic();
    this.applyVolumes(true);
    this.applyEnvironment(true);
    return true;
  }
  unlock() { return this.resume(); }

  /** Back-compat: reports readiness, never creates a context (no autoplay). */
  ensure(): boolean { return !!this.ctx && this.unlocked; }

  dispose() {
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.stopCinematic(0);
    this.stopEngine(true);
    for (const id of [...this.traffic.keys()]) this.removeTraffic(id);
    for (const dest of [...this.spatialDests.values()]) this.releaseSpatial(dest.node);
    for (const layer of this.layers.values()) {
      try { layer.src.stop(); } catch { /* already stopped */ }
      try { layer.lfo?.stop(); } catch { /* already stopped */ }
    }
    this.layers.clear();
    // Voices scheduled on the dying context may never fire onended, so
    // the counters must not carry into a later resume(): a stale
    // activeVoices permanently shrinks the voice cap, a stale ducked
    // flag leaves music ducked under nobody.
    this.activeVoices = 0;
    this.ducked = false;
    this.overlayDucked = false;
    this.duckHoldUntil = 0;
    this.voiceLocal = false;
    this.voiceRemote = false;
    this.engineState = { on: false };
    const ctx = this.ctx;
    this.ctx = null; this.unlocked = false;
    if (ctx) { ctx.onstatechange = null; void ctx.close().catch(() => {}); }
  }

  // ------------------------------------------------------------ graph
  private buildGraph() {
    const ctx = this.ctx!;
    // Fresh graph nodes carry default param values: the guarded
    // applyEnvironment writes must not be skipped on their first tick.
    this.envCutoff = NaN; this.envWet = NaN; this.planCache = null;
    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -18;
    this.compressor.knee.value = 18;
    this.compressor.ratio.value = 5;
    this.compressor.attack.value = .004;
    this.compressor.release.value = .24;
    this.compressor.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.connect(this.compressor);

    // Procedural hall: exponentially decaying noise impulse, generated here.
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.impulse(2.4, 2.6);
    this.reverbGain = ctx.createGain();
    this.reverbGain.gain.value = .5;
    this.reverb.connect(this.reverbGain).connect(this.master);

    // Gentle dotted echo for night plucks.
    this.delay = ctx.createDelay(1);
    this.delay.delayTime.value = .34;
    const fb = ctx.createGain(); fb.gain.value = .32;
    const damp = ctx.createBiquadFilter(); damp.type = 'lowpass'; damp.frequency.value = 2400;
    this.delay.connect(damp).connect(fb).connect(this.delay);
    this.delayGain = ctx.createGain(); this.delayGain.gain.value = .35;
    this.delay.connect(this.delayGain).connect(this.master);

    const bus = (duck: boolean) => {
      const g = ctx.createGain();
      if (!duck) { g.connect(this.master!); return { input: g, duckGain: null as GainNode | null }; }
      const d = ctx.createGain();
      g.connect(d).connect(this.master!);
      return { input: g, duckGain: d };
    };
    const music = bus(true); this.musicGain = music.input; this.musicDuck = music.duckGain;
    const sfx = bus(true); this.sfxGain = sfx.input; this.sfxDuck = sfx.duckGain;
    // Engine through the SFX bus: it used to connect past sfxGain, so
    // the Hiệu ứng slider at 0 left the engine at full level.
    this.engineGain = ctx.createGain(); this.engineGain.connect(this.sfxGain);
    this.uiGain = ctx.createGain(); this.uiGain.connect(this.master);
    this.musicSend = ctx.createGain(); this.musicSend.connect(this.reverb!);
    this.delaySend = ctx.createGain(); this.delaySend.connect(this.delay!);
    this.uiSend = ctx.createGain(); this.uiSend.connect(this.reverb!);
    // Ambient runs through a lowpass so interiors/rain can muffle the world.
    this.ambientFilter = ctx.createBiquadFilter();
    this.ambientFilter.type = 'lowpass'; this.ambientFilter.frequency.value = 9000;
    const amb = bus(true); this.ambientGain = amb.input; this.ambientDuck = amb.duckGain;
    this.ambientGain.disconnect();
    this.ambientGain.connect(this.ambientFilter).connect(this.ambientDuck!);

    this.whiteBuf = this.noiseBuffer('white');
    this.pinkBuf = this.noiseBuffer('pink');
    this.brownBuf = this.noiseBuffer('brown');
  }

  private impulse(seconds: number, decay: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (this.rand() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }

  private noiseBuffer(kind: 'white' | 'pink' | 'brown'): AudioBuffer {
    const ctx = this.ctx!;
    const len = ctx.sampleRate * 3;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0, b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'white') d[i] = w * .7;
      else if (kind === 'brown') { last = (last + .02 * w) / 1.02; d[i] = last * 3.2; }
      else {
        b0 = .997 * b0 + .029 * w; b1 = .985 * b1 + .032 * w; b2 = .95 * b2 + .048 * w;
        d[i] = (b0 + b1 + b2 + w * .05) * 2.4;
      }
    }
    // Crossfade the loop seam so layers don't click every 3 s.
    const fade = 4096;
    for (let i = 0; i < fade; i++) {
      const t = i / fade;
      d[i] = d[i] * t + d[len - fade + i] * (1 - t);
    }
    return buf;
  }

  /** UI cues sit slightly above the SFX bus so menus still answer at
   *  low effect volume — but SFX at exactly 0 must silence them too
   *  (the old sfx+.15 floor left UI sounds audible at slider 0).
   *  Master/mute semantics are unchanged: uiGain still feeds master. */
  private uiLevel() {
    const sfx = this.settings.sfx;
    return sfx <= 0 ? 0 : Math.min(1, sfx + .15);
  }

  private applyVolumes(instant = false) {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const tc = instant ? .01 : .05;
    const s = this.settings;
    this.master.gain.setTargetAtTime(s.muted ? 0 : s.master * .9, t, tc);
    this.musicGain?.gain.setTargetAtTime(s.music, t, tc);
    this.sfxGain?.gain.setTargetAtTime(s.sfx, t, tc);
    this.ambientGain?.gain.setTargetAtTime(s.ambient, t, tc);
    // Overlay = engine fully cut (it resumes from the retained vehicle
    // state on close, no crank replay); applyVolumes must not undo it
    // when a settings slider moves behind pause/LUMA/settings.
    if (this.engineGain) this.engineGain.gain.setTargetAtTime(this.overlayDucked ? 0 : 1, t, tc);
    if (this.uiGain) this.uiGain.gain.setTargetAtTime(this.uiLevel(), t, tc);
    this.refreshSendGains(tc);
  }

  /** Wet-send levels mirror their bus volume and duck state. */
  private refreshSendGains(tc = .05) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const s = this.settings;
    const musicWet = s.music * this.musicDuckFactor();
    this.musicSend?.gain.setTargetAtTime(musicWet, t, tc);
    this.delaySend?.gain.setTargetAtTime(musicWet, t, tc);
    this.uiSend?.gain.setTargetAtTime(this.uiLevel(), t, tc);
    for (const dest of this.spatialDests.values()) {
      if (!dest.send) continue;
      // Wet send follows its own bus: ambient cues obey the ambient
      // slider/duck, the engine send is cut with the engine under an
      // overlay (its dry path now runs through engineGain too).
      const wet = dest.sendKind === 'ambient'
        ? .35 * s.ambient * this.ambientDuckFactor()
        : dest.sendKind === 'engine'
          ? (this.overlayDucked ? 0 : .35 * s.sfx * this.sfxDuckFactor())
          : .35 * s.sfx * this.sfxDuckFactor();
      dest.send.gain.setTargetAtTime(wet, t, tc);
    }
  }

  // ------------------------------------------------------------ settings API
  setVolumes(music: number, sfx: number, ambient?: number, master?: number) {
    this.configure({ music, sfx, ...(ambient !== undefined ? { ambient } : {}), ...(master !== undefined ? { master } : {}) });
  }
  setMasterVolume(v: number) { this.configure({ master: v }); }
  setMusicVolume(v: number) { this.configure({ music: v }); }
  setSfxVolume(v: number) { this.configure({ sfx: v }); }
  setAmbientVolume(v: number) { this.configure({ ambient: v }); }
  setMuted(muted: boolean) { this.configure({ muted }); return this.settings.muted; }
  toggleMute() { return this.setMuted(!this.settings.muted); }

  // ------------------------------------------------------------ environment
  /**
   * Back-compat signature (weather, districtName, hour) plus optional detail.
   * District may be a display name ('Vịnh Lam') or an ambient kind ('sea').
   */
  setEnvironment(weather: string, district: string, hour: number, opts: { inside?: boolean; playerPos?: Vec3Like } = {}) {
    this.weather = weather || this.weather;
    if (Number.isFinite(hour)) this.hour = ((hour % 24) + 24) % 24;
    this.districtName = district;
    this.district = this.districtKind(district);
    if (opts.inside !== undefined && opts.inside !== this.inside) {
      this.inside = opts.inside;
      // Interior music level crossfades through the duck gain (below),
      // aligned with the ambient-bed muffle instead of staying bright.
      this.refreshDuckGains(.5);
    }
    // Copy in place (r49): the copy replaced the object per 10Hz
    // call; values are copied so a caller mutating its scratch
    // position afterwards cannot alias into the audio state.
    if (isFiniteVec(opts.playerPos)) {
      this.playerPos.x = opts.playerPos.x;
      this.playerPos.y = opts.playerPos.y;
      this.playerPos.z = opts.playerPos.z;
    }
    this.refreshMood();
  }

  private districtKind(d: string): DistrictKind {
    if (d === this.districtCacheFor) return this.districtCache;
    const kind = this.districtKindScan(d);
    this.districtCacheFor = d; this.districtCache = kind;
    return kind;
  }

  private districtKindScan(d: string): DistrictKind {
    const s = (d || '').toLowerCase();
    if (s === 'city' || s.includes('ánh dương') || s.includes('trung tâm')) return 'city';
    if (s === 'market' || s.includes('phố cũ') || s.includes('vĩnh an')) return 'market';
    if (s === 'sea' || s.includes('vịnh lam')) return 'sea';
    if (s === 'mountain' || s.includes('hải vân') || s.includes('đèo')) return 'mountain';
    if (s === 'port' || s.includes('cảng')) return 'port';
    if (s === 'rural' || s.includes('an bình') || s.includes('ngoại ô')) return 'rural';
    return 'unknown';
  }

  private get rainLevel() {
    if (this.weather === this.rainCacheFor) return this.rainCache;
    const w = this.weather.toLowerCase();
    const level = w.includes('bão') ? 1
      : w.includes('mưa lớn') || w.includes('mưa to') ? .85
      : w.includes('mưa') ? .6
      : w.includes('lất phất') || w.includes('phùn') ? .3 : 0;
    this.rainCacheFor = this.weather; this.rainCache = level;
    return level;
  }
  private get isNight() { return this.hour >= 18.4 || this.hour < 5.2; }
  private get isDawnDusk() { return (this.hour >= 5.2 && this.hour < 7) || (this.hour >= 17 && this.hour < 18.4); }

  setListener(posIn: Vec3Like, forwardIn: Vec3Like, upIn: Vec3Like = UP_VEC) {
    // Allocation-free (r49): the vec copies + spread minted 4
    // vec objects per rendered frame. Invalid pos keeps the old
    // listener position; invalid forward/up fall back to the axes.
    const lp = this.listenerPos;
    const pOk = isFiniteVec(posIn), fOk = isFiniteVec(forwardIn);
    const uOk = isFiniteVec(upIn);
    const px = pOk ? posIn.x : lp.x;
    const py = pOk ? posIn.y : lp.y;
    const pz = pOk ? posIn.z : lp.z;
    const fx = fOk ? forwardIn.x : 0;
    const fy = fOk ? forwardIn.y : 0;
    const fz = fOk ? forwardIn.z : -1;
    const ux = uOk ? upIn.x : 0;
    const uy = uOk ? upIn.y : 1;
    const uz = uOk ? upIn.z : 0;
    const dx = px - lp.x, dy = py - lp.y, dz = pz - lp.z;
    const moved = Math.sqrt(dx * dx + dy * dy + dz * dz);
    lp.x = px; lp.y = py; lp.z = pz;
    if (!this.ctx) return;
    // 9 setTargetAtTime calls per frame is pure automation churn on a
    // weak main thread; 20Hz (or a real move) is inaudibly different.
    const nowMs = performance.now();
    if (moved < .4 && nowMs - this.lastListenerAt < 50) return;
    this.lastListenerAt = nowMs;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(px, t, .03);
      l.positionY.setTargetAtTime(py, t, .03);
      l.positionZ.setTargetAtTime(pz, t, .03);
      l.forwardX.setTargetAtTime(fx, t, .03);
      l.forwardY.setTargetAtTime(fy, t, .03);
      l.forwardZ.setTargetAtTime(fz, t, .03);
      l.upX.setTargetAtTime(ux, t, .03);
      l.upY.setTargetAtTime(uy, t, .03);
      l.upZ.setTargetAtTime(uz, t, .03);
    } else if (typeof l.setPosition === 'function') {
      l.setPosition(px, py, pz);
      l.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  private makeLayer(name: string, buf: AudioBuffer, type: BiquadFilterType, freq: number, q = .6, lfoRate = 0, lfoDepth = 0) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true;
    src.playbackRate.value = .92 + this.rand() * .16;
    const filter = ctx.createBiquadFilter();
    filter.type = type; filter.frequency.value = freq; filter.Q.value = q;
    const gain = ctx.createGain(); gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.ambientGain!);
    let lfo: OscillatorNode | null = null;
    if (lfoRate > 0) {
      lfo = ctx.createOscillator(); lfo.frequency.value = lfoRate;
      const depth = ctx.createGain(); depth.gain.value = lfoDepth;
      lfo.connect(depth).connect(filter.frequency);
      lfo.start();
    }
    src.start();
    this.layers.set(name, { src, filter, gain, level: 0, connected: true, silentSince: 0, lfo });
  }

  private buildAmbientLayers() {
    // Each district gets its own bed; gains crossfade in applyEnvironment().
    this.makeLayer('city', this.brownBuf!, 'lowpass', 420, .4);            // distant traffic wash
    this.makeLayer('market', this.pinkBuf!, 'bandpass', 640, .5);          // crowd murmur bed (nonverbal)
    this.makeLayer('sea', this.pinkBuf!, 'lowpass', 780, .5, .09, 320);    // waves breathing
    this.makeLayer('wind', this.pinkBuf!, 'bandpass', 520, .8, .05, 260);  // pass / rooftop wind
    this.makeLayer('stream', this.whiteBuf!, 'bandpass', 2400, .7);        // mountain stream
    this.makeLayer('port', this.brownBuf!, 'lowpass', 240, .5);            // harbour rumble
    this.makeLayer('rural', this.pinkBuf!, 'bandpass', 3400, 2.2);         // insect shimmer bed
    this.makeLayer('rain', this.whiteBuf!, 'highpass', 1400, .4);          // rain hiss
    this.makeLayer('rainBody', this.pinkBuf!, 'bandpass', 900, .5);        // rain body / patter
    this.makeLayer('room', this.brownBuf!, 'lowpass', 300, .4);            // interior room tone
  }

  private layerTarget(name: string, value: number, tc = 1.4) {
    const layer = this.layers.get(name);
    if (!layer || !this.ctx) return;
    // Silent layers are disconnected from the graph (see update()): a
    // looping buffer source + biquad at gain 0 still renders every
    // quantum, and 10 ambient beds run for the whole session. Reconnect
    // before the ramp so the crossfade-in is unchanged.
    if (value > .0005 && !layer.connected && this.ambientGain) {
      layer.gain.connect(this.ambientGain);
      layer.connected = true;
    }
    if (value > .0005) layer.silentSince = 0;
    if (Math.abs(layer.level - value) < .0015) return;
    layer.level = value;
    layer.gain.gain.setTargetAtTime(value, this.ctx.currentTime, tc);
  }

  /** Crossfade ambient beds for district / hour / rain / interior. */
  private applyEnvironment(instant = false) {
    if (!this.ctx) return;
    const rain = this.rainLevel;
    const night = this.isNight;
    const day = night ? .45 : 1;
    const muffle = this.inside ? .22 : 1;
    const tc = instant ? .05 : 1.5;
    const d = this.district;
    // Ambient bus inaudible (slider 0 / muted / master 0): fade every
    // bed to 0 so update() disconnects the looping sources instead of
    // rendering them under a zero gain for the whole session; they
    // reconnect and crossfade back when the bus is audible again.
    // Direct layerTarget calls (r49): the old base record +
    // Object.entries + pair arrays allocated on every 4Hz tick, and
    // performance.now() was read twice for the wind gust.
    const audible = this.busAudible('ambient');
    // Rain on a roof is heard from inside; the outdoor beds are muffled.
    const out = audible ? muffle * (1 - rain * .35) : 0;
    const rainF = audible ? (this.inside ? .55 : 1) : 0;
    const nowMs = performance.now();
    this.layerTarget('city', (d === 'city' ? .05 * day : d === 'market' ? .022
      : d === 'port' ? .016 : .006) * out, tc);
    this.layerTarget('market', (d === 'market' ? .038 * (night ? .35 : 1)
      : d === 'city' ? .01 * day : 0) * out, tc);
    this.layerTarget('sea', (d === 'sea' ? .075 : d === 'port' ? .03
      : d === 'rural' ? .012 : .004) * out, tc);
    // Storm wind is a bed of its own, gusting slowly; it used to be
    // district-only, so a bão in the centre sounded like light rain.
    this.layerTarget('wind', ((d === 'mountain' ? .055 : d === 'sea' ? .02
      : d === 'rural' ? .014 : .008)
      + (rain >= .95 ? .085 : rain >= .8 ? .045 : rain > 0 ? .014 : 0)
        * (1 + .35 * Math.sin(nowMs * .0009)
             + .18 * Math.sin(nowMs * .0027))) * out, tc);
    this.layerTarget('stream', (d === 'mountain' ? .026
      : d === 'rural' ? .01 : 0) * out, tc);
    this.layerTarget('port', (d === 'port' ? .05 : 0) * out, tc);
    this.layerTarget('rural', ((d === 'rural' ? .02 : d === 'mountain' ? .012
      : .003) * (night ? 1.5 : .8)) * out, tc);
    this.layerTarget('rain', rain * .085 * rainF, tc);
    this.layerTarget('rainBody', rain * .055 * rainF, tc);
    this.layerTarget('room', audible && this.inside ? .02 : 0, tc);
    // Heavier rain is brighter/harder: hiss + body filters open up.
    const rainLayer = this.layers.get('rain');
    if (rainLayer && Math.abs(rainLayer.filter.frequency.value
        - (1050 + rain * 850)) > 40)
      rainLayer.filter.frequency.setTargetAtTime(1050 + rain * 850,
        this.ctx.currentTime, tc);
    const bodyLayer = this.layers.get('rainBody');
    if (bodyLayer && Math.abs(bodyLayer.filter.frequency.value
        - (650 + rain * 550)) > 40)
      bodyLayer.filter.frequency.setTargetAtTime(650 + rain * 550,
        this.ctx.currentTime, tc);
    // Guarded writes (r49): cutoff/wet only change on inside/rain/
    // district transitions, but the automation timeline got a new
    // setTargetAtTime event 4x/s for the whole session.
    if (this.ambientFilter) {
      const cutoff = this.inside ? 1100 : rain > 0 ? 5200 : 9000;
      if (cutoff !== this.envCutoff) {
        this.envCutoff = cutoff;
        this.ambientFilter.frequency.setTargetAtTime(cutoff,
          this.ctx.currentTime, tc);
      }
    }
    if (this.reverbGain) {
      const wet = this.inside ? .22 : d === 'mountain' ? .65
        : d === 'city' || d === 'market' ? .45 : .55;
      if (wet !== this.envWet) {
        this.envWet = wet;
        this.reverbGain.gain.setTargetAtTime(wet, this.ctx.currentTime, tc);
      }
    }
  }

  // ------------------------------------------------------------ primitives
  private ready() { return !!this.ctx && this.ctx.state === 'running'; }

  /** A bus at exactly 0 (or muted/master 0) makes every voice routed
   *  into it inaudible: scheduling them only burns CPU and shared
   *  voice-cap slots. Music/UI already guarded this; world spatial
   *  cues, thunder and the continuous engine/traffic voices did not,
   *  so sfx=0 still created ~15 voices per horn+crash+step+siren. */
  private busAudible(bus: 'sfx' | 'ambient' | 'music') {
    const s = this.settings;
    if (s.muted || s.master <= 0) return false;
    return bus === 'sfx' ? s.sfx > 0 : bus === 'ambient' ? s.ambient > 0 : s.music > 0;
  }
  // Bus gains are never registered spatial dests (registerDest only
  // ever receives panners), so identity checks decide them without
  // a Map probe (r57): tone()/noiseBurst() run this gate per voice
  // (~10-20/s of music notes alone), and the music/sfx/ui/engine
  // dests paid a Map.get miss + retainDest's second miss + a
  // performance.now() in countNode on every note.
  private isBusDest(dest: AudioNode) {
    return dest === this.musicGain || dest === this.musicSend
      || dest === this.delaySend || dest === this.ambientGain
      || dest === this.sfxGain || dest === this.engineGain
      || dest === this.uiGain || dest === this.uiSend;
  }
  private destAudible(dest: AudioNode | null | undefined) {
    if (!dest) return this.busAudible('sfx'); // default dest is sfxGain
    if (dest === this.ambientGain) return this.busAudible('ambient');
    if (dest === this.musicGain || dest === this.musicSend || dest === this.delaySend)
      return this.busAudible('music');
    if (dest === this.sfxGain || dest === this.engineGain
      || dest === this.uiGain || dest === this.uiSend)
      return this.busAudible('sfx'); // sfx/engine/ui buses follow the sfx slider
    const entry = this.spatialDests.get(dest);
    if (entry) return !entry.silent
      && this.busAudible(entry.sendKind === 'ambient' ? 'ambient' : 'sfx');
    return this.busAudible('sfx');
  }

  private registerDest(node: AudioNode, send: GainNode | null, persistent = false,
                       extra: AudioNode | null = null, sendKind: SpatialDest['sendKind'] = 'sfx',
                       silent = false, range: GainNode | null = null) {
    // Every cue routes its voices synchronously in the same call stack
    // that created the destination, so a dest with no retained voice
    // after 600ms is an orphan (capped cue / ambient roll fell through)
    // and can be reaped; used dests are refcount-released on voice end
    // long before their longest tail (thunder ~5.5s) matters here.
    const timer = persistent ? 0 : window.setTimeout(() => {
      const entry = this.spatialDests.get(node);
      // A used dest with voices still sounding (thunder/bell/alarm
      // tails run seconds) is refcount-released when they end; the
      // TTL only reaps dests no voice ever claimed.
      if (entry && !entry.used) this.releaseSpatial(node);
    }, 600);
    this.spatialDests.set(node, { node, send, extra, sendKind, refs: 0, used: false, persistent, timer, silent, range });
  }
  /** A capped voice means no voice in this cue will ever retain the
   *  destination (the cap cannot free up inside one call stack), so an
   *  unused dest is orphaned right now, not at TTL. */
  private releaseOrphanDest(dest: AudioNode | null | undefined) {
    if (!dest || this.isBusDest(dest)) return; // never registered (r57)
    const entry = this.spatialDests.get(dest);
    if (entry && !entry.persistent && !entry.used && entry.refs === 0) {
      this.releaseSpatial(entry.node);
    }
  }
  private retainDest(dest: AudioNode | null | undefined) {
    if (!dest || this.isBusDest(dest)) return undefined; // r57
    const entry = this.spatialDests.get(dest);
    if (entry && !entry.persistent) { entry.refs++; entry.used = true; }
    return entry;
  }
  private releaseVoiceDest(entry: SpatialDest | undefined) {
    if (!entry) return;
    entry.refs--;
    if (entry.used && entry.refs <= 0) this.releaseSpatial(entry.node);
  }
  /** Disconnect a spatial destination and its reverb send. Idempotent. */
  private releaseSpatial(node: AudioNode | null | undefined) {
    if (!node) return;
    const entry = this.spatialDests.get(node);
    if (!entry) { try { node.disconnect(); } catch { /* noop */ } return; }
    this.spatialDests.delete(node);
    if (entry.timer) window.clearTimeout(entry.timer);
    try { entry.node.disconnect(); } catch { /* noop */ }
    try { entry.extra?.disconnect(); } catch { /* noop */ }
    try { entry.range?.disconnect(); } catch { /* noop */ }
    try { entry.send?.disconnect(); } catch { /* noop */ }
  }

  private spatial(pos: Vec3Like, refDistance = 6, maxDistance = 160,
                  model: PanningModelType = 'HRTF', persistent = false,
                  bus: 'sfx' | 'ambient' | 'engine' = 'sfx'): PannerNode | null {
    if (!this.ctx || !this.sfxGain) return null;
    // The dest is created even when its bus is at 0 (send gain 0, dry
    // path on the zeroed bus): tone()/noiseBurst() schedule no voices
    // into it and the TTL reaper disconnects it within 600ms.
    // Read-only use below: no vec copy (r49).
    if (!isFiniteVec(pos)) pos = this.listenerPos;
    const p = this.ctx.createPanner();
    // HRTF is a per-node HRIR convolution: worth it for the player's own
    // engine / horn / crash, wasteful for the 4 continuous traffic
    // emitters and distant ambient cues, where equalpower stereo +
    // distance attenuation reads the same at a fraction of the CPU.
    p.panningModel = model;
    p.distanceModel = 'inverse';
    p.refDistance = refDistance;
    p.maxDistance = maxDistance;
    p.rolloffFactor = 1;
    if (p.positionX) {
      p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z;
    } else if (typeof p.setPosition === 'function') p.setPosition(pos.x, pos.y, pos.z);
    // Bus routing: ambient cues/thunder belong to the ambient slider,
    // the player's engine to engineGain (overlay cut + SFX slider).
    // Both used to land on sfxGain directly, so ambient=0 still left
    // birds/crickets/thunder and pause only ducked the engine to the
    // SFX bed instead of cutting it.
    const out: AudioNode = bus === 'ambient' ? (this.ambientGain ?? this.sfxGain)
      : bus === 'engine' ? (this.engineGain ?? this.sfxGain) : this.sfxGain;
    // Air absorption + interior occlusion for one-shots: a horn/bell
    // 100 m away (or outside while the player is indoors) kept full
    // brightness, only quieter — it read as "close but turned down".
    // Persistent voices (engine/traffic) move, so they keep their own
    // continuously-updated filters instead of a frozen cutoff.
    let extra: AudioNode | null = null;
    let range: GainNode | null = null;
    let silent = false;
    if (!persistent) {
      // Plain sqrt, not Math.hypot (r57, same rule as rotateBoomOffset
      // r52): hypot's overflow-safe scaling measured ~9x a sqrt at
      // world distances; absurd components keep the hypot path so
      // the result is identical for every finite input.
      const ddx = pos.x - this.listenerPos.x;
      const ddy = pos.y - this.listenerPos.y;
      const ddz = pos.z - this.listenerPos.z;
      const dist = Math.max(Math.abs(ddx), Math.abs(ddy), Math.abs(ddz)) > 1e150
        ? Math.hypot(ddx, ddy, ddz)
        : Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
      let cutoff = clamp(14000 * Math.pow(12 / Math.max(dist, 12), .7), 900, 14000);
      // Interior occlusion only for world SFX: ambient cues do not
      // fire indoors and thunder already muffles itself there. It is
      // distance-blended: a source a few metres away is in the same
      // room (partner footsteps at home) and must stay transparent,
      // while a far outdoor source crosses the wall and muffles fully.
      if (this.inside && bus === 'sfx') {
        const occ = clamp((dist - 5) / 9, 0, 1);
        if (occ > 0) cutoff = Math.max(650, cutoff * (1 - .7 * occ));
      }
      // Chain panner -> [air/occlusion lp] -> [range fade] -> out; the
      // reverb send taps the tail so wet fades with dry. extra stays
      // the lp (occlusion readout), range the fade gain.
      let tail: AudioNode = p;
      if (cutoff < 13500) {
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass'; lp.frequency.value = cutoff; lp.Q.value = .4;
        tail.connect(lp); tail = lp; extra = lp;
      }
      const fade = rangeFade(dist, maxDistance);
      if (fade < 1) {
        range = this.ctx.createGain(); range.gain.value = fade;
        tail.connect(range); tail = range;
        silent = dist >= maxDistance; // tone/noise schedule nothing
      }
      tail.connect(out);
    } else p.connect(out);
    let send: GainNode | null = null;
    if (this.reverb) {
      send = this.ctx.createGain();
      send.gain.value = bus === 'ambient'
        ? .35 * this.settings.ambient * this.ambientDuckFactor()
        : bus === 'engine' && this.overlayDucked ? 0
        : .35 * this.settings.sfx * this.sfxDuckFactor();
      (range ?? extra ?? p).connect(send).connect(this.reverb);
    }
    this.registerDest(p, send, persistent, extra, bus, silent, range);
    return p;
  }

  private destFor(pos?: Vec3Like, bus?: AudioNode | null): AudioNode | null {
    if (pos) return this.spatial(pos);
    return bus ?? this.sfxGain;
  }

  private voiceCap() {
    return this.frameEmaMs > 50 ? 18 : this.frameEmaMs > 34 ? 26
      : this.frameEmaMs > 24 ? 34 : 42;
  }
  private countNode() {
    // Audio-clock window (r57): countNode runs per created voice and
    // performance.now() was most of its cost; ctx.currentTime is the
    // clock voices are scheduled on anyway, and no voice is created
    // while the context is suspended (ready() gates tone/noise), so
    // the 1s window rolls identically in sounding time.
    const now = this.ctx ? this.ctx.currentTime : 0;
    if (now - this.nodesWindowStart >= 1) {
      this.nodesPerSec = this.nodesCreated;
      this.nodesCreated = 0;
      this.nodesWindowStart = now;
    }
    this.nodesCreated++;
    if (this.activeVoices > this.voicesPeak) this.voicesPeak = this.activeVoices;
  }

  /** Short enveloped oscillator voice. Returns false when capped/not ready. */
  private tone(freq: number, dur = .4, type: OscillatorType = 'sine', gain = .12,
               dest?: AudioNode | null, slideTo = 0, when = 0, attack = .008): boolean {
    // Muted master makes every voice inaudible: creating them only
    // burns CPU and voice-cap slots. Non-finite freq/dur would throw
    // on real AudioParams.
    if (!this.destAudible(dest)) return false; // silent dest: TTL reaps it
    if (!this.ready() || !Number.isFinite(freq) || !Number.isFinite(gain)
      || !Number.isFinite(dur) || dur <= 0 || this.activeVoices >= this.voiceCap()) {
      this.releaseOrphanDest(dest);
      return false;
    }
    const ctx = this.ctx!;
    const t0 = ctx.currentTime + Math.max(0, when);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (slideTo > 0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    g.gain.setValueAtTime(.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(.0002, gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(.0001, t0 + dur);
    const entry = this.retainDest(dest);
    osc.connect(g).connect(dest ?? this.sfxGain!);
    this.activeVoices++; this.countNode();
    osc.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      try { osc.disconnect(); g.disconnect(); } catch { /* noop */ }
      this.releaseVoiceDest(entry);
    };
    osc.start(t0);
    osc.stop(t0 + dur + .05);
    return true;
  }

  /** Filtered noise burst (footsteps, crashes, splashes, gusts…). */
  private noiseBurst(dur: number, gain: number, type: BiquadFilterType, freq: number,
                     opts: { q?: number; sweepTo?: number; dest?: AudioNode | null; when?: number; buf?: AudioBuffer | null; rate?: number } = {}): boolean {
    if (!this.destAudible(opts.dest)) return false; // silent dest: TTL reaps it
    if (!this.ready() || !Number.isFinite(dur) || dur <= 0
      || !Number.isFinite(freq) || !Number.isFinite(gain) || this.activeVoices >= this.voiceCap()) {
      this.releaseOrphanDest(opts.dest);
      return false;
    }
    const ctx = this.ctx!;
    const t0 = ctx.currentTime + Math.max(0, opts.when || 0);
    const src = ctx.createBufferSource();
    src.buffer = opts.buf || this.whiteBuf;
    src.loop = true;
    src.playbackRate.value = opts.rate || (0.9 + this.rand() * .25);
    const filter = ctx.createBiquadFilter();
    filter.type = type; filter.frequency.setValueAtTime(freq, t0); filter.Q.value = opts.q ?? .8;
    if (opts.sweepTo) filter.frequency.exponentialRampToValueAtTime(Math.max(40, opts.sweepTo), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(.0002, gain), t0 + Math.min(.02, dur * .25));
    g.gain.exponentialRampToValueAtTime(.0001, t0 + dur);
    const entry = this.retainDest(opts.dest);
    src.connect(filter).connect(g).connect(opts.dest ?? this.sfxGain!);
    this.activeVoices++; this.countNode();
    src.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      try { src.disconnect(); filter.disconnect(); g.disconnect(); } catch { /* noop */ }
      this.releaseVoiceDest(entry);
    };
    src.start(t0, this.rand() * 2);
    src.stop(t0 + dur + .05);
    return true;
  }

  private aroundPlayer(minR: number, maxR: number, height = 2): Vec3Like {
    const a = this.rand() * Math.PI * 2;
    const r = minR + this.rand() * (maxR - minR);
    return {
      x: this.playerPos.x + Math.cos(a) * r,
      y: this.playerPos.y + height + this.rand() * 4,
      z: this.playerPos.z + Math.sin(a) * r,
    };
  }

  // ------------------------------------------------------------ ambient one-shots
  private ambientCue() {
    // No busAudible early-return: the spatial dest is still created
    // (ambient send = 0 at slider 0) and tone/noiseBurst schedule no
    // voices into it; the TTL reaper disconnects it. Returning here
    // left no dest at all, so the ambient routing was unverifiable
    // and inconsistent with spatial()'s contract.
    if (!this.ready() || this.inside) return;
    const night = this.isNight;
    const d = this.district;
    const weights = ambientCueWeights(d, night, this.rainLevel);
    let roll = this.rand();
    let kind: AmbientCueKind | null = null;
    for (const [k, w] of weights) { if (roll < w) { kind = k; break; } roll -= w; }
    if (!kind) return; // deliberate silent beat, no dest created
    const pos = this.aroundPlayer(10, 46, d === 'sea' || d === 'rural' ? 1 : 3);
    const dest = this.spatial(pos, 8, 140, 'equalpower', false, 'ambient'); // ambient cue
    if (!dest) return;
    switch (kind) {
      case 'drip': { // rain dripping off eaves/awning near the player
        const n = 2 + Math.floor(this.rand() * 3);
        for (let i = 0; i < n; i++) {
          const f = 1100 + this.rand() * 900;
          this.tone(f, .09, 'sine', .016, dest, f * .55, i * (.14 + this.rand() * .2), .003);
        }
        break;
      }
      case 'patter': // rain patter swell on roofs/pavement
        this.noiseBurst(.9, .028, 'bandpass', 1500, { dest, sweepTo: 900, buf: this.pinkBuf, q: .7 });
        break;
      case 'cricket': {
        const f = 4200 + this.rand() * 900;
        for (let i = 0; i < 5; i++) this.tone(f, .05, 'sine', .012, dest, 0, i * .09, .004);
        break;
      }
      case 'frog':
        this.tone(180 + this.rand() * 60, .16, 'square', .014, dest, 120);
        this.tone(170, .14, 'square', .011, dest, 110, .22);
        break;
      case 'owl':
        this.tone(392, .22, 'sine', .02, dest, 360);
        this.tone(370, .3, 'sine', .018, dest, 330, .34);
        break;
      case 'scooter': // far scooter pass
        this.noiseBurst(1.6, .028, 'bandpass', 700, { dest, sweepTo: 380, buf: this.pinkBuf, q: 1.4 });
        this.tone(120, 1.4, 'sawtooth', .008, dest, 82);
        break;
      case 'clank': this.portClank(dest); break;
      case 'wave':
        this.noiseBurst(1.6, .04, 'lowpass', 1000, { dest, sweepTo: 520, buf: this.pinkBuf });
        break;
      case 'bird': {
        const base = 2400 + this.rand() * 1600;
        const notes = 2 + Math.floor(this.rand() * 3);
        for (let i = 0; i < notes; i++)
          this.tone(base * (1 + this.rand() * .18), .09, 'sine', .016, dest,
            base * (1.12 + this.rand() * .2), i * .13, .006);
        break;
      }
      case 'clink': // market stall clink / dishes
        this.tone(1800 + this.rand() * 1400, .18, 'triangle', .012, dest);
        this.noiseBurst(.12, .014, 'bandpass', 900, { dest, buf: this.pinkBuf });
        break;
      case 'chatter': // nonverbal crowd murmur swell (old-town identity)
        this.noiseBurst(1.1, .03, 'bandpass', 620, { dest, sweepTo: 860, buf: this.pinkBuf, q: .8 });
        this.noiseBurst(.7, .018, 'bandpass', 980, { dest, sweepTo: 640, buf: this.pinkBuf, q: 1.1, when: .25 });
        break;
      case 'horn': {
        const prof = profileFor(this.rand() < .5 ? 'motorbike' : 'sedan');
        this.tone(prof.horn[0], .32, 'square', .01, dest);
        this.tone(prof.horn[1], .32, 'square', .008, dest);
        break;
      }
      case 'dog':
        this.tone(420, .09, 'square', .014, dest, 240);
        this.tone(400, .09, 'square', .012, dest, 230, .2);
        this.noiseBurst(.08, .01, 'bandpass', 800, { dest });
        break;
      case 'gust':
        this.noiseBurst(2.2, .04, 'bandpass', 480, { dest, sweepTo: 900, buf: this.pinkBuf, q: 1.1 });
        break;
      case 'bell': {
        const f = d === 'sea' || d === 'port' ? 660 : 880;
        this.tone(f, 1.6, 'sine', .014, dest);
        this.tone(f * 2.76, .7, 'sine', .005, dest);
        break;
      }
    }
  }

  private portClank(dest: AudioNode) {
    const f = 320 + this.rand() * 500;
    this.tone(f, .5, 'triangle', .02, dest, f * .94);
    this.tone(f * 2.4, .3, 'sine', .008, dest);
    this.noiseBurst(.18, .02, 'bandpass', 1600, { dest, sweepTo: 700 });
  }

  thunder(distance = .6) {
    if (!this.ready()) return; // dest still created at ambient=0 (send 0, no voices)
    if (this.cueThrottled('thunder', 900, this.busAudible('ambient'))) return;
    // Indoors thunder is a muffled far rumble through the roof, not
    // silence (the scheduler used to skip it entirely inside).
    const d = this.inside ? Math.max(.68, clamp01(distance, .6)) : clamp01(distance, .6);
    const muffle = this.inside ? .45 : 1;
    const pos = this.aroundPlayer(60 + d * 160, 90 + d * 200, 30);
    const dest = this.spatial(pos, 30, 420, 'equalpower', false, 'ambient'); // thunder
    if (!dest) return;
    if (d < .45 && !this.inside) this.noiseBurst(.35, .16 * (1 - d), 'highpass', 900, { dest, sweepTo: 300 });
    this.noiseBurst(2.6 + d * 2, .22 * (1 - d * .55) * muffle, 'lowpass', 220, { dest, sweepTo: 60, buf: this.brownBuf, when: d * .8 });
    this.tone(48, 2.2, 'sine', .05 * (1 - d * .5) * muffle, dest, 34, d * .8);
  }

  // ------------------------------------------------------------ adaptive music
  setMusicContext(c: MusicContext) {
    // Full-context replace in place (r49): the spread allocated per
    // 10Hz call; assigning every field (undefined included) keeps
    // the stale-run-field guarantee without a new object.
    const m = this.musicCtx;
    m.mode = c.mode; m.playing = c.playing; m.paused = c.paused;
    m.inside = c.inside; m.runSource = c.runSource;
    m.runState = c.runState; m.stageKind = c.stageKind;
    m.timerRatio = c.timerRatio; m.combo = c.combo; m.speed = c.speed;
    m.inVehicle = c.inVehicle; m.wanted = c.wanted; m.pursuit = c.pursuit;
    // Quitting to the menu from inside a home left audio.inside stuck:
    // setEnvironment stops being called in the menu, so menu music and
    // ambient beds stayed muffled until the next entry.
    if ((!c.playing || c.mode === 'menu') && this.inside) {
      this.inside = false;
      this.refreshDuckGains(.5);
    }
    this.refreshMood();
  }

  setMusicState(state: MusicState, intensity?: number) {
    this.pendingMood = state;
    if (intensity !== undefined) this.intensityTarget = clamp01(intensity);
    if (!this.ready()) this.mood = state;
  }

  private refreshMood() {
    const c = this.musicCtx;
    let mood: MusicState;
    let intensity: number;
    if (!c.playing || c.mode === 'menu') { mood = 'menu'; intensity = .12; }
    // Wanted/pursuit heat (qa8h-r13): a police chase used to play calm
    // explore music (only the siren said danger) unless a heist run was
    // active. Active pursuit or wanted>=3 is tension outright and wins
    // over run/activity moods; wanted 1-2 only lifts intensity below.
    else if (c.pursuit || (c.wanted || 0) >= 3) {
      mood = 'tension';
      intensity = Math.min(.95, .72 + Math.min(5, c.wanted || 0) * .05
        + (c.pursuit ? .08 : 0));
    } else if (c.runSource) {
      const urgent = c.timerRatio !== undefined && c.timerRatio < .25 && c.runState === 'active';
      const sk = c.stageKind;
      const tenseKind = sk === 'chase' || sk === 'stealth'
        || sk === 'escort' || sk === 'hunt';
      // Heist stages are scan/choice/sequence/stealth/coop/carry/
      // checkpoints — only 'stealth' matched tenseKind, so the vault,
      // the money carry and the police escape all played generic
      // mission music. Active heist work past planning is tension.
      const heistTense = c.runSource === 'heist' && c.runState === 'active'
        && sk !== 'scan' && sk !== 'choice';
      if (urgent || heistTense || (tenseKind && c.runState === 'active')) mood = 'tension';
      else if (c.runSource === 'minigame' || c.runSource === 'place' || c.runSource === 'event') mood = 'activity';
      else mood = 'mission';
      intensity = c.runState === 'countdown' ? .45
        : c.runState === 'active' ? .68 + Math.min(.2, (c.combo || 0) * .02)
            + (urgent ? .12 : 0) + (heistTense ? .08 : 0)
        : .42;
    } else if (this.isNight) { mood = 'night'; intensity = .22; }
    else { mood = 'explore'; intensity = .3; }
    if ((c.wanted || 0) >= 1 && (c.wanted || 0) < 3 && mood !== 'menu')
      intensity = Math.min(1, intensity + .07 * (c.wanted || 0)); // heat, not yet a chase
    if (c.inVehicle && (c.speed || 0) > 14) intensity = Math.min(1, intensity + .18);
    if (this.rainLevel > .5 && mood === 'explore') intensity *= .75;
    if (c.inside) intensity *= .6;
    if (c.paused) intensity = Math.min(intensity, .15);
    this.pendingMood = mood;
    this.intensityTarget = clamp01(intensity);
    if (!this.ready()) this.mood = mood;
  }

  private scheduleStep(step: number, bar: number, at: number) {
    const ctx = this.ctx!;
    const when = Math.max(0, at - ctx.currentTime);
    // Cached whole-bar plan (r49, see planCache): one plan per bar
    // in steady state instead of one per 16th step.
    const inten = Math.round(clamp01(this.intensity) * 10) / 10;
    const rain = Math.round(clamp01(this.rainSmooth) * 4) / 4;
    const tempo = this.tempoSmooth
      ? Math.round(this.tempoSmooth / 4) * 4 : 0;
    const thin = this.frameEmaMs > 34;
    const dawn = this.isDawnDusk;
    let cache = this.planCache;
    if (!cache || cache.bar !== bar || cache.mood !== this.mood
      || cache.district !== this.musicDistrict
      || cache.seed !== this.melodySeed || cache.inten !== inten
      || cache.rain !== rain || cache.tempo !== tempo
      || cache.thin !== thin || cache.dawn !== dawn) {
      cache = this.planCache = {
        bar, mood: this.mood, district: this.musicDistrict,
        seed: this.melodySeed, inten, rain, tempo, thin, dawn,
        events: planMusicBar({
          mood: this.mood, district: this.musicDistrict, bar,
          intensity: inten, seed: this.melodySeed,
          rain, dawnDusk: dawn, thin,
          tempo: tempo || undefined,
        }),
      };
    }
    const events = cache.events;
    for (const e of events) {
      if (e.step !== step) continue;
      const dest = e.dest === 'send' ? (this.musicSend || this.musicGain)
        : e.dest === 'delay' ? (this.delaySend || this.musicGain) : this.musicGain;
      if (e.noise) {
        this.noiseBurst(e.dur, e.gain, e.noise.type, e.noise.freq,
          { dest, when, q: e.noise.q, sweepTo: e.noise.sweepTo,
            buf: e.noise.buf === 'pink' ? this.pinkBuf : this.whiteBuf });
      } else {
        this.tone(NOTE(e.midi), e.dur, e.wave, e.gain, dest,
          e.slideTo !== undefined ? NOTE(e.slideTo) : 0, when, e.attack);
      }
    }
  }

  private updateMusic(dt: number) {
    if (!this.ready()) return;
    // Settled smoothers snap instead of paying Math.exp per rendered
    // frame forever (r57: 3 exps/frame at steady state, 17->8ns A/B).
    // Snap thresholds sit far below every consumer's quantization
    // (plan cache: intensity .1 / rain .25 / tempo 4bpm; snapshot
    // intensity .01), so no plan or audible value changes. dt<=0
    // keeps the old no-move behaviour exactly.
    const rain = this.rainLevel;
    this.intensity = dt > 0 && Math.abs(this.intensityTarget - this.intensity) < 1e-4
      ? this.intensityTarget
      : lerp(this.intensity, this.intensityTarget, 1 - Math.exp(-dt * .7));
    // Rain reaches the planner on a ~2 s ramp, matching the ambient
    // beds' crossfade: a weather flip used to cut arp/lead density on
    // the next 16th while the rain bed was still fading in.
    this.rainSmooth = dt > 0 && Math.abs(rain - this.rainSmooth) < 1e-4
      ? rain
      : lerp(this.rainSmooth, rain, 1 - Math.exp(-dt * .55));
    // Inaudible music (muted / music or master at 0) must not schedule
    // pad+melody voices: they starve the SFX voice cap for nothing.
    // nextStepAt goes stale and the gap-drop below resyncs on unmute.
    if (this.settings.muted || this.settings.music <= 0 || this.settings.master <= 0) return;
    // Tempo glides (~1 s) instead of jump-cutting on a mood/district
    // change; the district tonic likewise only moves on a bar line
    // (below), so crossing into the port mid-bar no longer clashes
    // new-key bass/plucks against the old-key pad.
    const targetTempo = tempoFor(this.mood, this.isDawnDusk);
    this.tempoSmooth = this.tempoSmooth > 0
      ? dt > 0 && Math.abs(targetTempo - this.tempoSmooth) < .01
        ? targetTempo
        : lerp(this.tempoSmooth, targetTempo, 1 - Math.exp(-dt * 1.4))
      : targetTempo;
    const stepDur = 60 / this.tempoSmooth / 4;
    const now = this.ctx!.currentTime;
    // Drop steps that are already in the past instead of firing them
    // all at once (the stacked-notes crackle after a long frame).
    // After a long rAF gap (hidden tab with a running context) the
    // backlog can be tens of thousands of steps: skip arithmetically
    // instead of iterating it inside one frame.
    if (this.nextStepAt < now - 1) {
      const skip = Math.floor((now - .04 - this.nextStepAt) / stepDur);
      if (skip > 0) {
        this.nextStepAt += skip * stepDur;
        const total = this.musicStep + skip;
        this.bar += Math.floor(total / 16);
        this.musicStep = total % 16;
        this.droppedSteps += skip;
      }
    }
    while (this.nextStepAt < now - .04) {
      this.nextStepAt += stepDur;
      this.musicStep++;
      if (this.musicStep >= 16) { this.musicStep = 0; this.bar++; }
      this.droppedSteps++;
    }
    // Horizon grows with real frame time so a 100ms frame cannot
    // starve the scheduler; capped steps per update bound node churn.
    const horizon = clamp(this.frameEmaMs / 1000 * 2.2, .22, .65);
    let scheduled = 0;
    while (this.nextStepAt < now + horizon && scheduled < 10) {
      scheduled++;
      if (this.musicStep === 0) {
        this.musicDistrict = this.district;
        if (this.pendingMood !== this.mood) {
          // State changes land on the bar line — no harmonic jump cuts.
          this.mood = this.pendingMood;
          this.melodySeed = 1 + Math.floor(this.rand() * 100000);
        }
      }
      this.scheduleStep(this.musicStep, this.bar, this.nextStepAt);
      this.nextStepAt += stepDur;
      this.musicStep++;
      if (this.musicStep >= 16) { this.musicStep = 0; this.bar++; }
    }
  }

  // ------------------------------------------------------------ vehicles
  /** Back-compat wrapper: setEngine(on, rpm01, isBoat). */
  setEngine(on: boolean, rpm = 0, boat = false) {
    this.setVehicle({ on, rpm, kind: boat ? 'boat' : this.engineState.kind || 'sedan', speed: rpm * 18, throttle: on ? .4 : 0 });
  }

  setVehicle(state: VehicleAudioState) {
    const wasOn = this.engineState.on;
    // Merge in place (r49): Game calls this per fixed step while
    // driving and the spread allocated every call. 'in' checks keep
    // spread semantics exactly — an explicitly-undefined field
    // overwrites, an absent field keeps the previous value.
    const es = this.engineState;
    es.on = state.on;
    if ('kind' in state) es.kind = state.kind;
    if ('rpm' in state) es.rpm = state.rpm;
    if ('speed' in state) es.speed = state.speed;
    if ('throttle' in state) es.throttle = state.throttle;
    if ('gear' in state) es.gear = state.gear;
    if ('skid' in state) es.skid = state.skid;
    if ('pos' in state) es.pos = state.pos;
    if (!this.ready()) {
      if (!state.on) {
        es.on = false; es.kind = state.kind; es.rpm = undefined;
        es.speed = undefined; es.throttle = undefined;
        es.gear = undefined; es.skid = undefined; es.pos = undefined;
      }
      return;
    }
    if (!state.on) { this.stopEngine(); return; }
    // SFX bus inaudible: don't render the 7-node engine graph under a
    // zero gain. engineState stays on, so the next setVehicle after
    // unmute/slider-up restarts it without replaying the crank.
    if (!this.busAudible('sfx')) { this.stopEngine(); return; }
    const kind = state.kind || 'sedan';
    if (!this.engine || this.engine.kind !== kind) {
      this.stopEngine(true);
      this.startEngine(kind, state.pos);
      if (!wasOn && kind !== 'bicycle') this.crank(kind);
    }
    this.applyEngine(state);
  }

  private loopNoise(type: BiquadFilterType, freq: number, dest: AudioNode, buf: AudioBuffer | null) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type; filter.frequency.value = freq; filter.Q.value = .7;
    const gain = ctx.createGain(); gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(dest);
    src.start();
    return { src, filter, gain };
  }

  private startEngine(kind: string, pos?: Vec3Like) {
    const ctx = this.ctx!;
    const p = profileFor(kind);
    const out = ctx.createGain();
    // Start at the profile level, not unity: applyEngine is throttled
    // to 30Hz, so a kind switch inside that window used to blast the
    // new engine at ~8x its level until the next apply landed.
    out.gain.value = p.level * .7;
    this.lastEngineAt = 0;
    this.lastEngineSig.kind = ''; // first apply of a fresh engine must land
    let panner: PannerNode | null = null;
    if (pos) {
      panner = this.spatial(pos, 5, 120, 'HRTF', true, 'engine');
      if (panner) out.connect(panner);
    }
    if (!panner) out.connect(this.engineGain!);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = 700; filter.Q.value = .8;
    const voiceGain = ctx.createGain(); voiceGain.gain.value = .72;
    filter.connect(voiceGain).connect(out);
    const mk = (type: OscillatorType, freq: number, g: number) => {
      const osc = ctx.createOscillator(); osc.type = type; osc.frequency.value = freq;
      const og = ctx.createGain(); og.gain.value = g;
      osc.connect(og).connect(filter); osc.start();
      return osc;
    };
    const oscA = mk(p.wave, Math.max(24, p.idle), .62);
    const oscB = mk('square', Math.max(18, p.idle * .5), .34);
    const oscC = mk('triangle', Math.max(36, p.idle * 2), .22);
    // Firing-rate amplitude modulation gives the putt/chug character.
    const amOsc = ctx.createOscillator(); amOsc.type = 'sine'; amOsc.frequency.value = Math.max(6, p.idle * .5);
    const amDepth = ctx.createGain(); amDepth.gain.value = .26;
    amOsc.connect(amDepth).connect(voiceGain.gain);
    amOsc.start();
    const exhaust = this.loopNoise('bandpass', 500, out, this.pinkBuf);
    const wind = this.loopNoise('bandpass', 900, out, this.whiteBuf);
    const skid = this.loopNoise('bandpass', 1150, out, this.whiteBuf);
    skid.filter.Q.value = 6;
    this.engine = {
      kind, oscA, oscB, oscC, amOsc, amDepth, filter, voiceGain, out,
      exhaust: exhaust.src, exhaustFilter: exhaust.filter, exhaustGain: exhaust.gain,
      wind: wind.src, windFilter: wind.filter, windGain: wind.gain,
      skid: skid.src, skidFilter: skid.filter, skidGain: skid.gain,
      panner, startedAt: ctx.currentTime,
    };
  }

  private crank(kind: string) {
    // Starter whirr then catch — only on the off→on transition.
    const dest = this.engineGain;
    const p = profileFor(kind);
    this.noiseBurst(.34, .035, 'bandpass', 1400, { dest, sweepTo: 900, q: 2 });
    for (let i = 0; i < 4; i++) this.tone(190 + i * 22, .07, 'square', .016, dest, 150, i * .085, .005);
    this.tone(p.idle * 1.6, .4, 'sawtooth', .03, dest, p.idle, .36, .02);
  }

  private applyEngine(state: VehicleAudioState) {
    const e = this.engine;
    if (!e || !this.ctx) return;
    // ~17 automation writes per call; 30Hz is plenty for engine params.
    const nowMs = performance.now();
    if (nowMs - this.lastEngineAt < 33) return;
    this.lastEngineAt = nowMs;
    const t = this.ctx.currentTime;
    const p = profileFor(e.kind);
    const rpm = effectiveEngineRpm(e.kind, state.rpm ?? .18,
      state.speed ?? 0, state.throttle ?? 0, state.gear);
    const speed = Number.isFinite(state.speed) ? Math.abs(state.speed!) : 0;
    const throttle = clamp(state.throttle ?? 0, -1, 1);
    const load = clamp01(Math.abs(throttle) * .8 + rpm * .35);
    // Parked/idle (or steady cruise) re-wrote ~14 automation events
    // 30x/s with identical targets. Quantized signature: steps are
    // below audibility (rpm .005, speed .25 m/s, pos .5 m) and the
    // setTargetAtTime time constants smooth the transitions anyway.
    // Numeric-field signature (r57, see lastEngineSig): same
    // quantization as the old string. Non-finite pos y/z (x is
    // finite-checked) quantize to a sentinel instead of the old
    // 'NaN' string segment, so a NaN-pos apply still throttles.
    const sig = this.lastEngineSig;
    const qRpm = Math.round(rpm * 200), qSpeed = Math.round(speed * 4);
    const qThr = Math.round(throttle * 50);
    const qSkid = Math.round(clamp01(state.skid ?? 0) * 50);
    const hasPos = !!(state.pos && Number.isFinite(state.pos.x));
    const qx = hasPos ? Math.round(state.pos!.x * 2) : 0;
    const qy = hasPos && Number.isFinite(state.pos!.y)
      ? Math.round(state.pos!.y * 2) : -999999999;
    const qz = hasPos && Number.isFinite(state.pos!.z)
      ? Math.round(state.pos!.z * 2) : -999999999;
    if (sig.kind === e.kind && sig.rpm === qRpm && sig.speed === qSpeed
      && sig.thr === qThr && sig.skid === qSkid && sig.hasPos === hasPos
      && sig.x === qx && sig.y === qy && sig.z === qz) return;
    sig.kind = e.kind; sig.rpm = qRpm; sig.speed = qSpeed;
    sig.thr = qThr; sig.skid = qSkid; sig.hasPos = hasPos;
    sig.x = qx; sig.y = qy; sig.z = qz;
    if (e.panner && state.pos && Number.isFinite(state.pos.x)
      && Number.isFinite(state.pos.y) && Number.isFinite(state.pos.z)
      && e.panner.positionX) {
      e.panner.positionX.setTargetAtTime(state.pos.x, t, .05);
      e.panner.positionY.setTargetAtTime(state.pos.y, t, .05);
      e.panner.positionZ.setTargetAtTime(state.pos.z, t, .05);
    }
    if (e.kind === 'bicycle') {
      // Profile level is 0 (no engine), but wind/skid route through
      // out too — at the startEngine level (0) they were silent.
      e.out.gain.setTargetAtTime(1, t, .08);
      e.voiceGain.gain.setTargetAtTime(0, t, .05);
      e.exhaustGain.gain.setTargetAtTime(0, t, .05);
      e.windGain.gain.setTargetAtTime(Math.min(.05, speed * .004), t, .12);
      e.windFilter.frequency.setTargetAtTime(700 + speed * 90, t, .12);
      e.skidGain.gain.setTargetAtTime(clamp01(state.skid ?? 0) * .03, t, .05);
      return;
    }
    const freq = lerp(p.idle, p.top, Math.pow(rpm, .92)) * (1 + Math.abs(throttle) * .02);
    const tc = .045;
    e.oscA.frequency.setTargetAtTime(freq, t, tc);
    e.oscB.frequency.setTargetAtTime(freq * .5, t, tc);
    e.oscC.frequency.setTargetAtTime(freq * 2.02, t, tc);
    e.amOsc.frequency.setTargetAtTime(Math.max(5, freq * Math.max(1, p.cyl) * .5), t, tc);
    e.amDepth.gain.setTargetAtTime(p.cyl <= 1 ? .34 : .2, t, .1);
    e.filter.frequency.setTargetAtTime(lerp(420, p.bright, rpm * .75 + load * .35), t, .07);
    e.voiceGain.gain.setTargetAtTime(.55 + load * .3, t, .08);
    e.out.gain.setTargetAtTime(p.level * (0.62 + rpm * .55 + load * .3), t, .08);
    e.exhaustFilter.frequency.setTargetAtTime(320 + freq * 3.2, t, .07);
    e.exhaustGain.gain.setTargetAtTime(.1 + load * .3 + rpm * .18, t, .08);
    // Wind + tyre/prop wash from road speed, independent of rpm.
    const wash = e.kind === 'boat' ? Math.min(.16, speed * .012) : Math.min(.11, Math.pow(speed / 42, 1.6) * .11);
    e.windGain.gain.setTargetAtTime(wash, t, .15);
    e.windFilter.frequency.setTargetAtTime(e.kind === 'boat' ? 520 + speed * 40 : 650 + speed * 55, t, .15);
    e.skidGain.gain.setTargetAtTime(clamp01(state.skid ?? 0) * .055, t, .04);
    e.skidFilter.frequency.setTargetAtTime(1050 + speed * 18, t, .08);
  }

  private stopEngine(immediate = false) {
    const e = this.engine;
    this.engine = null;
    if (!e || !this.ctx) return;
    const t = this.ctx.currentTime;
    const fade = immediate ? .03 : .28;
    e.out.gain.cancelScheduledValues(t);
    e.out.gain.setTargetAtTime(0, t, fade / 3);
    if (!immediate) {
      const p = profileFor(e.kind);
      e.oscA.frequency.setTargetAtTime(Math.max(20, p.idle * .55), t, .12);
    }
    const nodes = [e.oscA, e.oscB, e.oscC, e.amOsc, e.exhaust, e.wind, e.skid];
    window.setTimeout(() => {
      for (const n of nodes) { try { n.stop(); } catch { /* already stopped */ } }
      try { e.out.disconnect(); } catch { /* noop */ }
      this.releaseSpatial(e.panner);
    }, fade * 1000 + 120);
  }

  horn(kind = 'sedan', pos?: Vec3Like, dur = .42) {
    if (!this.ready()) return; // dest still created at sfx=0 (send 0, no voices)
    const now = performance.now();
    if (now - this.lastHornAt < 180) return;
    // Inaudible cues must not consume the rate limit: a horn pressed
    // while muted used to swallow the first audible horn after unmute.
    if (this.busAudible('sfx')) this.lastHornAt = now;
    const p = profileFor(kind);
    // NaN/Infinity dur made every tone reject and orphan-release the
    // dest, silencing the whole horn; fall back to the default blast.
    if (!Number.isFinite(dur) || dur <= 0) dur = .42;
    dur = Math.min(2, dur);
    const dest = this.destFor(pos);
    if (!dest) return;
    if (kind === 'bicycle') { // bell ding-ding
      this.tone(p.horn[0], .5, 'sine', .05, dest);
      this.tone(p.horn[1], .4, 'sine', .03, dest, 0, .16);
      return;
    }
    const gain = kind === 'truck' || kind === 'boat' ? .075 : .055;
    this.tone(p.horn[0], dur, 'square', gain, dest, 0, 0, .012);
    this.tone(p.horn[1], dur, 'square', gain * .8, dest, 0, 0, .012);
    this.tone(p.horn[0] * 2, dur * .8, 'triangle', gain * .35, dest, 0, 0, .012);
    this.noiseBurst(dur * .5, .012, 'bandpass', 1200, { dest });
  }

  /** Vehicle alarm: short two-tone chirps, spatial and rate-limited. */
  vehicleAlarm(pos?: Vec3Like, seconds = 2.4) {
    if (!this.ready()) return; // spatial dest contract: see horn()
    const now = performance.now();
    if (now - this.lastAlarmAt < 900) return;
    if (this.busAudible('sfx')) this.lastAlarmAt = now; // inaudible: don't consume the limit
    const dest = this.destFor(pos);
    if (!dest) return;
    // NaN seconds made chirps NaN: zero voices, rate limit still eaten.
    if (!Number.isFinite(seconds) || seconds <= 0) seconds = 2.4;
    const chirps = Math.max(2, Math.min(8, Math.round(seconds / .42)));
    for (let i = 0; i < chirps; i++) {
      this.tone(i % 2 ? 1180 : 1560, .16, 'square', .035, dest, i % 2 ? 920 : 1240, i * .42, .006);
      this.tone(i % 2 ? 590 : 780, .16, 'triangle', .018, dest, 0, i * .42, .006);
    }
  }
  /** Police siren phrase. Game calls it on a slow timer while a pursuit
   *  is active; the rate limit keeps it from stacking oscillators. */
  policeSiren(pos?: Vec3Like, intensity = 1) {
    if (!this.ready()) return; // spatial dest contract: see horn()
    const now = performance.now();
    if (now - this.lastSirenAt < 2600) return;
    if (this.busAudible('sfx')) this.lastSirenAt = now; // inaudible: don't consume the limit
    const dest = this.destFor(pos);
    if (!dest) return;
    // clamp01, not min/max: NaN intensity built a NaN gain, every
    // tone rejected and the dest was orphan-released — siren lost.
    const gain = .018 + clamp01(intensity, 1) * .026;
    for (let i = 0; i < 3; i++) {
      this.tone(720, .38, 'triangle', gain, dest, 1180, i * .82, .03);
      this.tone(1180, .38, 'triangle', gain, dest, 720, i * .82 + .4, .03);
    }
  }

  crash(intensity = 1, pos?: Vec3Like, material: 'vehicle' | 'boat' | 'soft' = 'vehicle') {
    if (!this.ready()) return; // spatial dest contract: see horn()
    const now = performance.now();
    if (now - this.lastCrashAt < 140) return;
    if (this.busAudible('sfx')) this.lastCrashAt = now; // inaudible: don't consume the limit
    const v = clamp01(intensity, .4);
    const dest = this.destFor(pos);
    if (!dest) return;
    // Body thud + crunch + (for hard hits) metal ring and glass tinkles.
    this.tone(88, .3, 'sine', .16 * v + .03, dest, 42, 0, .004);
    this.noiseBurst(.28, .14 * v + .02, 'bandpass', 900, { dest, sweepTo: 220, q: .7, buf: this.pinkBuf });
    this.noiseBurst(.12, .08 * v, 'highpass', 2400, { dest, sweepTo: 900 });
    if (material === 'vehicle' && v > .35) {
      const f = 620 + this.rand() * 700;
      this.tone(f, .55, 'triangle', .035 * v, dest, f * .93);
      this.tone(f * 1.51, .38, 'sine', .02 * v, dest);
    }
    if (material === 'boat') this.splash(.5 + v * .5, pos);
    if (v > .62 && material === 'vehicle') {
      for (let i = 0; i < 4; i++) {
        this.tone(3200 + this.rand() * 2600, .14, 'sine', .014, dest, 0, .05 + i * .045, .002);
      }
    }
  }

  door(open = true) {
    if (!this.ready() || !this.busAudible('sfx')) return;
    if (this.cueThrottled('door', 140)) return;
    this.noiseBurst(.09, .03, 'bandpass', open ? 700 : 520, { sweepTo: 300, buf: this.pinkBuf });
    this.tone(open ? 210 : 150, .14, 'triangle', .035, this.sfxGain, open ? 160 : 95, .05, .005);
    if (!open) this.tone(96, .18, 'sine', .05, this.sfxGain, 64, .06, .004);
  }

  // ------------------------------------------------------------ traffic spatial emitters
  /**
   * Pooled spatial voices for the nearest AI vehicles. Game feeds the few
   * closest each quarter second; stale voices fade out and are reaped.
   */
  setTrafficEmitters(list: TrafficEmitter[]) {
    if (!this.ready()) return;
    // Same inaudible-bus rule as the engine: reap pooled traffic
    // voices instead of rendering them under a zero SFX gain; Game
    // re-feeds emitters periodically, so they return on unmute.
    if (!this.busAudible('sfx')) {
      // Deleting the current key during Map iteration is safe.
      for (const id of this.traffic.keys()) this.removeTraffic(id);
      return;
    }
    const now = this.ctx!.currentTime;
    const n = Math.min(4, list.length);
    for (let li = 0; li < n; li++) { const item = list[li];
      if (!item.pos || !Number.isFinite(item.pos.x) || !Number.isFinite(item.pos.y)
        || !Number.isFinite(item.pos.z)) continue;
      let voice = this.traffic.get(item.id);
      if (!voice) {
        if (this.traffic.size >= 4) continue;
        const panner = this.spatial(item.pos, 7, 130, 'equalpower', true); // traffic emitter
        if (!panner) continue;
        const ctx = this.ctx!;
        const gain = ctx.createGain(); gain.gain.value = 0; gain.connect(panner);
        const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 900;
        filter.connect(gain);
        const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 60;
        const og = ctx.createGain(); og.gain.value = .5;
        osc.connect(og).connect(filter); osc.start();
        const noise = this.loopNoise('bandpass', 800, gain, this.pinkBuf);
        voice = { osc, noise: noise.src, noiseGain: noise.gain, filter, gain, panner, lastSeen: now, kind: item.kind || 'sedan', lastPos: null, lastAt: 0 };
        this.traffic.set(item.id, voice);
      }
      voice.lastSeen = now;
      voice.kind = item.kind || voice.kind;
      const p = profileFor(voice.kind);
      const speed = Number.isFinite(item.speed) ? Math.abs(item.speed!) : 0;
      const rpm = clamp01(.22 + speed / 34);
      // Pass-by Doppler from radial velocity toward the listener: an
      // approaching car rises, a receding one falls — a constant pitch
      // at constant gain read as a parked engine, not a pass-by.
      // One sqrt distance for both Doppler and the air/range terms
      // below (r57): the old shape paid Math.hypot twice per emitter
      // per 4Hz feed on the same vector (reversed). Absurd finite
      // components keep hypot so overflow behaviour is unchanged.
      const dx = this.listenerPos.x - item.pos.x;
      const dy = this.listenerPos.y - item.pos.y;
      const dz = this.listenerPos.z - item.pos.z;
      const tDist = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) > 1e150
        ? Math.hypot(dx, dy, dz)
        : Math.sqrt(dx * dx + dy * dy + dz * dz);
      let radial = 0;
      if (voice.lastPos && now - voice.lastAt >= .05) {
        const dtv = now - voice.lastAt;
        const vx = (item.pos.x - voice.lastPos.x) / dtv;
        const vy = (item.pos.y - voice.lastPos.y) / dtv;
        const vz = (item.pos.z - voice.lastPos.z) / dtv;
        radial = (vx * dx + vy * dy + vz * dz) / Math.max(1, tDist);
      }
      if (voice.lastPos) {
        voice.lastPos.x = item.pos.x; voice.lastPos.y = item.pos.y;
        voice.lastPos.z = item.pos.z;
      } else voice.lastPos = { ...item.pos };
      voice.lastAt = now;
      const freq = lerp(p.idle, p.top, rpm) * dopplerFactor(radial);
      voice.osc.frequency.setTargetAtTime(freq, now, .12);
      const airCap = clamp(14000 * Math.pow(12 / Math.max(tDist, 12), .7), 900, 14000)
        * (this.inside ? .3 : 1);
      voice.filter.frequency.setTargetAtTime(
        Math.min(500 + speed * 46, Math.max(650, airCap)), now, .15);
      const proximity = clamp(18 / Math.max(tDist, 6), .35, 1.6);
      voice.noiseGain.gain.setTargetAtTime(
        Math.min(.55, speed * .02 * proximity), now, .15);
      // Persistent panner (ref 7, max 130): inverse alone left a
      // continuous ~3.5% engine at 200 m; fade to 0 at maxDistance.
      voice.gain.gain.setTargetAtTime(p.level * .85 * rangeFade(tDist, 130), now, .2);
      if (voice.panner.positionX) {
        voice.panner.positionX.setTargetAtTime(item.pos.x, now, .09);
        voice.panner.positionY.setTargetAtTime(item.pos.y, now, .09);
        voice.panner.positionZ.setTargetAtTime(item.pos.z, now, .09);
      }
    }
  }

  private removeTraffic(id: string) {
    const voice = this.traffic.get(id);
    if (!voice) return;
    this.traffic.delete(id);
    try { voice.osc.stop(); voice.noise.stop(); voice.gain.disconnect(); } catch { /* noop */ }
    this.releaseSpatial(voice.panner);
  }

  private reapTraffic() {
    // Empty guard (r57): update() calls this every rendered frame;
    // with no traffic voices (menu, on foot far from traffic) the
    // Map iterator + entry destructuring allocated per frame.
    if (!this.ctx || !this.traffic.size) return;
    const now = this.ctx.currentTime;
    for (const [id, voice] of this.traffic) {
      if (now - voice.lastSeen > 1.1) {
        voice.gain.gain.setTargetAtTime(0, now, .12);
        if (now - voice.lastSeen > 1.8) this.removeTraffic(id);
      }
    }
  }

  // ------------------------------------------------------------ body / world one-shots
  step(run = false, surface: SurfaceKind = 'concrete', intensity = 1, pos?: Vec3Like) {
    if (!this.ready()) return; // spatial dest contract: see horn()
    this.stepSide *= -1;
    let dest: AudioNode | null;
    if (pos) dest = this.spatial(pos, 3, 60, 'equalpower'); // remote footsteps
    else {
      // Own feet: slight alternating pan sells the gait without spatial cost.
      const pan = this.ctx!.createStereoPanner();
      pan.pan.value = this.stepSide * .14;
      pan.connect(this.sfxGain!);
      this.registerDest(pan, null);
      dest = pan;
    }
    if (!dest) return;
    const v = clamp01(intensity, .8) * (run ? 1.25 : 1);
    // Wet pavement splashes underfoot in rain (dry concrete steps in a
    // downpour broke the weather read more than the rain bed sold it).
    if (this.rainLevel > 0 && !this.inside
      && (surface === 'concrete' || surface === 'asphalt' || surface === 'wood'))
      this.noiseBurst(.13, .02 * v * (0.5 + this.rainLevel), 'bandpass', 1700,
        { dest, sweepTo: 700, buf: this.pinkBuf });
    switch (surface) {
      case 'water':
        this.noiseBurst(.16, .045 * v, 'bandpass', 1300, { dest, sweepTo: 620, buf: this.pinkBuf });
        this.tone(340 + this.rand() * 120, .1, 'sine', .016 * v, dest, 180);
        break;
      case 'grass':
        this.noiseBurst(.11, .026 * v, 'highpass', 2600, { dest, sweepTo: 1500 });
        this.tone(96, .07, 'sine', .014 * v, dest, 70);
        break;
      case 'sand':
        this.noiseBurst(.15, .032 * v, 'bandpass', 1900, { dest, sweepTo: 900, buf: this.pinkBuf });
        break;
      case 'wood':
        this.tone(190 + this.rand() * 40, .11, 'triangle', .032 * v, dest, 130);
        this.noiseBurst(.05, .018 * v, 'bandpass', 1100, { dest });
        break;
      case 'indoor':
        this.tone(150 + this.rand() * 30, .1, 'triangle', .026 * v, dest, 105);
        this.noiseBurst(.05, .014 * v, 'bandpass', 1500, { dest });
        break;
      case 'dirt':
        this.noiseBurst(.1, .03 * v, 'lowpass', 900, { dest, sweepTo: 420, buf: this.pinkBuf });
        this.tone(82, .08, 'sine', .02 * v, dest, 60);
        break;
      case 'asphalt':
        this.noiseBurst(.07, .03 * v, 'bandpass', 1500, { dest, sweepTo: 800 });
        this.tone(104, .07, 'triangle', .02 * v, dest, 76);
        break;
      default: // concrete
        this.noiseBurst(.06, .032 * v, 'bandpass', 1900, { dest, sweepTo: 950 });
        this.tone(118, .07, 'triangle', .022 * v, dest, 84);
    }
  }

  land(intensity = .6, surface: SurfaceKind = 'concrete') {
    if (!this.ready() || !this.busAudible('sfx')) return;
    if (this.cueThrottled('land', 140)) return;
    const v = clamp01(intensity, .6);
    if (surface === 'water') { this.splash(.4 + v * .6); return; }
    this.step(true, surface, .7 + v * .6);
    this.tone(72, .18, 'sine', .05 * v + .015, this.sfxGain, 48, 0, .004);
    this.noiseBurst(.14, .035 * v, 'lowpass', 700, { sweepTo: 300, buf: this.pinkBuf });
  }

  jump() {
    if (!this.ready() || !this.busAudible('sfx')) return;
    if (this.cueThrottled('jump', 140)) return;
    this.noiseBurst(.14, .016, 'bandpass', 900, { sweepTo: 1700, buf: this.pinkBuf });
  }

  splash(intensity = .7, pos?: Vec3Like) {
    if (!this.ready()) return; // spatial dest contract: see horn()
    if (this.cueThrottled('splash', 180, this.busAudible('sfx'))) return;
    const v = clamp01(intensity, .7);
    const dest = this.destFor(pos);
    if (!dest) return;
    this.noiseBurst(.4, .07 * v + .015, 'bandpass', 1500, { dest, sweepTo: 520, buf: this.pinkBuf });
    this.tone(420, .22, 'sine', .03 * v, dest, 150);
    for (let i = 0; i < 3; i++) {
      this.tone(900 + this.rand() * 900, .07, 'sine', .012 * v, dest, 500, .08 + i * .07, .003);
    }
  }

  /** Positional cue (bird / bell / horn / chime…) at a world position. */
  spatialCueAt(kind: string, pos: Vec3Like) {
    if (!this.ready()) return; // spatial dest contract: see horn()
    if (kind === 'horn') { this.horn('sedan', pos, .5); return; }
    if (kind === 'splash') { this.splash(.8, pos); return; }
    const dest = this.spatial(pos, 7, 150, 'equalpower'); // positional cue
    if (!dest) return;
    switch (kind) {
      case 'bird': {
        const base = 2600 + this.rand() * 1200;
        this.tone(base, .1, 'sine', .03, dest, base * 1.2);
        this.tone(base * 1.08, .09, 'sine', .026, dest, base * 1.3, .14);
        break;
      }
      case 'bell':
        this.tone(880, 1.8, 'sine', .045, dest);
        this.tone(880 * 2.76, .8, 'sine', .014, dest);
        this.tone(880 * .5, 2.2, 'sine', .02, dest);
        break;
      case 'chime':
        this.tone(1318, .7, 'sine', .03, dest);
        this.tone(1760, .9, 'sine', .024, dest, 0, .12);
        break;
      case 'clank': this.portClank(dest); break;
      default: this.tone(660, .3, 'sine', .03, dest, 880);
    }
  }

  /** Back-compat pan/distance cue, now routed through a real HRTF panner. */
  spatialCue(kind: string, pan = 0, dist = 10) {
    if (!this.ready()) return;
    // NaN/Infinity pan/dist built a NaN position and the finite check fell
    // back to the listener: the cue blasted at full volume on top of
    // the player instead of sitting off to the side.
    const d = Number.isFinite(dist) ? Math.max(2, dist) : 10;
    const side = (Number.isFinite(pan) ? clamp(pan, -1, 1) : 0) * d;
    const pos = {
      x: this.listenerPos.x + side,
      y: this.listenerPos.y + 1,
      z: this.listenerPos.z - d * .7,
    };
    this.spatialCueAt(kind, pos);
  }

  // ------------------------------------------------------------ UI / feedback
  ui(cue: UiCue = 'click') {
    if (!this.ready()) return;
    // Muted/master-0: schedule nothing (master gain already silences
    // it, but the voices would still eat the shared voice cap).
    if (this.settings.muted || this.settings.master <= 0 || this.settings.sfx <= 0) return;
    // Hover/click delegation in main can fire many times a second
    // sweeping across a toolbar; throttle per cue so UI feedback
    // never machine-guns or starves world SFX.
    const nowMs = performance.now();
    const minGap = cue === 'hover' ? 90 : cue === 'click' ? 45 : 60;
    // -Infinity, not 0: performance.now() is page age, so a 0 stamp
    // swallowed the first hover/click cue of a fast menu interaction.
    if (nowMs - (this.lastUiCueAt[cue] ?? -Infinity) < minGap) return;
    this.lastUiCueAt[cue] = nowMs;
    const dest = this.uiGain;
    switch (cue) {
      case 'hover': this.tone(880, .05, 'sine', .014, dest); break;
      case 'back':
        this.tone(587, .12, 'triangle', .03, dest, 440);
        break;
      case 'confirm':
        this.tone(659, .14, 'triangle', .04, dest);
        this.tone(988, .2, 'triangle', .04, dest, 0, .07);
        break;
      case 'error':
        this.tone(220, .18, 'square', .028, dest, 185);
        this.tone(185, .22, 'square', .024, dest, 155, .1);
        break;
      case 'notify':
        this.tone(1046, .16, 'sine', .035, dest);
        this.tone(1568, .24, 'sine', .028, dest, 0, .1);
        break;
      case 'quest':
        [523, 659, 784, 1046].forEach((f, i) => this.tone(f, .34, 'triangle', .04, dest, 0, i * .09, .006));
        break;
      case 'coin':
        this.tone(1568, .09, 'square', .022, dest);
        this.tone(2093, .22, 'square', .02, dest, 0, .06);
        break;
      default:
        this.tone(740, .07, 'sine', .03, dest, 880);
        this.noiseBurst(.03, .01, 'highpass', 4000, { dest });
    }
  }

  success() {
    if (!this.ready() || this.settings.muted || this.settings.master <= 0 || this.settings.sfx <= 0) return;
    if (this.cueThrottled('success', 160)) return;
    [523, 659, 784, 1046].forEach((f, i) => {
      this.tone(f, .42, 'triangle', .045, this.uiGain, 0, i * .085, .006);
      if (this.uiSend) this.tone(f * 2, .5, 'sine', .012, this.uiSend, 0, i * .085, .01);
    });
  }

  fail() {
    if (!this.ready() || this.settings.muted || this.settings.master <= 0 || this.settings.sfx <= 0) return;
    if (this.cueThrottled('fail', 160)) return;
    this.tone(392, .3, 'triangle', .04, this.uiGain, 330);
    this.tone(330, .45, 'triangle', .04, this.uiGain, 262, .16);
  }

  pickup() {
    if (!this.ready() || this.settings.muted || this.settings.master <= 0 || this.settings.sfx <= 0) return;
    if (this.cueThrottled('pickup', 90)) return;
    this.tone(880, .16, 'triangle', .04, this.uiGain, 1318, 0, .005);
    this.tone(1760, .22, 'sine', .02, this.uiGain, 0, .06, .005);
  }

  // ------------------------------------------------------------ voice ducking
  /**
   * Duck music/ambient under conversation. Takes ONLY speaking booleans
   * (already computed by VoiceChat for its indicator) — no audio data ever
   * reaches this module, and nothing is recorded or stored.
   */
  setVoiceActive(localSpeaking: boolean, remoteSpeaking: boolean) {
    this.voiceLocal = !!localSpeaking;
    this.voiceRemote = !!remoteSpeaking;
    if (this.voiceLocal || this.voiceRemote) {
      this.duckHoldUntil = performance.now() + 450;
      this.applyDuck(true);
    }
  }

  private musicDuckFactor() {
    const base = this.overlayDucked ? (this.ducked ? .1 : .16) : this.ducked ? .3 : 1;
    // Indoors the score sits behind the room like every other bed
    // (ambient muffles to .22 + 1100 Hz); full-bright music over a
    // muffled interior broke the same-space read. Wet sends follow
    // through refreshSendGains' use of this factor.
    return this.inside ? base * .55 : base;
  }
  private ambientDuckFactor() {
    return this.overlayDucked ? .22 : this.ducked ? .5 : 1;
  }
  private sfxDuckFactor() {
    return this.overlayDucked ? .14 : this.ducked ? .78 : 1;
  }

  /** One gain computation for voice duck + UI overlay duck, so the two
   *  can never fight (closing pause must not un-duck live speech, and
   *  speech ending must not un-duck an open LUMA/settings layer). */
  private refreshDuckGains(tc = .12) {
    if (!this.ctx) return; // recorded; resume() applies it on unlock
    const t = this.ctx.currentTime;
    this.musicDuck?.gain.setTargetAtTime(this.musicDuckFactor(), t, tc);
    this.ambientDuck?.gain.setTargetAtTime(this.ambientDuckFactor(), t, tc);
    this.sfxDuck?.gain.setTargetAtTime(this.sfxDuckFactor(), t, tc);
    this.engineGain?.gain.setTargetAtTime(this.overlayDucked ? 0 : 1, t,
      this.overlayDucked ? .035 : .09);
    this.refreshSendGains(tc);
  }

  private applyDuck(on: boolean) {
    if (on === this.ducked && this.ctx) return; // already applied to gains
    this.ducked = on;
    // Fast attack, slow release: no pumping under conversation.
    this.refreshDuckGains(on ? .07 : .38);
  }

  /**
   * Pause / LUMA / settings / lobby / credits over live play: engine
   * cuts out, music + ambient + world SFX drop to a bed. UI cues stay
   * audible (uiGain bypasses the duck) so the overlay still answers.
   * Safe before unlock — the state is recorded and applied in resume().
   */
  setOverlayDucked(on: boolean) {
    const next = !!on;
    if (next === this.overlayDucked && this.ctx) return;
    this.overlayDucked = next;
    this.refreshDuckGains(next ? .05 : .16);
  }
  get isOverlayDucked() { return this.overlayDucked; }

  // ------------------------------------------------------------ cinematic
  /**
   * Intro/outro motif on the shared context, routed to master with
   * the music slider folded into its own gain: mute/master/music
   * volume govern it, the overlay duck lowers the game bed under it
   * (not the motif itself), and it can never stack a second context.
   * Starting one replaces any current/pending cinematic. Returns false
   * when muted/zero-volume or the context is not unlocked yet; a
   * suspended context (autoplay policy) queues exactly one pending
   * motif that stopCinematic() can still cancel before it sounds.
   */
  playCinematic(kind: CinematicKind): boolean {
    this.stopCinematic(.03);
    if (this.settings.muted || this.settings.master <= 0 || this.settings.music <= 0)
      return false;
    if (!this.ctx || !this.master) return false;
    if (this.ctx.state !== 'running') {
      this.pendingCinematic = kind;
      // Keep the pending motif if this resume resolves without the
      // context running; flushPendingCinematic on a later unlock /
      // visibility return starts it. stopCinematic still cancels.
      void this.ctx.resume().then(() => this.flushPendingCinematic())
        .catch(() => { /* stays pending for the next unlock */ });
      return true;
    }
    this.startCinematic(kind);
    return true;
  }

  /** Skip/close/mute: fade the motif out and stop every source. */
  stopCinematic(fadeSeconds = .12) {
    this.pendingCinematic = null;
    const voice = this.cinematic;
    this.cinematic = null;
    if (!voice) return;
    if (voice.timer) window.clearTimeout(voice.timer);
    const fade = Math.max(0, Math.min(2, Number.isFinite(fadeSeconds) ? fadeSeconds : .12));
    if (this.ctx && fade > 0) {
      const t = this.ctx.currentTime;
      try {
        voice.gain.gain.cancelScheduledValues(t);
        voice.gain.gain.setTargetAtTime(0, t, Math.max(.01, fade / 3));
      } catch { /* context closing */ }
    }
    const stopAll = () => {
      for (const src of voice.sources) {
        try { src.stop(); } catch { /* already stopped */ }
        try { src.disconnect(); } catch { /* noop */ }
      }
      voice.sources.clear();
      try { voice.gain.disconnect(); } catch { /* noop */ }
    };
    if (fade > 0) window.setTimeout(stopAll, fade * 1000 + 60);
    else stopAll();
  }
  get cinematicKind(): CinematicKind | null {
    return this.cinematic?.kind ?? this.pendingCinematic;
  }

  private startCinematic(kind: CinematicKind) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    if (this.settings.muted || this.settings.master <= 0 || this.settings.music <= 0) return;
    const score = CINEMATIC_SCORES[kind];
    const t0 = ctx.currentTime + .03;
    // Straight to master (mute/master apply there) with the music
    // slider folded in; bypassing musicDuck keeps the motif at full
    // level while the overlay duck lowers engine/music underneath.
    const gain = ctx.createGain();
    gain.gain.value = .55 * this.settings.music;
    gain.connect(this.master);
    const voice: CinematicVoice = { kind, gain, sources: new Set(), timer: 0 };
    this.cinematic = voice;
    const track = <T extends AudioScheduledSourceNode>(src: T): T => {
      voice.sources.add(src);
      src.onended = () => { voice.sources.delete(src); };
      return src;
    };
    try {
      // Short generated impulse reverb; its return lands on the motif
      // gain, so the wet path obeys the same volume/mute/duck path.
      const verb = ctx.createConvolver();
      const vlen = Math.floor(ctx.sampleRate * 1.4);
      const vbuf = ctx.createBuffer(2, vlen, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = vbuf.getChannelData(ch);
        for (let i = 0; i < vlen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / vlen, 2.6);
      }
      verb.buffer = vbuf;
      const wet = ctx.createGain(); wet.gain.value = .22;
      verb.connect(wet).connect(gain);
      const send = (node: AudioNode) => { node.connect(gain); node.connect(verb); };
      // String pad: detuned saws through a slow lowpass swell.
      const padFilter = ctx.createBiquadFilter();
      padFilter.type = 'lowpass'; padFilter.Q.value = .4;
      padFilter.frequency.setValueAtTime(520, t0);
      padFilter.frequency.linearRampToValueAtTime(980, t0 + score.dur * .55);
      padFilter.frequency.linearRampToValueAtTime(620, t0 + score.dur);
      const padGain = ctx.createGain();
      padGain.gain.setValueAtTime(0, t0);
      padGain.gain.linearRampToValueAtTime(.045, t0 + 1.1);
      padGain.gain.setValueAtTime(.045, t0 + score.dur - 1.4);
      padGain.gain.linearRampToValueAtTime(0, t0 + score.dur);
      padFilter.connect(padGain); send(padGain);
      for (const freq of score.pad) for (const det of [-5, 5]) {
        const o = track(ctx.createOscillator()); o.type = 'sawtooth';
        o.frequency.value = freq; o.detune.value = det;
        o.connect(padFilter); o.start(t0); o.stop(t0 + score.dur + .1);
      }
      // Piano-like notes: fundamental + decaying harmonics, fast attack.
      for (const [freq, at, vel] of score.piano) {
        const start = t0 + at;
        for (const [mult, amp, dec] of [[1, 1, 2.6], [2, .42, 1.5], [3, .16, .8], [4.02, .06, .4]] as const) {
          const o = track(ctx.createOscillator());
          o.type = mult === 1 ? 'triangle' : 'sine';
          o.frequency.value = freq * mult;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0, start);
          g.gain.linearRampToValueAtTime(.14 * vel * amp, start + .008);
          g.gain.exponentialRampToValueAtTime(.0001, start + dec);
          o.connect(g); send(g); o.start(start); o.stop(start + dec + .1);
        }
      }
      // Subtle whoosh: bandpassed noise sweeping up as the light opens.
      const nlen = Math.floor(ctx.sampleRate * 1.3);
      const nbuf = ctx.createBuffer(1, nlen, ctx.sampleRate);
      const nd = nbuf.getChannelData(0);
      for (let i = 0; i < nlen; i++) nd[i] = Math.random() * 2 - 1;
      const noise = track(ctx.createBufferSource()); noise.buffer = nbuf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.1;
      const wt = t0 + score.whooshAt;
      bp.frequency.setValueAtTime(380, wt);
      bp.frequency.exponentialRampToValueAtTime(2300, wt + .55);
      bp.frequency.exponentialRampToValueAtTime(640, wt + 1.2);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0, wt);
      ng.gain.linearRampToValueAtTime(.028, wt + .5);
      ng.gain.linearRampToValueAtTime(0, wt + 1.25);
      noise.connect(bp).connect(ng); send(ng);
      noise.start(wt); noise.stop(wt + 1.3);
      // Light shimmer at the reveal.
      const st = t0 + score.shimmerAt;
      for (const [freq, at] of [[1318.5, 0], [1760, .09], [2637, .2]] as const) {
        const o = track(ctx.createOscillator()); o.type = 'sine'; o.frequency.value = freq;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, st + at);
        g.gain.linearRampToValueAtTime(.016, st + at + .05);
        g.gain.exponentialRampToValueAtTime(.0001, st + at + 1.1);
        o.connect(g); send(g); o.start(st + at); o.stop(st + at + 1.2);
      }
      // End-of-motif cleanup follows the AUDIO clock, not wall time:
      // hiding the tab suspends the context (currentTime freezes)
      // while setTimeout keeps running, so the old timer stopped the
      // motif mid-phrase and returning to the tab found it gone.
      const endAt = t0 + score.dur + 1.2;
      const armEnd = () => {
        const remainMs = Math.max(0, (endAt - ctx.currentTime) * 1000);
        voice.timer = window.setTimeout(() => {
          if (this.cinematic !== voice) return;
          // Closed context (dispose normally clears this timer, an
          // external close does not): currentTime never advances, so
          // re-arming would poll every 500ms for the life of the tab.
          if (ctx.state === 'closed') return;
          if (ctx.state !== 'running' || ctx.currentTime < endAt - .05) {
            armEnd(); return;
          }
          this.stopCinematic(.25);
        }, ctx.state === 'running' ? remainMs : 500);
      };
      armEnd();
    } catch {
      // Sound is decoration, never a blocker — but leave no half graph.
      if (this.cinematic === voice) this.cinematic = null;
      for (const src of voice.sources) {
        try { src.stop(); } catch { /* noop */ }
        try { src.disconnect(); } catch { /* noop */ }
      }
      try { gain.disconnect(); } catch { /* noop */ }
    }
  }

  // ------------------------------------------------------------ per-frame
  update(dt: number) {
    if (!this.ctx || !this.unlocked) return; // never creates a context
    if (this.ctx.state !== 'running') return;
    // dt is the RAW frame time (Game passes it uncapped): the EMA
    // drives scheduler horizon / layer thinning / voice cap.
    if (dt > 0 && dt < 2) this.frameEmaMs = this.frameEmaMs * .85 + dt * 1000 * .15;
    const step = clamp(dt, 0, .1);
    this.updateMusic(step);

    this.envTimer -= step;
    if (this.envTimer <= 0) {
      this.envTimer = .25; this.applyEnvironment();
      // Disconnect ambient beds that have faded to silence: typically
      // 6-8 of the 10 layers sit at gain 0 in any given district, each
      // still rendering a looping source + filter per audio quantum.
      // 6 s grace covers the 1.5 s crossfade tail; layerTarget()
      // reconnects instantly when a bed is needed again.
      const nowMs = performance.now();
      for (const layer of this.layers.values()) {
        if (!layer.connected || layer.level > .0005) continue;
        if (!layer.silentSince) { layer.silentSince = nowMs; continue; }
        if (nowMs - layer.silentSince > 6000) {
          try { layer.gain.disconnect(); } catch { /* noop */ }
          layer.connected = false;
        }
      }
    }

    this.ambientCueTimer -= step;
    if (this.ambientCueTimer <= 0) {
      const density = this.inside ? 9 : this.isNight ? 4.5 : 3.2;
      this.ambientCueTimer = density * (.55 + this.rand());
      this.ambientCue();
    }

    // Fallback scheduler only: when Game wires env.onLightning, thunder
    // follows the visual flash (distance = flash-to-rumble delay).
    // Mưa lớn thunders too — it used to be bão-only.
    if (!this.externalThunder && this.rainLevel >= .8) {
      this.thunderTimer -= step;
      if (this.thunderTimer <= 0) {
        const storm = this.rainLevel >= .95;
        this.thunderTimer = storm ? 13 + this.rand() * 24 : 24 + this.rand() * 30;
        this.thunder(storm ? .25 + this.rand() * .7 : .45 + this.rand() * .5);
      }
    }

    // Bicycle chain clicks scale with wheel speed. Not under an
    // overlay: engineGain is cut to 0 there, so the clicks were
    // scheduled inaudibly and only ate voice-cap slots behind pause.
    if (this.engine?.kind === 'bicycle' && this.engineState.on && !this.overlayDucked) {
      const speed = Number.isFinite(this.engineState.speed) ? Math.abs(this.engineState.speed!) : 0;
      this.chainTimer -= step * (1 + speed * .9);
      if (speed > .8 && this.chainTimer <= 0) {
        this.chainTimer = .5;
        this.noiseBurst(.03, .012 + Math.min(.02, speed * .0015), 'bandpass', 2600, { dest: this.engineGain, q: 3 });
      }
    }

    if (this.ducked && !this.voiceLocal && !this.voiceRemote && performance.now() > this.duckHoldUntil) {
      this.applyDuck(false);
    }
    this.reapTraffic();
  }

  /** QA/debug snapshot (also surfaced via Game.state()). */
  snapshot() {
    return {
      unlocked: this.unlocked,
      ctxState: this.ctx?.state || 'none',
      mood: this.mood,
      motif: this.mood === 'menu' || this.mood === 'night' ? this.mood : null,
      pendingMood: this.pendingMood,
      intensity: Math.round(this.intensity * 100) / 100,
      district: this.district,
      musicDistrict: this.musicDistrict,
      tempo: Math.round(this.tempoSmooth),
      districtName: this.districtName,
      weather: this.weather,
      hour: Math.round(this.hour * 100) / 100,
      inside: this.inside,
      rain: this.rainLevel,
      ducked: this.ducked,
      overlayDucked: this.overlayDucked,
      cinematic: this.cinematicKind,
      engineKind: this.engine?.kind || null,
      trafficVoices: this.traffic.size,
      spatialDests: this.spatialDests.size,
      activeVoices: this.activeVoices,
      voiceCap: this.voiceCap(),
      voicesPeak: this.voicesPeak,
      nodesPerSec: this.nodesPerSec,
      droppedSteps: this.droppedSteps,
      frameEmaMs: Math.round(this.frameEmaMs),
      settings: { ...this.settings },
    };
  }
}
