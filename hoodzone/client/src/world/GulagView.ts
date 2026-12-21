/**
 * Phase 3: renders the Gulag arena (shared/src/gulag.ts createGulagArena(), an Island of its own near the
 * origin). The session shows it, hides the island world, and swaps the scene background / fog while the
 * local player's zone is 'gulag'. Look: a concrete yard under sodium floodlights, hazard-striped walls.
 */
import * as THREE from 'three';
import type { Island } from '../../../shared/src/island';
import { GULAG_SPAWNS } from '../../../shared/src/gulag';

const BG = 0x1d2127;
const FOG_NEAR = 30;
const FOG_FAR = 140;

function tintColor(hex: number, f: number): THREE.Color {
  return new THREE.Color(hex).multiplyScalar(f);
}

/** Simple box geometry collector with per-box vertex colours, merged into one mesh. */
class Boxes {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];

  add(x: number, y: number, z: number, w: number, h: number, d: number, color: THREE.Color): void {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    const p = g.getAttribute('position'), n = g.getAttribute('normal');
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      // Slightly darker bottoms read as ambient occlusion.
      const f = p.getY(i) < y ? 0.78 : 1;
      this.col.push(color.r * f, color.g * f, color.b * f);
    }
    g.dispose();
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

/** A concrete floor texture: slab joints and stains, drawn once on a canvas. */
function floorTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#6d6c68';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    const v = 90 + Math.floor(Math.random() * 40);
    ctx.fillStyle = `rgba(${v},${v},${v - 4},0.25)`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 2 + Math.random() * 5, 2 + Math.random() * 5);
  }
  ctx.strokeStyle = 'rgba(30,30,30,0.55)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, 254, 254);
  ctx.beginPath();
  ctx.moveTo(128, 0); ctx.lineTo(128, 256);
  ctx.moveTo(0, 128); ctx.lineTo(256, 128);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class GulagView {
  readonly root = new THREE.Group();
  /** Meshes bullets can hit (for impact effects). */
  readonly solidMeshes: THREE.Object3D[] = [];
  private readonly disposables: { dispose(): void }[] = [];
  private savedBackground: THREE.Scene['background'] = null;
  private savedFog: THREE.Scene['fog'] = null;
  private active = false;

  constructor(private readonly scene: THREE.Scene, arena: Island) {
    this.root.name = 'gulag-arena';
    this.root.visible = false;

    // Bounds from the perimeter walls (the four buildings that span the full width / depth).
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const b of arena.buildings) {
      minX = Math.min(minX, b.x - b.w / 2); maxX = Math.max(maxX, b.x + b.w / 2);
      minZ = Math.min(minZ, b.z - b.d / 2); maxZ = Math.max(maxZ, b.z + b.d / 2);
    }
    if (!Number.isFinite(minX)) { minX = minZ = -arena.half; maxX = maxZ = arena.half; }
    const floorY = arena.heightAt(0, 0);
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    const w = maxX - minX, d = maxZ - minZ;

    // Floor (plus a wide apron outside so nothing looks cut off from above the walls).
    const tex = floorTexture();
    tex.repeat.set(w / 8, d / 8);
    const floorMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, metalness: 0.05 });
    const floorGeo = new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.set(cx, floorY, cz);
    floor.receiveShadow = true;
    const apronMat = new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 1 });
    const apronGeo = new THREE.PlaneGeometry(w + 400, d + 400).rotateX(-Math.PI / 2);
    const apron = new THREE.Mesh(apronGeo, apronMat);
    apron.position.set(cx, floorY - 0.05, cz);
    this.disposables.push(tex, floorMat, floorGeo, apronMat, apronGeo);
    this.root.add(apron, floor);
    this.solidMeshes.push(floor);

    // Walls and cover.
    const boxes = new Boxes();
    const hazardA = new THREE.Color(0xd9a21b), hazardB = new THREE.Color(0x1c1c1c);
    for (const b of arena.buildings) {
      const perimeter = b.w >= w - 0.01 || b.d >= d - 0.01;
      const color = tintColor(b.color, perimeter ? 0.95 : 1.05);
      boxes.add(b.x, b.y + b.h / 2, b.z, b.w, b.h, b.d, color);
      // Cap / lip.
      boxes.add(b.x, b.y + b.h + 0.05, b.z, b.w + 0.1, 0.1, b.d + 0.1, tintColor(b.color, 0.7));
      if (perimeter) {
        // Hazard stripes along the base of the inner face.
        const along = b.w >= b.d;
        const len = along ? b.w : b.d;
        const n = Math.floor(len / 1.2);
        for (let i = 0; i < n; i++) {
          const t = -len / 2 + (i + 0.5) * (len / n);
          const inward = along ? -Math.sign(b.z - cz) : -Math.sign(b.x - cx);
          const off = (along ? b.d : b.w) / 2 + 0.02;
          const color2 = i % 2 ? hazardA : hazardB;
          if (along) boxes.add(b.x + t, b.y + 0.45, b.z + inward * off, len / n, 0.9, 0.04, color2);
          else boxes.add(b.x + inward * off, b.y + 0.45, b.z + t, 0.04, 0.9, len / n, color2);
        }
      } else {
        // Yellow edge trim on cover so it reads against the floor.
        boxes.add(b.x, b.y + b.h - 0.08, b.z, b.w + 0.04, 0.12, b.d + 0.04, hazardA);
      }
    }
    // Spawn pads.
    for (const s of GULAG_SPAWNS) boxes.add(s.x, floorY + 0.01, s.z, 2.2, 0.02, 2.2, new THREE.Color(0x8b2b20));
    const geo = boxes.build();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true });
    this.disposables.push(geo, mat);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'gulag-blocks';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.root.add(mesh);
    this.solidMeshes.push(mesh);

    // Lighting: cool ambient, a sodium key light with shadows, and floodlight heads on the walls.
    const hemi = new THREE.HemisphereLight(0x9fb0c8, 0x3b352c, 0.9);
    const key = new THREE.DirectionalLight(0xffc98a, 2.2);
    key.position.set(cx + 18, floorY + 40, cz + 12);
    key.target.position.set(cx, floorY, cz);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const sc = key.shadow.camera;
    sc.left = -w / 2 - 4; sc.right = w / 2 + 4; sc.top = d / 2 + 4; sc.bottom = -d / 2 - 4;
    sc.near = 1; sc.far = 100;
    sc.updateProjectionMatrix();
    key.shadow.bias = -0.0005;
    this.root.add(hemi, key, key.target);

    const headGeo = new THREE.BoxGeometry(1.2, 0.5, 0.6);
    const headMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffd9a0, emissiveIntensity: 1.6 });
    this.disposables.push(headGeo, headMat);
    const wallTop = floorY + Math.max(...arena.buildings.map(b => b.h), 4);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const x = cx + sx * (w / 2 - 1.5), z = cz + sz * (d / 2 - 0.8);
      const lamp = new THREE.PointLight(0xffc27a, 40, 34, 1.6);
      lamp.position.set(x, wallTop + 0.5, z);
      const head = new THREE.Mesh(headGeo, headMat);
      head.position.set(x, wallTop + 0.6, z);
      head.lookAt(cx, floorY, cz);
      this.root.add(lamp, head);
    }

    scene.add(this.root);
  }

  get isActive(): boolean {
    return this.active;
  }

  /** Show the arena (and the arena's sky/fog) or restore the island's. */
  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    this.root.visible = on;
    const scene = this.scene;
    if (on) {
      this.savedBackground = scene.background;
      this.savedFog = scene.fog;
      scene.background = new THREE.Color(BG);
      scene.fog = new THREE.Fog(BG, FOG_NEAR, FOG_FAR);
    } else {
      scene.background = this.savedBackground;
      scene.fog = this.savedFog;
    }
  }

  dispose(): void {
    this.setActive(false);
    this.root.removeFromParent();
    this.root.traverse(o => { if ((o as THREE.Light).isLight) (o as THREE.Light).dispose(); });
    for (const x of this.disposables) x.dispose();
    this.disposables.length = 0;
  }
}
