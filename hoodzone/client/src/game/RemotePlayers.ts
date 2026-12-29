/**
 * Renders other players from server snapshots (already interpolated by the net layer): an animated
 * CharacterRig per entity with the held weapon, a downed pose, a brief muzzle flash when they fire
 * and a team-coloured nameplate over teammates. Rigs of entities that leave view are pooled.
 * Phase 3: airborne remotes (EntitySnap.air) dive head-first in freefall and hang under a parachute.
 */
import * as THREE from 'three';
import type { AssetManagerApi } from '../types';
import { HITBOX } from '../../../shared/src/combat';
import type { EntitySnap } from '../../../shared/src/protocol';
import type { WeaponId } from '../../../shared/src/weapons';
import type { CharacterClip } from '../assets/keys';
import { CharacterRig, crawlRate, downedClip } from './character';
import { glowTexture } from './effects';

const TEAM_COLOR = '#5ee0a0';
/** Everyone else's nameplate, shown to spectators only. */
const OTHER_COLOR = '#f1f4f6';
const DOWNED_COLOR = '#ff5c5c';
const POOL_MAX = 24;
const FLASH_SECONDS = 0.06;
/** Horizontal speeds (m/s) that pick the locomotion clip. */
const RUN_SPEED = 0.8;
const SPRINT_SPEED = 6.2;
const NAMEPLATE_HEIGHT = 2.15;
const NAMEPLATE_DOWNED_HEIGHT = 1.0;

interface Remote {
  id: string;
  /** Positioned at the feet, rotated to the entity's yaw. */
  holder: THREE.Group;
  /** Pose offsets (downed fallback) go on this, inside holder. */
  pose: THREE.Group;
  rig: CharacterRig;
  hasDowned: boolean;
  /** Parachute model (created the first time this rig needs one). */
  chute: THREE.Object3D | null;
  weaponId: WeaponId | null;
  weapon: THREE.Object3D | null;
  muzzle: THREE.Object3D | null;
  flash: THREE.Sprite;
  flashT: number;
  plate: THREE.Sprite;
  plateKey: string;
  plateCanvas: HTMLCanvasElement;
  plateTex: THREE.CanvasTexture;
  lastX: number; lastY: number; lastZ: number;
  speed: number;
  vy: number;
  seen: boolean;
}

/** Shortest-way angle damping. */
function dampAngle(from: number, to: number, rate: number, dt: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return from + d * (1 - Math.exp(-rate * dt));
}

/** Snap yaw (0 = facing -z, clockwise toward +x) → rotation.y for a model authored facing +z. */
export function modelYaw(yaw: number): number {
  return Math.PI - yaw;
}

/** Freefall dive: pitch the body forward about the feet (radians) and lift it so it pivots near the hips. */
export const FREEFALL_TILT = Math.PI / 2 * 0.8;
const FREEFALL_LIFT = 0.9;
const UP = new THREE.Vector3(0, 1, 0);

/** Picks the clip for a remote from its state and horizontal speed (m/s) and vertical speed. */
export function chooseClip(e: Pick<EntitySnap, 'life' | 'crouching'> & { air?: EntitySnap['air'] }, speed: number, vy: number): CharacterClip {
  if (e.life === 'dead') return 'death';
  if (e.air === 'parachute') return 'parachute';
  if (e.air === 'freefall') return 'fall';
  if (e.life === 'downed') return downedClip(speed);
  if (vy < -7) return 'fall';
  if (e.crouching) return 'crouch';
  if (speed >= SPRINT_SPEED) return 'sprint';
  if (speed >= RUN_SPEED) return 'run';
  return 'idle';
}

export class RemotePlayers {
  private readonly root = new THREE.Group();
  private readonly live = new Map<string, Remote>();
  private readonly pool: Remote[] = [];
  private readonly flashMat: THREE.SpriteMaterial;
  private readonly targets: THREE.Object3D[] = [];
  private readonly tmp = new THREE.Vector3();
  private readonly tmpAxis = new THREE.Vector3();
  /** Final-kill replay: show the eliminated player falling instead of hiding them. */
  showDead = false;
  /** Spectators see everyone's nameplate, not only their team's. */
  showAllNames = false;

  constructor(private readonly scene: THREE.Scene, private readonly assets: AssetManagerApi, private selfTeam: number) {
    this.root.name = 'remote-players';
    scene.add(this.root);
    this.flashMat = new THREE.SpriteMaterial({
      map: glowTexture(), color: 0xffc070, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
  }

  /** Change which team gets nameplates (e.g. on a new match). */
  setSelfTeam(team: number): void {
    this.selfTeam = team;
    for (const r of this.live.values()) r.plateKey = '';
  }

  update(entities: EntitySnap[], dt: number, camera: THREE.Camera): void {
    for (const r of this.live.values()) r.seen = false;
    const camPos = camera.getWorldPosition(this.tmp);
    for (const e of entities) {
      let r = this.live.get(e.id);
      if (!r) {
        r = this.acquire(e);
        this.live.set(e.id, r);
      }
      r.seen = true;
      this.apply(r, e, dt, camPos);
    }
    for (const [id, r] of this.live) {
      if (r.seen) continue;
      this.live.delete(id);
      this.release(r);
    }
    this.targets.length = 0;
    for (const r of this.live.values()) if (r.holder.visible) this.targets.push(r.holder);
  }

  /** Visible remote player models, for bullet impact effects. */
  hitTargets(): THREE.Object3D[] {
    return this.targets;
  }

  /** Entity id for an object returned by a raycast against hitTargets(), if any. */
  idOf(obj: THREE.Object3D): string | null {
    for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
      const id = o.userData.remoteId;
      if (typeof id === 'string') return id;
    }
    return null;
  }

  dispose(): void {
    for (const r of this.live.values()) this.destroy(r);
    for (const r of this.pool) this.destroy(r);
    this.live.clear();
    this.pool.length = 0;
    this.targets.length = 0;
    this.flashMat.dispose();
    this.root.removeFromParent();
  }

  // ---------- internals ----------
  private create(): Remote {
    const rig = new CharacterRig(this.assets);
    const holder = new THREE.Group();
    const pose = new THREE.Group();
    holder.rotation.order = 'YXZ';
    pose.add(rig.root);
    holder.add(pose);
    rig.root.traverse(o => { o.castShadow = true; });
    const hasDowned = rig.root.animations.some(c => c.name.toLowerCase().includes('downed'));

    const flash = new THREE.Sprite(this.flashMat);
    flash.scale.setScalar(0.45);
    flash.visible = false;

    const plateCanvas = document.createElement('canvas');
    plateCanvas.width = 256;
    plateCanvas.height = 64;
    const plateTex = new THREE.CanvasTexture(plateCanvas);
    plateTex.colorSpace = THREE.SRGBColorSpace;
    const plate = new THREE.Sprite(new THREE.SpriteMaterial({ map: plateTex, transparent: true, depthTest: false, depthWrite: false }));
    plate.renderOrder = 10;
    plate.visible = false;
    holder.add(plate);

    return {
      id: '', holder, pose, rig, hasDowned, chute: null, weaponId: null, weapon: null, muzzle: null,
      flash, flashT: 0, plate, plateKey: '', plateCanvas, plateTex,
      lastX: 0, lastY: 0, lastZ: 0, speed: 0, vy: 0, seen: false,
    };
  }

  private acquire(e: EntitySnap): Remote {
    const r = this.pool.pop() ?? this.create();
    r.id = e.id;
    r.holder.userData.remoteId = e.id;
    r.lastX = e.x; r.lastY = e.y; r.lastZ = e.z;
    r.speed = 0; r.vy = 0; r.flashT = 0;
    r.flash.visible = false;
    r.plateKey = '';
    r.holder.position.set(e.x, e.y, e.z);
    r.holder.rotation.set(0, modelYaw(e.yaw), 0);
    r.rig.play('idle', 0);
    this.root.add(r.holder);
    return r;
  }

  private release(r: Remote): void {
    r.holder.removeFromParent();
    r.holder.visible = true;
    if (this.pool.length < POOL_MAX) this.pool.push(r);
    else this.destroy(r);
  }

  private destroy(r: Remote): void {
    r.rig.dispose();
    r.chute?.removeFromParent();
    r.flash.removeFromParent();
    r.plateTex.dispose();
    (r.plate.material as THREE.SpriteMaterial).dispose();
    r.holder.removeFromParent();
  }

  private apply(r: Remote, e: EntitySnap, dt: number, camPos: THREE.Vector3): void {
    const step = Math.max(1e-3, dt);
    const dx = e.x - r.lastX, dz = e.z - r.lastZ, dy = e.y - r.lastY;
    const teleport = Math.hypot(dx, dz) > 12;
    const k = 1 - Math.exp(-12 * step);
    r.speed += ((teleport ? 0 : Math.hypot(dx, dz) / step) - r.speed) * k;
    r.vy += ((teleport ? 0 : dy / step) - r.vy) * k;
    r.lastX = e.x; r.lastY = e.y; r.lastZ = e.z;

    const dead = e.life === 'dead' && !this.showDead;
    r.holder.visible = !dead;
    if (dead) { r.flash.visible = false; return; }

    r.holder.position.set(e.x, e.y, e.z);
    const yaw = modelYaw(e.yaw);
    r.holder.rotation.y = teleport ? yaw : dampAngle(r.holder.rotation.y, yaw, 18, step);

    // Weapon in the hand socket.
    if (e.weapon !== r.weaponId) {
      r.weaponId = e.weapon;
      r.flash.removeFromParent();
      r.weapon = e.weapon ? this.assets.create(`weapon:${e.weapon}`) : null;
      r.rig.hold(r.weapon);
      r.muzzle = r.weapon ? this.assets.socket(r.weapon, 'muzzle') : null;
      (r.muzzle ?? r.weapon ?? r.pose).add(r.flash);
      if (!r.muzzle && !r.weapon) r.flash.position.set(-0.25, 1.3, 0.6);
      else r.flash.position.set(0, 0, 0);
    }

    // Animation and downed / freefall pose.
    const downed = e.life === 'downed';
    const air = e.air ?? null;
    const clip = chooseClip(e, r.speed, r.vy);
    // Getting down on the ground and back up on one knee takes a little longer than a change of gait.
    if (clip !== 'death' || r.rig.state !== 'death') r.rig.play(clip, clip === 'crawl' || r.rig.state === 'crawl' ? 0.35 : 0.2);
    if (clip === 'crawl') {
      // Direction from this frame's step, magnitude from the smoothed speed.
      const d = Math.hypot(dx, dz);
      if (d > 1e-4 && !teleport) r.rig.setCrawlRate(crawlRate(dx / d * r.speed, dz / d * r.speed, e.yaw));
    }
    if (air === 'freefall') {
      r.pose.rotation.set(FREEFALL_TILT, 0, 0);
      r.pose.position.set(0, FREEFALL_LIFT, 0);
    } else if (downed && !r.hasDowned) {
      // No downed clip: lie face down (rotate about the feet) and sit a little above the ground.
      r.pose.rotation.set(Math.PI / 2 * 0.92, 0, 0);
      r.pose.position.set(0, 0.25, 0);
    } else {
      this.lean(r, downed ? 0 : e.leanX ?? 0, downed ? 0 : e.leanZ ?? 0, e.crouching);
      r.pose.position.set(0, 0, 0);
    }
    if (r.weapon) r.weapon.visible = !downed && !air;
    if (air === 'parachute' && !r.chute) {
      r.chute = this.assets.create('parachute');
      r.chute.traverse(o => { o.castShadow = true; });
      // The canopy model sits above its origin (the shoulders).
      r.chute.position.set(0, 1.45, 0);
      r.holder.add(r.chute);
    }
    if (r.chute) r.chute.visible = air === 'parachute';
    r.rig.update(dt);

    // Muzzle flash.
    if (e.fired && !downed && !air) {
      r.flashT = FLASH_SECONDS;
      r.flash.material.rotation = Math.random() * Math.PI * 2;
    }
    r.flashT = Math.max(0, r.flashT - dt);
    r.flash.visible = r.flashT > 0;
    if (r.flash.visible) r.flash.scale.setScalar(0.35 + 0.25 * (r.flashT / FLASH_SECONDS));

    // Teammate nameplate.
    const mate = e.team === this.selfTeam;
    const plate = mate || (this.showAllNames && e.name !== '');
    r.plate.visible = plate;
    if (plate) {
      const key = `${e.name}|${e.life}|${mate}`;
      if (key !== r.plateKey) {
        r.plateKey = key;
        this.drawPlate(r, e.name, downed, mate);
      }
      r.plate.position.set(0, downed ? NAMEPLATE_DOWNED_HEIGHT : NAMEPLATE_HEIGHT, 0);
      // Keep the plate a readable size: grows slowly with distance.
      const dist = camPos.distanceTo(r.holder.position);
      const h = Math.max(0.22, Math.min(1.6, 0.18 + dist * 0.022));
      r.plate.scale.set(h * 4, h, 1);
    }
  }

  /** Tilt the body about the feet toward a peek, matching the hitbox in shared/src/combat.ts. */
  private lean(r: Remote, x: number, z: number, crouching: boolean): void {
    const l = Math.hypot(x, z);
    if (l < 1e-3) { r.pose.rotation.set(0, 0, 0); return; }
    // World axis up × lean, turned into the holder's frame (the holder only yaws).
    const axis = this.tmpAxis.set(z / l, 0, -x / l).applyAxisAngle(UP, -r.holder.rotation.y);
    r.pose.quaternion.setFromAxisAngle(axis, Math.atan2(l, crouching ? HITBOX.crouchHeadY : HITBOX.standHeadY));
  }

  private drawPlate(r: Remote, name: string, downed: boolean, mate: boolean): void {
    const c = r.plateCanvas;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    const color = downed ? DOWNED_COLOR : mate ? TEAM_COLOR : OTHER_COLOR;
    const label = downed ? `${name} · DOWNED` : name;
    ctx.font = '800 34px "Barlow Condensed","Arial Narrow",system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = Math.min(c.width - 8, ctx.measureText(label).width + 28);
    ctx.fillStyle = 'rgba(10,14,20,0.62)';
    ctx.fillRect((c.width - w) / 2, 10, w, 44);
    ctx.fillStyle = color;
    ctx.fillRect((c.width - w) / 2, 50, w, 4);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.strokeText(label, c.width / 2, 32, c.width - 16);
    ctx.fillStyle = color;
    ctx.fillText(label, c.width / 2, 32, c.width - 16);
    r.plateTex.needsUpdate = true;
  }
}
