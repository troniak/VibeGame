/**
 * Continuous ambience beds (plane engine, freefall wind, canopy flutter, storm hum). Each bed builds its
 * node graph lazily the first time it is driven above zero, glides its level / parameters with
 * setTargetAtTime (so crossfades are smooth), and tears the graph down after it has been silent a while.
 */
import type { Synth } from './synth';

const ON = 0.001;

export abstract class Bed {
  protected out: GainNode | null = null;
  private nodes: AudioNode[] = [];
  private srcs: AudioScheduledSourceNode[] = [];
  private targets = new Map<AudioParam, number>();
  private quiet = 0;

  constructor(protected readonly s: Synth) {}

  get built(): boolean { return this.out !== null; }

  protected abstract build(out: GainNode): void;

  protected add<T extends AudioNode>(n: T): T { this.nodes.push(n); return n; }

  protected run<T extends AudioScheduledSourceNode>(src: T): T {
    this.add(src);
    this.srcs.push(src);
    src.start();
    return src;
  }

  /** Glide a parameter toward `v` (only re-targets when it actually moved, to keep the event list short). */
  protected glide(p: AudioParam, v: number, tau: number): void {
    const last = this.targets.get(p);
    if (last !== undefined && Math.abs(last - v) <= Math.max(1e-4, Math.abs(v) * 0.01)) return;
    this.targets.set(p, v);
    p.setTargetAtTime(v, this.s.now, tau);
  }

  /** A sine LFO of `depth` added onto `param`. */
  protected lfo(param: AudioParam, hz: number, depth: number): OscillatorNode {
    const o = this.s.ctx.createOscillator();
    o.frequency.value = hz;
    const g = this.add(this.s.ctx.createGain());
    g.gain.value = depth;
    o.connect(g);
    g.connect(param);
    return this.run(o);
  }

  /** Drive the bed's level (0 = off). Returns whether the graph is alive. */
  level(target: number, dt: number, tau = 0.35): boolean {
    if (target > ON && !this.out) {
      this.out = this.s.ctx.createGain();
      this.out.gain.value = 0;
      this.out.connect(this.s.beds);
      this.targets.clear();
      this.build(this.out);
    }
    if (!this.out) return false;
    this.glide(this.out.gain, Math.max(0, target), tau);
    if (target > ON) this.quiet = 0;
    else if ((this.quiet += dt) > tau * 8 + 0.5) { this.dispose(); return false; }
    return true;
  }

  dispose(): void {
    for (const s of this.srcs) { try { s.stop(); } catch { /* ignore */ } }
    for (const n of this.nodes) { try { n.disconnect(); } catch { /* ignore */ } }
    try { this.out?.disconnect(); } catch { /* ignore */ }
    this.nodes = [];
    this.srcs = [];
    this.targets.clear();
    this.out = null;
    this.quiet = 0;
  }
}

/** Twin-engine drone with a slow beat between the engines and a chopping propeller wash. */
export class PlaneBed extends Bed {
  private oscs: OscillatorNode[] = [];
  private lp: BiquadFilterNode | null = null;
  private prop: OscillatorNode | null = null;

  protected build(out: GainNode): void {
    const ctx = this.s.ctx;
    this.lp = this.add(ctx.createBiquadFilter());
    this.lp.type = 'lowpass';
    this.lp.frequency.value = 650;
    this.lp.Q.value = 1.2;
    const eng = this.add(ctx.createGain());
    eng.gain.value = 0.16;
    this.oscs = [];
    for (const [type, f] of [['sawtooth', 58], ['sawtooth', 59.3], ['square', 29], ['triangle', 116.5]] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f;
      o.connect(eng);
      this.oscs.push(this.run(o));
    }
    eng.connect(this.lp);
    this.lp.connect(out);
    // Propeller: low noise chopped by a ~20 Hz LFO.
    const n = this.run(this.s.noiseSource(0.6));
    const bp = this.add(ctx.createBiquadFilter());
    bp.type = 'bandpass';
    bp.frequency.value = 220;
    bp.Q.value = 0.8;
    const chop = this.add(ctx.createGain());
    chop.gain.value = 0.5;
    n.connect(bp);
    bp.connect(chop);
    chop.connect(out);
    this.prop = this.lfo(chop.gain, 20, 0.45);
  }

  /** pitch: 1 = cruising overhead; < 1 as it flies away. cutoff: muffling (cabin / distance). */
  drive(level: number, pitch: number, cutoff: number, dt: number): void {
    if (!this.level(level, dt, 0.6)) return;
    const base = [58, 59.3, 29, 116.5];
    this.oscs.forEach((o, i) => this.glide(o.frequency, base[i] * pitch, 0.5));
    if (this.prop) this.glide(this.prop.frequency, 20 * pitch, 0.5);
    if (this.lp) this.glide(this.lp.frequency, cutoff, 0.4);
  }
}

/** Rushing air: a band of noise whose centre and loudness follow airspeed, plus a low buffet. */
export class WindBed extends Bed {
  private bp: BiquadFilterNode | null = null;
  private rumble: GainNode | null = null;

  protected build(out: GainNode): void {
    const ctx = this.s.ctx;
    const n = this.run(this.s.noiseSource(1));
    this.bp = this.add(ctx.createBiquadFilter());
    this.bp.type = 'bandpass';
    this.bp.frequency.value = 700;
    this.bp.Q.value = 0.55;
    const hiss = this.add(ctx.createGain());
    hiss.gain.value = 0.5;
    n.connect(this.bp);
    this.bp.connect(hiss);
    hiss.connect(out);
    this.lfo(hiss.gain, 0.37, 0.15); // gusts

    const n2 = this.run(this.s.noiseSource(0.5));
    const lp = this.add(ctx.createBiquadFilter());
    lp.type = 'lowpass';
    lp.frequency.value = 160;
    this.rumble = this.add(ctx.createGain());
    this.rumble.gain.value = 0.6;
    n2.connect(lp);
    lp.connect(this.rumble);
    this.rumble.connect(out);
    this.lfo(this.rumble.gain, 3.1, 0.25); // buffeting
  }

  /** intensity 0–1 from airspeed. */
  drive(level: number, intensity: number, dt: number): void {
    if (!this.level(level, dt, 0.4)) return;
    if (this.bp) this.glide(this.bp.frequency, 450 + 1500 * intensity, 0.3);
    if (this.rumble) this.glide(this.rumble.gain, 0.3 + 0.6 * intensity, 0.3);
  }
}

/** Parachute canopy: fabric flutter, two incommensurate LFOs so it never loops audibly. */
export class CanopyBed extends Bed {
  protected build(out: GainNode): void {
    const ctx = this.s.ctx;
    const n = this.run(this.s.noiseSource(0.8));
    const bp = this.add(ctx.createBiquadFilter());
    bp.type = 'bandpass';
    bp.frequency.value = 300;
    bp.Q.value = 1.4;
    const flap = this.add(ctx.createGain());
    flap.gain.value = 0.45;
    n.connect(bp);
    bp.connect(flap);
    flap.connect(out);
    this.lfo(flap.gain, 6.3, 0.25);
    this.lfo(flap.gain, 9.7, 0.18);
    this.lfo(bp.frequency, 0.8, 60);
  }

  drive(level: number, dt: number): void { this.level(level, dt, 0.25); }
}

/** Storm: an electric hum with a slow throb and a sub rumble; muffled when you're only near the wall. */
export class StormBed extends Bed {
  private lp: BiquadFilterNode | null = null;

  protected build(out: GainNode): void {
    const ctx = this.s.ctx;
    this.lp = this.add(ctx.createBiquadFilter());
    this.lp.type = 'lowpass';
    this.lp.frequency.value = 300;
    this.lp.Q.value = 2;
    const hum = this.add(ctx.createGain());
    hum.gain.value = 0.09;
    for (const [type, f] of [['sawtooth', 55], ['sawtooth', 55.8], ['sine', 110], ['square', 27.5]] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f;
      o.connect(hum);
      this.run(o);
    }
    this.lfo(hum.gain, 0.6, 0.04); // throb
    hum.connect(this.lp);
    this.lp.connect(out);
    const n = this.run(this.s.noiseSource(0.4));
    const nlp = this.add(ctx.createBiquadFilter());
    nlp.type = 'lowpass';
    nlp.frequency.value = 110;
    const rum = this.add(ctx.createGain());
    rum.gain.value = 0.7;
    n.connect(nlp);
    nlp.connect(rum);
    rum.connect(out);
  }

  drive(level: number, cutoff: number, dt: number): void {
    if (!this.level(level, dt, 0.5)) return;
    if (this.lp) this.glide(this.lp.frequency, cutoff, 0.5);
  }
}
