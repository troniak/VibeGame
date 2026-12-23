/** Draws the outdoor props of shared/src/worldProps.ts: one instanced model per kind and paint group. */
import * as THREE from 'three';
import type { Island } from '../../../shared/src/island';
import { hash2 } from '../../../shared/src/rng';
import { PROP_SIZE, type WorldPropKind } from '../../../shared/src/worldProps';
import { Soup } from './geom';
import { surface } from './textures';

/** Sub-models of a prop: `paint` takes the instance colour, the rest keep their own. */
interface Model { paint?: Soup; tex?: string; fixed?: Soup; fixedTex?: string; glass?: Soup; fence?: Soup }

function container(open: boolean): Model {
  const { l, h, d } = PROP_SIZE.container, paint = new Soup().color(0xffffff), fixed = new Soup();
  const T = 0.05, y0 = 0.02;
  // Corrugated sides as real ribs, so they catch the light.
  for (const s of [-1, 1]) {
    paint.box(0, h / 2, s * (d / 2 - T), l, h - 0.1, 0.05);
    for (let i = 0; i < 20; i++) paint.box(-l / 2 + 0.25 + (i * (l - 0.5)) / 19, h / 2, s * (d / 2 - 0.025), 0.14, h - 0.35, 0.05);
  }
  paint.box(0, h - 0.05, 0, l, 0.1, d);
  fixed.color(open ? 0x7a5c3c : 0x3a3a3a).box(0, 0.07 + y0 / 2, 0, l - 0.04, 0.1, d - 0.06);
  // Corner posts and rails.
  paint.color(0xd8d8d8);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) paint.box(sx * (l / 2 - 0.06), h / 2, sz * (d / 2 - 0.06), 0.13, h, 0.13);
  for (const sz of [-1, 1]) for (const y of [0.08, h - 0.07]) paint.box(0, y, sz * (d / 2 - 0.05), l, 0.15, 0.11);
  paint.color(0xffffff);
  if (open) {
    // Both pairs of doors folded right back along the sides.
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) paint.box(sx * (l / 2 - 0.6), h / 2, sz * (d / 2 + 0.05), 1.15, h - 0.25, 0.05);
  } else {
    paint.box(-l / 2 + 0.05, h / 2, 0, 0.06, h - 0.2, d - 0.2);
    paint.box(l / 2 - 0.05, h / 2, 0, 0.06, h - 0.2, d - 0.2);
    fixed.color(0xb9bcbd);
    for (const z of [-0.75, -0.3, 0.3, 0.75]) fixed.box(l / 2, h / 2, z, 0.04, h - 0.3, 0.05); // lock rods
    fixed.color(0x222222).box(l / 2, h / 2, 0, 0.03, h - 0.25, 0.03);
    fixed.color(0xe8e6da).box(l / 2 + 0.005, h * 0.75, 0.55, 0.02, 0.28, 0.5);
  }
  return { paint, tex: 'metal', fixed };
}

function car(van: boolean): Model {
  const { l, h, d } = PROP_SIZE[van ? 'van' : 'sedan'], paint = new Soup().color(0xffffff), fixed = new Soup(), glass = new Soup().color(0xffffff);
  const hl = l / 2, hd = d / 2, sill = 0.32, belt = van ? 1.1 : 0.85, rw = 0.33;
  const axle = [-hl + 0.85, hl - 0.85];
  // Lower body in pieces so the wheel wells are real gaps.
  const cuts: [number, number][] = [[-hl, axle[0] - 0.42], [axle[0] + 0.42, axle[1] - 0.42], [axle[1] + 0.42, hl]];
  for (const [a, b] of cuts) paint.box((a + b) / 2, (sill + belt) / 2 - 0.05, 0, b - a, belt - sill + 0.02, d);
  const deck = belt - 0.12;
  paint.prism(-hl, hl, -hd, hd, [belt - 0.06, belt - 0.1, belt - 0.1, belt - 0.06], [deck, deck, deck, deck]);
  fixed.color(0x17181a);
  for (const a of axle) fixed.box(a, 0.49, 0, 0.84, 0.4, d - 0.5); // dark wheel wells
  fixed.box(0, 0.3, 0, l - 0.3, 0.12, d - 0.2);
  // Cabin: dark glass with painted pillars and roof.
  const x0 = van ? -hl + 0.02 : -1.35, x1 = van ? hl - 0.95 : 0.85, in0 = van ? 0.02 : 0.45, in1 = van ? 0.35 : 0.6, z = hd - 0.1, zt = hd - (van ? 0.14 : 0.26), y0 = belt - 0.08, y1 = h - 0.06;
  const slant = (s: Soup, g: number) => {
    const b = [[x0 + g, z - g], [x1 - g, z - g]] as const, t = [[x0 + in0 + g, zt - g], [x1 - in1 - g, zt - g]] as const;
    const p = (q: readonly [number, number], y: number, sz: number): [number, number, number] => [q[0], y, q[1] * sz];
    s.quad(p(b[0], y0, 1), p(b[1], y0, 1), p(t[1], y1, 1), p(t[0], y1, 1));
    s.quad(p(b[1], y0, -1), p(b[0], y0, -1), p(t[0], y1, -1), p(t[1], y1, -1));
    s.quad(p(b[1], y0, 1), p(b[1], y0, -1), p(t[1], y1, -1), p(t[1], y1, 1));
    s.quad(p(b[0], y0, -1), p(b[0], y0, 1), p(t[0], y1, 1), p(t[0], y1, -1));
  };
  slant(glass, 0);
  paint.box((x0 + in0 + x1 - in1) / 2, h - 0.03, 0, x1 - in1 - x0 - in0 + 0.06, 0.07, zt * 2 + 0.06);
  const pillars = van ? [[x1 - 1.05, 0.1], [x0 + 1.5, 2.9]] : [[-0.25, 0.09]];
  for (const [px, w] of pillars) for (const s of [-1, 1]) {
    const q = (x: number, y: number, zz: number): [number, number, number] => [x, y, zz * s];
    const quad = [q(px - w / 2, y0, z + 0.012), q(px + w / 2, y0, z + 0.012), q(px + w / 2, y1, zt + 0.012), q(px - w / 2, y1, zt + 0.012)] as const;
    if (s > 0) paint.quad(quad[0], quad[1], quad[2], quad[3]); else paint.quad(quad[1], quad[0], quad[3], quad[2]);
  }
  // Wheels, bumpers, lamps, handles.
  for (const a of axle) for (const s of [-1, 1]) {
    for (let i = 0; i < 14; i++) {
      const t0 = (i / 14) * Math.PI * 2, t1 = ((i + 1) / 14) * Math.PI * 2, zo = s * (hd - 0.02), zi = s * (hd - 0.24);
      const p = (t: number, r: number, zz: number): [number, number, number] => [a + Math.cos(t) * r, rw + Math.sin(t) * r, zz];
      const face = (r0: number, r1: number, zz: number) => (s > 0
        ? fixed.quad(p(t0, r0, zz), p(t0, r1, zz), p(t1, r1, zz), p(t1, r0, zz)) : fixed.quad(p(t1, r0, zz), p(t1, r1, zz), p(t0, r1, zz), p(t0, r0, zz)));
      fixed.color(0x1b1c1e);
      if (s > 0) fixed.quad(p(t0, rw, zi), p(t1, rw, zi), p(t1, rw, zo), p(t0, rw, zo)); else fixed.quad(p(t1, rw, zi), p(t0, rw, zi), p(t0, rw, zo), p(t1, rw, zo));
      face(0.19, rw, zo);
      fixed.color(i % 2 ? 0xaeb3b6 : 0x7f8487);
      face(0, 0.19, zo - s * 0.02);
    }
  }
  fixed.color(0x2a2c2e);
  for (const s of [-1, 1]) fixed.box(s * (hl - 0.02), 0.42, 0, 0.12, 0.2, d - 0.08);
  for (const s of [-1, 1]) {
    fixed.color(0xf4f1df).box(hl - 0.01, 0.66, s * (hd - 0.3), 0.05, 0.14, 0.34);
    fixed.color(0xa3181a).box(-hl + 0.01, 0.68, s * (hd - 0.25), 0.05, 0.16, 0.28);
    fixed.color(0x1b1c1e).box(van ? 0.9 : 0.45, belt - 0.22, s * (hd + 0.005), 0.16, 0.03, 0.03);
    fixed.box(x1 - 0.35, belt + 0.08, s * (hd + 0.06), 0.12, 0.13, 0.18); // mirrors
  }
  fixed.color(0xe6e6e6).box(-hl - 0.03, 0.55, 0, 0.02, 0.12, 0.46);
  return { paint, fixed, glass };
}

function model(kind: WorldPropKind): Model {
  const { l, h, d } = PROP_SIZE[kind], s = new Soup().color(0xffffff);
  switch (kind) {
    case 'container': return container(false);
    case 'container-open': return container(true);
    case 'sedan': return car(false);
    case 'van': return car(true);
    case 'jersey': { // New Jersey profile: wide toe, steep neck
      const hl = l / 2;
      const prof: [number, number][] = [[d / 2, 0], [d / 2, 0.1], [0.14, 0.34], [0.09, h]];
      for (const side of [-1, 1]) for (let i = 0; i < 3; i++) {
        const [z0, y0] = prof[i], [z1, y1] = prof[i + 1];
        const q = [[-hl, y0, z0 * side], [hl, y0, z0 * side], [hl, y1, z1 * side], [-hl, y1, z1 * side]] as [number, number, number][];
        if (side > 0) s.quad(q[0], q[1], q[2], q[3]); else s.quad(q[1], q[0], q[3], q[2]);
      }
      s.quad([-hl, h, 0.09], [hl, h, 0.09], [hl, h, -0.09], [-hl, h, -0.09]);
      for (const e of [-1, 1]) s.box(e * (hl - 0.01), h / 2, 0, 0.02, h, 0.2), s.box(e * (hl - 0.01), 0.1, 0, 0.02, 0.2, d);
      const f = new Soup();
      for (const e of [-1, 1]) f.color(0xe08a1e).box(e * (hl - 0.5), h * 0.72, 0, 0.3, 0.12, 0.27);
      return { fixed: s, fixedTex: 'concrete', paint: f };
    }
    case 'wall-concrete': {
      s.box(0, h / 2 - 0.25, 0, l, h + 0.5, d);
      s.box(0, h + 0.05, 0, l, 0.12, d + 0.14);
      s.box(0, 0.15, 0, l, 0.6, d + 0.24);
      return { fixed: s, fixedTex: 'formwork' };
    }
    case 'wall-brick': {
      s.color(0xb5604a).box(0, h / 2 - 0.25, 0, l, h + 0.44, d);
      for (const e of [-1, 1]) s.box(e * (l / 2 - 0.2), h / 2 - 0.2, 0, 0.42, h + 0.56, d + 0.12);
      s.color(0xe2ddd0).box(0, h - 0.03, 0, l, 0.1, d + 0.1);
      return { fixed: s, fixedTex: 'brick' };
    }
    case 'wall-stone': {
      // Dry-stone courses with uneven faces.
      for (let r = 0; r < 4; r++) for (let i = 0; i < 9; i++) {
        const a = hash2(i, r, 3), w = l / 9;
        s.color(new THREE.Color().setScalar(0.62 + 0.3 * a));
        s.box(-l / 2 + (i + 0.5) * w + (r % 2) * 0.12 - 0.06, -0.12 + r * 0.29, (a - 0.5) * 0.08, w * 0.98, 0.29, d - 0.06 + a * 0.08);
      }
      return { fixed: s, fixedTex: 'cliff' };
    }
    case 'fence-wood': {
      s.color(0xb79468);
      for (let i = 0; i < 3; i++) s.box(-l / 2 + 0.1 + i * (l / 2 - 0.1), h / 2 - 0.25, 0, 0.14, h + 0.6, 0.14);
      for (const y of [0.35, 0.72, 1.08]) s.box(0, y, 0.05, l, 0.15, 0.045);
      return { fixed: s, fixedTex: 'siding' };
    }
    case 'fence-chain': {
      s.color(0x8f9598);
      for (let i = 0; i < 3; i++) s.box(-l / 2 + 0.03 + i * (l / 2 - 0.03), h / 2 - 0.2, 0, 0.07, h + 0.4, 0.07);
      s.box(0, h - 0.04, 0, l, 0.05, 0.05); s.box(0, 0.08, 0, l, 0.03, 0.03);
      const mesh = new Soup().color(0xffffff);
      mesh.quad([-l / 2, 0.05, 0], [l / 2, 0.05, 0], [l / 2, h, 0], [-l / 2, h, 0]);
      return { fixed: s, fixedTex: 'metal', fence: mesh };
    }
    case 'ammo-stack': {
      const crate = (x: number, y: number, z: number, w: number, hh: number, dd: number) => {
        s.color(0xffffff).box(x, y + hh / 2, z, w, hh, dd);
        const f = fixed.color(0x2e3524);
        for (const e of [-1, 1]) f.box(x + e * w * 0.34, y + hh / 2, z, 0.06, hh + 0.02, dd + 0.02);
        fixed.color(0xd9cf9a).box(x, y + hh * 0.6, z + dd / 2 + 0.006, w * 0.3, hh * 0.25, 0.01);
      };
      const fixed = new Soup();
      crate(-0.05, 0, 0, 1.4, 0.48, 0.85);
      crate(-0.28, 0.48, 0.05, 0.85, 0.44, 0.7);
      crate(0.42, 0.48, -0.1, 0.42, 0.3, 0.5);
      return { paint: s, tex: 'plank', fixed };
    }
  }
}

/** Diagonal wire mesh with alpha gaps. */
function chainTexture(): THREE.DataTexture {
  const n = 32, data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const a = Math.min((x + y) % n, n - ((x + y) % n)), b = Math.min((x - y + n) % n, n - ((x - y + n) % n)), on = Math.min(a, b) < 2;
    data.set([176, 182, 186, on ? 255 : 0], (y * n + x) * 4);
  }
  const t = new THREE.DataTexture(data, n, n);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8;
  t.repeat.set(5, 5);
  t.needsUpdate = true;
  return t;
}

export function buildProps(island: Island): { group: THREE.Group; meshes: THREE.Object3D[] } {
  const group = new THREE.Group();
  group.name = 'props';
  const props = island.props ?? [], meshes: THREE.Object3D[] = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x10161b, roughness: 0.08, metalness: 0.7, envMapIntensity: 1.6 });
  for (const kind of Object.keys(PROP_SIZE) as WorldPropKind[]) {
    const list = props.filter(x => x.kind === kind);
    if (!list.length) continue;
    const parts = model(kind), vehicle = kind === 'sedan' || kind === 'van';
    const add = (soup: Soup | undefined, mat: THREE.Material, painted: boolean, shadow = true) => {
      if (!soup || soup.empty) return;
      const im = new THREE.InstancedMesh(soup.geometry(), mat, list.length);
      list.forEach((o, i) => {
        im.setMatrixAt(i, m.compose(p.set(o.x, o.y, o.z), q.setFromAxisAngle(up, o.yaw), one));
        if (painted) im.setColorAt(i, c.setHex(o.color).multiplyScalar(0.88 + hash2(i, 5, 17) * 0.2));
      });
      im.castShadow = shadow;
      im.receiveShadow = true;
      im.name = `prop:${kind}`;
      im.computeBoundingSphere();
      group.add(im);
      meshes.push(im);
    };
    add(parts.paint, new THREE.MeshStandardMaterial({
      vertexColors: true, map: parts.tex ? surface(parts.tex) : null, roughness: vehicle ? 0.32 : 0.7, metalness: vehicle ? 0.45 : 0.15, side: kind.startsWith('container') ? THREE.DoubleSide : THREE.FrontSide,
    }), true);
    add(parts.fixed, new THREE.MeshStandardMaterial({ vertexColors: true, map: parts.fixedTex ? surface(parts.fixedTex) : null, roughness: 0.8 }), false);
    add(parts.glass, glassMat, false);
    add(parts.fence, new THREE.MeshStandardMaterial({ map: chainTexture(), alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.4 }), false, false);
  }
  return { group, meshes };
}
