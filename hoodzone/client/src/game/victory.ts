/**
 * The end of a match: a slow-motion replay of the final elimination, then the winner's victory dance with a slow
 * orbiting camera, before the results screen. Purely cosmetic: it runs on what the client already saw.
 */
import * as THREE from 'three';
import type { EntitySnap } from '../../../shared/src/protocol';
import { lerpAngle } from '../net/interpolation';
import type { AssetManagerApi } from '../types';
import { BonePoser, poseDance } from './bones';
import { CharacterRig } from './character';

/** Seconds of play kept for the replay, how slowly it runs, and how long the fall is held. */
export const REPLAY_SECONDS = 1.7;
export const REPLAY_SPEED = 0.45;
export const REPLAY_HOLD = 1.5;
export const DANCE_SECONDS = 9;

export interface ReplayShot { t: number; from: THREE.Vector3; to: THREE.Vector3 }
interface Frame { t: number; entities: EntitySnap[] }

/** A rolling record of the last couple of seconds as they were drawn. */
export class ReplayRecorder {
  private frames: Frame[] = [];
  shots: ReplayShot[] = [];
  private now = 0;

  record(dt: number, entities: EntitySnap[]): void {
    this.now += dt;
    this.frames.push({ t: this.now, entities });
    const cut = this.now - REPLAY_SECONDS;
    while (this.frames.length > 2 && this.frames[1].t < cut) this.frames.shift();
    while (this.shots.length && this.shots[0].t < cut) this.shots.shift();
  }

  shot(from: THREE.Vector3, to: THREE.Vector3): void {
    this.shots.push({ t: this.now, from: from.clone(), to: to.clone() });
    if (this.shots.length > 200) this.shots.shift();
  }

  clear(): void { this.frames = []; this.shots = []; }

  get start(): number { return this.frames.length ? this.frames[0].t : 0; }
  get end(): number { return this.now; }

  /** Entities at recorder time `t`, blended between frames. */
  sample(t: number): EntitySnap[] {
    const f = this.frames;
    if (!f.length) return [];
    let i = 0;
    while (i < f.length - 2 && f[i + 1].t <= t) i++;
    const a = f[i], b = f[Math.min(i + 1, f.length - 1)];
    const k = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1;
    return b.entities.map(e => {
      const p = a.entities.find(q => q.id === e.id);
      if (!p || Math.hypot(p.x - e.x, p.y - e.y, p.z - e.z) > 10) return { ...e };
      return { ...e, x: p.x + (e.x - p.x) * k, y: p.y + (e.y - p.y) * k, z: p.z + (e.z - p.z) * k, yaw: lerpAngle(p.yaw, e.yaw, k) };
    });
  }

  /** The last recorded state of one entity. */
  last(id: string): EntitySnap | null {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const e = this.frames[i].entities.find(q => q.id === id && q.life !== 'dead');
      if (e) return e;
    }
    return null;
  }
}

export interface VictoryOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  assets: AssetManagerApi;
  recorder: ReplayRecorder;
  /** Ids of the winners, first = the one the camera follows. */
  winners: string[];
  /** The last elimination, if a player made it. */
  kill: { killer: string | null; victim: string } | null;
  fov: number;
  /** Floor height under a point. */
  floor(x: number, y: number, z: number): number;
  /** Distance to the first wall along a unit ray, or null. */
  trace(o: THREE.Vector3, d: THREE.Vector3, max: number): number | null;
  /** Draw these players (the session's RemotePlayers). */
  draw(entities: EntitySnap[], dt: number): void;
  tracer(from: THREE.Vector3, to: THREE.Vector3): void;
  onPhase(phase: 'replay' | 'dance'): void;
}

interface Dancer { holder: THREE.Group; rig: CharacterRig; poser: BonePoser; yaw: number; delay: number }

export class VictoryScene {
  private phase: 'replay' | 'dance';
  private t = 0;
  private replayT = 0;
  private shotIndex = 0;
  private readonly dancers: Dancer[] = [];
  private readonly look = new THREE.Vector3();
  private readonly want = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly victim: EntitySnap | null;
  private readonly deathT: number;
  private settled = false;
  private angle = 0;

  private constructor(private readonly o: VictoryOptions, private readonly winner: EntitySnap) {
    const r = o.recorder, kill = o.kill;
    this.victim = kill ? r.last(kill.victim) : null;
    this.deathT = r.end;
    this.phase = this.victim && r.end - r.start > 0.4 ? 'replay' : 'dance';
    this.replayT = r.start;
    if (this.phase === 'dance') this.startDance();
    else o.onPhase('replay');
  }

  /** null when the winner was never seen (nothing to show: go straight to the results). */
  static create(o: VictoryOptions): VictoryScene | null {
    const winner = o.winners.map(id => o.recorder.last(id)).find(e => e !== null);
    return winner ? new VictoryScene(o, winner) : null;
  }

  /** Advance and place the camera. Returns true when it is over. */
  update(dt: number): boolean {
    this.t += dt;
    if (this.phase === 'replay') {
      this.updateReplay(dt);
      if (this.replayT > this.deathT + REPLAY_HOLD * REPLAY_SPEED) this.startDance();
      return false;
    }
    this.updateDance(dt);
    return this.t >= DANCE_SECONDS;
  }

  private updateReplay(dt: number): void {
    const { recorder: r, camera } = this.o, step = dt * REPLAY_SPEED;
    this.replayT += step;
    const list = r.sample(this.replayT), kill = this.o.kill!, v = this.victim!;
    const dead = this.replayT >= this.deathT - 0.05;
    const others = list.filter(e => e.id !== kill.victim && e.life !== 'dead');
    const victim: EntitySnap = dead ? { ...v, life: 'dead', fired: false } : list.find(e => e.id === kill.victim && e.life !== 'dead') ?? v;
    this.o.draw([...others, victim], step);
    while (this.shotIndex < r.shots.length && r.shots[this.shotIndex].t <= this.replayT) {
      const s = r.shots[this.shotIndex++];
      this.o.tracer(s.from, s.to);
    }
    // Over the killer's shoulder at the victim; without a killer, circle the victim.
    const killer = kill.killer ? others.find(e => e.id === kill.killer) : undefined;
    const target = this.want.set(victim.x, victim.y + (dead ? 0.7 : 1.15), victim.z).clone();
    const dist = killer ? Math.hypot(killer.x - victim.x, killer.z - victim.z) : 0;
    if (killer && dist > 1.5) {
      const fx = (victim.x - killer.x) / dist, fz = (victim.z - killer.z) / dist;
      const from = new THREE.Vector3(killer.x, killer.y + 1.75, killer.z);
      this.place(from, this.want.set(killer.x - fx * 2.3 - fz * 0.95, killer.y + 2.05, killer.z - fz * 2.3 + fx * 0.95), dt, 9);
    } else {
      const a = this.t * 0.5;
      this.place(target, this.want.set(victim.x + Math.cos(a) * 3.6, victim.y + 1.9, victim.z + Math.sin(a) * 3.6), dt, 9);
    }
    this.aim(target, dt, 10);
    this.setFov(Math.min(this.o.fov, Math.max(12, (Math.atan(5 / Math.max(4, dist)) * 360) / Math.PI)));
    camera.rotation.z = 0;
  }

  private startDance(): void {
    this.phase = 'dance';
    this.t = 0;
    this.settled = false;
    const { recorder: r, winners, assets, scene } = this.o;
    const w = this.winner;
    winners.forEach((id, i) => {
      const e = r.last(id);
      if (!e || (i > 0 && this.dancers.length >= 4)) return;
      // Squad mates join the winner, side by side.
      const near = Math.hypot(e.x - w.x, e.z - w.z) < 12 && Math.abs(e.y - w.y) < 1.5;
      const x = near || e.id === w.id ? e.x : w.x + Math.cos(i * 2.1) * 1.4, z = near || e.id === w.id ? e.z : w.z + Math.sin(i * 2.1) * 1.4;
      const rig = new CharacterRig(assets), holder = new THREE.Group();
      holder.position.set(x, this.o.floor(x, e.air ? 1e3 : e.y + 0.3, z), z);
      holder.add(rig.root);
      rig.root.traverse(o => { o.castShadow = true; });
      scene.add(holder);
      this.dancers.push({ holder, rig, poser: new BonePoser(rig.root), yaw: Math.PI - w.yaw, delay: i * 0.12 });
    });
    this.angle = Math.PI / 2 - (Math.PI - w.yaw); // start in front of the winner
    this.o.onPhase('dance');
  }

  private updateDance(dt: number): void {
    const { recorder: r, winners } = this.o;
    const ids = new Set(winners);
    this.o.draw(r.sample(r.end).filter(e => !ids.has(e.id) && e.life !== 'dead' && e.id !== this.o.kill?.victim), dt);
    for (const d of this.dancers) {
      d.poser.restore();
      d.rig.play('idle');
      d.rig.update(dt);
      const turn = d.poser.rigged ? poseDance(d.poser, this.t + d.delay).yaw : this.t * 3;
      d.holder.rotation.y = d.yaw + turn;
    }
    const lead = this.dancers[0];
    if (!lead) return;
    const p = lead.holder.position;
    this.angle += dt * 0.42;
    const chest = new THREE.Vector3(p.x, p.y + 1.2, p.z), dist = 3.5 + 0.5 * Math.sin(this.t * 0.35);
    this.place(chest, this.want.set(p.x + Math.cos(this.angle) * dist, p.y + 1.55 + 0.25 * Math.sin(this.t * 0.5), p.z + Math.sin(this.angle) * dist), dt, 6);
    this.aim(chest, dt, 8);
    this.setFov(50);
  }

  /** Ease toward `want`, pulled in front of any wall between it and `from`. */
  private place(from: THREE.Vector3, want: THREE.Vector3, dt: number, rate: number): void {
    const cam = this.o.camera.position;
    this.dir.subVectors(want, from);
    const len = this.dir.length() || 1;
    this.dir.divideScalar(len);
    const hit = this.o.trace(from, this.dir, len + 0.25);
    if (hit !== null) want.copy(from).addScaledVector(this.dir, Math.max(0.6, hit - 0.25));
    want.y = Math.max(want.y, this.o.floor(want.x, from.y + 0.2, want.z) + 0.3);
    if (!this.settled) cam.copy(want); else cam.lerp(want, 1 - Math.exp(-rate * dt));
  }

  private aim(target: THREE.Vector3, dt: number, rate: number): void {
    if (!this.settled) { this.look.copy(target); this.settled = true; } else this.look.lerp(target, 1 - Math.exp(-rate * dt));
    this.o.camera.rotation.order = 'YXZ';
    this.o.camera.up.set(0, 1, 0);
    this.o.camera.lookAt(this.look);
  }

  private setFov(fov: number): void {
    const c = this.o.camera;
    if (Math.abs(c.fov - fov) < 0.01) return;
    c.fov = fov;
    c.updateProjectionMatrix();
  }

  dispose(): void {
    for (const d of this.dancers) { d.rig.dispose(); d.holder.removeFromParent(); }
    this.dancers.length = 0;
  }
}
