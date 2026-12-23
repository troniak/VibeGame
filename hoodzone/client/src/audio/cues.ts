/**
 * One-shot sound recipes: everything is synthesized from oscillators and filtered noise.
 */
import { WEAPONS, type WeaponId } from '../../../shared/src/weapons';
import type { Surface } from '../game/surface';
import type { HitKind } from '../types';
import { semis, type Spatial } from './mix';
import type { Synth, Voice } from './synth';

// ---------- Gunfire ----------

export interface GunProfile {
  /** Supersonic crack: high-passed noise centre (Hz), decay (s), level. */
  crackF: number; crackD: number; crackG: number;
  /** Muzzle blast body: low sine thump start/end Hz, decay, level. */
  bodyF: number; bodyF1: number; bodyD: number; bodyG: number;
  /** Broadband blast: low-passed noise cutoff, decay, level. */
  blastF: number; blastD: number; blastG: number;
  /** Rolling tail (outdoor echo): band centre, decay, level. */
  tailF: number; tailD: number; tailG: number;
  /** Reverb send. */
  verb: number;
  /** Mechanical action after the shot: pump rack or bolt cycle. */
  action?: 'pump' | 'bolt';
}

export const GUN_PROFILES: Record<WeaponId, GunProfile> = {
  // Ranger R4 rifle: solid mid crack, medium body.
  ranger: { crackF: 3200, crackD: 0.05, crackG: 0.55, bodyF: 150, bodyF1: 60, bodyD: 0.12, bodyG: 0.8, blastF: 2400, blastD: 0.09, blastG: 0.7, tailF: 600, tailD: 0.45, tailG: 0.22, verb: 0.35 },
  // Ferret SMG: light, bright, very short so 900 rpm stays readable.
  ferret: { crackF: 4200, crackD: 0.03, crackG: 0.45, bodyF: 210, bodyF1: 90, bodyD: 0.06, bodyG: 0.5, blastF: 3400, blastD: 0.05, blastG: 0.5, tailF: 900, tailD: 0.22, tailG: 0.12, verb: 0.25 },
  // Mule DMR: heavier crack and a longer roll.
  mule: { crackF: 2800, crackD: 0.07, crackG: 0.7, bodyF: 120, bodyF1: 45, bodyD: 0.18, bodyG: 0.95, blastF: 2000, blastD: 0.13, blastG: 0.85, tailF: 500, tailD: 0.8, tailG: 0.3, verb: 0.45 },
  // Thumper shotgun: dull broad boom, deep body, pump rack.
  thumper: { crackF: 1800, crackD: 0.04, crackG: 0.3, bodyF: 95, bodyF1: 38, bodyD: 0.25, bodyG: 1.1, blastF: 1300, blastD: 0.2, blastG: 1.0, tailF: 350, tailD: 0.9, tailG: 0.35, verb: 0.45, action: 'pump' },
  // Heron bolt sniper: whip-like crack, huge low thump, very long echo, bolt cycle.
  heron: { crackF: 5200, crackD: 0.09, crackG: 0.85, bodyF: 85, bodyF1: 30, bodyD: 0.3, bodyG: 1.1, blastF: 1800, blastD: 0.18, blastG: 0.9, tailF: 420, tailD: 1.6, tailG: 0.4, verb: 0.6, action: 'bolt' },
  // Pocket P9 pistol: snappy, thin, short.
  pocket: { crackF: 3800, crackD: 0.035, crackG: 0.4, bodyF: 260, bodyF1: 120, bodyD: 0.06, bodyG: 0.55, blastF: 3000, blastD: 0.06, blastG: 0.55, tailF: 800, tailD: 0.28, tailG: 0.12, verb: 0.3 },
  // Bulldog revolver: big boom with a ringing tail.
  bulldog: { crackF: 2600, crackD: 0.06, crackG: 0.6, bodyF: 110, bodyF1: 42, bodyD: 0.22, bodyG: 1.05, blastF: 1700, blastD: 0.16, blastG: 0.95, tailF: 480, tailD: 0.9, tailG: 0.3, verb: 0.5 },
};

/** Your own shot (dry, full level) or a remote one (spatialized, delayed by the speed of sound). */
export function playFire(s: Synth, weapon: WeaponId, sp: Spatial | null): void {
  const p = GUN_PROFILES[weapon];
  const local = sp === null;
  if (!local && sp.gain < 0.004) return;
  const v = s.voice(local
    ? { group: 'fire-local', priority: 3, gain: 0.55, reverb: p.verb * 0.6 }
    : { group: 'fire-remote', priority: 2, gain: 0.55 * sp.gain, cutoff: sp.cutoff, pan: sp.pan, reverb: p.verb * (0.6 + Math.min(1, sp.distance / 150)) });
  const t = s.now + (local ? 0 : sp.delay);
  const j = 1 + (Math.random() - 0.5) * 0.08; // per-shot pitch jitter
  // Far away the crack dies first (and the cutoff handles the rest); the tail carries.
  const far = local ? 0 : Math.min(1, sp.distance / 200);
  s.noise(v, t, { filter: 'highpass', f: p.crackF * j, q: 0.7, a: 0.0008, d: p.crackD, g: p.crackG * (1 - 0.6 * far) });
  s.tone(v, t, { type: 'sine', f: p.bodyF * j, f1: p.bodyF1, a: 0.002, d: p.bodyD, g: p.bodyG });
  s.noise(v, t, { filter: 'lowpass', f: p.blastF * j, f1: p.blastF * 0.3, q: 0.9, a: 0.001, d: p.blastD, g: p.blastG });
  s.noise(v, t + 0.015, { filter: 'bandpass', f: p.tailF, f1: p.tailF * 0.6, q: 0.6, a: 0.03, d: p.tailD, g: p.tailG * (1 + far) });
  if (local && p.action) {
    if (p.action === 'pump') { click(s, v, t + 0.38, 1400, 0.35, 0.05); click(s, v, t + 0.5, 1000, 0.4, 0.06); }
    else { click(s, v, t + 0.55, 2200, 0.25, 0.03); click(s, v, t + 0.68, 1500, 0.3, 0.05); click(s, v, t + 0.82, 1800, 0.3, 0.04); click(s, v, t + 0.92, 2400, 0.25, 0.03); }
  }
}

/** A short mechanical click: bandpassed noise tick plus a tiny resonant ping. */
export function click(s: Synth, v: Voice, t: number, f: number, g: number, d = 0.025): void {
  s.noise(v, t, { filter: 'bandpass', f, q: 3, a: 0.0005, d, g });
  s.tone(v, t, { type: 'triangle', f: f * 1.7, a: 0.0005, d: d * 0.6, g: g * 0.25 });
}

/** Brass tinkling on a hard floor, thudding on soft ground; shotgun shells are plastic and duller. */
export function playCasing(s: Synth, surface: Surface, shell: boolean, sp: Spatial): void {
  if (sp.gain < 0.02) return;
  const soft = surface === 'grass' || surface === 'dirt' || surface === 'water';
  const v = s.voice({ group: 'casing', priority: 0, gain: (soft ? 0.05 : 0.16) * sp.gain, pan: sp.pan, cutoff: sp.cutoff });
  const t = s.now;
  if (shell || soft) {
    s.noise(v, t, { filter: 'bandpass', f: shell ? 1100 : 700, q: 2, d: 0.04, g: 0.6 });
    if (shell && !soft) s.noise(v, t + 0.11, { filter: 'bandpass', f: 1300, q: 2, d: 0.03, g: 0.35 });
    return;
  }
  const f = (surface === 'wood' ? 3100 : 4300) * (0.9 + Math.random() * 0.25);
  // Two or three quickening bounces, each a pair of inharmonic partials.
  for (const [at, g] of [[0, 0.5], [0.09, 0.3], [0.15, 0.18]] as const) {
    s.tone(v, t + at, { type: 'sine', f: f * (1 + at * 0.4), d: 0.09, g });
    s.tone(v, t + at, { type: 'sine', f: f * 1.63, d: 0.05, g: g * 0.6 });
    s.noise(v, t + at, { filter: 'highpass', f: 6000, d: 0.008, g: g * 0.5 });
  }
}

/** Sights up: a soft cloth-and-latch click; down is lower and quieter. */
export function playAds(s: Synth, on: boolean): void {
  const v = s.voice({ group: 'ads', priority: 1, gain: on ? 0.2 : 0.13 });
  const t = s.now;
  s.noise(v, t, { filter: 'bandpass', f: on ? 1500 : 1000, q: 1, a: 0.01, d: 0.06, g: 0.3 });
  click(s, v, t + 0.05, on ? 2300 : 1500, 0.45, 0.018);
}

// ---------- Reload ----------

/** Mechanical sequence per weapon class, spread across the weapon's reload time. */
export function playReload(s: Synth, weapon: WeaponId): void {
  const def = WEAPONS[weapon];
  const T = def.reloadSeconds;
  const v = s.voice({ group: 'reload', priority: 2, gain: 0.6 });
  const t = s.now;
  const slide = (at: number, f: number, d: number, g = 0.18): void => s.noise(v, t + at, { filter: 'bandpass', f, f1: f * 1.4, q: 1.5, a: 0.01, d, g });
  switch (def.class) {
    case 'shotgun': {
      // Shells pushed in one by one, then a rack.
      const n = 4;
      for (let i = 0; i < n; i++) {
        const at = 0.25 + (i * (T - 0.9)) / n;
        slide(at, 900, 0.06, 0.12);
        click(s, v, t + at + 0.08, 1100, 0.4, 0.04);
      }
      click(s, v, t + T - 0.45, 1400, 0.45, 0.05);
      click(s, v, t + T - 0.3, 950, 0.5, 0.06);
      break;
    }
    case 'sniper': {
      // Bolt up, back, mag swap, bolt forward, down.
      click(s, v, t + 0.15, 2200, 0.35, 0.03);
      slide(0.22, 1500, 0.1);
      click(s, v, t + 0.35, 1600, 0.4, 0.04);
      slide(T * 0.35, 700, 0.12);
      click(s, v, t + T * 0.55, 1200, 0.5, 0.05);
      slide(T - 0.4, 1500, 0.1);
      click(s, v, t + T - 0.28, 1900, 0.4, 0.04);
      click(s, v, t + T - 0.15, 2500, 0.35, 0.03);
      break;
    }
    case 'revolver': {
      // Cylinder out, ejector rattle, rounds in, ratchet spin, snap shut.
      click(s, v, t + 0.15, 1800, 0.4, 0.04);
      slide(0.35, 2400, 0.18, 0.14);
      for (let i = 0; i < 3; i++) click(s, v, t + T * 0.45 + i * 0.16, 2600, 0.2, 0.02);
      for (let i = 0; i < 6; i++) click(s, v, t + T - 0.5 + i * 0.045, 3200, 0.15, 0.012);
      click(s, v, t + T - 0.15, 1300, 0.55, 0.05);
      break;
    }
    default: {
      // Box magazine: release click, mag out slide, mag in thunk, then charging handle / slide.
      const pistol = def.class === 'pistol';
      const f = def.class === 'smg' || pistol ? 1.25 : def.class === 'marksman' ? 0.9 : 1;
      click(s, v, t + 0.1, 1800 * f, 0.35, 0.03);
      slide(0.18, 800 * f, 0.12);
      s.tone(v, t + T * 0.55, { type: 'sine', f: 180 * f, f1: 90, d: 0.06, g: 0.35 });
      click(s, v, t + T * 0.55, 1000 * f, 0.55, 0.05);
      if (pistol) {
        click(s, v, t + T - 0.12, 2000, 0.45, 0.04);
      } else {
        click(s, v, t + T - 0.3, 1500 * f, 0.4, 0.04);
        slide(T - 0.26, 1200 * f, 0.07, 0.12);
        click(s, v, t + T - 0.15, 2100 * f, 0.45, 0.04);
      }
    }
  }
}

// ---------- Hits / damage ----------

export function playHit(s: Synth, kind: HitKind): void {
  const v = s.voice({ group: 'hit', priority: 3, gain: 0.5 });
  const t = s.now;
  switch (kind) {
    case 'body':
      s.tone(v, t, { type: 'triangle', f: 2400, f1: 1900, d: 0.04, g: 0.35 });
      s.noise(v, t, { filter: 'highpass', f: 5000, d: 0.02, g: 0.2 });
      break;
    case 'head':
      // Bright two-partial ding.
      s.tone(v, t, { type: 'sine', f: 1760, d: 0.45, g: 0.45 });
      s.tone(v, t, { type: 'sine', f: 2637, d: 0.3, g: 0.25 });
      s.tone(v, t, { type: 'triangle', f: 4186, d: 0.08, g: 0.15 });
      break;
    case 'armor':
      // Ceramic crack: hard noise snap with a metallic ring.
      s.noise(v, t, { filter: 'highpass', f: 2500, q: 0.7, d: 0.05, g: 0.5 });
      s.noise(v, t, { filter: 'bandpass', f: 3100, q: 9, d: 0.18, g: 0.35 });
      s.tone(v, t, { type: 'square', f: 1250, f1: 1100, d: 0.05, g: 0.08 });
      break;
    case 'armor-break': {
      // Shatter: a scatter of glassy sparkles over a downward sweep.
      s.noise(v, t, { filter: 'highpass', f: 1800, d: 0.09, g: 0.6 });
      s.tone(v, t, { type: 'sawtooth', f: 1600, f1: 300, d: 0.22, g: 0.12 });
      for (let i = 0; i < 7; i++) {
        s.noise(v, t + 0.01 + Math.random() * 0.2, { filter: 'bandpass', f: 3000 + Math.random() * 5000, q: 12, d: 0.06 + Math.random() * 0.08, g: 0.25 });
      }
      s.tone(v, t, { type: 'sine', f: 140, f1: 60, d: 0.15, g: 0.3 });
      break;
    }
    case 'kill':
      // Confirm: low punch then a rising two-note chime.
      s.tone(v, t, { type: 'sine', f: 120, f1: 50, d: 0.18, g: 0.5 });
      s.tone(v, t + 0.02, { type: 'triangle', f: 880, d: 0.14, g: 0.3 });
      s.tone(v, t + 0.1, { type: 'triangle', f: 1318.5, d: 0.35, g: 0.32 });
      s.tone(v, t + 0.1, { type: 'sine', f: 2637, d: 0.25, g: 0.1 });
      break;
  }
}

export function playHurt(s: Synth): void {
  const v = s.voice({ group: 'hurt', priority: 3, gain: 0.6 });
  const t = s.now;
  s.tone(v, t, { type: 'sine', f: 95, f1: 45, a: 0.004, d: 0.22, g: 0.9 });
  s.noise(v, t, { filter: 'lowpass', f: 600, f1: 150, d: 0.16, g: 0.5 });
}

// ---------- Items ----------

export function playPickup(s: Synth): void {
  const v = s.voice({ group: 'item', priority: 2, gain: 0.45 });
  const t = s.now;
  click(s, v, t, 1600, 0.3, 0.02);
  s.tone(v, t + 0.01, { type: 'triangle', f: 600, f1: 1250, sweep: 0.09, d: 0.12, g: 0.25 });
  s.noise(v, t, { filter: 'bandpass', f: 900, f1: 1800, q: 1.2, a: 0.01, d: 0.1, g: 0.12 });
}

export function playPlate(s: Synth): void {
  const v = s.voice({ group: 'item', priority: 2, gain: 0.55 });
  const t = s.now;
  // Velcro strap: a quick run of rough bursts, then a solid seat click.
  for (let i = 0; i < 9; i++) s.noise(v, t + i * 0.018, { filter: 'bandpass', f: 1300 + Math.random() * 1500, q: 1.5, a: 0.002, d: 0.025, g: 0.28 });
  s.tone(v, t + 0.2, { type: 'sine', f: 220, f1: 120, d: 0.06, g: 0.4 });
  click(s, v, t + 0.2, 1800, 0.5, 0.04);
  click(s, v, t + 0.27, 2600, 0.25, 0.02);
}

export function playMedkit(s: Synth): void {
  const v = s.voice({ group: 'item', priority: 2, gain: 0.5 });
  const t = s.now;
  // Zip pull, then a soft reassuring rising pair.
  s.noise(v, t, { filter: 'bandpass', f: 2500, f1: 4000, q: 2, a: 0.02, d: 0.16, g: 0.2 });
  s.tone(v, t + 0.14, { type: 'sine', f: 523.25, a: 0.02, d: 0.25, g: 0.22 });
  s.tone(v, t + 0.26, { type: 'sine', f: 783.99, a: 0.02, d: 0.4, g: 0.22 });
}

// ---------- Drop ----------

export function playEject(s: Synth): void {
  const v = s.voice({ group: 'drop', priority: 3, gain: 0.7, reverb: 0.2 });
  const t = s.now;
  // Door thump, then a rushing whoosh sweeping up and away.
  s.tone(v, t, { type: 'sine', f: 110, f1: 50, d: 0.2, g: 0.5 });
  s.noise(v, t, { filter: 'bandpass', f: 300, f1: 2200, sweep: 0.45, q: 1.1, a: 0.12, d: 0.75, g: 0.7 });
  s.noise(v, t + 0.05, { filter: 'lowpass', f: 900, f1: 300, q: 0.7, a: 0.2, d: 0.8, g: 0.35 });
}

export function playDeploy(s: Synth): void {
  const v = s.voice({ group: 'drop', priority: 3, gain: 0.75 });
  const t = s.now;
  // Canopy catching air: a muffled pop, a deep tug, and a few fabric flaps.
  s.noise(v, t, { filter: 'lowpass', f: 1400, f1: 200, q: 1, a: 0.004, d: 0.18, g: 0.8 });
  s.tone(v, t + 0.02, { type: 'sine', f: 90, f1: 45, d: 0.3, g: 0.7 });
  for (let i = 0; i < 4; i++) s.noise(v, t + 0.12 + i * 0.09, { filter: 'bandpass', f: 380 + Math.random() * 150, q: 2, a: 0.01, d: 0.07, g: 0.35 * (1 - i * 0.2) });
}

export function playLand(s: Synth): void {
  const v = s.voice({ group: 'drop', priority: 3, gain: 0.7 });
  const t = s.now;
  s.tone(v, t, { type: 'sine', f: 75, f1: 35, a: 0.002, d: 0.28, g: 1 });
  s.noise(v, t, { filter: 'lowpass', f: 500, f1: 120, d: 0.25, g: 0.6 });
  s.noise(v, t + 0.03, { filter: 'bandpass', f: 1800, q: 0.8, d: 0.12, g: 0.15 }); // grit
}

// ---------- Footsteps ----------

/** Heel thud (Hz, decay, level), scuff (band Hz, decay, level) and top-end grit per surface. */
interface StepProfile { thudF: number; thudD: number; thudG: number; scuffF: number; scuffD: number; scuffG: number; gritF: number; gritG: number; ring?: number }
export const STEP_PROFILES: Record<Surface, StepProfile> = {
  grass: { thudF: 78, thudD: 0.06, thudG: 0.4, scuffF: 2600, scuffD: 0.12, scuffG: 0.32, gritF: 5200, gritG: 0.14 },
  dirt: { thudF: 90, thudD: 0.07, thudG: 0.6, scuffF: 900, scuffD: 0.09, scuffG: 0.5, gritF: 3500, gritG: 0.12 },
  concrete: { thudF: 125, thudD: 0.04, thudG: 0.55, scuffF: 1700, scuffD: 0.045, scuffG: 0.6, gritF: 4600, gritG: 0.2 },
  wood: { thudF: 165, thudD: 0.11, thudG: 0.85, scuffF: 520, scuffD: 0.07, scuffG: 0.55, gritF: 2600, gritG: 0.06 },
  metal: { thudF: 150, thudD: 0.08, thudG: 0.5, scuffF: 2100, scuffD: 0.06, scuffG: 0.5, gritF: 5200, gritG: 0.14, ring: 640 },
  water: { thudF: 70, thudD: 0.08, thudG: 0.35, scuffF: 1300, scuffD: 0.22, scuffG: 0.7, gritF: 3000, gritG: 0.25 },
};

export function playStep(s: Synth, gain: number, sprint: boolean, foot: 0 | 1, surface: Surface = 'dirt'): void {
  const v = s.voice({ group: 'step', priority: 1, gain: 0.32 * gain });
  const t = s.now;
  const j = 0.9 + Math.random() * 0.2;
  const p = STEP_PROFILES[surface];
  // Heel thud plus gritty scuff; alternate feet differ slightly.
  s.tone(v, t, { type: 'sine', f: p.thudF * (foot ? 0.95 : 1.05) * j, f1: p.thudF * 0.6, d: p.thudD, g: p.thudG });
  s.noise(v, t, { filter: 'bandpass', f: p.scuffF * (sprint ? 1.25 : 1) * j, q: 1.2, a: 0.003, d: p.scuffD * (sprint ? 0.8 : 1), g: p.scuffG });
  s.noise(v, t + 0.025, { filter: 'highpass', f: p.gritF * j, d: 0.03, g: p.gritG });
  if (p.ring) {
    s.tone(v, t, { type: 'triangle', f: p.ring * j, d: 0.16, g: 0.1 });
    s.tone(v, t, { type: 'sine', f: p.ring * 2.76 * j, d: 0.1, g: 0.06 });
  }
}

// ---------- Storm crackle ----------

export function playCrackle(s: Synth, level: number): void {
  const v = s.voice({ group: 'crackle', priority: 0, gain: 0.25 * level, pan: (Math.random() - 0.5) * 1.4 });
  const t = s.now;
  const n = 2 + Math.floor(Math.random() * 4);
  for (let i = 0; i < n; i++) s.noise(v, t + Math.random() * 0.12, { filter: 'highpass', f: 2500 + Math.random() * 4000, q: 0.7, a: 0.0005, d: 0.01 + Math.random() * 0.03, g: 0.4 + Math.random() * 0.5 });
}

// ---------- UI ----------

export type UiCue = 'click' | 'countdown' | 'go' | 'victory' | 'defeat' | 'gulag-win' | 'gulag-lose';

export function playUi(s: Synth, ui: UiCue): void {
  const v = s.voice({ group: 'ui', priority: 4, gain: 0.45, reverb: ui === 'click' ? 0 : 0.25 });
  const t = s.now;
  const note = (at: number, f: number, d: number, g: number, type: OscillatorType = 'triangle'): void => {
    s.tone(v, t + at, { type, f, a: 0.008, d, g });
    s.tone(v, t + at, { type: 'sine', f: f * 2, a: 0.008, d: d * 0.6, g: g * 0.2 });
  };
  const C5 = 523.25;
  switch (ui) {
    case 'click':
      s.tone(v, t, { type: 'triangle', f: 1400, f1: 1000, d: 0.03, g: 0.3 });
      s.noise(v, t, { filter: 'bandpass', f: 3000, q: 2, d: 0.012, g: 0.15 });
      break;
    case 'countdown':
      note(0, 659.25, 0.12, 0.4, 'sine');
      break;
    case 'go':
      note(0, 1318.5, 0.4, 0.45, 'sine');
      note(0, 659.25, 0.4, 0.2, 'triangle');
      break;
    case 'victory':
      // Rising major arpeggio landing on a held chord.
      [0, 4, 7].forEach((n, i) => note(i * 0.12, C5 * semis(n), 0.25, 0.35));
      [12, 16, 19].forEach((n) => note(0.36, C5 * semis(n), 1.4, 0.22));
      note(0.36, C5 * semis(-12), 1.4, 0.25, 'sawtooth');
      break;
    case 'defeat':
      // Falling minor line, dark and slow.
      [7, 3, 0].forEach((n, i) => note(i * 0.28, 0.5 * C5 * semis(n), 0.5, 0.3));
      note(0.84, 0.25 * C5, 1.3, 0.3, 'sawtooth');
      break;
    case 'gulag-win':
      // Short punchy fanfare: fifth, octave.
      note(0, C5 * semis(2), 0.12, 0.35);
      note(0.1, C5 * semis(9), 0.12, 0.35);
      note(0.2, C5 * semis(14), 0.6, 0.38);
      s.tone(v, t, { type: 'sine', f: 110, f1: 55, d: 0.2, g: 0.4 });
      break;
    case 'gulag-lose':
      note(0, C5 * semis(-2), 0.25, 0.3);
      note(0.22, C5 * semis(-7), 0.7, 0.3, 'sawtooth');
      break;
  }
}
