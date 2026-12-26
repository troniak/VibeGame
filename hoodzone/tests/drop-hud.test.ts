import { describe, expect, it } from 'vitest';
import { createIsland, DEFAULT_ISLAND } from '../shared/src/island';
import { createMoveState, stepMove } from '../shared/src/movement';
import { BTN, type GulagSelf, type PlaneRoute, type PlayerInput, type SelfSnap } from '../shared/src/protocol';
import { createPlaneMove, eject, MIN_DEPLOY_HEIGHT, planPlaneRoute } from '../shared/src/drop';
import { createGulagArena, GULAG_FLOOR_Y, GULAG_SPAWNS } from '../shared/src/gulag';
import { Predictor } from '../client/src/net/prediction';
import {
  airHud, airPrompt, airTransition, airTransitionCue, gulagCues, PLANE_EXTRAPOLATE_MAX, planeTimeAt, selfCues, windStrength,
} from '../client/src/game/airState';
import { chooseClip } from '../client/src/game/RemotePlayers';
import { planeModelYaw } from '../client/src/game/PlaneView';
import { airPhaseLabel, formatAltitude, formatSpeed, gulagBanner, gulagOpenText, planeTimerText } from '../client/src/ui/Hud';

const island = createIsland(DEFAULT_ISLAND);
const route: PlaneRoute = { ax: -600, az: 0, bx: 600, bz: 0, altitude: 450, speed: 32, duration: 37.5, doorsOpen: 5, ejectAt: 33, yaw: Math.PI / 2 };
const OPTS = { ads: false, speedScale: 1, canSprint: true };
const input = (seq: number, buttons = 0, pitch = 0): PlayerInput => ({ seq, dt: 1 / 60, buttons, yaw: 0, pitch, slot: 0, viewTick: 0 });

describe('plane clock', () => {
  it('advances with server time, clamps to the route and extrapolates at most 1 s', () => {
    expect(planeTimeAt(null, 1000, 30)).toBeNull();
    const c = { t: 10, time: 5000 };
    expect(planeTimeAt(c, 5000, 30)).toBe(10);
    expect(planeTimeAt(c, 5500, 30)).toBeCloseTo(10.5, 9);
    expect(planeTimeAt(c, 9000, 30)).toBeCloseTo(10 + PLANE_EXTRAPOLATE_MAX, 9);
    expect(planeTimeAt(c, 4000, 30)).toBe(10); // never runs backwards
    expect(planeTimeAt({ t: 29.9, time: 0 }, 900, 30)).toBe(30);
  });
});

describe('air HUD', () => {
  it('reports plane timers and the jump prompt once the doors open', () => {
    const before = airHud('plane', { vx: 0, vy: 0, vz: 0 }, 420, route, 2);
    expect(before).toMatchObject({ phase: 'plane', speed: 32, fallSpeed: 0, doorsIn: 3, ejectIn: 31, canDeploy: false });
    expect(airPrompt(before)).toBeNull();
    const open = airHud('plane', { vx: 0, vy: 0, vz: 0 }, 420, route, 6);
    expect(open.doorsIn).toBe(0);
    expect(airPrompt(open)).toBe('[Space] Jump');
    expect(airHud('plane', { vx: 0, vy: 0, vz: 0 }, 420, route, 40).ejectIn).toBe(0);
  });

  it('freefall: speeds, deploy window and prompt', () => {
    const ff = airHud('freefall', { vx: 3, vy: -40, vz: 4 }, 200, route, null);
    expect(ff.speed).toBeCloseTo(5, 9);
    expect(ff.fallSpeed).toBe(40);
    expect(ff.canDeploy).toBe(true);
    expect(airPrompt(ff)).toBe('[Space] Open parachute');
    const low = airHud('freefall', { vx: 0, vy: -40, vz: 0 }, MIN_DEPLOY_HEIGHT - 1, route, null);
    expect(low.canDeploy).toBe(false);
    expect(airPrompt(low)).toBeNull();
    // Right after the jump Space doesn't open the chute yet, so no prompt.
    expect(airHud('freefall', { vx: 0, vy: -20, vz: 0, airTime: 0.1 }, 400, route, null).canDeploy).toBe(false);
    expect(airHud('freefall', { vx: 0, vy: -20, vz: 0, airTime: 0.5 }, 400, route, null).canDeploy).toBe(true);
    const chute = airHud('parachute', { vx: 0, vy: -6, vz: 0 }, 50, route, null);
    expect(chute.canDeploy).toBe(false);
    expect(airPrompt(chute)).toBeNull();
    expect(airPrompt(null)).toBeNull();
    expect(airHud('freefall', { vx: 0, vy: 5, vz: 0 }, -3, route, null)).toMatchObject({ altitude: 0, fallSpeed: 0 });
  });

  it('wind grows with speed and is clamped', () => {
    expect(windStrength(0, 0)).toBe(0);
    expect(windStrength(30, 60)).toBe(1);
    const mid = windStrength(10, 25);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });

  it('formats the altimeter, speeds, phases and plane timer', () => {
    expect(formatAltitude(312.4)).toBe('312 m');
    expect(formatAltitude(-4)).toBe('0 m');
    expect(formatSpeed(21.6)).toBe('22 m/s');
    expect(airPhaseLabel('freefall')).toBe('Freefall');
    expect(planeTimerText(4.2, 30)).toBe('Doors open in 0:05');
    expect(planeTimerText(0, 12)).toBe('Auto-eject in 0:12');
  });
});

describe('air transitions', () => {
  it('classifies phase changes into cues', () => {
    expect(airTransition('plane', 'freefall', false)).toBe('eject');
    expect(airTransition('freefall', 'parachute', true)).toBe('deploy');
    expect(airTransition('freefall', 'parachute', false)).toBe('auto-deploy');
    expect(airTransition(null, 'parachute', false)).toBe('redeploy');
    expect(airTransition('parachute', null, false)).toBe('land');
    expect(airTransition('freefall', null, false)).toBe('land');
    expect(airTransition(null, null, false)).toBeNull();
    expect(airTransition('plane', 'plane', true)).toBeNull();
    expect(airTransitionCue('eject')).toEqual({ kind: 'eject' });
    expect(airTransitionCue('auto-deploy')).toEqual({ kind: 'deploy' });
    expect(airTransitionCue('land')).toEqual({ kind: 'land' });
    expect(airTransitionCue(null)).toBeNull();
  });
});

describe('client prediction in the air', () => {
  it('adopts the server while aboard the plane (stepMove is a no-op)', () => {
    const r = planPlaneRoute(island, 7);
    const s = createPlaneMove(island, r, 0);
    const pred = new Predictor(island, s);
    pred.createInput(input(1, BTN.forward | BTN.jump));
    expect(pred.state.air).toBe('plane');
    expect(pred.state.x).toBe(s.x);
    expect(pred.state.y).toBe(s.y);
  });

  it('predicts freefall exactly like the server and lands', () => {
    const r = planPlaneRoute(island, 7);
    const server = createPlaneMove(island, r, r.doorsOpen + 1);
    eject(server, r);
    const pred = new Predictor(island);
    pred.reset(server, 0);
    const inputs: PlayerInput[] = [];
    for (let i = 1; i <= 120; i++) inputs.push(pred.createInput(input(i, BTN.forward, -0.8)));
    for (const inp of inputs) stepMove(island, server, inp, OPTS);
    expect(pred.state.air).toBe('freefall');
    expect(pred.state.x).toBeCloseTo(server.x, 9);
    expect(pred.state.y).toBeCloseTo(server.y, 9);
    expect(pred.state.y).toBeLessThan(r.altitude - 20);
    // Keep falling until touchdown.
    let seq = 121;
    while (pred.state.air !== null && seq < 60 * 120) pred.createInput(input(seq++, 0, -1.2));
    expect(pred.state.air).toBeNull();
    expect(pred.state.grounded || pred.state.swimming).toBe(true);
  });

  it('switches to the Gulag arena and back (setIsland resets prediction)', () => {
    const arena = createGulagArena();
    const pred = new Predictor(island, createMoveState(island, 0, 0));
    for (let i = 1; i <= 5; i++) pred.createInput(input(i, BTN.forward));
    expect(pred.pendingCount).toBe(5);
    const sp = GULAG_SPAWNS[0];
    pred.setIsland(arena, createMoveState(arena, sp.x, sp.z, sp.yaw), 5);
    expect(pred.currentIsland).toBe(arena);
    expect(pred.pendingCount).toBe(0);
    expect(pred.state.y).toBeCloseTo(GULAG_FLOOR_Y, 6);
    // Walking into the west perimeter wall stops at it (arena collision, not island terrain).
    for (let i = 6; i < 400; i++) pred.createInput({ ...input(i, BTN.forward), yaw: -Math.PI / 2 });
    expect(pred.state.x).toBeGreaterThan(-24.1);
    expect(pred.state.y).toBeCloseTo(GULAG_FLOOR_Y, 6);
    pred.setIsland(island, createMoveState(island, 10, 10), 400);
    expect(pred.currentIsland).toBe(island);
  });
});

describe('gulag HUD and cues', () => {
  const g = (state: GulagSelf['state'], seconds: number, opponentName: string | null = 'Moss'): GulagSelf => ({ state, seconds, opponentName, opponentId: opponentName ? 'm' : null });

  it('builds banners for every state', () => {
    expect(gulagBanner(g('queued', 6, null))).toMatchObject({ title: 'Waiting for an opponent…', detail: 'About 0:06', big: null });
    expect(gulagBanner(g('countdown', 2.4))).toMatchObject({ title: '1v1 vs Moss', big: '3', tone: 'fight' });
    expect(gulagBanner(g('countdown', 0.01)).big).toBe('1');
    expect(gulagBanner(g('fighting', 42))).toMatchObject({ title: 'Fight vs Moss', detail: '0:42' });
    expect(gulagBanner(g('won', 3)).tone).toBe('win');
    expect(gulagBanner(g('lost', 3)).tone).toBe('lose');
    expect(gulagOpenText(true)).toBe('Gulag open until Circle 3');
    expect(gulagOpenText(false)).toBe('Gulag closed');
  });

  it('ticks once per countdown second, then go, then the result sting', () => {
    expect(gulagCues(null, g('countdown', 3))).toEqual([{ kind: 'ui', ui: 'countdown' }]);
    expect(gulagCues(g('countdown', 3), g('countdown', 2.97))).toEqual([]);
    expect(gulagCues(g('countdown', 2.01), g('countdown', 1.98))).toEqual([{ kind: 'ui', ui: 'countdown' }]);
    expect(gulagCues(g('countdown', 0.02), g('fighting', 60))).toEqual([{ kind: 'ui', ui: 'go' }]);
    expect(gulagCues(g('fighting', 10), g('won', 3))).toEqual([{ kind: 'ui', ui: 'gulag-win' }]);
    expect(gulagCues(g('won', 3), g('won', 2))).toEqual([]);
    expect(gulagCues(g('fighting', 10), g('lost', 3))).toEqual([{ kind: 'ui', ui: 'gulag-lose' }]);
    expect(gulagCues(g('queued', 5), null)).toEqual([]);
  });
});

describe('self cues', () => {
  const base = (): SelfSnap => ({
    ack: 0, move: createMoveState(island, 0, 0),
    vitals: { hp: 80, armor: 0, plates: 2, medkits: 1, life: 'alive', downedHp: 100, channel: null, revivedBy: null, selfReviveUsed: false },
    slots: [{ weapon: 'pocket', rarity: 'worn', ammoInMag: 5 }, null], active: 0,
    ammo: { light: 45, medium: 0, heavy: 0, shells: 0, longshot: 0 },
    reload: null, kills: 0, spectator: false, spectating: null, placed: null, zone: 'island', gulag: null, damageDealt: 0,
  });

  it('detects reload start, plate, medkit and pickups', () => {
    const a = base();
    expect(selfCues(a, base())).toEqual([]);
    expect(selfCues(a, { ...base(), reload: 0.1 })).toEqual([{ kind: 'reload', weapon: 'pocket' }]);
    const plated = base(); plated.vitals = { ...plated.vitals, plates: 1, armor: 50 };
    expect(selfCues(a, plated)).toEqual([{ kind: 'plate' }]);
    const healed = base(); healed.vitals = { ...healed.vitals, medkits: 0, hp: 100 };
    expect(selfCues(a, healed)).toEqual([{ kind: 'medkit' }]);
    const ammo = base(); ammo.ammo = { ...ammo.ammo, medium: 30 };
    expect(selfCues(a, ammo)).toEqual([{ kind: 'pickup' }]);
    const gun = base(); gun.slots = [gun.slots[0], { weapon: 'ranger', rarity: 'solid', ammoInMag: 30 }];
    expect(selfCues(a, gun)).toEqual([{ kind: 'pickup' }]);
    // Reloading moves reserve into the magazine: not a pickup.
    const reloaded = base(); reloaded.ammo = { ...reloaded.ammo, light: 40 }; reloaded.slots = [{ weapon: 'pocket', rarity: 'worn', ammoInMag: 10 }, null];
    expect(selfCues(a, reloaded)).toEqual([]);
  });
});

describe('remote air rendering', () => {
  it('picks fall / parachute clips while airborne', () => {
    expect(chooseClip({ life: 'alive', crouching: false, air: 'freefall' }, 20, -50)).toBe('fall');
    expect(chooseClip({ life: 'alive', crouching: false, air: 'parachute' }, 8, -6)).toBe('parachute');
    expect(chooseClip({ life: 'alive', crouching: false, air: null }, 0, 0)).toBe('idle');
  });

  it('points the plane model (nose -Z) along the route yaw', () => {
    // rotation.y = θ turns -Z into (-sin θ, 0, -cos θ); yaw π/2 (east) must give +X.
    const th = planeModelYaw(Math.PI / 2);
    expect(-Math.sin(th)).toBeCloseTo(1, 9);
    expect(-Math.cos(th)).toBeCloseTo(0, 9);
  });
});
