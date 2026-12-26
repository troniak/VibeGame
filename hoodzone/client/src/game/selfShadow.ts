/** Your own shadow in first person: an animated operator that is never drawn, only cast into the shadow map. */
import * as THREE from 'three';
import type { WeaponId } from '../../../shared/src/weapons';
import type { CharacterClip } from '../assets/keys';
import type { AssetManagerApi } from '../types';
import { CharacterRig, CRAWL_SPEED, downedClip } from './character';

const hidden = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
/** The body stands slightly behind the eye so its head never shadows the weapon in your hands. */
const BACK = 0.22;

export interface SelfShadowFrame {
  x: number; y: number; z: number; yaw: number;
  speed: number; crouching: boolean; grounded: boolean; downed: boolean;
  weapon: WeaponId | null;
}

export function selfClip(f: Pick<SelfShadowFrame, 'speed' | 'crouching' | 'grounded' | 'downed'>): CharacterClip {
  if (f.downed) return downedClip(f.speed);
  if (!f.grounded) return 'fall';
  if (f.crouching) return 'crouch';
  return f.speed >= 6.2 ? 'sprint' : f.speed >= 0.8 ? 'run' : 'idle';
}

export class SelfShadow {
  private readonly holder = new THREE.Group();
  private readonly rig: CharacterRig;
  private weapon: WeaponId | null = null;
  private airTime = 0;

  constructor(scene: THREE.Scene, private readonly assets: AssetManagerApi) {
    this.holder.name = 'self-shadow';
    this.holder.visible = false;
    this.rig = new CharacterRig(assets);
    this.holder.add(this.rig.root);
    this.hide(this.rig.root);
    scene.add(this.holder);
  }

  private hide(o: THREE.Object3D): void {
    o.traverse(c => {
      const m = c as THREE.Mesh;
      if (!m.isMesh) return;
      m.material = Array.isArray(m.material) ? m.material.map(() => hidden) : hidden;
      m.castShadow = true;
      m.receiveShadow = false;
      m.frustumCulled = false;
    });
  }

  /** null hides it (airborne, spectating, dead). */
  update(f: SelfShadowFrame | null, dt: number): void {
    this.holder.visible = f !== null;
    if (!f) return;
    this.holder.position.set(f.x - Math.sin(f.yaw) * BACK, f.y, f.z + Math.cos(f.yaw) * BACK);
    this.holder.rotation.y = Math.PI - f.yaw;
    if (f.weapon !== this.weapon) {
      this.weapon = f.weapon;
      const model = f.weapon ? this.assets.create(`weapon:${f.weapon}`) : null;
      if (model) this.hide(model);
      this.rig.hold(model);
    }
    // Stairs and small steps flicker `grounded`; only a real fall changes the pose.
    this.airTime = f.grounded ? 0 : this.airTime + dt;
    this.rig.play(selfClip({ ...f, grounded: this.airTime < 0.15 }));
    this.rig.setCrawlRate(Math.min(1.5, f.speed / CRAWL_SPEED));
    this.rig.update(dt);
  }

  dispose(): void {
    this.rig.dispose();
    this.holder.removeFromParent();
  }
}
