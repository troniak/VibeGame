/**
 * Phase 3 procedural audio (Web Audio API, no sample files: everything is synthesized).
 *
 *   play(cue)                 one-shot sounds emitted by the sessions (GameEvents.onSound) and by main.ts
 *   update(hud, dt, listener) every rendered frame: continuous beds (plane engine, freefall wind,
 *                             parachute flap, storm hum while inStorm) and footsteps derived from HudState;
 *                             listener = camera position + yaw for panning / distance attenuation
 *   setVolume(v)              Settings.volume, 0–1
 *   unlock()                  create / resume the AudioContext after a user gesture (browsers start it
 *                             suspended); also installs a document listener that clicks on <button>s
 *   silence()                 fade every continuous bed out (match over, back to the lobby); beds stay off
 *                             until update() gets a null HudState or a new plane ride starts
 * Every method is safe to call when Web Audio is unavailable (tests, old browsers): it then does nothing.
 * The AudioContext is never created at import time, only in unlock().
 *
 * Files: mix.ts (pure math: panning, attenuation, footstep cadence, voice limiting), synth.ts (graph, voices,
 * primitives), cues.ts (one-shot recipes), beds.ts (continuous ambience).
 */
import type { HitKind, HudState, SoundCue } from '../types';
import { CanopyBed, PlaneBed, StormBed, WindBed } from './beds';
import { playAds, playCasing, playCrackle, playDeploy, playEject, playFire, playHit, playHurt, playLand, playMedkit, playPickup, playPlate, playReload, playStep, playUi } from './cues';
import { clamp, FootstepTracker, spatialize } from './mix';
import { Synth } from './synth';

export interface Listener { x: number; y: number; z: number; yaw: number }

/** Seconds the plane drone keeps fading after you leave it. */
export const PLANE_LINGER = 12;
/** Within this many metres outside the safe-zone edge (still inside the circle) you hear the wall rumble. */
export const STORM_NEAR = 40;

export interface AmbienceTargets {
  plane: number; planePitch: number; planeCutoff: number;
  wind: number; windIntensity: number;
  canopy: number;
  storm: number; stormCutoff: number;
}

export const SILENT_AMBIENCE: AmbienceTargets = { plane: 0, planePitch: 1, planeCutoff: 650, wind: 0, windIntensity: 0, canopy: 0, storm: 0, stormCutoff: 300 };

/**
 * Bed levels for a HUD frame. `sincePlane` = seconds since you left the plane (Infinity if not recently).
 */
export function ambienceTargets(hud: HudState | null, sincePlane: number): AmbienceTargets {
  if (!hud) return SILENT_AMBIENCE;
  const t: AmbienceTargets = { ...SILENT_AMBIENCE };
  const air = hud.air ?? null;
  if (air?.phase === 'plane') {
    t.plane = 0.9; t.planePitch = 1; t.planeCutoff = 650;
  } else if (sincePlane < PLANE_LINGER) {
    const k = sincePlane / PLANE_LINGER;
    // It drops back and drones away: quieter, darker, slightly lower (Doppler) as it leaves.
    t.plane = 0.45 * (1 - k) * (1 - k);
    t.planePitch = 1 - 0.07 * Math.min(1, sincePlane / 2.5);
    t.planeCutoff = 520 - 300 * k;
  }
  if (air?.phase === 'freefall') {
    const v = Math.hypot(air.speed, air.fallSpeed);
    const i = clamp(v / 60, 0, 1);
    t.wind = 0.25 + 0.75 * i; t.windIntensity = i;
  } else if (air?.phase === 'parachute') {
    const v = Math.hypot(air.speed, air.fallSpeed);
    const i = clamp(v / 60, 0, 1);
    t.wind = 0.15 + 0.2 * i; t.windIntensity = i * 0.5;
    t.canopy = 0.5;
  }
  const st = hud.storm;
  if (st) {
    if (st.inStorm) { t.storm = 1; t.stormCutoff = 900; }
    else {
      const edge = st.radius - Math.hypot(hud.x - st.x, hud.z - st.z);
      if (edge >= 0 && edge < STORM_NEAR) { t.storm = 0.35 * (1 - edge / STORM_NEAR); t.stormCutoff = 260; }
    }
  }
  return t;
}

type AudioCtor = new () => AudioContext;

function findAudioContext(): AudioCtor | null {
  const g = globalThis as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

export class GameAudio {
  private synth: Synth | null = null;
  private volume = 0.8;
  private listener: Listener = { x: 0, y: 0, z: 0, yaw: 0 };
  private readonly steps = new FootstepTracker();
  private plane: PlaneBed | null = null;
  private wind: WindBed | null = null;
  private canopy: CanopyBed | null = null;
  private storm: StormBed | null = null;
  private lastPhase: string | null = null;
  private sincePlane = Infinity;
  private crackleIn = 0;
  private held = false;
  private uiListener = false;
  private failed = false;

  /** For tests: inject an AudioContext-like constructor instead of the browser global. */
  constructor(private readonly ctor: AudioCtor | null = null) {}

  /** True once an AudioContext exists. */
  get ready(): boolean { return this.synth !== null; }

  /** Concurrent one-shot voices (for tests / debugging). */
  get voiceCount(): number { return this.synth?.limiter.count ?? 0; }

  play(cue: SoundCue): void {
    const s = this.synth;
    if (!s || s.ctx.state === 'closed') return;
    try {
      switch (cue.kind) {
        case 'fire': {
          const positional = !cue.local && cue.x !== undefined && cue.z !== undefined;
          const L = this.listener;
          playFire(s, cue.weapon, positional ? spatialize(L.x, L.y, L.z, L.yaw, cue.x!, cue.y ?? L.y, cue.z!) : null);
          break;
        }
        case 'reload': playReload(s, cue.weapon); break;
        case 'hit': playHit(s, cue.hit); break;
        case 'casing': {
          const L = this.listener;
          playCasing(s, cue.surface, cue.shell, spatialize(L.x, L.y, L.z, L.yaw, cue.x, cue.y, cue.z));
          break;
        }
        case 'ads': playAds(s, cue.on); break;
        case 'hurt': playHurt(s); break;
        case 'pickup': playPickup(s); break;
        case 'plate': playPlate(s); break;
        case 'medkit': playMedkit(s); break;
        case 'eject': playEject(s); break;
        case 'deploy': playDeploy(s); break;
        case 'land': playLand(s); break;
        case 'ui': playUi(s, cue.ui); break;
      }
    } catch { /* never let audio break the game loop */ }
  }

  update(hud: HudState | null, dt: number, listener: Listener): void {
    this.listener = listener;
    const phase = hud?.air?.phase ?? null;
    // Plane linger timer.
    if (phase === 'plane') this.sincePlane = 0;
    else if (this.lastPhase === 'plane' || this.sincePlane < PLANE_LINGER) this.sincePlane += Math.max(0, dt);
    if (!hud) { this.held = false; this.sincePlane = Infinity; }
    else if (phase === 'plane' && this.lastPhase !== 'plane') this.held = false; // a new match's plane ride
    this.lastPhase = phase;

    const s = this.synth;
    if (!s) { if (hud) this.steps.update(hud.x, hud.z, dt, true); return; }
    try {
      const t = this.held ? SILENT_AMBIENCE : ambienceTargets(hud, this.sincePlane);
      this.drive(t, dt);

      if (hud && !this.held) {
        const step = this.steps.update(hud.x, hud.z, dt, !!hud.air || !!hud.spectating);
        if (step) playStep(s, hud.downed ? step.gain * 0.4 : step.gain, step.sprint, step.foot, hud.surface);
        if (hud.storm?.inStorm) {
          this.crackleIn -= dt;
          if (this.crackleIn <= 0) { playCrackle(s, 1); this.crackleIn = 0.08 + Math.random() * 0.45; }
        }
      } else {
        this.steps.reset();
      }
    } catch { /* ignore */ }
  }

  setVolume(v: number): void {
    this.volume = clamp(Number.isFinite(v) ? v : 0.8, 0, 1);
    this.synth?.setVolume(this.volume);
  }

  unlock(): void {
    if (this.failed) return;
    try {
      if (!this.synth) {
        const Ctor = this.ctor ?? findAudioContext();
        if (!Ctor) { this.failed = true; return; }
        const ctx = new Ctor();
        this.synth = new Synth(ctx, this.volume);
        this.plane = new PlaneBed(this.synth);
        this.wind = new WindBed(this.synth);
        this.canopy = new CanopyBed(this.synth);
        this.storm = new StormBed(this.synth);
      }
      const ctx = this.synth.ctx as AudioContext;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') void ctx.resume().catch(() => {});
    } catch {
      this.failed = true;
      this.synth = null;
    }
    this.installUiClicks();
  }

  silence(): void {
    this.held = true;
    this.steps.reset();
    if (!this.synth) return;
    try { this.drive(SILENT_AMBIENCE, 0); } catch { /* ignore */ }
  }

  /** Convenience for main.ts: hit confirmations also come through GameEvents.onHit. */
  hit(kind: HitKind): void { this.play({ kind: 'hit', hit: kind }); }

  private drive(t: AmbienceTargets, dt: number): void {
    this.plane?.drive(t.plane, t.planePitch, t.planeCutoff, dt);
    this.wind?.drive(t.wind, t.windIntensity, dt);
    this.canopy?.drive(t.canopy, dt);
    this.storm?.drive(t.storm, t.stormCutoff, dt);
  }

  /** Play 'click' for any <button> press anywhere in the UI. */
  private installUiClicks(): void {
    if (this.uiListener || !this.synth) return;
    const doc = (globalThis as { document?: Document }).document;
    if (!doc || typeof doc.addEventListener !== 'function') return;
    this.uiListener = true;
    doc.addEventListener('click', (e) => {
      const el = e.target as Element | null;
      if (el && typeof el.closest === 'function' && el.closest('button')) this.play({ kind: 'ui', ui: 'click' });
    }, { capture: true });
  }
}
