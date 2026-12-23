import { describe, expect, it } from 'vitest';
import { WEAPON_IDS } from '../shared/src/weapons';
import { ambienceTargets, GameAudio, PLANE_LINGER } from '../client/src/audio/GameAudio';
import { STEP_PROFILES } from '../client/src/audio/cues';
import {
  distanceCutoff, distanceGain, footstepGain, footstepInterval, FootstepTracker, MAX_HEAR_DISTANCE, spatialize,
  VoiceLimiter, type VoiceHandle,
} from '../client/src/audio/mix';
import type { HitKind, HudState, SoundCue } from '../client/src/types';

const HITS: HitKind[] = ['body', 'head', 'armor', 'armor-break', 'kill'];
const UIS = ['click', 'countdown', 'go', 'victory', 'defeat', 'gulag-win', 'gulag-lose'] as const;

const SURFACES = ['grass', 'dirt', 'concrete', 'wood', 'metal', 'water'] as const;

function allCues(): SoundCue[] {
  const cues: SoundCue[] = [];
  for (const w of WEAPON_IDS) {
    cues.push({ kind: 'fire', weapon: w, local: true });
    cues.push({ kind: 'fire', weapon: w, local: false, x: 30, y: 2, z: -40 });
    cues.push({ kind: 'fire', weapon: w, local: false, x: 5000, y: 0, z: 0 }); // out of earshot
    cues.push({ kind: 'reload', weapon: w });
  }
  for (const h of HITS) cues.push({ kind: 'hit', hit: h });
  for (const k of ['hurt', 'pickup', 'plate', 'medkit', 'eject', 'deploy', 'land'] as const) cues.push({ kind: k });
  for (const ui of UIS) cues.push({ kind: 'ui', ui });
  for (const surface of SURFACES) for (const shell of [false, true]) cues.push({ kind: 'casing', surface, shell, x: 1, y: 0, z: 1 });
  cues.push({ kind: 'ads', on: true }, { kind: 'ads', on: false });
  return cues;
}

function hud(over: Partial<HudState> = {}): HudState {
  return {
    hp: 100, armor: 0, plates: 0, medkits: 0, slots: [null, null], activeSlot: 0, reserve: 0, ammoType: null,
    reloadProgress: null, channel: null, kills: 0, alive: 1, pingMs: 0, spread: 1, ads: false, prompt: null,
    x: 0, z: 0, yaw: 0, pings: [], ...over,
  };
}

const L = { x: 0, y: 0, z: 0, yaw: 0 };

// ---------- Minimal fake Web Audio ----------

class FakeParam {
  value = 0;
  events = 0;
  setValueAtTime(v: number): this { this.value = v; this.events++; return this; }
  linearRampToValueAtTime(v: number): this { this.value = v; this.events++; return this; }
  exponentialRampToValueAtTime(v: number): this { this.value = v; this.events++; return this; }
  setTargetAtTime(v: number): this { this.value = v; this.events++; return this; }
  cancelScheduledValues(): this { return this; }
}

class FakeNode {
  static live = new Set<FakeNode>();
  outputs = new Set<unknown>();
  constructor(readonly ctx: FakeContext) {}
  connect(n: unknown): unknown { this.outputs.add(n); FakeNode.live.add(this); return n; }
  disconnect(): void { this.outputs.clear(); FakeNode.live.delete(this); }
}

class FakeSource extends FakeNode {
  onended: (() => void) | null = null;
  started = false;
  stopAt = Infinity;
  frequency = new FakeParam();
  detune = new FakeParam();
  playbackRate = new FakeParam();
  type = 'sine';
  buffer: unknown = null;
  loop = false;
  start(): void { this.started = true; this.ctx.sources.add(this); }
  stop(t = 0): void { this.stopAt = Math.min(this.stopAt, t); }
}

class FakeContext {
  currentTime = 0;
  sampleRate = 8000;
  state: 'running' | 'suspended' | 'closed' = 'suspended';
  destination = {};
  sources = new Set<FakeSource>();
  resume(): Promise<void> { this.state = 'running'; return Promise.resolve(); }
  createGain(): FakeNode & { gain: FakeParam } { return Object.assign(new FakeNode(this), { gain: new FakeParam() }); }
  createBiquadFilter(): FakeNode { return Object.assign(new FakeNode(this), { type: 'lowpass', frequency: new FakeParam(), Q: new FakeParam() }); }
  createStereoPanner(): FakeNode { return Object.assign(new FakeNode(this), { pan: new FakeParam() }); }
  createDynamicsCompressor(): FakeNode {
    return Object.assign(new FakeNode(this), { threshold: new FakeParam(), knee: new FakeParam(), ratio: new FakeParam(), attack: new FakeParam(), release: new FakeParam() });
  }
  createConvolver(): FakeNode { return Object.assign(new FakeNode(this), { buffer: null }); }
  createOscillator(): FakeSource { return new FakeSource(this); }
  createBufferSource(): FakeSource { return new FakeSource(this); }
  createBuffer(ch: number, len: number): { getChannelData(): Float32Array } {
    const data = Array.from({ length: ch }, () => new Float32Array(len));
    return { getChannelData: (c = 0) => data[c] } as unknown as { getChannelData(): Float32Array };
  }
  /** Advance time and fire onended for sources whose stop time passed. */
  advance(dt: number): void {
    this.currentTime += dt;
    for (const s of [...this.sources]) {
      if (s.stopAt <= this.currentTime) { this.sources.delete(s); s.onended?.(); }
    }
  }
}

let lastCtx: FakeContext | null = null;
const FakeCtor = class extends FakeContext { constructor() { super(); lastCtx = this; } } as unknown as new () => AudioContext;

// ---------- Tests ----------

describe('GameAudio without Web Audio', () => {
  it('every API and every cue is a silent no-op', () => {
    const a = new GameAudio();
    expect(() => {
      a.setVolume(0.5);
      for (const c of allCues()) a.play(c);
      for (const h of HITS) a.hit(h);
      a.update(null, 0.016, L);
      a.update(hud({ air: { phase: 'plane', altitude: 500, speed: 60, fallSpeed: 0, doorsIn: 0, ejectIn: 5, canDeploy: false } }), 0.016, L);
      a.update(hud({ x: 1 }), 0.016, L);
      a.silence();
      a.unlock(); // Node has no AudioContext: stays disabled
      for (const c of allCues()) a.play(c);
      a.update(hud(), 0.016, L);
    }).not.toThrow();
    expect(a.ready).toBe(false);
    expect(a.voiceCount).toBe(0);
  });
});

describe('positional math', () => {
  it('pans by listener yaw (0 = north, clockwise)', () => {
    // Facing north, a source to the east is on the right.
    expect(spatialize(0, 0, 0, 0, 50, 0, 0).pan).toBeGreaterThan(0.5);
    expect(spatialize(0, 0, 0, 0, -50, 0, 0).pan).toBeLessThan(-0.5);
    // Straight ahead / behind: centred.
    expect(Math.abs(spatialize(0, 0, 0, 0, 0, 0, -50).pan)).toBeLessThan(1e-9);
    expect(Math.abs(spatialize(0, 0, 0, 0, 0, 0, 50).pan)).toBeLessThan(1e-9);
    // Facing east, a source to the south is on the right.
    expect(spatialize(0, 0, 0, Math.PI / 2, 0, 0, 50).pan).toBeGreaterThan(0.5);
    // Never fully one ear.
    expect(Math.abs(spatialize(0, 0, 0, 0, 100, 0, 0).pan)).toBeLessThanOrEqual(0.85 + 1e-9);
  });

  it('attenuates and darkens with distance, silent past the max', () => {
    expect(distanceGain(0)).toBe(1);
    expect(distanceGain(3)).toBeCloseTo(1, 3);
    let prevG = 2, prevC = 1e9;
    for (let d = 10; d < MAX_HEAR_DISTANCE; d += 30) {
      const g = distanceGain(d), c = distanceCutoff(d);
      expect(g).toBeLessThan(prevG);
      expect(c).toBeLessThanOrEqual(prevC);
      prevG = g; prevC = c;
    }
    expect(distanceGain(MAX_HEAR_DISTANCE)).toBe(0);
    expect(distanceGain(1000)).toBe(0);
    expect(distanceGain(NaN)).toBe(0);
    expect(distanceCutoff(0)).toBe(18000);
    expect(distanceCutoff(1000)).toBe(700);
    const s = spatialize(0, 0, 0, 0, 343, 0, 0);
    expect(s.delay).toBeCloseTo(1, 5);
    expect(s.distance).toBeCloseTo(343, 5);
  });
});

describe('footsteps', () => {
  it('cadence follows speed: faster when sprinting, none when still', () => {
    expect(footstepInterval(0)).toBeNull();
    expect(footstepInterval(0.5)).toBeNull();
    const walk = footstepInterval(4.6)!, sprint = footstepInterval(7.2)!, crouch = footstepInterval(2.4)!;
    expect(sprint).toBeLessThan(walk);
    expect(walk).toBeLessThan(crouch);
    expect(walk).toBeGreaterThan(0.4);
    expect(walk).toBeLessThan(0.6);
    expect(sprint).toBeGreaterThan(0.25);
    expect(sprint).toBeLessThan(0.4);
    expect(footstepGain(2.4)).toBeLessThan(footstepGain(7.2));
  });

  function countSteps(speed: number, seconds: number, airborne = false): number {
    const t = new FootstepTracker(() => 0.5);
    const dt = 1 / 60;
    let x = 0, n = 0;
    for (let i = 0; i < seconds * 60; i++) {
      x += speed * dt;
      if (t.update(x, 0, dt, airborne)) n++;
    }
    return n;
  }

  it('tracker emits steps at the cadence for its speed', () => {
    const walk = countSteps(4.6, 10), sprint = countSteps(7.2, 10);
    expect(walk).toBeGreaterThanOrEqual(17);
    expect(walk).toBeLessThanOrEqual(22);
    expect(sprint).toBeGreaterThan(walk);
    expect(countSteps(0, 5)).toBe(0);
  });

  it('silent while airborne and on teleports', () => {
    expect(countSteps(7.2, 5, true)).toBe(0);
    const t = new FootstepTracker(() => 0.5);
    t.update(0, 0, 0.016, false);
    expect(t.update(500, 0, 0.016, false)).toBeNull();
    expect(t.currentSpeed).toBe(0);
  });
});

describe('voice limiter', () => {
  function voice(group: string, start: number, priority = 1): VoiceHandle & { stopped: boolean } {
    const v = { group, start, priority, stopped: false, stop(): void { v.stopped = true; } };
    return v;
  }

  it('caps total voices, stealing the oldest of the lowest priority', () => {
    const lim = new VoiceLimiter(3);
    const a = voice('x', 0, 5), b = voice('x', 1), c = voice('x', 2);
    lim.admit(a); lim.admit(b); lim.admit(c);
    const d = voice('x', 3);
    const stolen = lim.admit(d);
    expect(stolen).toEqual([b]);
    expect(b.stopped).toBe(true);
    expect(a.stopped).toBe(false);
    expect(lim.count).toBe(3);
  });

  it('applies per-group caps', () => {
    const lim = new VoiceLimiter(100, { gun: 2 });
    const vs = [0, 1, 2, 3, 4].map((i) => voice('gun', i));
    for (const v of vs) lim.admit(v);
    const other = voice('ui', 10);
    lim.admit(other);
    expect([...lim.active].filter((v) => v.group === 'gun')).toEqual([vs[3], vs[4]]);
    expect(vs.slice(0, 3).every((v) => v.stopped)).toBe(true);
    lim.release(other);
    expect(lim.count).toBe(2);
    lim.stopAll();
    expect(lim.count).toBe(0);
  });
});

describe('ambience targets', () => {
  const air = (phase: 'plane' | 'freefall' | 'parachute', fallSpeed = 0) =>
    hud({ air: { phase, altitude: 300, speed: 20, fallSpeed, doorsIn: 0, ejectIn: 0, canDeploy: phase === 'freefall' } });

  it('plane drone loud in the plane, fading after leaving it', () => {
    expect(ambienceTargets(air('plane'), Infinity).plane).toBeGreaterThan(0.8);
    const after = ambienceTargets(air('freefall', 50), 1);
    expect(after.plane).toBeGreaterThan(0);
    expect(after.plane).toBeLessThan(0.5);
    expect(ambienceTargets(air('freefall', 50), PLANE_LINGER + 1).plane).toBe(0);
  });

  it('wind scales with fall speed; canopy only under the parachute', () => {
    const slow = ambienceTargets(air('freefall', 10), Infinity), fast = ambienceTargets(air('freefall', 55), Infinity);
    expect(fast.wind).toBeGreaterThan(slow.wind);
    expect(fast.canopy).toBe(0);
    const chute = ambienceTargets(air('parachute', 6), Infinity);
    expect(chute.canopy).toBeGreaterThan(0);
    expect(chute.wind).toBeLessThan(fast.wind);
    expect(ambienceTargets(hud(), Infinity).wind).toBe(0);
    expect(ambienceTargets(null, 0).plane).toBe(0);
  });

  it('storm hum in the storm, quieter rumble near the wall', () => {
    const storm = { x: 0, z: 0, radius: 100, nextX: 0, nextZ: 0, nextRadius: 50, closing: false, phaseRemaining: 10, circle: 1 };
    const inside = ambienceTargets(hud({ x: 200, storm: { ...storm, inStorm: true } }), Infinity).storm;
    const near = ambienceTargets(hud({ x: 90, storm: { ...storm, inStorm: false } }), Infinity).storm;
    const safe = ambienceTargets(hud({ x: 0, storm: { ...storm, inStorm: false } }), Infinity).storm;
    expect(inside).toBe(1);
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(0.5);
    expect(safe).toBe(0);
  });
});

describe('GameAudio with a fake AudioContext', () => {
  it('creates the context lazily on unlock and resumes it', () => {
    lastCtx = null;
    const a = new GameAudio(FakeCtor);
    a.play({ kind: 'hurt' });
    expect(lastCtx).toBeNull();
    a.unlock();
    expect(lastCtx).not.toBeNull();
    expect(lastCtx!.state).toBe('running');
    a.unlock();
    expect(a.ready).toBe(true);
  });

  it('plays every cue, then disconnects all voice nodes once they end', () => {
    const a = new GameAudio(FakeCtor);
    a.unlock();
    const ctx = lastCtx!;
    const baseline = FakeNode.live.size;
    for (const c of allCues()) a.play(c);
    expect(a.voiceCount).toBeGreaterThan(0);
    expect(FakeNode.live.size).toBeGreaterThan(baseline);
    for (let i = 0; i < 100; i++) ctx.advance(0.1);
    expect(a.voiceCount).toBe(0);
    expect(FakeNode.live.size).toBe(baseline);
  });

  it('automatic fire cannot pile up voices', () => {
    const a = new GameAudio(FakeCtor);
    a.unlock();
    const ctx = lastCtx!;
    for (let i = 0; i < 300; i++) {
      a.play({ kind: 'fire', weapon: 'ferret', local: true });
      a.play({ kind: 'fire', weapon: 'ranger', local: false, x: 20, y: 0, z: 20 });
      ctx.advance(0.01);
    }
    expect(a.voiceCount).toBeLessThanOrEqual(16);
    expect(ctx.sources.size).toBeLessThan(200);
  });

  it('beds build lazily, follow the HUD and tear down after silence', () => {
    const a = new GameAudio(FakeCtor);
    a.unlock();
    const ctx = lastCtx!;
    const baseline = ctx.sources.size;
    const plane = hud({ air: { phase: 'plane', altitude: 500, speed: 60, fallSpeed: 0, doorsIn: 0, ejectIn: 5, canDeploy: false } });
    a.update(plane, 0.016, L);
    expect(ctx.sources.size).toBeGreaterThan(baseline);
    a.silence();
    for (let i = 0; i < 400; i++) { a.update(plane, 0.016, L); ctx.advance(0.016); }
    expect(ctx.sources.size).toBe(baseline); // held silent: torn down despite the plane HUD
    a.update(null, 0.016, L);
    a.update(plane, 0.016, L); // a new plane ride lifts the hold
    expect(ctx.sources.size).toBeGreaterThan(baseline);
  });

  it('has a distinct footstep for every surface', () => {
    const profiles = SURFACES.map(k => JSON.stringify(STEP_PROFILES[k]));
    expect(profiles).not.toContain(undefined);
    expect(new Set(profiles).size).toBe(SURFACES.length);
  });

  it('footsteps play on foot, not in the air', () => {
    const a = new GameAudio(FakeCtor);
    a.unlock();
    const ctx = lastCtx!;
    let x = 0, walked = 0;
    for (let i = 0; i < 120; i++) {
      x += 7.2 / 60;
      const before = a.voiceCount;
      a.update(hud({ x }), 1 / 60, L);
      if (a.voiceCount > before) walked++;
      ctx.advance(1 / 60);
    }
    expect(walked).toBeGreaterThan(3);
    let flew = 0;
    for (let i = 0; i < 120; i++) {
      x += 7.2 / 60;
      const before = a.voiceCount;
      a.update(hud({ x, air: { phase: 'parachute', altitude: 50, speed: 8, fallSpeed: 5, doorsIn: 0, ejectIn: 0, canDeploy: false } }), 1 / 60, L);
      if (a.voiceCount > before) flew++;
      ctx.advance(1 / 60);
    }
    expect(flew).toBe(0);
  });
});
