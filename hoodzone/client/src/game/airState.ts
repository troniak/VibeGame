/**
 * Phase 3 pure helpers for the online session: plane clock, air HUD values, air / Gulag / vitals
 * transitions → sound cues and prompts. THREE-free and DOM-free (tested in tests/drop-hud.test.ts).
 */
import { MIN_DEPLOY_HEIGHT, MIN_FREEFALL_BEFORE_DEPLOY } from '../../../shared/src/drop';
import type { AirPhase, GulagSelf, PlaneRoute, SelfSnap } from '../../../shared/src/protocol';
import type { HudState, SoundCue } from '../types';

export type AirHud = NonNullable<HudState['air']>;

/** Route time `t` was current at server time `time` (ms). */
export interface PlaneClock { t: number; time: number }

/** Never run the plane clock more than this far (s) past the newest snapshot. */
export const PLANE_EXTRAPOLATE_MAX = 1;

/**
 * Smooth plane route time for rendering: advances the last snapshot's planeT with the server clock,
 * clamped to [0, duration] and to PLANE_EXTRAPOLATE_MAX past the snapshot. null = no plane.
 */
export function planeTimeAt(clock: PlaneClock | null, serverNowMs: number, duration: number): number | null {
  if (!clock) return null;
  const ahead = Math.max(0, Math.min(PLANE_EXTRAPOLATE_MAX, (serverNowMs - clock.time) / 1000));
  return Math.max(0, Math.min(duration, clock.t + ahead));
}

/** HUD block for an airborne player. altitude = metres above the ground below; m.airTime = seconds of freefall. */
export function airHud(
  phase: AirPhase,
  m: { vx: number; vy: number; vz: number; airTime?: number },
  altitude: number,
  route: PlaneRoute,
  planeT: number | null,
): AirHud {
  if (phase === 'plane') {
    const t = planeT ?? 0;
    return {
      phase, altitude: Math.max(0, altitude), speed: route.speed, fallSpeed: 0,
      doorsIn: Math.max(0, route.doorsOpen - t), ejectIn: Math.max(0, route.ejectAt - t), canDeploy: false,
    };
  }
  return {
    phase,
    altitude: Math.max(0, altitude),
    speed: Math.hypot(m.vx, m.vz),
    fallSpeed: Math.max(0, -m.vy),
    doorsIn: 0,
    ejectIn: 0,
    canDeploy: phase === 'freefall' && altitude > MIN_DEPLOY_HEIGHT && (m.airTime ?? Infinity) >= MIN_FREEFALL_BEFORE_DEPLOY,
  };
}

/** Centre prompt while airborne. */
export function airPrompt(air: AirHud | null | undefined): string | null {
  if (!air) return null;
  if (air.phase === 'plane') return air.doorsIn <= 0 ? '[Space] Jump' : null;
  if (air.phase === 'freefall' && air.canDeploy) return '[Space] Open parachute';
  return null;
}

export type AirTransition = 'eject' | 'deploy' | 'auto-deploy' | 'redeploy' | 'land' | null;

/**
 * What happened between two authoritative air phases. `pressedDeploy`: the player pressed Space
 * recently (else a freefall → parachute change was the automatic deploy).
 */
export function airTransition(prev: AirPhase | null, next: AirPhase | null, pressedDeploy: boolean): AirTransition {
  if (prev === next) return null;
  if (prev === 'plane' && next === 'freefall') return 'eject';
  if (prev === 'freefall' && next === 'parachute') return pressedDeploy ? 'deploy' : 'auto-deploy';
  if (prev === null && next === 'parachute') return 'redeploy';
  if ((prev === 'freefall' || prev === 'parachute') && next === null) return 'land';
  return null;
}

export function airTransitionCue(t: AirTransition): SoundCue | null {
  switch (t) {
    case 'eject': return { kind: 'eject' };
    case 'deploy': case 'auto-deploy': case 'redeploy': return { kind: 'deploy' };
    case 'land': return { kind: 'land' };
    default: return null;
  }
}

/** Gulag state changes → UI cues: a tick each countdown second, 'go' at the start, win / lose stings. */
export function gulagCues(prev: GulagSelf | null, next: GulagSelf | null): SoundCue[] {
  const out: SoundCue[] = [];
  if (!next) return out;
  if (next.state === 'countdown') {
    const n = Math.ceil(next.seconds);
    const was = prev?.state === 'countdown' ? Math.ceil(prev.seconds) : null;
    if (n > 0 && n !== was) out.push({ kind: 'ui', ui: 'countdown' });
  }
  if (next.state === 'fighting' && prev?.state === 'countdown') out.push({ kind: 'ui', ui: 'go' });
  if (next.state === 'won' && prev?.state !== 'won') out.push({ kind: 'ui', ui: 'gulag-win' });
  if (next.state === 'lost' && prev?.state !== 'lost') out.push({ kind: 'ui', ui: 'gulag-lose' });
  return out;
}

const ammoTotal = (s: SelfSnap) => Object.values(s.ammo).reduce((a, b) => a + b, 0);

/**
 * Inventory / channel changes between two SelfSnaps of the same zone → cues: reload start, plate and
 * medkit completions, pickups (anything gained: ammo, plates, medkits, a new weapon in a slot).
 */
export function selfCues(prev: SelfSnap, next: SelfSnap): SoundCue[] {
  const out: SoundCue[] = [];
  const pv = prev.vitals, nv = next.vitals;
  if (prev.reload === null && next.reload !== null) {
    const w = next.slots[next.active]?.weapon;
    if (w) out.push({ kind: 'reload', weapon: w });
  }
  if (nv.plates < pv.plates && nv.armor > pv.armor) out.push({ kind: 'plate' });
  // Used on yourself, or on a downed teammate (your own HP doesn't change).
  if (nv.medkits < pv.medkits && (nv.hp > pv.hp || (nv.life === 'alive' && pv.channel?.kind === 'medkit-revive'))) out.push({ kind: 'medkit' });
  const gainedWeapon = next.slots.some((s, i) => s !== null && (prev.slots[i] === null || prev.slots[i]!.weapon !== s.weapon || prev.slots[i]!.rarity !== s.rarity));
  if (nv.plates > pv.plates || nv.medkits > pv.medkits || ammoTotal(next) > ammoTotal(prev) || gainedWeapon) out.push({ kind: 'pickup' });
  return out;
}

/** Wind effect strength 0–1 from speed (m/s) for FOV kick and camera shake. */
export function windStrength(speed: number, fallSpeed: number): number {
  const v = Math.hypot(speed, fallSpeed);
  return Math.max(0, Math.min(1, (v - 10) / 45));
}
