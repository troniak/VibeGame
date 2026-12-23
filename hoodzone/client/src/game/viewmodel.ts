/**
 * First-person weapon model attached to the camera: hip / ADS poses, sway, bob, recoil kick,
 * reload dip, swap raise and a muzzle flash at the 'muzzle' socket. Gloved arms ride on the
 * weapon's 'grip' (right hand) and 'support' (left hand) sockets, so they follow every pose.
 */
import * as THREE from 'three';
import type { WeaponId } from '../../../shared/src/weapons';
import type { AssetManagerApi } from '../types';
import { WEAPONS } from '../../../shared/src/weapons';
import { glowTexture, starburstTexture, type ShotEffects } from './effects';
import { clamp, damp, smoothstep01 } from './math';
import { fitOptic, type Optic } from './optics';

const HIP_POS = new THREE.Vector3(0.17, -0.16, -0.36);
const HIP_ROT = new THREE.Euler(0, 0.05, 0);
/** Distance in front of the eye where the 'ads' socket sits while aiming. */
const ADS_DIST = 0.3;
const RAISE_TIME = 0.28;
const FLASH_TIME = 0.055;
/** Ejection port in weapon space, about where every receiver has it. */
const PORT = new THREE.Vector3(0.032, 0.085, -0.05);

export interface ViewModelFrame {
  /** 0 = hip, 1 = fully aimed. */
  adsT: number;
  /** 0–1 while reloading, else null. */
  reload: number | null;
  /** 0–1 progress of a pump / bolt cycle after a shot, else null. */
  cycle: number | null;
  speed: number;
  grounded: boolean;
  sprinting: boolean;
  crouching: boolean;
  lookDx: number;
  lookDy: number;
}

export class ViewModel {
  /** Pose holder (child of the camera); the weapon model sits inside at identity. */
  private readonly holder = new THREE.Group();
  private model: THREE.Object3D | null = null;
  private muzzle: THREE.Object3D | null = null;
  private readonly adsOffset = new THREE.Vector3();
  private readonly flash = new THREE.Group();
  private readonly flashMats: THREE.SpriteMaterial[];
  private optic: Optic | null = null;
  /** Casings waiting for the pump, bolt or cylinder to throw them out: seconds left and how hard. */
  private readonly ejects: { t: number; weapon: WeaponId; speed: number }[] = [];
  private wasReloading = false;
  private readonly at = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly flashLight: THREE.PointLight;
  private flashTime = 0;
  private kickT = 0;
  private raiseT = 1;
  private bobPhase = 0;
  private bobAmount = 0;
  private swayX = 0;
  private swayY = 0;
  private sprintT = 0;
  private weapon: WeaponId | null = null;
  private readonly armRight: THREE.Object3D | null;
  private readonly armLeft: THREE.Object3D | null;

  constructor(private readonly camera: THREE.PerspectiveCamera, private readonly assets: AssetManagerApi, private readonly effects: ShotEffects | null = null) {
    this.holder.name = 'viewmodel';
    camera.add(this.holder);
    const arms = assets.create('arms');
    arms.traverse(o => {
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false;
    });
    this.armRight = arms.getObjectByName('arm_right') ?? null;
    this.armLeft = arms.getObjectByName('arm_left') ?? null;
    // Starburst with a soft halo behind it.
    this.flashMats = [starburstTexture(), glowTexture()].map((map, i) => new THREE.SpriteMaterial({
      map, color: i ? 0xff9a3a : 0xffe2a8, opacity: i ? 0.55 : 1, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    this.flashMats.forEach((m, i) => {
      const sprite = new THREE.Sprite(m);
      sprite.scale.setScalar(i ? 0.5 : 0.34);
      sprite.renderOrder = 15;
      this.flash.add(sprite);
    });
    this.flash.visible = false;
    // The light stays in the scene permanently (intensity 0 when idle) so toggling it never forces shader recompiles.
    this.flashLight = new THREE.PointLight(0xffb84a, 0, 6, 2);
    this.flashLight.position.set(0, 0.05, -0.6);
    this.holder.add(this.flashLight);
  }

  get current(): WeaponId | null { return this.weapon; }

  /** Swap to a weapon model (or none). Plays the raise animation. */
  setWeapon(id: WeaponId | null): void {
    if (id === this.weapon && this.model) return;
    this.weapon = id;
    this.ejects.length = 0;
    this.wasReloading = false;
    if (this.model) this.holder.remove(this.model);
    this.optic?.dispose();
    this.optic = null;
    this.flash.removeFromParent();
    this.armRight?.removeFromParent();
    this.armLeft?.removeFromParent();
    this.model = null;
    this.muzzle = null;
    this.raiseT = 0;
    if (!id) return;

    const model = this.assets.create(`weapon:${id}`);
    model.position.set(0, 0, 0);
    model.rotation.set(0, 0, 0);
    model.traverse(o => {
      o.castShadow = false;
      o.receiveShadow = false;
      // The viewmodel always sits in front of the camera; skip culling against its tiny bounds.
      o.frustumCulled = false;
    });
    this.holder.add(model);
    this.model = model;

    // Where is the 'ads' socket relative to the model root? (Model at identity inside a fresh holder.)
    const ads = this.assets.socket(model, 'ads');
    this.adsOffset.set(0, 0.06, 0);
    if (ads) {
      const tmpRoot = new THREE.Group();
      const parent = model.parent;
      tmpRoot.add(model);
      tmpRoot.updateMatrixWorld(true);
      ads.getWorldPosition(this.adsOffset);
      parent?.add(model);
    }

    this.optic = fitOptic(model, id);
    model.traverse(o => { o.frustumCulled = false; });

    this.attachArm(this.armRight, this.assets.socket(model, 'grip') ?? model);
    this.attachArm(this.armLeft, this.assets.socket(model, 'support') ?? model);

    this.muzzle = this.assets.socket(model, 'muzzle');
    const flashParent = this.muzzle ?? model;
    if (!this.muzzle) this.flash.position.set(0, 0.03, -0.6);
    else this.flash.position.set(0, 0, -0.04);
    flashParent.add(this.flash);
  }

  private attachArm(arm: THREE.Object3D | null, at: THREE.Object3D): void {
    if (!arm) return;
    at.add(arm);
    arm.position.set(0, 0, 0);
    arm.rotation.set(0, 0, 0);
  }

  /** Brief muzzle flash and a visual kick scaled by weapon recoil (degrees). */
  fire(recoilDeg: number): void {
    this.flashTime = FLASH_TIME;
    this.flashMats[0].rotation = Math.random() * Math.PI * 2;
    this.flash.scale.setScalar(0.8 + Math.random() * 0.45);
    if (this.weapon) {
      const mode = WEAPONS[this.weapon].mode;
      // A revolver keeps its brass until the reload.
      if (this.weapon !== 'bulldog') this.ejects.push({ t: mode === 'pump' ? 0.4 : mode === 'bolt' ? 0.66 : 0, weapon: this.weapon, speed: 1 });
    }
    this.kickT = clamp(this.kickT + 0.35 + recoilDeg * 0.12, 0, 1.4);
  }

  private updateEjects(dt: number, reloading: boolean): void {
    if (reloading && !this.wasReloading && this.weapon === 'bulldog') {
      for (let i = 0; i < 6; i++) this.ejects.push({ t: 0.36 + i * 0.03, weapon: 'bulldog', speed: 0.35 });
    }
    this.wasReloading = reloading;
    for (let i = this.ejects.length - 1; i >= 0; i--) {
      const e = this.ejects[i];
      if ((e.t -= dt) > 0) continue;
      this.ejects.splice(i, 1);
      if (!this.effects) continue;
      this.ejectionPort(this.at, this.right, this.up);
      this.effects.casing(this.at, this.right, this.up, e.weapon, e.speed);
    }
  }

  /** World position of the muzzle (for tracers). Falls back to a point in front of the camera. */
  muzzleWorld(out: THREE.Vector3, camera: THREE.Camera): THREE.Vector3 {
    if (this.muzzle) return this.muzzle.getWorldPosition(out);
    return camera.localToWorld(out.set(0.15, -0.12, -0.8));
  }

  /** Ejection port position and the weapon's right / up axes in world space (for casings). */
  ejectionPort(at: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3): void {
    this.holder.updateWorldMatrix(true, false);
    this.holder.localToWorld(at.copy(PORT));
    right.setFromMatrixColumn(this.holder.matrixWorld, 0).normalize();
    up.setFromMatrixColumn(this.holder.matrixWorld, 1).normalize();
  }

  get raising(): boolean { return this.raiseT < 1; }

  /** Detach from the camera (session teardown). */
  dispose(): void {
    this.setWeapon(null);
    this.holder.removeFromParent();
    this.flashLight.dispose();
    for (const m of this.flashMats) m.dispose();
  }

  update(dt: number, f: ViewModelFrame): void {
    this.raiseT = Math.min(1, this.raiseT + dt / RAISE_TIME);
    this.kickT = damp(this.kickT, 0, 14, dt);
    this.sprintT = damp(this.sprintT, f.sprinting && f.adsT < 0.1 ? 1 : 0, 10, dt);

    // Bob from movement speed, reduced while aiming.
    const moving = f.grounded ? clamp(f.speed / 7, 0, 1.2) : 0;
    this.bobAmount = damp(this.bobAmount, moving, 8, dt);
    this.bobPhase += dt * (5 + f.speed * 1.1);
    // Sway lags behind the mouse.
    this.swayX = damp(this.swayX, clamp(-f.lookDx * 0.0006, -0.04, 0.04), 10, dt);
    this.swayY = damp(this.swayY, clamp(f.lookDy * 0.0006, -0.04, 0.04), 10, dt);

    const a = smoothstep01(f.adsT);
    const hipW = 1 - a;
    const p = this.holder.position;
    const aim = this.optic?.aim ?? this.adsOffset, eye = this.optic?.eyeDistance(this.camera.fov) ?? ADS_DIST;
    const adsX = -aim.x, adsY = -aim.y, adsZ = -eye - aim.z;
    p.set(
      HIP_POS.x * hipW + adsX * a,
      HIP_POS.y * hipW + adsY * a,
      HIP_POS.z * hipW + adsZ * a,
    );
    const bobScale = 1 - 0.85 * a;
    p.x += Math.sin(this.bobPhase) * 0.012 * this.bobAmount * bobScale + this.swayX * bobScale;
    p.y += -Math.abs(Math.cos(this.bobPhase)) * 0.014 * this.bobAmount * bobScale + this.swayY * bobScale;
    if (f.crouching) p.y += 0.01 * hipW;

    const r = this.holder.rotation;
    r.set(HIP_ROT.x * hipW, HIP_ROT.y * hipW, HIP_ROT.z * hipW);

    // Sprint: tilt the weapon down and across.
    p.x -= 0.04 * this.sprintT; p.y -= 0.05 * this.sprintT;
    r.x -= 0.35 * this.sprintT; r.y += 0.5 * this.sprintT; r.z += 0.25 * this.sprintT;

    // Recoil kick: back and up.
    p.z += (this.optic ? 0.05 * hipW + 0.012 * a : 0.05 * (1 - 0.5 * a)) * this.kickT;
    r.x += (this.optic ? 0.09 * hipW + 0.006 * a : 0.09 * (1 - 0.6 * a)) * this.kickT;

    // Pump / bolt cycle: a quick dip after the shot.
    if (f.cycle !== null) {
      const c = Math.sin(Math.PI * clamp(f.cycle, 0, 1));
      p.y -= 0.03 * c * hipW;
      r.z += 0.18 * c * hipW;
    }

    // Reload: dip and roll.
    if (f.reload !== null) {
      const d = Math.sin(Math.PI * clamp(f.reload, 0, 1));
      p.y -= 0.12 * d;
      r.x -= 0.6 * d;
      r.z += 0.35 * d;
    }

    // Swap raise from below.
    const raise = 1 - smoothstep01(this.raiseT);
    p.y -= 0.3 * raise;
    r.x -= 0.8 * raise;

    // Muzzle flash.
    if (this.flashTime > 0) {
      this.flashTime -= dt;
      const on = this.flashTime > 0;
      this.flash.visible = on;
      this.flashLight.intensity = on ? 3 : 0;
    }
    this.updateEjects(dt, f.reload !== null);
    this.optic?.update(a, this.camera.fov, Math.max(0, this.flashTime / FLASH_TIME));
  }
}
