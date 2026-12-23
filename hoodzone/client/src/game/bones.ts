/** Procedural poses layered over an animation clip: turn bones about the character's own axes. */
import * as THREE from 'three';

export type BoneName =
  | 'Hips' | 'Spine' | 'Spine1' | 'Spine2' | 'Neck' | 'Head'
  | 'LeftArm' | 'LeftForeArm' | 'RightArm' | 'RightForeArm'
  | 'LeftUpLeg' | 'LeftLeg' | 'LeftFoot' | 'RightUpLeg' | 'RightLeg' | 'RightFoot';

const pq = new THREE.Quaternion(), rq = new THREE.Quaternion(), turn = new THREE.Quaternion();
const now = new THREE.Vector3(), want = new THREE.Vector3();
const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };

/** Finds Mixamo-named bones and restores them after each posed frame, so the clip underneath never drifts. */
export class BonePoser {
  private readonly bones = new Map<string, THREE.Object3D>();
  private readonly saved = new Map<THREE.Object3D, { q: THREE.Quaternion; p: THREE.Vector3 }>();

  constructor(private readonly root: THREE.Object3D) {
    root.traverse(o => {
      const name = o.name.replace(/^mixamorig:?/, '');
      if (name !== o.name && !this.bones.has(name)) this.bones.set(name, o);
    });
  }

  get rigged(): boolean { return this.bones.has('Hips'); }

  private touch(b: THREE.Object3D): void {
    if (!this.saved.has(b)) this.saved.set(b, { q: b.quaternion.clone(), p: b.position.clone() });
  }

  /**
   * Rotate a bone by `angle` (radians) about an axis of the character (x = its left, y = up, z = forward).
   * Pose parents before children: a child turns relative to where its parent already put it.
   */
  turn(name: BoneName, axis: 'x' | 'y' | 'z', angle: number): void {
    const b = this.bones.get(name);
    if (!b || !b.parent) return;
    this.touch(b);
    // Orientation of the parent relative to the character root.
    pq.identity();
    for (let o: THREE.Object3D | null = b.parent; o && o !== this.root; o = o.parent) pq.premultiply(o.quaternion);
    turn.setFromAxisAngle(AXES[axis], angle);
    rq.copy(pq).invert().multiply(turn).multiply(pq);
    b.quaternion.premultiply(rq);
  }

  /** Aim a limb bone (they run along their local +Y) in a direction given in character space, whatever the clip did. */
  point(name: BoneName, x: number, y: number, z: number): void {
    const b = this.bones.get(name);
    if (!b || !b.parent) return;
    this.touch(b);
    pq.identity();
    for (let o: THREE.Object3D | null = b.parent; o && o !== this.root; o = o.parent) pq.premultiply(o.quaternion);
    now.set(0, 1, 0).applyQuaternion(rq.copy(pq).multiply(b.quaternion)).normalize();
    turn.setFromUnitVectors(now, want.set(x, y, z).normalize());
    b.quaternion.premultiply(rq.copy(pq).invert().multiply(turn).multiply(pq));
  }

  /** Move the hips (metres, character space). */
  shift(x: number, y: number, z: number): void {
    const b = this.bones.get('Hips');
    if (!b) return;
    this.touch(b);
    b.position.x += x; b.position.y += y; b.position.z += z;
  }

  /** Undo every turn since the last call. */
  restore(): void {
    for (const [b, s] of this.saved) { b.quaternion.copy(s.q); b.position.copy(s.p); }
    this.saved.clear();
  }
}

const THIGH_SHIN = 0.85;
/** Bend both knees by `a` with the feet staying on the floor. */
function squat(p: BonePoser, a: number): void {
  p.shift(0, -THIGH_SHIN * (1 - Math.cos(a)), 0);
  for (const s of ['Left', 'Right'] as const) { p.turn(`${s}UpLeg`, 'x', -a); p.turn(`${s}Leg`, 'x', 2 * a); p.turn(`${s}Foot`, 'x', -a); }
}

/** Sitting on a bench (hips at knee height), hands resting forward. */
export function poseSeated(p: BonePoser, t: number): void {
  p.shift(0, -0.44, 0);
  for (const s of ['Left', 'Right'] as const) {
    p.turn(`${s}UpLeg`, 'x', -1.5);
    p.turn(`${s}Leg`, 'x', 1.5);
    p.turn(`${s}Arm`, 'x', 0.3);
    p.turn(`${s}ForeArm`, 'x', 0.75);
  }
  p.turn('Spine1', 'x', 0.1 + Math.sin(t * 1.3) * 0.02);
  p.turn('Head', 'y', Math.sin(t * 0.4) * 0.35);
}

export const DANCE_BEAT = 0.5;
/** Victory dance: 8-beat phrases of fist pumps, an arm-roll groove and a spin into a two-handed cheer. */
export function poseDance(p: BonePoser, t: number): { yaw: number } {
  const beat = t / DANCE_BEAT, phrase = Math.floor(beat / 8) % 3, k = beat % 8;
  const pulse = 0.5 - 0.5 * Math.cos(beat * Math.PI * 2), sway = Math.sin(beat * Math.PI);
  squat(p, 0.16 + 0.3 * pulse);
  p.shift(sway * 0.07, 0, 0);
  p.turn('Hips', 'z', sway * 0.08);
  p.turn('Spine', 'z', -sway * 0.14);
  p.turn('Spine1', 'y', sway * 0.2);
  p.turn('Head', 'x', 0.16 * pulse - 0.1);
  let yaw = 0;
  const sides = [['Left', 1], ['Right', -1]] as const;
  if (phrase === 0) {
    // One fist punching the sky, the other on the hip, swapping every two beats.
    const up = Math.floor(k / 2) % 2 === 0 ? 'Right' : 'Left';
    for (const [s, m] of sides) {
      if (s === up) {
        p.point(`${s}Arm`, m * (0.75 - 0.5 * pulse), 0.25 + 0.75 * pulse, 0.25);
        p.point(`${s}ForeArm`, -m * 0.12 * (1 - pulse), 1, 0.12);
      } else {
        p.point(`${s}Arm`, m * 0.8, -0.75, -0.2);
        p.point(`${s}ForeArm`, -m * 0.75, -0.45, 0.4);
      }
    }
  } else if (phrase === 1) {
    // Forearms rolling around each other in front of the chest.
    const a = beat * Math.PI * 2;
    for (const [s, m] of sides) {
      const o = a + (m > 0 ? 0 : Math.PI);
      p.point(`${s}Arm`, m * 0.55, -0.55 + 0.25 * Math.sin(o), 0.55 + 0.2 * Math.cos(o));
      p.point(`${s}ForeArm`, -m * 0.85, 0.25 + 0.45 * Math.sin(o), 0.4 + 0.45 * Math.cos(o));
    }
  } else {
    // Spin with arms out for half the phrase, then both hands pump overhead.
    const spin = Math.min(1, k / 4), up = k < 4 ? 0 : Math.min(1, (k - 4) * 2);
    yaw = (1 - (1 - spin) * (1 - spin)) * Math.PI * 4;
    for (const [s, m] of sides) {
      p.point(`${s}Arm`, m * (1 - 0.55 * up), 0.1 + up * (0.6 + 0.3 * pulse), 0.1);
      p.point(`${s}ForeArm`, m * (1 - 0.8 * up), 0.15 + up, 0.05);
    }
  }
  return { yaw };
}
