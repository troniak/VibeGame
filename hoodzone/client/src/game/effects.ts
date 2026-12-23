/** Pooled world-space shot effects: tracer streaks, impact sparks / debris / dust and ejected casings. */
import * as THREE from 'three';
import type { WeaponId } from '../../../shared/src/weapons';
import type { Surface } from './surface';

let glow: THREE.Texture | null = null;
let star: THREE.Texture | null = null;

function canvasTexture(size: number, draw: (ctx: CanvasRenderingContext2D, size: number) => void): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** A soft radial-gradient sprite texture shared by muzzle flashes and impact puffs. */
export function glowTexture(): THREE.Texture {
  return glow ??= canvasTexture(64, (ctx, size) => {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.6)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  });
}

/** Starburst muzzle flash: a hot core with uneven pointed rays. */
export function starburstTexture(): THREE.Texture {
  return star ??= canvasTexture(128, (ctx, size) => {
    const c = size / 2;
    ctx.translate(c, c);
    const rays = [1, 0.5, 0.82, 0.42, 0.95, 0.55, 0.74, 0.46, 0.88, 0.5];
    rays.forEach((len, i) => {
      ctx.save();
      ctx.rotate((i / rays.length) * Math.PI * 2);
      const g = ctx.createLinearGradient(0, 0, c * len, 0);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.4, 'rgba(255,214,130,0.85)');
      g.addColorStop(1, 'rgba(255,120,30,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, -c * 0.12); ctx.lineTo(c * len, 0); ctx.lineTo(0, c * 0.12);
      ctx.fill();
      ctx.restore();
    });
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, c * 0.5);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.4, 'rgba(255,230,160,0.8)');
    g.addColorStop(1, 'rgba(255,140,40,0)');
    ctx.fillStyle = g;
    ctx.fillRect(-c, -c, size, size);
  });
}

const TRACERS = 24, PUFFS = 40, BITS = 160, CASINGS = 48;
const TRACER_SPEED = 420, TRACER_LENGTH = 16, TRACER_MAX = 0.35;
const PUFF_LIFE = 0.4, GRAVITY = 9.8, CASING_LIFE = 5;

interface Tracer { mesh: THREE.Mesh; from: THREE.Vector3; dir: THREE.Vector3; len: number; t: number; life: number }
interface Puff { sprite: THREE.Sprite; mat: THREE.SpriteMaterial; life: number; max: number; size: number }
interface Bit { p: THREE.Vector3; v: THREE.Vector3; life: number; max: number; size: number; streak: boolean }
interface Casing { p: THREE.Vector3; v: THREE.Vector3; q: THREE.Quaternion; spin: THREE.Vector3; life: number; size: THREE.Vector3; bounces: number; rest: boolean }

/** Casing size (radius, length in m) and colour per weapon. */
const CASING: Record<WeaponId, { r: number; l: number; color: number }> = {
  ranger: { r: 0.0055, l: 0.034, color: 0xd9a441 }, ferret: { r: 0.0052, l: 0.02, color: 0xd9a441 },
  mule: { r: 0.0068, l: 0.045, color: 0xd9a441 }, thumper: { r: 0.0105, l: 0.055, color: 0xb3261e },
  heron: { r: 0.0082, l: 0.062, color: 0xd9a441 }, pocket: { r: 0.0052, l: 0.02, color: 0xd9a441 },
  bulldog: { r: 0.0065, l: 0.03, color: 0xd9a441 },
};

/** Dust colour, sparks and debris per surface. */
const STRIKE: Record<Surface, { dust: number; size: number; sparks: number; bits: number; bit: number }> = {
  grass: { dust: 0x8f7d5c, size: 0.55, sparks: 0, bits: 6, bit: 0x4c5a2c },
  dirt: { dust: 0xa58a62, size: 0.65, sparks: 0, bits: 7, bit: 0x6b5438 },
  concrete: { dust: 0xc4c0b8, size: 0.5, sparks: 5, bits: 5, bit: 0x9a968e },
  wood: { dust: 0xb59a74, size: 0.35, sparks: 0, bits: 8, bit: 0xc79a62 },
  metal: { dust: 0x9aa0a6, size: 0.22, sparks: 12, bits: 0, bit: 0 },
  water: { dust: 0xd8ecf5, size: 0.8, sparks: 0, bits: 8, bit: 0xcfe6f0 },
};

export interface ShotEffectsOptions {
  /** Floor height and material under a point, for casings. Without it they fall and fade. */
  floor?: (x: number, y: number, z: number) => { y: number; surface: Surface };
  /** A casing hit the floor for the first time. */
  onCasing?: (p: THREE.Vector3, surface: Surface, shell: boolean) => void;
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export class ShotEffects {
  private readonly root = new THREE.Group();
  private readonly tracers: Tracer[] = [];
  private readonly puffs: Puff[] = [];
  private readonly bits: Bit[] = [];
  private readonly casings: Casing[] = [];
  private readonly tracerGeo: THREE.BufferGeometry;
  private readonly tracerMat: THREE.MeshBasicMaterial;
  private readonly bitMesh: THREE.InstancedMesh;
  private readonly casingMesh: THREE.InstancedMesh;
  private next = { tracer: 0, puff: 0, bit: 0, casing: 0 };
  private bitsLive = false;
  private casingsLive = false;
  private readonly tmp = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly m = new THREE.Matrix4();
  private readonly s = new THREE.Vector3();
  private readonly color = new THREE.Color();
  private static readonly Z = new THREE.Vector3(0, 0, 1);

  constructor(scene: THREE.Scene, private readonly o: ShotEffectsOptions = {}) {
    this.root.name = 'shot-effects';
    scene.add(this.root);

    // A streak: two crossed quads along +z (0..1), bright at the head (z = 1), soft across and toward the tail.
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const across = [[-1, 0], [-0.3, 1], [0.3, 1], [1, 0]], along = [[0, 0], [0.7, 0.55], [1, 1]];
    for (const flip of [false, true]) {
      const base = pos.length / 3;
      for (const [z, zb] of along) for (const [w, b] of across) {
        pos.push(flip ? 0 : w, flip ? w : 0, z);
        const c = b * zb;
        col.push(c, c * 0.72, c * 0.3);
      }
      for (let i = 0; i < along.length - 1; i++) for (let j = 0; j < across.length - 1; j++) {
        const a = base + i * across.length + j, b = a + across.length;
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    this.tracerGeo = new THREE.BufferGeometry();
    this.tracerGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.tracerGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.tracerGeo.setIndex(idx);
    this.tracerMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false, fog: false });
    for (let i = 0; i < TRACERS; i++) {
      const mesh = new THREE.Mesh(this.tracerGeo, this.tracerMat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.root.add(mesh);
      this.tracers.push({ mesh, from: new THREE.Vector3(), dir: new THREE.Vector3(), len: 0, t: 0, life: 0 });
    }
    for (let i = 0; i < PUFFS; i++) {
      const mat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xcfc6b5, transparent: true, opacity: 0, depthWrite: false });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.root.add(sprite);
      this.puffs.push({ sprite, mat, life: 0, max: PUFF_LIFE, size: 0.4 });
    }
    this.bitMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ toneMapped: false }), BITS);
    this.casingMesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(1, 1, 1, 10).rotateX(Math.PI / 2),
      new THREE.MeshStandardMaterial({ roughness: 0.28, metalness: 0.75, emissive: 0x3a2508, emissiveIntensity: 0.6 }), CASINGS,
    );
    for (const mesh of [this.bitMesh, this.casingMesh]) {
      mesh.frustumCulled = false;
      mesh.visible = false;
      for (let i = 0; i < mesh.count; i++) { mesh.setMatrixAt(i, this.m.makeScale(0, 0, 0)); mesh.setColorAt(i, this.color.set(0xffffff)); }
      this.root.add(mesh);
    }
    for (let i = 0; i < BITS; i++) this.bits.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), life: 0, max: 1, size: 0.01, streak: false });
    for (let i = 0; i < CASINGS; i++) {
      this.casings.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), spin: new THREE.Vector3(), life: 0, size: new THREE.Vector3(), bounces: 0, rest: false });
    }
  }

  /** Casings currently in the world (tests, debugging). */
  get liveCasings(): number { return this.casings.reduce((n, c) => n + (c.life > 0 ? 1 : 0), 0); }

  /** A glowing streak that flies from the muzzle to the hit point. */
  tracer(from: THREE.Vector3, to: THREE.Vector3): void {
    if (!this.tracers.length) return;
    const t = this.tracers[this.next.tracer++ % this.tracers.length];
    t.dir.subVectors(to, from);
    const len = t.dir.length();
    if (len < 0.5) return;
    t.dir.divideScalar(len);
    // Start a little ahead of the muzzle so it doesn't smear over the viewmodel.
    const skip = Math.min(1.5, len * 0.1);
    t.from.copy(from).addScaledVector(t.dir, skip);
    t.len = len - skip;
    t.t = 0;
    t.life = Math.min(TRACER_MAX, Math.max(0.05, (t.len + TRACER_LENGTH) / TRACER_SPEED));
    t.mesh.quaternion.setFromUnitVectors(ShotEffects.Z, t.dir);
    t.mesh.visible = true;
    this.placeTracer(t);
  }

  private placeTracer(t: Tracer): void {
    const k = t.t / t.life, reach = t.len + TRACER_LENGTH;
    const head = Math.min(t.len, k * reach + Math.min(6, t.len * 0.4)), tail = Math.max(0, k * reach - TRACER_LENGTH * 0.6);
    t.mesh.position.copy(t.from).addScaledVector(t.dir, Math.min(tail, head));
    // Wider with distance: about two pixels at 720p, or the streak vanishes against bright ground.
    const w = 0.018 + 0.003 * (head + tail) / 2;
    t.mesh.scale.set(w, w, Math.max(0.01, head - tail));
  }

  /** A small puff at a bullet impact. Colour: dust for terrain, sparks for hits. */
  impact(point: THREE.Vector3, color = 0xcfc6b5, size = 0.4): void {
    if (!this.puffs.length) return;
    const p = this.puffs[this.next.puff++ % this.puffs.length];
    p.sprite.position.copy(point);
    p.mat.color.setHex(color);
    p.mat.rotation = Math.random() * Math.PI * 2;
    p.life = p.max = PUFF_LIFE;
    p.size = size;
    p.sprite.scale.setScalar(size * 0.4);
    p.mat.opacity = 0.8;
    p.sprite.visible = true;
  }

  /** Bullet impact on a surface: dust, debris and (metal, concrete) sparks thrown back toward the shooter. */
  strike(point: THREE.Vector3, dir: { x: number; y: number; z: number }, surface: Surface): void {
    const s = STRIKE[surface];
    this.impact(point, s.dust, s.size);
    const p = this.tmp.set(point.x - dir.x * 0.03, point.y - dir.y * 0.03, point.z - dir.z * 0.03);
    for (let i = 0; i < s.sparks; i++) this.bit(p, dir, 0xffc35a, rnd(4, 11), rnd(0.12, 0.35), 0.008, true);
    for (let i = 0; i < s.bits; i++) this.bit(p, dir, s.bit, rnd(1.5, 4.5), rnd(0.35, 0.7), rnd(0.012, 0.03), false);
  }

  private bit(p: THREE.Vector3, dir: { x: number; y: number; z: number }, color: number, speed: number, life: number, size: number, streak: boolean): void {
    if (!this.bits.length) return;
    const i = this.next.bit++ % this.bits.length, b = this.bits[i];
    b.p.copy(p);
    b.v.set(-dir.x * 0.5 + rnd(-0.8, 0.8), -dir.y * 0.5 + rnd(0, 0.9), -dir.z * 0.5 + rnd(-0.8, 0.8)).normalize().multiplyScalar(speed);
    b.life = b.max = life; b.size = size; b.streak = streak;
    this.bitMesh.setColorAt(i, this.color.setHex(color).multiplyScalar(rnd(0.8, 1.2)));
    this.bitMesh.instanceColor!.needsUpdate = true;
    this.bitMesh.visible = this.bitsLive = true;
  }

  /** Throw a spent casing from the ejection port. `right` / `up`: the weapon's axes. */
  casing(from: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3, weapon: WeaponId, speed = 1): void {
    if (!this.casings.length) return;
    const i = this.next.casing++ % this.casings.length, c = this.casings[i], k = CASING[weapon];
    c.p.copy(from);
    c.v.copy(right).multiplyScalar(rnd(1.7, 2.7) * speed).addScaledVector(up, rnd(1.3, 2.2) * speed);
    c.v.x += rnd(-0.3, 0.3); c.v.z += rnd(-0.3, 0.3);
    c.q.setFromUnitVectors(ShotEffects.Z, this.s.crossVectors(right, up).normalize());
    c.spin.set(rnd(-14, 14), rnd(10, 32), rnd(-14, 14));
    c.life = CASING_LIFE; c.bounces = 0; c.rest = false;
    c.size.set(k.r, k.r, k.l);
    this.casingMesh.setColorAt(i, this.color.setHex(k.color));
    this.casingMesh.instanceColor!.needsUpdate = true;
    this.casingMesh.visible = this.casingsLive = true;
  }

  /** Hide every live effect (zone change). */
  clear(): void {
    for (const t of this.tracers) { t.life = 0; t.mesh.visible = false; }
    for (const p of this.puffs) { p.life = 0; p.sprite.visible = false; }
    for (const b of this.bits) b.life = 0;
    for (const c of this.casings) c.life = 0;
    this.bitMesh.visible = this.casingMesh.visible = this.bitsLive = this.casingsLive = false;
  }

  /** Remove from the scene and free GPU resources (the shared textures stay cached). */
  dispose(): void {
    this.root.removeFromParent();
    this.tracerGeo.dispose();
    this.tracerMat.dispose();
    for (const p of this.puffs) p.mat.dispose();
    for (const mesh of [this.bitMesh, this.casingMesh]) { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); mesh.dispose(); }
    this.tracers.length = this.puffs.length = this.bits.length = this.casings.length = 0;
    this.bitsLive = this.casingsLive = false;
  }

  update(dt: number): void {
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.t += dt;
      if (t.t >= t.life) { t.life = 0; t.mesh.visible = false; } else this.placeTracer(t);
    }
    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      const k = 1 - Math.max(0, p.life / p.max);
      p.sprite.scale.setScalar(p.size * (0.4 + Math.sqrt(k) * 1.4));
      p.sprite.position.y += dt * 0.25;
      p.mat.opacity = (1 - k) * 0.8;
      if (p.life <= 0) p.sprite.visible = false;
    }
    if (this.bitsLive) this.updateBits(dt);
    if (this.casingsLive) this.updateCasings(dt);
  }

  private updateBits(dt: number): void {
    let live = false;
    this.bits.forEach((b, i) => {
      if (b.life <= 0) return;
      b.life -= dt;
      live = true;
      b.v.y -= GRAVITY * dt;
      b.p.addScaledVector(b.v, dt);
      const k = Math.max(0, b.life / b.max), speed = b.v.length();
      this.q.setFromUnitVectors(ShotEffects.Z, this.tmp.copy(b.v).multiplyScalar(1 / (speed || 1)));
      const w = b.life > 0 ? b.size * (0.4 + 0.6 * k) : 0;
      this.bitMesh.setMatrixAt(i, this.m.compose(b.p, this.q, this.s.set(w, w, b.streak ? w * 2 + speed * 0.012 * k : w)));
    });
    this.bitMesh.instanceMatrix.needsUpdate = true;
    if (!live) this.bitMesh.visible = this.bitsLive = false;
  }

  private updateCasings(dt: number): void {
    let live = false;
    this.casings.forEach((c, i) => {
      if (c.life <= 0) return;
      c.life -= dt;
      live = true;
      if (!c.rest) {
        c.v.y -= GRAVITY * dt;
        c.p.addScaledVector(c.v, dt);
        const spin = c.spin.length();
        if (spin > 0.01) c.q.premultiply(this.q.setFromAxisAngle(this.tmp.copy(c.spin).divideScalar(spin), spin * dt));
        const floor = this.o.floor?.(c.p.x, c.p.y, c.p.z);
        if (floor && c.p.y - c.size.x <= floor.y) {
          c.p.y = floor.y + c.size.x;
          const soft = floor.surface === 'grass' || floor.surface === 'dirt' || floor.surface === 'water';
          if (c.bounces++ === 0) this.o.onCasing?.(c.p, floor.surface, c.size.x > 0.01);
          c.v.y = Math.abs(c.v.y) * (soft ? 0.15 : 0.42);
          c.v.x *= soft ? 0.3 : 0.6; c.v.z *= soft ? 0.3 : 0.6;
          c.spin.multiplyScalar(soft ? 0.3 : 0.6);
          if (c.v.y < 0.35 || c.bounces > 5) {
            // Settle on its side.
            c.rest = true;
            const a = Math.random() * Math.PI * 2;
            c.q.setFromUnitVectors(ShotEffects.Z, this.tmp.set(Math.cos(a), 0, Math.sin(a)));
          }
        }
      }
      const k = c.life <= 0 ? 0 : Math.min(1, c.life / 0.4);
      this.casingMesh.setMatrixAt(i, this.m.compose(c.p, c.q, this.s.copy(c.size).multiplyScalar(k)));
    });
    this.casingMesh.instanceMatrix.needsUpdate = true;
    if (!live) this.casingMesh.visible = this.casingsLive = false;
  }
}
