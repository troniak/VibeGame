/**
 * Phase 3 procedural audio (Web Audio API, no sample files). PLACEHOLDER: the API below is the contract
 * main.ts is wired against; the implementation lives in this folder.
 *
 *   play(cue)                 one-shot sounds emitted by the sessions (GameEvents.onSound) and by main.ts
 *   update(hud, dt, listener) every rendered frame: continuous beds (plane engine, freefall wind,
 *                             parachute flap, storm hum while inStorm) and footsteps derived from HudState;
 *                             listener = camera position + yaw for panning / distance attenuation
 *   setVolume(v)              Settings.volume, 0–1
 *   unlock()                  resume the AudioContext after a user gesture (browsers start it suspended)
 *   silence()                 fade every continuous bed out (match over, back to the lobby)
 * Every method must be safe to call when Web Audio is unavailable (tests, old browsers): it then does nothing.
 */
import type { HitKind, HudState, SoundCue } from '../types';

export interface Listener { x: number; y: number; z: number; yaw: number }

export class GameAudio {
  play(_cue: SoundCue): void {}
  update(_hud: HudState | null, _dt: number, _listener: Listener): void {}
  setVolume(_v: number): void {}
  unlock(): void {}
  silence(): void {}
  /** Convenience for main.ts: hit confirmations also come through GameEvents.onHit. */
  hit(kind: HitKind): void { this.play({ kind: 'hit', hit: kind }); }
}
