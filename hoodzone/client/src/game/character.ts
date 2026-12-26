/**
 * An animated operator: a SkeletonUtils clone of the `character:operator` model with its own
 * AnimationMixer and a small cross-fading state machine over the named clips (idle, run, sprint,
 * crouch, jump, fall, parachute, downed, crawl, death). A weapon can be held in the right hand.
 *
 * Works with the generated operator (tools/assets/hz/character.py) and with Mixamo characters
 * packed by tools/assets/pack_mixamo.py. Clips that are missing fall back to `idle` (`crawl` to `downed` first); a model
 * without clips (the procedural fallback) simply stays still.
 */
import * as THREE from 'three';
import type { AssetManagerApi } from '../types';
import { CROUCH_SPEED } from '../../../shared/src/movement';
import { DOWNED_SPEED_SCALE } from '../../../shared/src/protocol';
import { CHARACTER_CLIPS, type CharacterClip } from '../assets/keys';

const ONE_SHOT: ReadonlySet<CharacterClip> = new Set(['jump', 'death']);
const HAND_RE = /RightHand$/;
/** Ground speed (m/s) at which the crawl clip's planted hands don't slide (CRAWL_SPEED in tools/assets/hz/character.py). */
export const CRAWL_SPEED = CROUCH_SPEED * DOWNED_SPEED_SCALE;
/** Slower than this a downed player rests in the `downed` pose. */
const CRAWL_MIN = 0.12;

export function downedClip(speed: number): 'crawl' | 'downed' {
  return speed > CRAWL_MIN ? 'crawl' : 'downed';
}

/** Playback rate of the crawl for a velocity (world m/s) and look yaw: matches the ground speed, reversed when backing up. */
export function crawlRate(vx: number, vz: number, yaw: number): number {
  const forward = vx * Math.sin(yaw) - vz * Math.cos(yaw);
  const speed = Math.hypot(vx, vz);
  return (forward < -0.3 * speed ? -1 : 1) * Math.min(1.5, speed / CRAWL_SPEED);
}

export class CharacterRig {
  readonly root: THREE.Object3D;
  readonly animated: boolean;
  private readonly mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<CharacterClip, THREE.AnimationAction>();
  private current: THREE.AnimationAction | null = null;
  private currentState: CharacterClip | null = null;
  private weapon: THREE.Object3D | null = null;

  constructor(private readonly assets: AssetManagerApi) {
    this.root = assets.create('character:operator');
    const clips = this.root.animations;
    this.animated = clips.length > 0;
    if (!this.animated) return;
    this.mixer = new THREE.AnimationMixer(this.root);
    for (const name of CHARACTER_CLIPS) {
      const clip = clips.find(c => c.name.toLowerCase() === name) ?? clips.find(c => c.name.toLowerCase().includes(name));
      if (!clip) continue;
      const action = this.mixer.clipAction(clip);
      if (ONE_SHOT.has(name)) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      this.actions.set(name, action);
    }
    this.play('idle', 0);
  }

  get state(): CharacterClip | null { return this.currentState; }

  /** Cross-fade to a clip (no-op if it is already playing). One-shot clips restart. */
  play(state: CharacterClip, fade = 0.2): void {
    if (!this.mixer || (state === this.currentState && !ONE_SHOT.has(state))) return;
    const next = this.actions.get(state) ?? (state === 'crawl' ? this.actions.get('downed') : undefined) ?? this.actions.get('idle');
    if (!next) return;
    this.currentState = state;
    if (next === this.current && !ONE_SHOT.has(state)) return; // two states sharing a fallback clip
    next.reset().setEffectiveWeight(1).play();
    if (this.current && this.current !== next && fade > 0) this.current.crossFadeTo(next, fade, false);
    else if (this.current && this.current !== next) this.current.stop();
    this.current = next;
  }

  /** Playback rate of the crawl clip (see crawlRate); 1 = as authored. */
  setCrawlRate(rate: number): void {
    this.actions.get('crawl')?.setEffectiveTimeScale(rate);
  }

  /** Put a weapon model (from assets.create) in the right hand, replacing any held weapon. */
  hold(weapon: THREE.Object3D | null): void {
    this.weapon?.removeFromParent();
    this.weapon = weapon;
    if (!weapon) return;
    const socket = this.assets.socket(this.root, 'weapon');
    let hand: THREE.Object3D | undefined = socket ?? undefined;
    if (!hand) this.root.traverse(o => { if (!hand && (o as THREE.Bone).isBone && HAND_RE.test(o.name)) hand = o; });
    if (!hand) {
      // No skeleton (procedural fallback): hold it at the right hip.
      weapon.position.set(-0.25, 1.0, 0.25);
      weapon.rotation.set(0, Math.PI, 0);
      this.root.add(weapon);
      return;
    }
    hand.add(weapon);
    weapon.position.set(0, 0, 0);
    weapon.quaternion.identity();
    // Undo any scale on the way down to the hand (Mixamo rigs are often authored in centimetres).
    this.root.updateMatrixWorld(true);
    const s = new THREE.Vector3();
    hand.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), s);
    const rootScale = new THREE.Vector3();
    this.root.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), rootScale);
    weapon.scale.set(rootScale.x / s.x, rootScale.y / s.y, rootScale.z / s.z);
    weapon.traverse(o => { o.castShadow = true; });
  }

  update(dt: number): void {
    this.mixer?.update(dt);
  }

  dispose(): void {
    this.mixer?.stopAllAction();
    this.weapon?.removeFromParent();
    this.root.removeFromParent();
  }
}
