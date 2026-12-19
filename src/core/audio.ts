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
// Real AudioParams throw on non-finite automation values, so a NaN
// entity position/speed must never reach the graph (it would break
// the caller's frame loop every tick until the entity recovered).
const finiteVec = (v: Vec3Like | undefined, fallback: Vec3Like): Vec3Like =>
  v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)
    ? { x: v.x, y: v.y, z: v.z } : { ...fallback };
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
interface SpatialDest { node: AudioNode; send: GainNode | null; refs: number; used: boolean; persistent: boolean; timer: number }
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
}

// Per-vehicle acoustic profile: idle/top firing frequency, cylinder-ish AM
// rate, brightness and level. Bicycles get chain/tyre noise instead of an
// engine; boats get a low putt + prop wash.
const ENGINE_PROFILES: Record<string, { idle: number; top: number; cyl: number; bright: number; level: number; wave: OscillatorType; horn: [number, number] }> = {
  bicycle:   { idle: 0,   top: 0,   cyl: 0, bright: 900,  level: 0,    wave: 'triangle', horn: [1568, 2093] },
  motorbike: { idle: 52,  top: 210, cyl: 1, bright: 2400, level: .16,  wave: 'sawtooth', horn: [660, 880] },
  scooter:   { idle: 48,  top: 165, cyl: 1, bright: 1700, level: .12,  wave: 'sawtooth', horn: [622, 830] },
  sportbike: { idle: 62,  top: 330, cyl: 4, bright: 4200, level: .17,  wave: 'sawtooth', horn: [740, 988] },
  dirtbike:  { idle: 50,  top: 230, cyl: 1, bright: 2600, level: .17,  wave: 'square',   horn: [587, 784] },
  sedan:     { idle: 38,  top: 150, cyl: 4, bright: 1300, level: .11,  wave: 'sawtooth', horn: [370, 466] },
  hatchback: { idle: 40,  top: 160, cyl: 4, bright: 1500, level: .11,  wave: 'sawtooth', horn: [392, 494] },
  suv:       { idle: 34,  top: 128, cyl: 6, bright: 1100, level: .13,  wave: 'sawtooth', horn: [349, 440] },
  pickup:    { idle: 33,  top: 122, cyl: 6, bright: 1050, level: .14,  wave: 'sawtooth', horn: [330, 415] },
  sportscar: { idle: 46,  top: 265, cyl: 8, bright: 3400, level: .16,  wave: 'sawtooth', horn: [440, 554] },
  supercar:  { idle: 52,  top: 340, cyl: 10, bright: 4600, level: .17, wave: 'sawtooth', horn: [466, 587] },
  truck:     { idle: 27,  top: 92,  cyl: 6, bright: 760,  level: .17,  wave: 'sawtooth', horn: [262, 330] },
  delivery:  { idle: 32,  top: 118, cyl: 4, bright: 950,  level: .14,  wave: 'sawtooth', horn: [311, 392] },
  boat:      { idle: 30,  top: 105, cyl: 3, bright: 820,  level: .15,  wave: 'triangle', horn: [220, 277] },
};
const profileFor = (kind?: string) => ENGINE_PROFILES[kind || 'sedan'] || ENGINE_PROFILES.sedan;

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
  private lastCrashAt = 0;
  private lastHornAt = 0;
  private lastAlarmAt = 0;
  private lastSirenAt = 0;
  private stepSide = 1;
  private chainTimer = 0;

  // Environment / music state (set from Game each fixed tick; cheap).
  private weather = 'nắng nhẹ';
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
  private intensityTarget = 0;
  private musicStep = 0;             // 16th-note step in the bar
  private bar = 0;
  private nextStepAt = 0;
  private melodySeed = 7;

  // Voice ducking (booleans only — see header).
  private voiceLocal = false;
  private voiceRemote = false;
  private duckHoldUntil = 0;
  private ducked = false;
  private onVisibility = () => {
    if (!this.ctx || !this.unlocked) return;
    if (document.hidden) void this.ctx.suspend().catch(() => {});
    else void this.ctx.resume().catch(() => {});
  };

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
        // Duck requested before the context existed was recorded but
        // never applied to any gain; applyDuck() then early-returned
        // forever (on === ducked) while speech continued.
        if (this.ducked || this.voiceLocal || this.voiceRemote) {
          this.ducked = false;
          this.applyDuck(true);
        }
        this.nextStepAt = this.ctx.currentTime + .08;
        document.addEventListener('visibilitychange', this.onVisibility);
      } catch { this.ctx = null; return false; }
    }
    this.unlocked = true;
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
    this.applyVolumes(true);
    this.applyEnvironment(true);
    return true;
  }
  unlock() { return this.resume(); }

  /** Back-compat: reports readiness, never creates a context (no autoplay). */
  ensure(): boolean { return !!this.ctx && this.unlocked; }

  dispose() {
    document.removeEventListener('visibilitychange', this.onVisibility);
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
    this.voiceLocal = false;
    this.voiceRemote = false;
    this.engineState = { on: false };
    const ctx = this.ctx;
    this.ctx = null; this.unlocked = false;
    if (ctx) void ctx.close().catch(() => {});
  }

  // ------------------------------------------------------------ graph
  private buildGraph() {
    const ctx = this.ctx!;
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

  private applyVolumes(instant = false) {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const tc = instant ? .01 : .05;
    const s = this.settings;
    this.master.gain.setTargetAtTime(s.muted ? 0 : s.master * .9, t, tc);
    this.musicGain?.gain.setTargetAtTime(s.music, t, tc);
    this.sfxGain?.gain.setTargetAtTime(s.sfx, t, tc);
    this.ambientGain?.gain.setTargetAtTime(s.ambient, t, tc);
    if (this.engineGain) this.engineGain.gain.setTargetAtTime(1, t, tc);
    if (this.uiGain) this.uiGain.gain.setTargetAtTime(Math.min(1, s.sfx + .15), t, tc);
    this.refreshSendGains(tc);
  }

  /** Wet-send levels mirror their bus volume and duck state. */
  private refreshSendGains(tc = .05) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const s = this.settings;
    const musicWet = s.music * (this.ducked ? .3 : 1);
    this.musicSend?.gain.setTargetAtTime(musicWet, t, tc);
    this.delaySend?.gain.setTargetAtTime(musicWet, t, tc);
    this.uiSend?.gain.setTargetAtTime(Math.min(1, s.sfx + .15), t, tc);
    const sfxWet = .35 * s.sfx * (this.ducked ? .78 : 1);
    for (const dest of this.spatialDests.values()) {
      dest.send?.gain.setTargetAtTime(sfxWet, t, tc);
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
    if (opts.inside !== undefined) this.inside = opts.inside;
    if (opts.playerPos) this.playerPos = finiteVec(opts.playerPos, this.playerPos);
    this.refreshMood();
  }

  private districtKind(d: string): DistrictKind {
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
    const w = this.weather.toLowerCase();
    if (w.includes('bão')) return 1;
    if (w.includes('mưa lớn') || w.includes('mưa to')) return .85;
    if (w.includes('mưa')) return .6;
    if (w.includes('lất phất') || w.includes('phùn')) return .3;
    return 0;
  }
  private get isNight() { return this.hour >= 18.4 || this.hour < 5.2; }
  private get isDawnDusk() { return (this.hour >= 5.2 && this.hour < 7) || (this.hour >= 17 && this.hour < 18.4); }

  setListener(posIn: Vec3Like, forwardIn: Vec3Like, upIn: Vec3Like = { x: 0, y: 1, z: 0 }) {
    const pos = finiteVec(posIn, this.listenerPos);
    const forward = finiteVec(forwardIn, { x: 0, y: 0, z: -1 });
    const up = finiteVec(upIn, { x: 0, y: 1, z: 0 });
    const moved = Math.hypot(pos.x - this.listenerPos.x, pos.y - this.listenerPos.y,
      pos.z - this.listenerPos.z);
    this.listenerPos = { ...pos };
    if (!this.ctx) return;
    // 9 setTargetAtTime calls per frame is pure automation churn on a
    // weak main thread; 20Hz (or a real move) is inaudibly different.
    const nowMs = performance.now();
    if (moved < .4 && nowMs - this.lastListenerAt < 50) return;
    this.lastListenerAt = nowMs;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(pos.x, t, .03);
      l.positionY.setTargetAtTime(pos.y, t, .03);
      l.positionZ.setTargetAtTime(pos.z, t, .03);
      l.forwardX.setTargetAtTime(forward.x, t, .03);
      l.forwardY.setTargetAtTime(forward.y, t, .03);
      l.forwardZ.setTargetAtTime(forward.z, t, .03);
      l.upX.setTargetAtTime(up.x, t, .03);
      l.upY.setTargetAtTime(up.y, t, .03);
      l.upZ.setTargetAtTime(up.z, t, .03);
    } else if (typeof l.setPosition === 'function') {
      l.setPosition(pos.x, pos.y, pos.z);
      l.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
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
    const base: Record<string, number> = {
      city: d === 'city' ? .05 * day : d === 'market' ? .022 : d === 'port' ? .016 : .006,
      market: d === 'market' ? .038 * (night ? .35 : 1) : d === 'city' ? .01 * day : 0,
      sea: d === 'sea' ? .075 : d === 'port' ? .03 : d === 'rural' ? .012 : .004,
      // Storm wind is a bed of its own, gusting slowly; it used to be
      // district-only, so a bão in the centre sounded like light rain.
      wind: (d === 'mountain' ? .055 : d === 'sea' ? .02 : d === 'rural' ? .014 : .008)
        + (rain >= .95 ? .085 : rain >= .8 ? .045 : rain > 0 ? .014 : 0)
          * (1 + .35 * Math.sin(performance.now() * .0009)
               + .18 * Math.sin(performance.now() * .0027)),
      stream: d === 'mountain' ? .026 : d === 'rural' ? .01 : 0,
      port: d === 'port' ? .05 : 0,
      rural: (d === 'rural' ? .02 : d === 'mountain' ? .012 : .003) * (night ? 1.5 : .8),
      rain: rain * .085,
      rainBody: rain * .055,
      room: this.inside ? .02 : 0,
    };
    for (const [name, value] of Object.entries(base)) {
      // Rain on a roof is heard from inside; the outdoor beds are muffled.
      const v = name === 'room' ? value : name.startsWith('rain') ? value * (this.inside ? .55 : 1) : value * muffle * (1 - rain * .35);
      this.layerTarget(name, v, tc);
    }
    // Heavier rain is brighter/harder: hiss + body filters open up.
    for (const [name, freq] of [['rain', 1050 + rain * 850],
      ['rainBody', 650 + rain * 550]] as const) {
      const layer = this.layers.get(name);
      if (layer && Math.abs(layer.filter.frequency.value - freq) > 40)
        layer.filter.frequency.setTargetAtTime(freq, this.ctx.currentTime, tc);
    }
    if (this.ambientFilter) {
      const cutoff = this.inside ? 1100 : rain > 0 ? 5200 : 9000;
      this.ambientFilter.frequency.setTargetAtTime(cutoff, this.ctx.currentTime, tc);
    }
    if (this.reverbGain) {
      const wet = this.inside ? .22 : d === 'mountain' ? .65 : d === 'city' || d === 'market' ? .45 : .55;
      this.reverbGain.gain.setTargetAtTime(wet, this.ctx.currentTime, tc);
    }
  }

  // ------------------------------------------------------------ primitives
  private ready() { return !!this.ctx && this.ctx.state === 'running'; }

  private registerDest(node: AudioNode, send: GainNode | null, persistent = false) {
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
    this.spatialDests.set(node, { node, send, refs: 0, used: false, persistent, timer });
  }
  /** A capped voice means no voice in this cue will ever retain the
   *  destination (the cap cannot free up inside one call stack), so an
   *  unused dest is orphaned right now, not at TTL. */
  private releaseOrphanDest(dest: AudioNode | null | undefined) {
    const entry = dest ? this.spatialDests.get(dest) : undefined;
    if (entry && !entry.persistent && !entry.used && entry.refs === 0) {
      this.releaseSpatial(entry.node);
    }
  }
  private retainDest(dest: AudioNode | null | undefined) {
    const entry = dest ? this.spatialDests.get(dest) : undefined;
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
    try { entry.send?.disconnect(); } catch { /* noop */ }
  }

  private spatial(pos: Vec3Like, refDistance = 6, maxDistance = 160,
                  model: PanningModelType = 'HRTF', persistent = false): PannerNode | null {
    if (!this.ctx || !this.sfxGain) return null;
    pos = finiteVec(pos, this.listenerPos);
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
    p.connect(this.sfxGain);
    let send: GainNode | null = null;
    if (this.reverb) {
      send = this.ctx.createGain();
      send.gain.value = .35 * this.settings.sfx * (this.ducked ? .78 : 1);
      p.connect(send).connect(this.reverb);
    }
    this.registerDest(p, send, persistent);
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
    const now = performance.now();
    if (now - this.nodesWindowStart >= 1000) {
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
    if (!this.ready() || this.settings.muted || !Number.isFinite(freq) || !Number.isFinite(gain)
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
    if (!this.ready() || this.settings.muted || !Number.isFinite(dur) || dur <= 0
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
    if (!this.ready() || this.inside || this.settings.muted) return;
    const rain = this.rainLevel;
    const night = this.isNight;
    const d = this.district;
    const roll = this.rand();
    const pos = this.aroundPlayer(10, 46, d === 'sea' || d === 'rural' ? 1 : 3);
    const dest = this.spatial(pos, 8, 140, 'equalpower'); // ambient cue
    if (!dest) return;
    if (rain > .4) {
      // Rain swallows most wildlife; occasional distant thunder handled apart.
      if (roll < .4) this.noiseBurst(.7, .03, 'bandpass', 1100, { dest, sweepTo: 700, buf: this.pinkBuf });
      return;
    }
    if (night) {
      if (roll < .42) { // cricket pulse train
        const f = 4200 + this.rand() * 900;
        for (let i = 0; i < 5; i++) this.tone(f, .05, 'sine', .012, dest, 0, i * .09, .004);
      } else if (roll < .55 && (d === 'rural' || d === 'sea' || d === 'mountain')) { // frog croak
        this.tone(180 + this.rand() * 60, .16, 'square', .014, dest, 120);
        this.tone(170, .14, 'square', .011, dest, 110, .22);
      } else if (roll < .63 && d !== 'city') { // owl, two soft hoots
        this.tone(392, .22, 'sine', .02, dest, 360);
        this.tone(370, .3, 'sine', .018, dest, 330, .34);
      } else if (roll < .72 && (d === 'city' || d === 'market')) { // far scooter pass
        this.noiseBurst(1.6, .028, 'bandpass', 700, { dest, sweepTo: 380, buf: this.pinkBuf, q: 1.4 });
        this.tone(120, 1.4, 'sawtooth', .008, dest, 82);
      } else if (d === 'port' && roll < .8) this.portClank(dest);
      else if (d === 'sea') this.noiseBurst(1.4, .035, 'lowpass', 900, { dest, sweepTo: 500, buf: this.pinkBuf });
      return;
    }
    // Daytime.
    if (roll < .34 && d !== 'port') { // bird chirp phrase
      const base = 2400 + this.rand() * 1600;
      const notes = 2 + Math.floor(this.rand() * 3);
      for (let i = 0; i < notes; i++) {
        this.tone(base * (1 + this.rand() * .18), .09, 'sine', .016, dest, base * (1.12 + this.rand() * .2), i * .13, .006);
      }
    } else if (roll < .46 && (d === 'market' || d === 'city')) { // market clink / stall sounds
      this.tone(1800 + this.rand() * 1400, .18, 'triangle', .012, dest);
      this.noiseBurst(.12, .014, 'bandpass', 900, { dest, buf: this.pinkBuf });
    } else if (roll < .54 && (d === 'city' || d === 'market' || d === 'port')) { // distant horn, rare
      const p = profileFor(this.rand() < .5 ? 'motorbike' : 'sedan');
      this.tone(p.horn[0], .32, 'square', .01, dest);
      this.tone(p.horn[1], .32, 'square', .008, dest);
    } else if (roll < .62 && d === 'port') this.portClank(dest);
    else if (roll < .7 && (d === 'rural' || d === 'market')) { // far dog, two barks
      this.tone(420, .09, 'square', .014, dest, 240);
      this.tone(400, .09, 'square', .012, dest, 230, .2);
      this.noiseBurst(.08, .01, 'bandpass', 800, { dest });
    } else if (roll < .78 && (d === 'mountain' || d === 'sea')) { // wind gust
      this.noiseBurst(2.2, .04, 'bandpass', 480, { dest, sweepTo: 900, buf: this.pinkBuf, q: 1.1 });
    } else if (roll < .82 && d === 'sea') this.noiseBurst(1.6, .04, 'lowpass', 1000, { dest, sweepTo: 520, buf: this.pinkBuf });
    else if (roll < .86) { // temple / harbour bell, very occasional
      const f = d === 'sea' || d === 'port' ? 660 : 880;
      this.tone(f, 1.6, 'sine', .014, dest);
      this.tone(f * 2.76, .7, 'sine', .005, dest);
    }
  }

  private portClank(dest: AudioNode) {
    const f = 320 + this.rand() * 500;
    this.tone(f, .5, 'triangle', .02, dest, f * .94);
    this.tone(f * 2.4, .3, 'sine', .008, dest);
    this.noiseBurst(.18, .02, 'bandpass', 1600, { dest, sweepTo: 700 });
  }

  thunder(distance = .6) {
    if (!this.ready()) return;
    // Indoors thunder is a muffled far rumble through the roof, not
    // silence (the scheduler used to skip it entirely inside).
    const d = this.inside ? Math.max(.68, clamp01(distance, .6)) : clamp01(distance, .6);
    const muffle = this.inside ? .45 : 1;
    const pos = this.aroundPlayer(60 + d * 160, 90 + d * 200, 30);
    const dest = this.spatial(pos, 30, 420, 'equalpower'); // thunder
    if (!dest) return;
    if (d < .45 && !this.inside) this.noiseBurst(.35, .16 * (1 - d), 'highpass', 900, { dest, sweepTo: 300 });
    this.noiseBurst(2.6 + d * 2, .22 * (1 - d * .55) * muffle, 'lowpass', 220, { dest, sweepTo: 60, buf: this.brownBuf, when: d * .8 });
    this.tone(48, 2.2, 'sine', .05 * (1 - d * .5) * muffle, dest, 34, d * .8);
  }

  // ------------------------------------------------------------ adaptive music
  setMusicContext(c: MusicContext) {
    this.musicCtx = { ...c }; // full-context replace: stale run fields must not linger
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
    else if (c.runSource) {
      const urgent = c.timerRatio !== undefined && c.timerRatio < .25 && c.runState === 'active';
      const tenseKind = ['chase', 'stealth', 'escort', 'hunt'].includes(c.stageKind || '');
      if (urgent || (tenseKind && c.runState === 'active')) mood = 'tension';
      else if (c.runSource === 'minigame' || c.runSource === 'place' || c.runSource === 'event') mood = 'activity';
      else mood = 'mission';
      intensity = c.runState === 'countdown' ? .45
        : c.runState === 'active' ? .68 + Math.min(.2, (c.combo || 0) * .02) + (urgent ? .12 : 0)
        : .42;
    } else if (this.isNight) { mood = 'night'; intensity = .22; }
    else { mood = 'explore'; intensity = .3; }
    if (c.inVehicle && (c.speed || 0) > 14) intensity = Math.min(1, intensity + .18);
    if (this.rainLevel > .5 && mood === 'explore') intensity *= .75;
    if (c.inside) intensity *= .6;
    if (c.paused) intensity = Math.min(intensity, .15);
    this.pendingMood = mood;
    this.intensityTarget = clamp01(intensity);
    if (!this.ready()) this.mood = mood;
  }

  // Original progressions (semitone offsets from the tonic, chord quality).
  // District shifts the tonic so each area has its own colour.
  private progression(): { root: number; chords: { deg: number; minor: boolean }[]; tempo: number; density: number } {
    const tonicByDistrict: Record<DistrictKind, number> = {
      city: 50, market: 53, sea: 48, mountain: 55, port: 45, rural: 52, unknown: 50,
    };
    const root = tonicByDistrict[this.district];
    switch (this.mood) {
      case 'menu': return { root, tempo: 66, density: .25, chords: [{ deg: 0, minor: false }, { deg: 9, minor: true }, { deg: 5, minor: false }, { deg: 7, minor: false }] };
      case 'night': return { root: root - 2, tempo: 70, density: .3, chords: [{ deg: 0, minor: true }, { deg: 8, minor: false }, { deg: 3, minor: false }, { deg: 10, minor: false }] };
      case 'mission': return { root: root - 2, tempo: 104, density: .75, chords: [{ deg: 0, minor: true }, { deg: 0, minor: true }, { deg: 8, minor: false }, { deg: 10, minor: false }] };
      case 'activity': return { root: root + 2, tempo: 112, density: .85, chords: [{ deg: 0, minor: false }, { deg: 7, minor: false }, { deg: 9, minor: true }, { deg: 5, minor: false }] };
      case 'tension': return { root: root - 4, tempo: 122, density: .9, chords: [{ deg: 0, minor: true }, { deg: 1, minor: false }, { deg: 0, minor: true }, { deg: 10, minor: false }] };
      default: return { root, tempo: this.isDawnDusk ? 78 : 84, density: .5, chords: [{ deg: 0, minor: false }, { deg: 9, minor: true }, { deg: 5, minor: false }, { deg: 7, minor: false }] };
    }
  }

  private scheduleStep(step: number, bar: number, at: number) {
    const ctx = this.ctx!;
    const when = Math.max(0, at - ctx.currentTime);
    const { root, chords, density } = this.progression();
    const chord = chords[bar % chords.length];
    const chordRoot = root + chord.deg;
    const third = chord.minor ? 3 : 4;
    const inten = this.intensity;
    const rainSparse = 1 - this.rainLevel * .35;
    const rng = mulberry(this.melodySeed * 7919 + bar * 104729 + step * 1299709);

    const thin = this.frameEmaMs > 34; // long frames: fewer voices
    if (step === 0) {
      // Pad: two detuned triangles + fifth, slow attack, through reverb.
      // Under load the detune layer goes first; root/third/fifth stay.
      const padGain = .028 + inten * .02;
      for (const semi of [0, third, 7, 12]) {
        const f = NOTE(chordRoot + 12 + semi);
        this.tone(f, 3.4, 'triangle', padGain * (semi === 12 ? .5 : 1), this.musicGain, 0, when, .5);
        if (!thin) this.tone(f * 1.003, 3.4, 'sine', padGain * .55, this.musicGain, 0, when, .6);
      }
      if (this.musicSend) this.tone(NOTE(chordRoot + 19), 3.2, 'sine', padGain * .5, this.musicSend, 0, when, .7);
    }
    // Bass pulse on beats once the music has any drive.
    if (step % 4 === 0 && inten > .24) {
      const bounce = this.mood === 'activity' && step === 8 ? 7 : 0;
      this.tone(NOTE(chordRoot - 12 + bounce), .5, 'sine', .05 + inten * .035, this.musicGain, 0, when, .01);
      this.tone(NOTE(chordRoot), .3, 'triangle', .016, this.musicGain, 0, when, .01);
    }
    if (step % 8 === 4 && inten > .55) this.tone(NOTE(chordRoot - 5), .35, 'sine', .035, this.musicGain, 0, when, .01);
    // Pluck melody: pentatonic over the chord, seeded per bar so phrases
    // repeat with variation instead of pure randomness.
    const scale = chord.minor ? [0, 3, 5, 7, 10, 12, 15] : [0, 2, 4, 7, 9, 12, 14];
    const playChance = density * rainSparse * (step % 2 === 0 ? .62 : .3) * (.45 + inten);
    if (rng() < playChance) {
      const idx = Math.min(scale.length - 1, Math.floor(Math.pow(rng(), 1.4) * scale.length));
      const midi = chordRoot + 24 + scale[idx];
      const bright = this.district === 'market' || this.mood === 'activity';
      const g = .026 + inten * .02;
      this.tone(NOTE(midi), bright ? .5 : .9, bright ? 'triangle' : 'sine', g, this.musicGain, 0, when, .006);
      if (!thin) this.tone(NOTE(midi) * 2, .3, 'sine', g * .3, this.musicGain, 0, when, .004);
      if (!thin && (this.mood === 'night' || this.mood === 'menu') && this.delaySend) {
        this.tone(NOTE(midi), .8, 'sine', g * .7, this.delaySend, 0, when, .006);
      }
    }
    // Soft percussion layer for mission/activity/tension.
    if (inten > .52) {
      if (step % 8 === 0 || step % 8 === 4) this.tone(96, .16, 'sine', .05 * inten, this.musicGain, 48, when, .004); // kick-ish
      if (step % 8 === 4) this.noiseBurst(.12, .02 * inten, 'bandpass', 1800, { dest: this.musicGain, when, buf: this.pinkBuf });
      if (!thin && step % 2 === 1) this.noiseBurst(.04, .008 * inten, 'highpass', 6500, { dest: this.musicGain, when });
      if (this.mood === 'tension' && step % 4 === 2) this.tone(NOTE(chordRoot + 12), .18, 'square', .012, this.musicGain, 0, when, .004);
    }
    // Occasional high shimmer at dawn/dusk and by the sea.
    if (step === 12 && (this.isDawnDusk || this.district === 'sea') && rng() < .5) {
      this.tone(NOTE(chordRoot + 31), 1.6, 'sine', .012, this.musicSend || this.musicGain, 0, when, .3);
    }
  }

  private updateMusic(dt: number) {
    if (!this.ready()) return;
    this.intensity = lerp(this.intensity, this.intensityTarget, 1 - Math.exp(-dt * .7));
    // Inaudible music (muted / music or master at 0) must not schedule
    // pad+melody voices: they starve the SFX voice cap for nothing.
    // nextStepAt goes stale and the gap-drop below resyncs on unmute.
    if (this.settings.muted || this.settings.music <= 0 || this.settings.master <= 0) return;
    const { tempo } = this.progression();
    const stepDur = 60 / tempo / 4;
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
      if (this.musicStep === 0 && this.pendingMood !== this.mood) {
        // State changes land on the bar line — no harmonic jump cuts.
        this.mood = this.pendingMood;
        this.melodySeed = 1 + Math.floor(this.rand() * 100000);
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
    this.engineState = { ...this.engineState, ...state };
    if (!this.ready()) {
      if (!state.on) this.engineState = { on: false, kind: state.kind };
      return;
    }
    if (!state.on) { this.stopEngine(); return; }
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
    let panner: PannerNode | null = null;
    if (pos) {
      panner = this.spatial(pos, 5, 120, 'HRTF', true);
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
    const rpm = clamp01(state.rpm ?? .18);
    const speed = Number.isFinite(state.speed) ? Math.abs(state.speed!) : 0;
    const throttle = clamp(state.throttle ?? 0, -1, 1);
    const load = clamp01(Math.abs(throttle) * .8 + rpm * .35);
    if (e.panner && state.pos && Number.isFinite(state.pos.x)
      && Number.isFinite(state.pos.y) && Number.isFinite(state.pos.z)
      && e.panner.positionX) {
      e.panner.positionX.setTargetAtTime(state.pos.x, t, .05);
      e.panner.positionY.setTargetAtTime(state.pos.y, t, .05);
      e.panner.positionZ.setTargetAtTime(state.pos.z, t, .05);
    }
    if (e.kind === 'bicycle') {
      e.voiceGain.gain.setTargetAtTime(0, t, .05);
      e.exhaustGain.gain.setTargetAtTime(0, t, .05);
      e.windGain.gain.setTargetAtTime(Math.min(.05, speed * .004), t, .12);
      e.windFilter.frequency.setTargetAtTime(700 + speed * 90, t, .12);
      e.skidGain.gain.setTargetAtTime(clamp01(state.skid ?? 0) * .03, t, .05);
      return;
    }
    const freq = lerp(p.idle, p.top, Math.pow(rpm, .92)) * (1 + throttle * .03);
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
    if (!this.ready()) return;
    const now = performance.now();
    if (now - this.lastHornAt < 180) return;
    this.lastHornAt = now;
    const p = profileFor(kind);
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
    if (!this.ready()) return;
    const now = performance.now();
    if (now - this.lastAlarmAt < 900) return;
    this.lastAlarmAt = now;
    const dest = this.destFor(pos);
    if (!dest) return;
    const chirps = Math.max(2, Math.min(8, Math.round(seconds / .42)));
    for (let i = 0; i < chirps; i++) {
      this.tone(i % 2 ? 1180 : 1560, .16, 'square', .035, dest, i % 2 ? 920 : 1240, i * .42, .006);
      this.tone(i % 2 ? 590 : 780, .16, 'triangle', .018, dest, 0, i * .42, .006);
    }
  }
  /** Police siren phrase. Game calls it on a slow timer while a pursuit
   *  is active; the rate limit keeps it from stacking oscillators. */
  policeSiren(pos?: Vec3Like, intensity = 1) {
    if (!this.ready()) return;
    const now = performance.now();
    if (now - this.lastSirenAt < 2600) return;
    this.lastSirenAt = now;
    const dest = this.destFor(pos);
    if (!dest) return;
    const gain = .018 + Math.min(1, Math.max(0, intensity)) * .026;
    for (let i = 0; i < 3; i++) {
      this.tone(720, .38, 'triangle', gain, dest, 1180, i * .82, .03);
      this.tone(1180, .38, 'triangle', gain, dest, 720, i * .82 + .4, .03);
    }
  }

  crash(intensity = 1, pos?: Vec3Like, material: 'vehicle' | 'boat' | 'soft' = 'vehicle') {
    if (!this.ready()) return;
    const now = performance.now();
    if (now - this.lastCrashAt < 140) return;
    this.lastCrashAt = now;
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
    if (!this.ready()) return;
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
    const now = this.ctx!.currentTime;
    for (const item of list.slice(0, 4)) {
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
        voice = { osc, noise: noise.src, noiseGain: noise.gain, filter, gain, panner, lastSeen: now, kind: item.kind || 'sedan' };
        this.traffic.set(item.id, voice);
      }
      voice.lastSeen = now;
      voice.kind = item.kind || voice.kind;
      const p = profileFor(voice.kind);
      const speed = Number.isFinite(item.speed) ? Math.abs(item.speed!) : 0;
      const rpm = clamp01(.22 + speed / 34);
      const freq = lerp(p.idle, p.top, rpm);
      voice.osc.frequency.setTargetAtTime(freq, now, .12);
      voice.filter.frequency.setTargetAtTime(500 + speed * 46, now, .15);
      voice.noiseGain.gain.setTargetAtTime(Math.min(.5, speed * .02), now, .15);
      voice.gain.gain.setTargetAtTime(p.level * .85, now, .2);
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
    if (!this.ctx) return;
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
    if (!this.ready()) return;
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
    if (!this.ready()) return;
    const v = clamp01(intensity, .6);
    if (surface === 'water') { this.splash(.4 + v * .6); return; }
    this.step(true, surface, .7 + v * .6);
    this.tone(72, .18, 'sine', .05 * v + .015, this.sfxGain, 48, 0, .004);
    this.noiseBurst(.14, .035 * v, 'lowpass', 700, { sweepTo: 300, buf: this.pinkBuf });
  }

  jump() {
    if (!this.ready()) return;
    this.noiseBurst(.14, .016, 'bandpass', 900, { sweepTo: 1700, buf: this.pinkBuf });
  }

  splash(intensity = .7, pos?: Vec3Like) {
    if (!this.ready()) return;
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
    if (!this.ready()) return;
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
    const side = clamp(pan, -1, 1) * Math.max(2, dist);
    const pos = {
      x: this.listenerPos.x + side,
      y: this.listenerPos.y + 1,
      z: this.listenerPos.z - Math.max(2, dist) * .7,
    };
    this.spatialCueAt(kind, pos);
  }

  // ------------------------------------------------------------ UI / feedback
  ui(cue: UiCue = 'click') {
    if (!this.ready()) return;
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
    if (!this.ready()) return;
    [523, 659, 784, 1046].forEach((f, i) => {
      this.tone(f, .42, 'triangle', .045, this.uiGain, 0, i * .085, .006);
      if (this.uiSend) this.tone(f * 2, .5, 'sine', .012, this.uiSend, 0, i * .085, .01);
    });
  }

  fail() {
    if (!this.ready()) return;
    this.tone(392, .3, 'triangle', .04, this.uiGain, 330);
    this.tone(330, .45, 'triangle', .04, this.uiGain, 262, .16);
  }

  pickup() {
    if (!this.ready()) return;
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

  private applyDuck(on: boolean) {
    if (on === this.ducked && this.ctx) return; // already applied to gains
    this.ducked = on;
    if (!this.ctx) return; // recorded; resume() applies it on unlock
    const t = this.ctx.currentTime;
    const tc = on ? .07 : .38; // fast attack, slow release: no pumping
    this.musicDuck?.gain.setTargetAtTime(on ? .3 : 1, t, tc);
    this.ambientDuck?.gain.setTargetAtTime(on ? .5 : 1, t, tc);
    this.sfxDuck?.gain.setTargetAtTime(on ? .78 : 1, t, tc);
    this.refreshSendGains(tc);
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

    // Bicycle chain clicks scale with wheel speed.
    if (this.engine?.kind === 'bicycle' && this.engineState.on) {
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
      pendingMood: this.pendingMood,
      intensity: Math.round(this.intensity * 100) / 100,
      district: this.district,
      districtName: this.districtName,
      weather: this.weather,
      hour: Math.round(this.hour * 100) / 100,
      inside: this.inside,
      rain: this.rainLevel,
      ducked: this.ducked,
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
