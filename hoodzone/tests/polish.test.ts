/** Weapon feel and match presentation (UND-11/12): optics, effects, poses and the end-of-match scene. */
import './weapon-sim';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { buildProcedural } from '../client/src/assets/procedural';
import { BonePoser, DANCE_BEAT, poseDance } from '../client/src/game/bones';
import { bayEye, CargoBay } from '../client/src/game/cargoBay';
import { ShotEffects } from '../client/src/game/effects';
import { cutTriangles, fitOptic } from '../client/src/game/optics';
import { floorAt, groundSurface } from '../client/src/game/surface';
import { ReplayRecorder, REPLAY_SECONDS, VictoryScene, type VictoryOptions } from '../client/src/game/victory';
import { createIsland, DEFAULT_ISLAND } from '../shared/src/island';
import type { EntitySnap } from '../shared/src/protocol';
import { WEAPON_IDS } from '../shared/src/weapons';

const island = createIsland(DEFAULT_ISLAND);
const assets = {
  create: (key: Parameters<typeof buildProcedural>[0]) => buildProcedural(key), socket: () => null, rarityColor: () => 0, hasModel: () => false,
} as never;

const entity = (id: string, x: number, over: Partial<EntitySnap> = {}): EntitySnap => ({
  id, name: id, team: 0, x, y: 0, z: 0, yaw: 0, pitch: 0, crouching: false, life: 'alive', weapon: null, rarity: null, fired: false,
  hp: null, armor: null, downedHp: null, air: null, ...over,
});

describe('optics', () => {
  it('fits see-through optics to the rifle, SMG, DMR and sniper only', () => {
    const fitted = WEAPON_IDS.filter(id => fitOptic(buildProcedural(`weapon:${id}`), id) !== null);
    expect(fitted.sort()).toEqual(['ferret', 'heron', 'mule', 'ranger']);
  });

  it.each(['ranger', 'ferret'] as const)('%s: nothing solid is left in the window', id => {
    const model = buildProcedural(`weapon:${id}`);
    const optic = fitOptic(model, id)!;
    model.updateMatrixWorld(true);
    // Look through the window from the eye, along and a little off the axis.
    for (const [dx, dy] of [[0, 0], [0.012, 0.008], [-0.012, 0.01]]) {
      const from = optic.aim.clone().add(new THREE.Vector3(dx, dy, optic.eyeDistance(55)));
      const hits = new THREE.Raycaster(from, new THREE.Vector3(0, 0, -1), 0, 3).intersectObject(model, true)
        .filter(h => !((h.object as THREE.Mesh).material as THREE.Material).transparent);
      expect(hits).toHaveLength(0);
    }
  });

  it('cutting triangles leaves the shared geometry alone', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1), before = geo.getIndex()!.count;
    const mesh = new THREE.Mesh(geo);
    expect(cutTriangles(mesh, c => c.y > 0.4)).toBe(2);
    expect(geo.getIndex()!.count).toBe(before);
    expect(mesh.geometry.getIndex()!.count).toBe(before - 6);
  });

  it('a scope brings the eye closer as it zooms out, so the lens keeps its size', () => {
    const o = fitOptic(buildProcedural('weapon:heron'), 'heron')!;
    expect(o.eyeDistance(18)).toBeGreaterThan(o.eyeDistance(40));
  });
});

describe('effects', () => {
  it('casings fall, clink once on the floor and despawn', () => {
    const onCasing = vi.fn();
    const fx = new ShotEffects(new THREE.Scene(), { floor: () => ({ y: 0, surface: 'concrete' }), onCasing });
    for (let i = 0; i < 100; i++) fx.casing(new THREE.Vector3(0, 1.5, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), 'ranger');
    expect(fx.liveCasings).toBe(48); // pooled
    for (let i = 0; i < 120; i++) fx.update(1 / 60);
    expect(onCasing).toHaveBeenCalledTimes(48);
    expect(onCasing.mock.calls[0][1]).toBe('concrete');
    for (let i = 0; i < 300; i++) fx.update(1 / 60);
    expect(fx.liveCasings).toBe(0);
    fx.dispose();
  });

  it('tracers, impacts and clear() leave nothing visible', () => {
    const scene = new THREE.Scene(), fx = new ShotEffects(scene);
    const visible = () => { let n = 0; scene.traverseVisible(o => { if ((o as THREE.Mesh).isMesh || (o as THREE.Sprite).isSprite) n++; }); return n; };
    fx.tracer(new THREE.Vector3(), new THREE.Vector3(0, 0, -80));
    fx.strike(new THREE.Vector3(0, 0, -80), { x: 0, y: 0, z: -1 }, 'metal');
    expect(visible()).toBeGreaterThan(1);
    fx.clear();
    expect(visible()).toBe(0);
    fx.tracer(new THREE.Vector3(), new THREE.Vector3(0, 0, -80));
    for (let i = 0; i < 60; i++) fx.update(1 / 60);
    expect(visible()).toBe(0);
  });
});

describe('surfaces', () => {
  it('knows roads, plazas, floors and water', () => {
    const r = island.roads[0];
    expect(groundSurface(island, (r.a.x + r.b.x) / 2, (r.a.z + r.b.z) / 2)).toBe('concrete');
    expect(groundSurface(island, -island.half + 1, -island.half + 1)).toBe('water');
    const cabin = island.structures!.find(s => s.building.arch === 'cabin')!, p = cabin.spots[0];
    expect(floorAt(island, null, p.x, p.y, p.z).surface).toBe('wood');
    const seen = new Set(island.treeSpots(400).map(t => groundSurface(island, t.x, t.z)));
    expect(seen).toContain('grass');
  });
});

describe('poses', () => {
  function skeleton() {
    const root = new THREE.Group(), bone = (name: string, parent: THREE.Object3D, y: number) => {
      const b = new THREE.Bone(); b.name = `mixamorig:${name}`; b.position.y = y; parent.add(b); return b;
    };
    const hips = bone('Hips', root, 1), arm = bone('LeftArm', hips, 0.4), fore = bone('LeftForeArm', arm, 0.28);
    return { root, hips, arm, fore };
  }

  it('point() aims a limb in character space, and restore() undoes it', () => {
    const { root, hips, arm, fore } = skeleton();
    hips.rotation.set(0.3, 0.5, -0.2);
    const poser = new BonePoser(root), before = arm.quaternion.clone();
    poser.point('LeftArm', 1, 0, 0);
    root.updateMatrixWorld(true);
    const d = fore.getWorldPosition(new THREE.Vector3()).sub(arm.getWorldPosition(new THREE.Vector3())).normalize();
    expect(d.x).toBeCloseTo(1, 4);
    poser.restore();
    expect(arm.quaternion.angleTo(before)).toBeLessThan(1e-6);
  });

  it('the dance moves continuously, spins and never drifts', () => {
    const { root, hips } = skeleton(), poser = new BonePoser(root);
    let spun = 0;
    for (let t = 0; t < DANCE_BEAT * 24; t += 1 / 60) { poser.restore(); spun = Math.max(spun, poseDance(poser, t).yaw); expect(Math.abs(hips.position.y - 1)).toBeLessThan(0.3); }
    poser.restore();
    expect(hips.position.y).toBe(1);
    expect(spun).toBeGreaterThan(Math.PI * 2);
  });
});

describe('cargo bay', () => {
  it('starts mid-cabin and walks to the ramp', () => {
    const a = bayEye(0, new THREE.Vector3()), b = bayEye(1, new THREE.Vector3());
    expect(b.z - a.z).toBeGreaterThan(6);
    expect(bayEye(5, new THREE.Vector3()).z).toBeCloseTo(b.z);
  });

  it('builds without a rigged operator and cleans up', () => {
    const scene = new THREE.Scene(), bay = new CargoBay(assets, 12);
    scene.add(bay.root);
    bay.jumpOne();
    for (let i = 0; i < 300; i++) bay.update(1 / 30, true);
    bay.dispose();
    expect(scene.children).toHaveLength(0);
  });
});

describe('victory scene', () => {
  function setup(over: Partial<VictoryOptions> = {}) {
    const recorder = new ReplayRecorder(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), phases: string[] = [];
    for (let i = 0; i < 240; i++) recorder.record(1 / 60, [entity('win', i * 0.01), entity('lose', 12)]);
    const o: VictoryOptions = {
      scene, camera, assets, recorder, winners: ['win'], kill: { killer: 'win', victim: 'lose' }, fov: 80,
      floor: () => 0, trace: () => null, draw: vi.fn(), tracer: vi.fn(), onPhase: p => phases.push(p), ...over,
    };
    return { o, scene, camera, phases, recorder };
  }

  it('keeps a short rolling window', () => {
    const { recorder } = setup();
    expect(recorder.end - recorder.start).toBeLessThan(REPLAY_SECONDS + 0.05);
    expect(recorder.sample(recorder.end).find(e => e.id === 'win')!.x).toBeCloseTo(2.39);
  });

  it('replays the final kill, then dances with the camera orbiting the winner, then ends', () => {
    const { o, scene, camera, phases } = setup(), v = VictoryScene.create(o)!;
    let t = 0;
    const angles = new Set<number>();
    while (!v.update(1 / 30) && t < 60) {
      t += 1 / 30;
      if (phases.includes('dance')) {
        expect(Math.hypot(camera.position.x - 2.4, camera.position.z)).toBeLessThan(16);
        angles.add(Math.round(Math.atan2(camera.position.z, camera.position.x - 2.4) * 4));
      }
    }
    expect(phases).toEqual(['replay', 'dance']);
    expect(t).toBeGreaterThan(8);
    expect(t).toBeLessThan(20);
    expect(angles.size).toBeGreaterThan(6);
    v.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it('goes straight to the dance without a kill, and to the results without a winner', () => {
    const a = setup({ kill: null });
    VictoryScene.create(a.o);
    expect(a.phases).toEqual(['dance']);
    expect(VictoryScene.create(setup({ winners: ['nobody'] }).o)).toBeNull();
  });

  it('keeps the camera in front of walls', () => {
    const { o, camera } = setup({ kill: null, trace: () => 1.5 }), v = VictoryScene.create(o)!;
    for (let i = 0; i < 60; i++) v.update(1 / 30);
    expect(camera.position.distanceTo(new THREE.Vector3(2.39, 1.2, 0))).toBeLessThan(1.6);
  });
});
