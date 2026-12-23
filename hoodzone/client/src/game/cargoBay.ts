/**
 * The drop plane's cargo bay, seen from inside at the start of a match: ribbed hull, webbing benches, lamps and an
 * open rear ramp framing the island. Lighting is baked into vertex colours so no lights are added to the scene.
 * Model space matches the plane: nose at -Z, ramp at +Z, origin at the body centre.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { AssetManagerApi } from '../types';
import { BonePoser, poseSeated } from './bones';
import { CharacterRig } from './character';
import { surface } from '../world/textures';

const R = 2.15, FLOOR = -1.25, FRONT = -8, REAR = 6, RAMP_END = 8.3, RAMP_DROP = 1.45;
/** Eye position in the bay: you start mid-cabin (k = 0) and walk to the ramp's edge as the jump nears (k = 1). */
export function bayEye(k: number, out: THREE.Vector3): THREE.Vector3 {
  const s = Math.min(1, Math.max(0, k)), z = -2.8 + 7.9 * s * s * (3 - 2 * s);
  return out.set(0, FLOOR + 1.68 - Math.abs(Math.sin(z * 2.1)) * 0.045 * Math.sin(Math.PI * s), z);
}
const LAMPS = [-6, -3, 0, 3, 5.4];

type Paint = [geo: THREE.BufferGeometry, color: number, glow?: boolean];

function bake(parts: Paint[]): THREE.BufferGeometry {
  const c = new THREE.Color();
  const out = parts.map(([geo, color, glow]) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const pos = g.getAttribute('position'), nor = g.getAttribute('normal'), uv = g.getAttribute('uv');
    const col = new Float32Array(pos.count * 3);
    c.setHex(color);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), nx = nor.getX(i), ny = nor.getY(i), nz = nor.getZ(i);
      let l = 0.2;
      for (const lz of LAMPS) {
        const dx = -x, dy = R - 0.35 - y, dz = lz - z, d = Math.hypot(dx, dy, dz) || 1;
        l += (0.75 * Math.max(0.12, (dx * nx + dy * ny + dz * nz) / d)) / (1 + d * d * 0.7);
      }
      // Daylight from the ramp.
      l += (0.35 + 0.65 * Math.max(0, nz)) * 0.9 * Math.exp(-Math.max(0, REAR + 1.5 - z) / 3.2);
      if (glow) l = 1;
      col[i * 3] = c.r * l; col[i * 3 + 1] = c.g * l; col[i * 3 + 2] = c.b * l;
      uv.setXY(i, (x + z) * 0.5, (Math.abs(ny) > 0.7 ? x : y) * 0.5);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  });
  return mergeGeometries(out);
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, rz = 0) =>
  new THREE.BoxGeometry(w, h, d).rotateX(rx).rotateZ(rz).translate(x, y, z);

interface Passenger { holder: THREE.Group; rig: CharacterRig; poser: BonePoser; seated: boolean; leaving: number; seed: number }

export class CargoBay {
  readonly root = new THREE.Group();
  private readonly passengers: Passenger[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly signal: THREE.MeshBasicMaterial;
  private time = 0;

  constructor(assets: AssetManagerApi, passengers: number) {
    this.root.name = 'cargo-bay';
    const hull = 0x7b8578, dark = 0x3f463f, steel = 0x9aa2a4, web = 0xa8372c;
    const parts: Paint[] = [], len = REAR - FRONT, mid = (REAR + FRONT) / 2;

    // Skin: the inside of a cylinder, down to the floor.
    const a0 = Math.asin(FLOOR / R);
    const skin = new THREE.CylinderGeometry(R, R, len, 30, 14, true, 0, Math.PI - 2 * a0).toNonIndexed();
    skin.rotateY(-(Math.PI / 2 - a0) ).rotateX(Math.PI / 2).rotateZ(Math.PI);
    // Face inward.
    const p = skin.getAttribute('position') as THREE.BufferAttribute, n = skin.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i += 3) {
      const v = [0, 2, 1].map(k => [p.getX(i + k), p.getY(i + k), p.getZ(i + k)]);
      v.forEach(([x, y, z], k) => { p.setXYZ(i + k, x, y, z + mid); const l = Math.hypot(x, y) || 1; n.setXYZ(i + k, -x / l, -y / l, 0); });
    }
    parts.push([skin, hull]);

    // Ribs and stringers.
    const arc = Math.PI - 2 * a0;
    for (let z = FRONT + 0.6; z <= REAR + 0.01; z += 1.08) {
      const rear = z > REAR - 0.6;
      parts.push([new THREE.TorusGeometry(R - 0.04, rear ? 0.13 : 0.065, 6, 30, arc).rotateZ(a0).translate(0, 0, z), rear ? dark : 0x687266]);
    }
    for (const a of [0.12, 0.62, 1.15, Math.PI - 1.15, Math.PI - 0.62, Math.PI - 0.12]) {
      parts.push([box(0.05, 0.05, len, Math.cos(a) * (R - 0.05), Math.sin(a) * (R - 0.05), mid), 0x626c60]);
    }
    // Deck with a yellow safety stripe, and the ramp hanging open.
    const half = Math.sqrt(R * R - FLOOR * FLOOR) + 0.02;
    parts.push([box(half * 2, 0.1, len, 0, FLOOR - 0.05, mid), 0x5c6266]);
    for (const s of [-1, 1]) parts.push([box(0.08, 0.012, len, s * (half - 0.72), FLOOR + 0.006, mid), 0xd9b23a]);
    const slope = Math.atan2(RAMP_DROP, RAMP_END - REAR), rl = Math.hypot(RAMP_DROP, RAMP_END - REAR);
    parts.push([box(half * 1.9, 0.12, rl, 0, FLOOR - RAMP_DROP / 2 - 0.06, (REAR + RAMP_END) / 2, slope), 0x666c70]);
    for (let i = 1; i < 9; i++) {
      const k = i / 9;
      parts.push([box(half * 1.7, 0.03, 0.05, 0, FLOOR - RAMP_DROP * k + 0.01, REAR + (RAMP_END - REAR) * k, slope), dark]);
    }
    for (const s of [-1, 1]) {
      parts.push([box(0.09, 0.012, rl, s * half * 0.88, FLOOR - RAMP_DROP / 2 + 0.01, (REAR + RAMP_END) / 2, slope), 0xd9b23a]);
      // Ramp struts.
      const sy = 0.55, sz = REAR, ey = FLOOR - RAMP_DROP * 0.62, ez = REAR + (RAMP_END - REAR) * 0.62, L = Math.hypot(sy - ey, ez - sz);
      parts.push([box(0.07, 0.07, L, s * (half - 0.05), (sy + ey) / 2, (sz + ez) / 2, Math.atan2(sy - ey, ez - sz)), steel]);
      // Benches: seat, webbing back, legs.
      const bx = s * (half - 0.28), bl = 10.4, bz = -1.3;
      parts.push([box(0.46, 0.05, bl, bx, FLOOR + 0.45, bz), web]);
      parts.push([box(0.05, 0.04, bl, bx - s * 0.23, FLOOR + 0.44, bz), steel]);
      for (let i = 0; i < 20; i++) parts.push([box(0.03, 0.62, 0.09, s * (half + 0.03), FLOOR + 0.86, bz - bl / 2 + 0.3 + i * 0.52, 0, s * -0.12), web]);
      for (let i = 0; i < 8; i++) parts.push([box(0.04, 0.45, 0.04, bx - s * 0.2, FLOOR + 0.22, bz - bl / 2 + 0.2 + i * 1.42), steel]);
      // Static-line cable and wall conduit.
      parts.push([box(0.02, 0.02, len, s * 0.75, 1.42, mid), 0xc9ced0]);
      parts.push([box(0.07, 0.07, len, s * (R - 0.32), 1.0, mid, 0, 0), 0x4b524b]);
    }
    // Front bulkhead with a door, and strapped cargo.
    parts.push([new THREE.CircleGeometry(R, 28).translate(0, 0, FRONT), 0x6d776a]);
    parts.push([box(0.95, 1.9, 0.06, 0, FLOOR + 0.95, FRONT + 0.04), dark], [box(0.8, 1.76, 0.07, 0, FLOOR + 0.93, FRONT + 0.05), 0x7c867a]);
    parts.push([box(0.95, 0.8, 1.1, -0.35, FLOOR + 0.4, FRONT + 1.1), 0x55663a], [box(0.7, 0.5, 0.8, 0.55, FLOOR + 0.25, FRONT + 1.0), 0x6a5a3a]);
    for (const x of [-0.65, -0.05]) parts.push([box(0.05, 0.83, 1.13, x, FLOOR + 0.41, FRONT + 1.1), 0xd08a2a]);
    // Lamps.
    for (const z of LAMPS) parts.push([box(0.32, 0.05, 0.95, 0, R - 0.2, z), dark], [box(0.24, 0.03, 0.85, 0, R - 0.235, z), 0xfff0cc, true]);

    const tex = surface('metal');
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, map: tex, fog: false, side: THREE.DoubleSide });
    const geo = bake(parts);
    this.mats.push(mat); this.geos.push(geo);
    this.root.add(new THREE.Mesh(geo, mat));

    // Jump light by the ramp: red until you can go, then green.
    this.signal = new THREE.MeshBasicMaterial({ color: 0xff3020, toneMapped: false, fog: false });
    const bulb = new THREE.SphereGeometry(0.09, 12, 8);
    this.mats.push(this.signal); this.geos.push(bulb);
    for (const s of [-1, 1]) {
      const b = new THREE.Mesh(bulb, this.signal);
      b.position.set(s * 1.42, 1.05, REAR - 0.2);
      this.root.add(b);
    }

    // Jumpers: seated along the benches and a few standing near the ramp. You stand in the aisle.
    const spots: { x: number; z: number; yaw: number; seated: boolean }[] = [];
    for (const [x, z, yaw] of [[1.0, 4.7, -1.2], [-1.0, 3.5, 1.4]]) spots.push({ x, z, yaw, seated: false });
    for (let i = 0; i < 5; i++) for (const s of [1, -1]) spots.push({ x: s * (half - 0.3), z: 2.4 - i * 0.98 - (s > 0 ? 0 : 0.4), yaw: -s * Math.PI / 2, seated: true });
    for (const s of spots.slice(0, Math.max(0, passengers))) {
      const rig = new CharacterRig(assets), holder = new THREE.Group(), poser = new BonePoser(rig.root);
      if (s.seated && !poser.rigged) { rig.dispose(); continue; }
      holder.position.set(s.x, FLOOR, s.z);
      holder.rotation.y = s.yaw;
      holder.add(rig.root);
      this.root.add(holder);
      this.passengers.push({ holder, rig, poser, seated: s.seated, leaving: 0, seed: this.passengers.length * 1.7 });
    }
  }

  /** Someone jumped: the passenger nearest the ramp runs out after them. */
  jumpOne(): void {
    const next = this.passengers.filter(p => !p.leaving && p.holder.visible).sort((a, b) => b.holder.position.z - a.holder.position.z)[0];
    if (next) next.leaving = 0.001;
  }

  update(dt: number, canJump: boolean): void {
    this.time += dt;
    this.signal.color.setHex(canJump ? 0x30ff60 : 0xff3020);
    for (const p of this.passengers) {
      if (!p.holder.visible) continue;
      p.poser.restore();
      if (p.leaving) {
        p.leaving += dt;
        p.rig.play('run');
        p.holder.rotation.y = 0;
        const pos = p.holder.position;
        pos.x += -pos.x * Math.min(1, dt * 3);
        pos.z += dt * 4.6;
        pos.y = pos.z < REAR ? FLOOR : pos.z < RAMP_END ? FLOOR - RAMP_DROP * (pos.z - REAR) / (RAMP_END - REAR) : pos.y - dt * 9;
        if (pos.y < -14) p.holder.visible = false;
      }
      p.rig.update(dt);
      if (p.seated && !p.leaving) poseSeated(p.poser, this.time + p.seed);
    }
  }

  dispose(): void {
    for (const p of this.passengers) p.rig.dispose();
    this.passengers.length = 0;
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.root.removeFromParent();
  }
}
