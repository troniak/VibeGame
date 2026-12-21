/** Pooled world-space shot effects: tracer lines and impact puffs. */
import * as THREE from 'three';

let glow: THREE.Texture | null = null;

/** A soft radial-gradient sprite texture shared by muzzle flashes and impact puffs. */
export function glowTexture(): THREE.Texture {
  if (glow) return glow;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.6)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  glow = new THREE.CanvasTexture(canvas);
  glow.colorSpace = THREE.SRGBColorSpace;
  return glow;
}

interface Tracer { line: THREE.Line; mat: THREE.LineBasicMaterial; life: number }
interface Puff { sprite: THREE.Sprite; mat: THREE.SpriteMaterial; life: number; max: number; size: number }

const TRACER_LIFE = 0.07;
const PUFF_LIFE = 0.35;

export class ShotEffects {
  private readonly root = new THREE.Group();
  private readonly tracers: Tracer[] = [];
  private readonly puffs: Puff[] = [];
  private nextTracer = 0;
  private nextPuff = 0;
  private readonly dir = new THREE.Vector3();
  private readonly start = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.root.name = 'shot-effects';
    scene.add(this.root);
    for (let i = 0; i < 24; i++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      const mat = new THREE.LineBasicMaterial({ color: 0xfff1b0, transparent: true, opacity: 0, depthWrite: false });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      line.visible = false;
      this.root.add(line);
      this.tracers.push({ line, mat, life: 0 });
    }
    for (let i = 0; i < 32; i++) {
      const mat = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xcfc6b5, transparent: true, opacity: 0, depthWrite: false });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.root.add(sprite);
      this.puffs.push({ sprite, mat, life: 0, max: PUFF_LIFE, size: 0.4 });
    }
  }

  tracer(from: THREE.Vector3, to: THREE.Vector3): void {
    if (!this.tracers.length) return;
    const t = this.tracers[this.nextTracer++ % this.tracers.length];
    // Start the visible streak a little ahead of the muzzle so it doesn't smear over the viewmodel.
    const dir = this.dir.subVectors(to, from);
    const len = dir.length();
    const start = this.start.copy(from).addScaledVector(dir.normalize(), Math.min(1.5, len * 0.1));
    const pos = t.line.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, start.x, start.y, start.z);
    pos.setXYZ(1, to.x, to.y, to.z);
    pos.needsUpdate = true;
    t.life = TRACER_LIFE;
    t.mat.opacity = 0.9;
    t.line.visible = true;
  }

  /** A small puff at a bullet impact. Colour: dust for terrain, sparks for hits. */
  impact(point: THREE.Vector3, color = 0xcfc6b5, size = 0.4): void {
    if (!this.puffs.length) return;
    const p = this.puffs[this.nextPuff++ % this.puffs.length];
    p.sprite.position.copy(point);
    p.mat.color.setHex(color);
    p.life = p.max = PUFF_LIFE;
    p.size = size;
    p.sprite.scale.setScalar(size * 0.4);
    p.mat.opacity = 0.9;
    p.sprite.visible = true;
  }

  /** Hide every live tracer and puff (zone change). */
  clear(): void {
    for (const t of this.tracers) { t.life = 0; t.line.visible = false; }
    for (const p of this.puffs) { p.life = 0; p.sprite.visible = false; }
  }

  /** Remove from the scene and free GPU resources (the shared glow texture stays cached). */
  dispose(): void {
    this.root.removeFromParent();
    for (const t of this.tracers) { t.line.geometry.dispose(); t.mat.dispose(); }
    for (const p of this.puffs) p.mat.dispose();
    this.tracers.length = 0;
    this.puffs.length = 0;
  }

  update(dt: number): void {
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      t.mat.opacity = Math.max(0, t.life / TRACER_LIFE) * 0.9;
      if (t.life <= 0) t.line.visible = false;
    }
    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      const k = 1 - Math.max(0, p.life / p.max);
      p.sprite.scale.setScalar(p.size * (0.4 + k * 1.2));
      p.mat.opacity = (1 - k) * 0.9;
      if (p.life <= 0) p.sprite.visible = false;
    }
  }
}
