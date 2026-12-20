/**
 * Training dummies: 100 HP + 100 armor, some strafe side to side. Dead dummies tip over and respawn.
 * When the animated operator model is available (assets/manifest.json), dummies are operators
 * holding a weapon: they idle, run while strafing and play their death clip instead of tipping.
 */
import * as THREE from 'three';
import type { Island } from '../../../shared/src/island';
import type { TargetSpawn } from '../../../shared/src/loot';
import { WEAPON_IDS } from '../../../shared/src/weapons';
import type { AssetManagerApi, HitKind } from '../types';
import { CharacterRig } from './character';
import { applyArmorDamage, damp, smoothstep01 } from './math';

const MAX_HP = 100;
const MAX_ARMOR = 100;
const RESPAWN_SECONDS = 10;
const FALL_SECONDS = 0.55;
const STRAFE_AMPLITUDE = 1.5;   // ±1.5 m = 3 m of travel
const HEAD_BAND = 0.3;          // fallback headshot band below the top of the model

export interface Dummy {
  readonly spawn: TargetSpawn;
  readonly root: THREE.Object3D;
  hp: number;
  armor: number;
  alive: boolean;
  /** Seconds since death (drives the fall + respawn). */
  deadTime: number;
  /** Height of the model in metres (from its bounds). */
  readonly height: number;
  readonly hasParts: boolean;
  /** Strafe axis (unit, horizontal) and phase. */
  readonly axisX: number;
  readonly axisZ: number;
  readonly phase: number;
  /** Animated operator, when the rigged model is available. */
  readonly rig: CharacterRig | null;
  /** Yaw the dummy faces while standing (towards its POI). */
  readonly homeYaw: number;
}

export interface TargetHit {
  dummy: Dummy;
  distance: number;
  point: THREE.Vector3;
  head: boolean;
}

export class TargetManager {
  readonly dummies: Dummy[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly hits: THREE.Intersection[] = [];
  private time = 0;
  private readonly tmp = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    assets: AssetManagerApi,
    private readonly island: Island,
    spawns: TargetSpawn[],
    private readonly onKill: (d: Dummy) => void,
  ) {
    const root = new THREE.Group();
    root.name = 'targets';
    scene.add(root);
    const useRig = assets.hasModel('character:operator');
    for (const spawn of spawns) {
      const rig = useRig ? new CharacterRig(assets) : null;
      if (rig) rig.hold(assets.create(`weapon:${WEAPON_IDS[spawn.id % WEAPON_IDS.length]}`));
      const model = rig ? rig.root : assets.create('target');
      model.rotation.order = 'YXZ';
      model.position.set(spawn.x, spawn.y, spawn.z);
      // Face the POI centre so dummies greet players walking in.
      const poi = island.pois.find(p => p.id === spawn.poi);
      const fx = poi ? poi.x - spawn.x : 0, fz = poi ? poi.z - spawn.z : 1;
      model.rotation.y = Math.atan2(fx, fz);
      root.add(model);

      const box = new THREE.Box3().setFromObject(model);
      const height = Number.isFinite(box.max.y) ? Math.max(0.5, box.max.y - spawn.y) : 1.8;
      let hasParts = false;
      model.traverse(o => { if (o.name === 'part:head' || o.name === 'part:body') hasParts = true; });

      // Strafe across the facing direction.
      const len = Math.hypot(fx, fz) || 1;
      this.dummies.push({
        spawn, root: model, hp: MAX_HP, armor: MAX_ARMOR, alive: true, deadTime: 0, height, hasParts,
        axisX: fz / len, axisZ: -fx / len, phase: (spawn.id * 1.7) % (Math.PI * 2),
        rig, homeYaw: model.rotation.y,
      });
    }
  }

  get liveCount(): number {
    let n = 0;
    for (const d of this.dummies) if (d.alive) n++;
    return n;
  }

  /** Closest live dummy hit by a ray (dir must be unit length) within maxDist. */
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): TargetHit | null {
    let best: TargetHit | null = null;
    let bestDist = maxDist;
    this.raycaster.set(origin, dir);
    this.raycaster.near = 0;
    for (const d of this.dummies) {
      if (!d.alive) continue;
      // Broad phase: distance from the dummy's centre to the ray.
      const c = this.tmp.set(d.root.position.x, d.root.position.y + d.height / 2, d.root.position.z).sub(origin);
      const along = c.dot(dir);
      if (along < 0 || along - d.height > bestDist) continue;
      const perp2 = c.lengthSq() - along * along;
      const r = d.height * 0.75;
      if (perp2 > r * r) continue;

      this.raycaster.far = bestDist;
      this.hits.length = 0;
      this.raycaster.intersectObject(d.root, true, this.hits);
      const hit = this.hits[0];
      if (!hit) continue;
      bestDist = hit.distance;
      best = { dummy: d, distance: hit.distance, point: hit.point.clone(), head: this.isHead(d, hit) };
    }
    return best;
  }

  private isHead(d: Dummy, hit: THREE.Intersection): boolean {
    if (d.hasParts) {
      for (let o: THREE.Object3D | null = hit.object; o && o !== d.root.parent; o = o.parent) {
        if (o.name === 'part:head') return true;
        if (o.name === 'part:body') return false;
      }
    }
    return hit.point.y > d.root.position.y + d.height - HEAD_BAND;
  }

  /** Apply one bullet's damage; returns the feedback kind. */
  damage(d: Dummy, amount: number, head: boolean): HitKind {
    if (!d.alive) return 'body';
    const r = applyArmorDamage(d.hp, d.armor, amount, head);
    d.hp = r.hp;
    d.armor = r.armor;
    if (r.kind === 'kill') {
      d.alive = false;
      d.deadTime = 0;
      this.onKill(d);
    }
    return r.kind;
  }

  update(dt: number): void {
    this.time += dt;
    for (const d of this.dummies) {
      d.rig?.update(dt);
      if (d.alive) {
        if (d.spawn.moving) {
          const w = this.time * 1.3 + d.phase;
          const off = Math.sin(w) * STRAFE_AMPLITUDE;
          const x = d.spawn.x + d.axisX * off, z = d.spawn.z + d.axisZ * off;
          d.root.position.set(x, this.island.surfaceAt(x, z, d.spawn.y + 0.5), z);
          if (d.rig) {
            // Run along the strafe line, facing the way it moves; idle at the turnarounds.
            const v = Math.cos(w) * STRAFE_AMPLITUDE * 1.3;
            const running = Math.abs(v) > 0.7;
            d.rig.play(running ? 'run' : 'idle', 0.25);
            const yaw = running ? Math.atan2(d.axisX * Math.sign(v), d.axisZ * Math.sign(v)) : d.homeYaw;
            d.root.rotation.y = dampAngle(d.root.rotation.y, yaw, 8, dt);
          }
          d.root.updateMatrixWorld(true);
        }
        continue;
      }
      d.deadTime += dt;
      if (d.rig) {
        if (d.rig.state !== 'death') d.rig.play('death', 0.1);
      } else {
        // Tip over backwards, then pop back up after the respawn delay.
        d.root.rotation.x = -Math.PI / 2 * smoothstep01(d.deadTime / FALL_SECONDS);
      }
      if (d.deadTime >= RESPAWN_SECONDS) {
        d.alive = true;
        d.hp = MAX_HP;
        d.armor = MAX_ARMOR;
        d.root.rotation.x = 0;
        d.root.rotation.y = d.homeYaw;
        d.root.position.set(d.spawn.x, d.spawn.y, d.spawn.z);
        d.rig?.play('idle', 0);
      }
      d.root.updateMatrixWorld(true);
    }
  }
}

/** Damp an angle toward a target along the shorter way round. */
function dampAngle(from: number, to: number, lambda: number, dt: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return damp(from, from + delta, lambda, dt);
}
