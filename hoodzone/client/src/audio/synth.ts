/**
 * Web Audio building blocks: the mixer graph (master → compressor → destination, with a generated-impulse
 * reverb send), one-shot voices that clean up after themselves, and enveloped oscillator / filtered-noise
 * primitives. Only constructed once an AudioContext exists (see GameAudio.unlock).
 */
import { VoiceLimiter, type VoiceHandle } from './mix';

export interface ToneOpts {
  type?: OscillatorType;
  /** Start frequency (Hz). */
  f: number;
  /** End frequency (Hz) reached at the end of the decay (exponential sweep). */
  f1?: number;
  /** Seconds for the sweep to reach f1 (default: attack + decay). */
  sweep?: number;
  /** Attack and decay seconds. */
  a?: number;
  d: number;
  /** Peak gain. */
  g: number;
  detune?: number;
}

export interface NoiseOpts {
  filter?: BiquadFilterType;
  f: number;
  f1?: number;
  sweep?: number;
  q?: number;
  a?: number;
  d: number;
  g: number;
  /** Playback rate of the noise buffer (<1 darkens it). */
  rate?: number;
}

export interface VoiceOpts {
  group: string;
  priority?: number;
  /** Positional chain: low-pass cutoff and stereo pan; omitted = dry. */
  cutoff?: number;
  pan?: number;
  /** Overall voice gain. */
  gain?: number;
  /** Reverb send level 0–1. */
  reverb?: number;
}

/** A one-shot sound: owns its nodes, disconnects them when its last source ends. */
export class Voice implements VoiceHandle {
  readonly group: string;
  readonly priority: number;
  readonly start: number;
  /** Connect sources / envelopes here. */
  readonly input: GainNode;
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioScheduledSourceNode[] = [];
  private live = 0;
  private finished = false;
  private killTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly synth: Synth, opts: VoiceOpts) {
    const ctx = synth.ctx;
    this.group = opts.group;
    this.priority = opts.priority ?? 1;
    this.start = ctx.currentTime;
    this.input = this.node(ctx.createGain());
    this.input.gain.value = opts.gain ?? 1;
    let tail: AudioNode = this.input;
    if (opts.cutoff !== undefined && opts.cutoff < 17000) {
      const lp = this.node(ctx.createBiquadFilter());
      lp.type = 'lowpass';
      lp.frequency.value = opts.cutoff;
      lp.Q.value = 0.5;
      tail.connect(lp);
      tail = lp;
    }
    if (opts.pan !== undefined && opts.pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const p = this.node(ctx.createStereoPanner());
      p.pan.value = opts.pan;
      tail.connect(p);
      tail = p;
    }
    tail.connect(synth.sfx);
    if (opts.reverb && opts.reverb > 0 && synth.reverbIn) {
      const send = this.node(ctx.createGain());
      send.gain.value = opts.reverb;
      tail.connect(send);
      send.connect(synth.reverbIn);
    }
  }

  get done(): boolean { return this.finished; }
  get nodeCount(): number { return this.nodes.length; }

  node<T extends AudioNode>(n: T): T { this.nodes.push(n); return n; }

  /** Register a source scheduled for [t0, t1]; the voice finishes when every source has ended. */
  source<T extends AudioScheduledSourceNode>(src: T, t0: number, t1: number, offset = 0): T {
    this.node(src);
    this.sources.push(src);
    this.live++;
    src.onended = () => { if (--this.live <= 0) this.finish(); };
    if (offset > 0) (src as unknown as AudioBufferSourceNode).start(t0, offset);
    else src.start(t0);
    src.stop(t1);
    return src;
  }

  /** Fade out quickly and end (voice stealing, silence). */
  stop(): void {
    if (this.finished) return;
    const now = this.synth.ctx.currentTime;
    try {
      this.input.gain.cancelScheduledValues(now);
      this.input.gain.setTargetAtTime(0, now, 0.01);
    } catch { /* ignore */ }
    for (const s of this.sources) { try { s.stop(now + 0.06); } catch { /* already stopped */ } }
    // onended should fire; make sure the nodes are freed even if it doesn't (suspended context).
    if (this.live <= 0) this.finish();
    else if (!this.killTimer) this.killTimer = setTimeout(() => this.finish(), 400);
  }

  finish(): void {
    if (this.finished) return;
    this.finished = true;
    if (this.killTimer) clearTimeout(this.killTimer);
    for (const s of this.sources) s.onended = null;
    for (const n of this.nodes) { try { n.disconnect(); } catch { /* ignore */ } }
    this.synth.limiter.release(this);
  }
}

export class Synth {
  readonly master: GainNode;
  /** One-shot bus and continuous-bed bus (both into master). */
  readonly sfx: GainNode;
  readonly beds: GainNode;
  readonly reverbIn: GainNode | null;
  readonly limiter = new VoiceLimiter<Voice>(40, { 'fire-remote': 10, 'fire-local': 6, step: 4, hit: 6, crackle: 4, reload: 3 });
  private readonly noiseBuf: AudioBuffer;

  constructor(readonly ctx: BaseAudioContext, volume: number) {
    this.master = ctx.createGain();
    this.master.gain.value = volume;
    let out: AudioNode = this.master;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 8;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.2;
      this.master.connect(comp);
      out = comp;
    }
    out.connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);
    this.beds = ctx.createGain();
    this.beds.connect(this.master);

    this.noiseBuf = makeNoise(ctx, 2);
    this.reverbIn = null;
    if (typeof ctx.createConvolver === 'function') {
      try {
        const conv = ctx.createConvolver();
        conv.buffer = makeImpulse(ctx, 1.6, 3.2);
        const wet = ctx.createGain();
        wet.gain.value = 0.35;
        const inp = ctx.createGain();
        inp.connect(conv);
        conv.connect(wet);
        wet.connect(this.master);
        this.reverbIn = inp;
      } catch { /* no reverb */ }
    }
  }

  get now(): number { return this.ctx.currentTime; }

  setVolume(v: number): void {
    const g = this.master.gain;
    g.cancelScheduledValues(this.now);
    g.setTargetAtTime(Math.max(0, Math.min(1, v)), this.now, 0.03);
  }

  voice(opts: VoiceOpts): Voice {
    const v = new Voice(this, opts);
    this.limiter.admit(v);
    return v;
  }

  /** A looping white-noise source (not started). */
  noiseSource(rate = 1): AudioBufferSourceNode {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    src.playbackRate.value = rate;
    return src;
  }

  /** Enveloped oscillator into `dest` (default: the voice input), starting at t. */
  tone(v: Voice, t: number, o: ToneOpts, dest: AudioNode = v.input): void {
    const ctx = this.ctx;
    const a = o.a ?? 0.003;
    const osc = ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.f, t);
    if (o.f1 !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f1), t + (o.sweep ?? a + o.d));
    if (o.detune) osc.detune.value = o.detune;
    const env = v.node(ctx.createGain());
    envelope(env.gain, t, a, o.d, o.g);
    osc.connect(env);
    env.connect(dest);
    v.source(osc, t, t + a + o.d + 0.03);
  }

  /** Enveloped filtered noise into `dest`, starting at t. */
  noise(v: Voice, t: number, o: NoiseOpts, dest: AudioNode = v.input): void {
    const ctx = this.ctx;
    const a = o.a ?? 0.002;
    const src = this.noiseSource(o.rate ?? 1);
    const filt = v.node(ctx.createBiquadFilter());
    filt.type = o.filter ?? 'bandpass';
    filt.frequency.setValueAtTime(o.f, t);
    if (o.f1 !== undefined) filt.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + (o.sweep ?? a + o.d));
    filt.Q.value = o.q ?? 0.8;
    const env = v.node(ctx.createGain());
    envelope(env.gain, t, a, o.d, o.g);
    src.connect(filt);
    filt.connect(env);
    env.connect(dest);
    // Random offset into the buffer so repeated bursts differ.
    v.source(src, t, t + a + o.d + 0.03, 0.001 + Math.random() * 1.5);
  }
}

/** Attack to peak, then exponential decay to silence. */
export function envelope(p: AudioParam, t: number, a: number, d: number, peak: number): void {
  p.setValueAtTime(0.0001, t);
  p.linearRampToValueAtTime(Math.max(0.0002, peak), t + a);
  p.exponentialRampToValueAtTime(0.0001, t + a + d);
}

function makeNoise(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/** Stereo decaying noise: a cheap outdoor-ish room. */
function makeImpulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) {
      const x = i / len;
      // Short pre-delay, then a decaying tail.
      d[i] = i < ctx.sampleRate * 0.012 ? 0 : (Math.random() * 2 - 1) * Math.pow(1 - x, decay);
    }
  }
  return buf;
}
