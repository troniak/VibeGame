/**
 * Pure audio math (no Web Audio): positional panning / distance attenuation, footstep cadence and the voice
 * limiter's bookkeeping. Kept free of AudioContext so tests can exercise it directly in Node.
 */

/** Remote sounds further away than this are inaudible. */
export const MAX_HEAR_DISTANCE = 400;
/** Distance up to which a positional sound plays at full level. */
export const REF_DISTANCE = 6;
export const SPEED_OF_SOUND = 343;

export interface Spatial {
  distance: number;
  /** StereoPanner value, -1 (left) … 1 (right). */
  pan: number;
  /** Linear gain 0–1 from distance. */
  gain: number;
  /** Low-pass cutoff in Hz (air absorbs highs over distance). */
  cutoff: number;
  /** Seconds before the sound arrives (speed of sound), capped. */
  delay: number;
}

/**
 * Where a sound at (sx, sy, sz) sits for a listener at (lx, ly, lz) facing `yaw`
 * (radians, 0 = north / -z, increasing clockwise toward east / +x, as in HudState.yaw).
 */
export function spatialize(lx: number, ly: number, lz: number, yaw: number, sx: number, sy: number, sz: number): Spatial {
  const dx = sx - lx, dy = sy - ly, dz = sz - lz;
  const flat = Math.hypot(dx, dz);
  const distance = Math.hypot(flat, dy);
  // Listener's right vector for this yaw convention: forward = (sin yaw, -cos yaw), right = (cos yaw, sin yaw).
  let pan = 0;
  if (flat > 0.05) {
    const side = (dx * Math.cos(yaw) + dz * Math.sin(yaw)) / flat;
    // Keep a little of both ears even hard left/right, and narrow the image for very close sources.
    pan = clamp(side, -1, 1) * 0.85 * Math.min(1, flat / 2);
  }
  return { distance, pan, gain: distanceGain(distance), cutoff: distanceCutoff(distance), delay: Math.min(distance / SPEED_OF_SOUND, 1.2) };
}

/** Inverse-distance roll-off with a smooth fade to silence at MAX_HEAR_DISTANCE. */
export function distanceGain(d: number): number {
  if (!(d >= 0)) return 0;
  if (d >= MAX_HEAR_DISTANCE) return 0;
  const inv = d <= REF_DISTANCE ? 1 : REF_DISTANCE / (REF_DISTANCE + (d - REF_DISTANCE) * 0.55);
  const edge = d / MAX_HEAR_DISTANCE;
  return inv * (1 - edge * edge);
}

/** 18 kHz next to you, falling to ~700 Hz at the edge of hearing. */
export function distanceCutoff(d: number): number {
  return clamp(18000 * Math.exp(-Math.max(0, d) / 95), 700, 18000);
}

// ---------- Footsteps ----------

/** Below this ground speed (m/s) there are no footsteps. */
export const STEP_MIN_SPEED = 0.8;
/** Faster than this the position jumped (respawn, teleport): ignore the frame. */
export const STEP_TELEPORT_SPEED = 20;

/** Seconds between footsteps at `speed` m/s (null = standing). Walk 4.6 → ~0.5 s, sprint 7.2 → ~0.32 s. */
export function footstepInterval(speed: number): number | null {
  if (!(speed >= STEP_MIN_SPEED)) return null;
  return clamp(2.3 / speed, 0.28, 0.85);
}

/** Step loudness 0–1: crouch-walking is soft, sprinting is loud. */
export function footstepGain(speed: number): number {
  return clamp(0.2 + (speed - STEP_MIN_SPEED) / 8, 0.2, 1);
}

export interface Step { gain: number; sprint: boolean; foot: 0 | 1 }

/** Turns per-frame positions into footstep events. */
export class FootstepTracker {
  private lastX = NaN;
  private lastZ = NaN;
  private speed = 0;
  private phase = 0;
  private foot: 0 | 1 = 0;

  constructor(private readonly random: () => number = Math.random) {}

  reset(): void { this.lastX = NaN; this.lastZ = NaN; this.speed = 0; this.phase = 0; }

  /** Smoothed ground speed in m/s (for tests / debugging). */
  get currentSpeed(): number { return this.speed; }

  /** Feed one frame; returns a step to play, or null. `airborne` = plane / freefall / parachute: silent. */
  update(x: number, z: number, dt: number, airborne: boolean): Step | null {
    const hadLast = Number.isFinite(this.lastX);
    const dx = x - this.lastX, dz = z - this.lastZ;
    this.lastX = x; this.lastZ = z;
    if (airborne) { this.speed = 0; this.phase = 0; return null; }
    if (!hadLast || !(dt > 0)) return null;
    const raw = Math.hypot(dx, dz) / dt;
    if (raw > STEP_TELEPORT_SPEED) { this.speed = 0; this.phase = 0; return null; }
    // Smooth over a few frames: positions arrive at render rate and network snapshots jitter.
    this.speed += (raw - this.speed) * Math.min(1, dt * 12);
    const interval = footstepInterval(this.speed);
    if (interval === null) { this.phase = 0.7; return null; } // the first step after starting comes quickly
    this.phase += dt / interval;
    if (this.phase < 1) return null;
    // Slight random variation so the cadence doesn't sound like a metronome.
    this.phase = (this.random() - 0.5) * 0.12;
    this.foot = this.foot === 0 ? 1 : 0;
    return { gain: footstepGain(this.speed) * (0.85 + this.random() * 0.3), sprint: this.speed > 6, foot: this.foot };
  }
}

// ---------- Voice limiting ----------

export interface VoiceHandle {
  /** Group for per-group caps, e.g. 'fire-remote'. */
  group: string;
  /** Higher survives longer when stealing. */
  priority: number;
  /** AudioContext time the voice started. */
  start: number;
  /** Stop now (fade + disconnect). Must eventually call VoiceLimiter.release. */
  stop(): void;
}

/**
 * Caps concurrent one-shot voices, globally and per group. When full, the oldest voice of the lowest priority
 * (or of the same group, for group caps) is stolen.
 */
export class VoiceLimiter<V extends VoiceHandle = VoiceHandle> {
  readonly active = new Set<V>();

  constructor(readonly maxVoices = 48, readonly groupCaps: Record<string, number> = {}) {}

  get count(): number { return this.active.size; }

  /** Make room for `v`, register it, and return the voices that were stolen (already stopped). */
  admit(v: V): V[] {
    const stolen: V[] = [];
    const cap = this.groupCaps[v.group];
    if (cap !== undefined) {
      const same = [...this.active].filter((a) => a.group === v.group);
      while (same.length >= cap) {
        const victim = oldest(same);
        same.splice(same.indexOf(victim), 1);
        this.steal(victim, stolen);
      }
    }
    while (this.active.size >= this.maxVoices) {
      const all = [...this.active];
      const minPri = Math.min(...all.map((a) => a.priority));
      this.steal(oldest(all.filter((a) => a.priority === minPri)), stolen);
    }
    this.active.add(v);
    return stolen;
  }

  release(v: V): void { this.active.delete(v); }

  stopAll(): void { for (const v of [...this.active]) this.steal(v, []); }

  private steal(v: V, out: V[]): void {
    this.active.delete(v);
    out.push(v);
    v.stop();
  }
}

function oldest<V extends VoiceHandle>(list: V[]): V {
  let best = list[0];
  for (const v of list) if (v.start < best.start) best = v;
  return best;
}

export function clamp(v: number, lo: number, hi: number): number { return v < lo ? lo : v > hi ? hi : v; }

/** Semitones → frequency ratio. */
export function semis(n: number): number { return Math.pow(2, n / 12); }
