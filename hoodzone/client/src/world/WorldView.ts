/**
 * Renders Kestrel Isle from the shared deterministic Island: terrain, ocean, roads, bridges,
 * buildings, trees, rocks, sky and lighting. Built for few draw calls (merged geometry and
 * InstancedMesh everywhere).
 *
 * Expects from main.ts: `renderer.shadowMap.enabled = true` (PCFSoftShadowMap recommended),
 * `scene.fog = new THREE.Fog(0xbcd6e8, 180, 950)`, camera far >= ~1000.
 */
import * as THREE from 'three';
import type { AssetManagerApi, Quality, WorldViewApi, WorldViewFactory } from '../types';
import { bridgeDeckY, type Building, type Island } from '../../../shared/src/island';
import { fbm, hash2 } from '../../../shared/src/rng';
import { proceduralExtras } from '../assets/procedural';

const SKY_HORIZON = 0xbcd6e8;
const SKY_ZENITH = 0x5b8fd0;
const SUN_DIR = new THREE.Vector3(0.42, 0.78, 0.46).normalize();

const TREE_MAX = 3000;
const ROCK_COUNT = 420;
const TREE_COUNT: Record<Quality, number> = { low: 800, medium: 1800, high: 3000 };
const TERRAIN_SPACING: Record<Quality, number> = { low: 4, medium: 3, high: 2.5 };
const SHADOW: Record<Quality, { size: number; extent: number } | null> = {
  low: null,
  medium: { size: 2048, extent: 70 },
  high: { size: 4096, extent: 95 },
};

// ---------- Flat-shaded, vertex-coloured box soup ----------
class BoxSoup {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  private c = new THREE.Color();

  /** Axis-aligned (optionally rotated about Y) box. cy is the centre. */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, color: number | THREE.Color, rotY = 0): void {
    if (typeof color === 'number') this.c.setHex(color);
    else this.c.copy(color);
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const cs = Math.cos(rotY), sn = Math.sin(rotY);
    // Local -> world (rotation about Y maps local +z to (sin, cos)).
    const tx = (x: number, z: number): [number, number] => [cx + x * cs + z * sn, cz - x * sn + z * cs];
    const faces: [number[], number[][]][] = [
      [[1, 0, 0], [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]]],
      [[-1, 0, 0], [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]]],
      [[0, 1, 0], [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]]],
      [[0, -1, 0], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]],
      [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]],
      [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]],
    ];
    for (const [n, q] of faces) {
      const nx = n[0] * cs + n[2] * sn, nz = -n[0] * sn + n[2] * cs;
      for (const idx of [0, 1, 2, 0, 2, 3]) {
        const v = q[idx];
        const [wx, wz] = tx(v[0], v[2]);
        this.pos.push(wx, cy + v[1], wz);
        this.nor.push(nx, n[1], nz);
        this.col.push(this.c.r, this.c.g, this.c.b);
      }
    }
  }

  /**
   * A box swept between two top-centre points (may slope along its length), `w` wide horizontally
   * and `h` thick straight down. Used for sloped bridge deck segments, kerbs and rails.
   */
  slab(a: number[], b: number[], w: number, h: number, color: number | THREE.Color): void {
    if (typeof color === 'number') this.c.setHex(color);
    else this.c.copy(color);
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const len = Math.hypot(dx, dz) || 1;
    const px = (-dz / len) * (w / 2), pz = (dx / len) * (w / 2);
    // Corners: [end][side][top/bottom].
    const v = (e: number[], side: number, top: boolean) => [e[0] + px * side, e[1] - (top ? 0 : h), e[2] + pz * side];
    const A = [v(a, -1, true), v(a, 1, true), v(a, 1, false), v(a, -1, false)];
    const B = [v(b, -1, true), v(b, 1, true), v(b, 1, false), v(b, -1, false)];
    const quad = (q: number[][], out: number[]) => {
      // Orient the face so its normal points away from the slab centre (`out`).
      const e1 = [q[1][0] - q[0][0], q[1][1] - q[0][1], q[1][2] - q[0][2]];
      const e2 = [q[2][0] - q[0][0], q[2][1] - q[0][1], q[2][2] - q[0][2]];
      let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) { q = [q[0], q[3], q[2], q[1]]; n = n.map(c => -c); }
      const nl = Math.hypot(n[0], n[1], n[2]) || 1;
      for (const idx of [0, 1, 2, 0, 2, 3]) {
        this.pos.push(q[idx][0], q[idx][1], q[idx][2]);
        this.nor.push(n[0] / nl, n[1] / nl, n[2] / nl);
        this.col.push(this.c.r, this.c.g, this.c.b);
      }
    };
    const ux = dx / len, uz = dz / len, sx = px / (w / 2), sz = pz / (w / 2);
    quad([A[0], A[1], B[1], B[0]], [0, 1, 0]); // top
    quad([A[3], A[2], B[2], B[3]], [0, -1, 0]); // bottom
    quad([A[1], A[2], B[2], B[1]], [sx, 0, sz]); // side +
    quad([A[0], A[3], B[3], B[0]], [-sx, 0, -sz]); // side -
    quad([A[0], A[1], A[2], A[3]], [-ux, 0, -uz]); // end a
    quad([B[0], B[1], B[2], B[3]], [ux, 0, uz]); // end b
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

const tint = (hex: number, f: number) => new THREE.Color(hex).multiplyScalar(f);

// ---------- Terrain ----------
function buildTerrain(island: Island, quality: Quality): THREE.Mesh {
  const size = island.size;
  const seg = Math.min(640, Math.round(size / TERRAIN_SPACING[quality]));
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) p.setY(i, island.heightAt(p.getX(i), p.getZ(i)));
  geo.computeVertexNormals();
  const n = geo.getAttribute('normal') as THREE.BufferAttribute;

  const sand = new THREE.Color(0xd9c894), wetSand = new THREE.Color(0x9c8a62), seabed = new THREE.Color(0x4e6b6a);
  const grass = new THREE.Color(0x76a04a), meadow = new THREE.Color(0x8fae55), forest = new THREE.Color(0x4a7234);
  const rock = new THREE.Color(0x837d74), highRock = new THREE.Color(0x9a958c);
  const gravel = new THREE.Color(0xa49d88), dirt = new THREE.Color(0x9a845e);
  const c = new THREE.Color(), tmp = new THREE.Color();
  const colors = new Float32Array(p.count * 3);
  const seed = island.config.seed;
  const k = size / 1000;
  const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const slope = 1 - n.getY(i);
    if (y < -0.2) {
      c.copy(wetSand).lerp(seabed, sm(-0.2, -8, y));
    } else if (y < 2.2) {
      c.copy(sand).lerp(wetSand, sm(0.4, -0.2, y));
      c.lerp(grass, sm(1.4, 2.2, y));
    } else {
      const v = fbm(x / (60 * k), z / (60 * k), seed + 101, 3);
      c.copy(meadow).lerp(grass, sm(0.35, 0.6, v));
      c.lerp(forest, sm(8, 28, y) * 0.7 + sm(0.55, 0.75, v) * 0.3);
      c.lerp(highRock, sm(32, 44, y));
    }
    // Steep slopes are rock.
    if (y > 0) c.lerp(rock, sm(0.18, 0.38, slope));
    // Gravel / dirt pads in POIs.
    for (const poi of island.pois) {
      const d = Math.hypot(x - poi.x, z - poi.z);
      if (d < poi.radius * 1.05) {
        const t = 1 - sm(poi.radius * 0.7, poi.radius * 1.05, d);
        tmp.copy(poi.kind === 'rural' || poi.kind === 'coastal' ? dirt : gravel);
        c.lerp(tmp, t * (poi.kind === 'rural' ? 0.45 : 0.7));
      }
    }
    // Subtle per-vertex variation.
    const jit = 0.94 + hash2(Math.round(x * 3), Math.round(z * 3), seed) * 0.1;
    colors[i * 3] = c.r * jit;
    colors[i * 3 + 1] = c.g * jit;
    colors[i * 3 + 2] = c.b * jit;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'terrain';
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- Water ----------
function buildWater(island: Island, uniforms: { uTime: { value: number } }): THREE.Group {
  const group = new THREE.Group();
  const extent = Math.max(5000, island.size * 5);
  const geo = new THREE.PlaneGeometry(extent, extent, 64, 64).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({
    color: 0x2f7fa0, roughness: 0.22, metalness: 0.05, transparent: true, opacity: 0.84, depthWrite: false,
  });
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nuniform float uTime;')
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        {
          vec2 p = vWPos.xz;
          float t = uTime;
          float dx = 0.0, dz = 0.0;
          dx += cos(p.x * 0.11 + p.y * 0.04 + t * 1.1) * 0.06;
          dz += cos(p.y * 0.13 - p.x * 0.05 + t * 0.9) * 0.06;
          dx += cos(p.x * 0.37 - p.y * 0.21 + t * 1.9) * 0.035;
          dz += cos(p.y * 0.41 + p.x * 0.17 - t * 1.6) * 0.035;
          dx += cos((p.x + p.y) * 0.9 + t * 2.7) * 0.015;
          dz += cos((p.y - p.x) * 1.1 - t * 2.3) * 0.015;
          vec3 wn = normalize(vec3(-dx, 1.0, -dz));
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= 0.92 + 0.08 * sin(vWPos.x * 0.05 + vWPos.z * 0.03 + uTime * 0.4);`);
  };
  const water = new THREE.Mesh(geo, mat);
  water.name = 'water';
  water.renderOrder = 1;
  group.add(water);

  const bed = new THREE.Mesh(
    new THREE.PlaneGeometry(extent, extent).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x2c4f5c, roughness: 1 }),
  );
  bed.position.y = -14.2;
  bed.name = 'seabed';
  group.add(bed);
  return group;
}

// ---------- Sky ----------
function buildSky(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'sky';
  const r = 400;
  const geo = new THREE.SphereGeometry(r, 32, 16);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(p.count * 3);
  const hor = new THREE.Color(SKY_HORIZON), zen = new THREE.Color(SKY_ZENITH), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const t = Math.max(0, p.getY(i) / r);
    c.copy(hor).lerp(zen, Math.pow(t, 0.55));
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const dome = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false, depthTest: false,
  }));
  dome.renderOrder = -1000;
  dome.frustumCulled = false;
  group.add(dome);

  const sun = new THREE.Mesh(
    new THREE.CircleGeometry(14, 24),
    new THREE.MeshBasicMaterial({ color: 0xfff4d6, fog: false, depthWrite: false, depthTest: false }),
  );
  sun.position.copy(SUN_DIR).multiplyScalar(r * 0.95);
  sun.lookAt(0, 0, 0);
  sun.renderOrder = -999;
  sun.frustumCulled = false;
  group.add(sun);
  return group;
}

// ---------- Roads ----------
function buildRoads(island: Island): THREE.Mesh {
  const pos: number[] = [], col: number[] = [];
  const asphalt = new THREE.Color(0x3c3e41), line = new THREE.Color(0xe2cf7a);
  const lift = 0.14;
  const onBridge = (x: number, z: number) => island.bridges.some(b => {
    const rx = x - b.x, rz = z - b.z;
    const along = rx * b.dirX + rz * b.dirZ, across = -rx * b.dirZ + rz * b.dirX;
    return Math.abs(along) <= b.length / 2 + 1 && Math.abs(across) <= b.width / 2 + 1;
  });
  const quad = (a: number[], b: number[], c: number[], d: number[], color: THREE.Color) => {
    // a,b = start left/right; c,d = end left/right. Counter-clockwise seen from above.
    for (const v of [a, b, d, a, d, c]) {
      pos.push(v[0], v[1], v[2]);
      col.push(color.r, color.g, color.b);
    }
  };
  island.roads.forEach((road, ri) => {
    const dx = road.b.x - road.a.x, dz = road.b.z - road.a.z;
    const len = Math.hypot(dx, dz);
    const ux = dx / len, uz = dz / len;
    const px = -uz, pz = ux;
    const hw = road.width / 2;
    const steps = Math.max(1, Math.ceil(len / 4));
    const extra = ri * 0.003; // avoid co-planar overlap at junctions
    type S = { ok: boolean; l: number[]; r: number[]; cx: number; cz: number; s: number };
    const samples: S[] = [];
    for (let i = 0; i <= steps; i++) {
      const s = (i / steps) * len;
      const cx = road.a.x + ux * s, cz = road.a.z + uz * s;
      const hc = island.heightAt(cx, cz);
      const ok = hc > 0.25 && !onBridge(cx, cz);
      const lx = cx + px * hw, lz = cz + pz * hw, rx = cx - px * hw, rz = cz - pz * hw;
      const hl = Math.max(island.heightAt(lx, lz), hc - 0.4), hr = Math.max(island.heightAt(rx, rz), hc - 0.4);
      samples.push({ ok, l: [lx, hl + lift + extra, lz], r: [rx, hr + lift + extra, rz], cx, cz, s });
    }
    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i], b = samples[i + 1];
      if (!a.ok || !b.ok) continue;
      // Note: winding chosen so the face points up for either road direction.
      quad(a.r, a.l, b.r, b.l, asphalt);
      // Dashed centre line: 3 m dash every 8 m.
      const phase = a.s % 8;
      if (phase < 4) {
        const w = 0.09;
        const mid = (v1: number[], v2: number[]) => [(v1[0] + v2[0]) / 2, (v1[1] + v2[1]) / 2 + 0.03, (v1[2] + v2[2]) / 2];
        const ma = mid(a.l, a.r), mb0 = mid(b.l, b.r);
        const t = Math.min(1, 3 / Math.max(0.01, b.s - a.s));
        const mb = [ma[0] + (mb0[0] - ma[0]) * t, ma[1] + (mb0[1] - ma[1]) * t, ma[2] + (mb0[2] - ma[2]) * t];
        quad(
          [ma[0] - px * w, ma[1], ma[2] - pz * w], [ma[0] + px * w, ma[1], ma[2] + pz * w],
          [mb[0] - px * w, mb[1], mb[2] - pz * w], [mb[0] + px * w, mb[1], mb[2] + pz * w], line,
        );
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  // Force normals to face up regardless of winding.
  const n = geo.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < n.count; i++) if (n.getY(i) < 0) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.92, metalness: 0, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'roads';
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- Bridges ----------
function buildBridges(island: Island): THREE.Mesh | null {
  if (!island.bridges.length) return null;
  const soup = new BoxSoup();
  const concrete = 0x9b978d, asphalt = 0x3c3e41, rail = 0x6d7075, pylon = 0x87837a;
  for (const b of island.bridges) {
    const rot = Math.atan2(b.dirX, b.dirZ);
    const perpX = -b.dirZ, perpZ = b.dirX;
    // The deck follows b.profile: one sloped slab per profile station, matching island.surfaceAt.
    const at = (along: number, side = 0, lift = 0): number[] => [
      b.x + b.dirX * along + perpX * side, bridgeDeckY(b, along) + lift, b.z + b.dirZ * along + perpZ * side,
    ];
    const segs = b.profile.length - 1;
    const railOff = b.width / 2 - 0.15;
    for (let j = 0; j < segs; j++) {
      const s0 = (j / segs - 0.5) * b.length, s1 = ((j + 1) / segs - 0.5) * b.length;
      soup.slab(at(s0, 0, -0.02), at(s1, 0, -0.02), b.width, 0.76, concrete);
      soup.slab(at(s0), at(s1), b.width - 0.8, 0.02, asphalt);
      for (const side of [1, -1]) {
        soup.slab(at(s0, side * railOff, 1.01), at(s1, side * railOff, 1.01), 0.14, 0.12, rail); // top rail
        soup.slab(at(s0, side * railOff, 0.3), at(s1, side * railOff, 0.3), 0.3, 0.3, concrete); // kerb
      }
    }
    for (const side of [1, -1]) {
      const posts = Math.max(2, Math.round(b.length / 3));
      for (let i = 0; i <= posts; i++) {
        const p = at((i / posts - 0.5) * b.length, side * railOff, 0.5);
        soup.box(p[0], p[1], p[2], 0.1, 0.9, 0.1, rail, rot);
      }
    }
    // Pylons where the deck is well above the ground/riverbed, roughly every 14 m.
    const piers = Math.max(1, Math.floor(b.length / 14));
    for (let i = 1; i < piers + 1; i++) {
      const t = (i / (piers + 1) - 0.5) * b.length;
      const c = at(t);
      const ground = island.heightAt(c[0], c[2]);
      if (c[1] - ground < 1.5) continue;
      for (const side of [1, -1]) {
        const ox = perpX * side * (b.width / 2 - 1), oz = perpZ * side * (b.width / 2 - 1);
        const top = c[1] - 0.78, bottom = Math.min(ground, 0) - 1;
        soup.box(c[0] + ox, (top + bottom) / 2, c[2] + oz, 0.9, top - bottom, 0.9, pylon, rot);
      }
      soup.box(c[0], c[1] - 1.0, c[2], b.width - 1, 0.5, 0.8, pylon, rot); // cap beam
    }
  }
  const mesh = new THREE.Mesh(soup.geometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true }));
  mesh.name = 'bridges';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- Buildings ----------
function buildBuildings(island: Island): THREE.Mesh | null {
  if (!island.buildings.length) return null;
  const soup = new BoxSoup();
  const kindOf = new Map(island.pois.map(p => [p.id, p.kind]));
  const glass = 0x2b3d4e, glassLit = 0x41607a, door = 0x3a2a1e, roofGrey = 0x55585c, terracotta = 0x9c4a32;
  island.buildings.forEach((b: Building, idx) => {
    const kind = kindOf.get(b.poi) ?? 'urban';
    const wall = new THREE.Color(b.color);
    const r = hash2(idx, 3, island.config.seed);
    const top = b.y + b.h;
    // Body (extends below ground to hide slope gaps).
    soup.box(b.x, (b.y - 1.5 + top) / 2, b.z, b.w, top - (b.y - 1.5), b.d, wall);
    // Roof cap / trim (top surface stays within 2 cm of the collision roof).
    const roofCol = kind === 'rural' ? terracotta : kind === 'coastal' ? 0x6f8f9a : roofGrey;
    soup.box(b.x, top - 0.11, b.z, b.w + 0.35, 0.25, b.d + 0.35, roofCol);
    soup.box(b.x, b.y + 0.25, b.z, b.w + 0.12, 0.5, b.d + 0.12, tint(b.color, 0.7)); // plinth
    if (kind === 'urban' && b.h > 8 && r > 0.4) {
      soup.box(b.x + b.w * 0.2, top + 0.4, b.z - b.d * 0.15, 1.6, 0.8, 1.2, 0x8a8d90); // roof unit
    }

    // Windows: horizontal strips per floor, broken into panes by pilasters.
    const floorH = kind === 'industrial' ? 4.5 : 3.2;
    const floors = kind === 'military' ? 1 : Math.max(1, Math.floor((b.h - 1.2) / floorH));
    const winH = kind === 'industrial' ? 0.9 : 1.15;
    const pil = tint(b.color, 0.85);
    const sides: { nx: number; nz: number; len: number }[] = [
      { nx: 0, nz: 1, len: b.w }, { nx: 0, nz: -1, len: b.w }, { nx: 1, nz: 0, len: b.d }, { nx: -1, nz: 0, len: b.d },
    ];
    for (const s of sides) {
      const half = (s.nx ? b.w : b.d) / 2;
      const ox = b.x + s.nx * (half + 0.03), oz = b.z + s.nz * (half + 0.03);
      const along = s.len - 1.6;
      if (along < 1) continue;
      for (let f = 0; f < floors; f++) {
        const y = kind === 'industrial' ? top - 1.6 - f * floorH : b.y + 1.5 + f * floorH + winH / 2;
        if (y + winH / 2 > top - 0.4) break;
        const lit = hash2(idx * 7 + f, s.nx * 3 + s.nz, 9) > 0.8 ? glassLit : glass;
        if (s.nz) soup.box(ox, y, oz, along, winH, 0.08, lit);
        else soup.box(ox, y, oz, 0.08, winH, along, lit);
      }
      // Pilasters (full height) split the strips into windows.
      const panes = Math.max(1, Math.round(along / 2.6));
      for (let i = 1; i < panes; i++) {
        const t = -along / 2 + (i * along) / panes;
        const h = top - b.y - 1;
        const cy = b.y + 0.5 + h / 2;
        if (s.nz) soup.box(b.x + t, cy, b.z + s.nz * (half + 0.06), 0.35, h, 0.1, pil);
        else soup.box(b.x + s.nx * (half + 0.06), cy, b.z + t, 0.1, h, 0.35, pil);
      }
    }
    // Door on the side facing the POI centre.
    const poi = island.pois.find(p => p.id === b.poi);
    const toX = poi ? poi.x - b.x : 0, toZ = poi ? poi.z - b.z : 1;
    const big = kind === 'industrial' || kind === 'military';
    const dw = big ? Math.min(4, b.w * 0.4) : 1.4, dh = big ? Math.min(4, b.h - 1) : 2.3;
    const doorCol = big ? 0x6a6d70 : door;
    if (Math.abs(toX) > Math.abs(toZ)) {
      const sx = Math.sign(toX) || 1;
      soup.box(b.x + sx * (b.w / 2 + 0.07), b.y + dh / 2, b.z, 0.12, dh, dw, doorCol);
    } else {
      const sz = Math.sign(toZ) || 1;
      soup.box(b.x, b.y + dh / 2, b.z + sz * (b.d / 2 + 0.07), dw, dh, 0.12, doorCol);
    }
  });
  const mesh = new THREE.Mesh(soup.geometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, flatShading: true }));
  mesh.name = 'buildings';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------- Instanced scatter (trees, rocks) ----------
interface ScatterSet { meshes: THREE.InstancedMesh[]; prefix: number[] }

/** Turns a model into one InstancedMesh per sub-mesh (baking local transforms into geometry). */
function instancedFrom(model: THREE.Object3D, max: number): THREE.InstancedMesh[] {
  const out: THREE.InstancedMesh[] = [];
  model.updateMatrixWorld(true);
  model.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const geo = m.geometry.clone().applyMatrix4(m.matrixWorld);
    const im = new THREE.InstancedMesh(geo, m.material, max);
    im.castShadow = true;
    im.receiveShadow = true;
    im.count = 0;
    out.push(im);
  });
  return out;
}

function fillScatter(meshes: THREE.InstancedMesh[], spots: { x: number; y: number; z: number; scale: number; rot: number; shade: number }[]): void {
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
  const up = new THREE.Vector3(0, 1, 0);
  for (const im of meshes) {
    spots.forEach((sp, i) => {
      q.setFromAxisAngle(up, sp.rot);
      p.set(sp.x, sp.y, sp.z);
      s.setScalar(sp.scale);
      m.compose(p, q, s);
      im.setMatrixAt(i, m);
      im.setColorAt(i, c.setScalar(sp.shade));
    });
    im.count = spots.length;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
  }
}

// ---------- Factory ----------
export const createWorldView: WorldViewFactory = (island: Island, assets: AssetManagerApi, quality: Quality): WorldViewApi => {
  const root = new THREE.Group();
  root.name = 'world';
  const uniforms = { uTime: { value: 0 } };
  const seed = island.config.seed;

  const sky = buildSky();
  root.add(sky);

  // Lights.
  const hemi = new THREE.HemisphereLight(0xd4e6f7, 0x6b6a4a, 1.25);
  root.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.6);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.05;
  root.add(sun, sun.target);

  const terrain = buildTerrain(island, quality);
  root.add(terrain);
  root.add(buildWater(island, uniforms));
  const roads = buildRoads(island);
  root.add(roads);
  const solidMeshes: THREE.Object3D[] = [terrain];
  const bridges = buildBridges(island);
  if (bridges) { root.add(bridges); solidMeshes.push(bridges); }
  const buildings = buildBuildings(island);
  if (buildings) { root.add(buildings); solidMeshes.push(buildings); }

  // Trees: two variants (conifer = the 'tree' asset, broadleaf = procedural extra unless 'tree' is a custom model).
  const allSpots = island.treeSpots(TREE_MAX + ROCK_COUNT);
  const treeSpots = allSpots.slice(0, TREE_MAX);
  const rockSpots = allSpots.slice(TREE_MAX);
  const customTree = assets.hasModel('tree');
  const variants = [assets.create('tree'), customTree ? assets.create('tree') : proceduralExtras.broadleaf()];
  const treeSets: ScatterSet[] = variants.map(() => ({ meshes: [], prefix: [] }));
  const perVariant: { x: number; y: number; z: number; scale: number; rot: number; shade: number }[][] = variants.map(() => []);
  const counts = variants.map(() => 0);
  treeSpots.forEach((t, i) => {
    const h = hash2(i, 77, seed);
    const v = t.y > 16 || h < 0.58 ? 0 : 1;
    perVariant[v].push({ x: t.x, y: t.y - 0.25, z: t.z, scale: t.scale, rot: hash2(i, 5, seed) * Math.PI * 2, shade: 0.82 + hash2(i, 9, seed) * 0.3 });
    counts[v]++;
    // prefix[i] = how many instances of each variant come from the first i+1 spots
    treeSets.forEach((set, vi) => set.prefix.push(counts[vi]));
  });
  variants.forEach((model, vi) => {
    const meshes = instancedFrom(model, Math.max(1, perVariant[vi].length));
    fillScatter(meshes, perVariant[vi]);
    treeSets[vi].meshes = meshes;
    for (const im of meshes) { im.name = `trees-${vi}`; root.add(im); }
  });

  // Rocks.
  const rockModel = assets.create('rock');
  const rockMeshes = instancedFrom(rockModel, Math.max(1, rockSpots.length));
  fillScatter(rockMeshes, rockSpots.map((r, i) => ({
    x: r.x, y: r.y - 0.3, z: r.z, scale: 0.6 + hash2(i, 41, seed) * 1.7, rot: hash2(i, 43, seed) * Math.PI * 2, shade: 0.85 + hash2(i, 47, seed) * 0.25,
  })));
  for (const im of rockMeshes) { im.name = 'rocks'; root.add(im); }

  // Shadow-camera follow with texel snapping to avoid shimmering.
  const lightBasis = new THREE.Matrix4().lookAt(new THREE.Vector3(), SUN_DIR.clone().negate(), new THREE.Vector3(0, 1, 0));
  const lightBasisInv = lightBasis.clone().invert();
  const tmp = new THREE.Vector3();
  let shadowTexel = 0.1;

  function applyQuality(q: Quality): void {
    quality = q;
    const n = TREE_COUNT[q];
    treeSets.forEach(set => {
      const c = set.prefix[Math.min(n, set.prefix.length) - 1] ?? 0;
      for (const im of set.meshes) im.count = c;
    });
    const sh = SHADOW[q];
    if (!sh) {
      sun.castShadow = false;
    } else {
      sun.castShadow = true;
      if (sun.shadow.mapSize.x !== sh.size) {
        sun.shadow.mapSize.set(sh.size, sh.size);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      const cam = sun.shadow.camera;
      cam.left = -sh.extent; cam.right = sh.extent; cam.top = sh.extent; cam.bottom = -sh.extent;
      cam.near = 1; cam.far = 600;
      cam.updateProjectionMatrix();
      shadowTexel = (sh.extent * 2) / sh.size;
    }
  }
  applyQuality(quality);

  function update(dt: number, cameraPosition: THREE.Vector3): void {
    uniforms.uTime.value += dt;
    sky.position.copy(cameraPosition);
    // Snap the shadow centre to whole shadow-map texels in light space.
    tmp.copy(cameraPosition).applyMatrix4(lightBasisInv);
    tmp.x = Math.round(tmp.x / shadowTexel) * shadowTexel;
    tmp.y = Math.round(tmp.y / shadowTexel) * shadowTexel;
    tmp.applyMatrix4(lightBasis);
    sun.target.position.copy(tmp);
    sun.position.copy(tmp).addScaledVector(SUN_DIR, 300);
    sun.target.updateMatrixWorld();
  }
  update(0, new THREE.Vector3(0, 20, 0));

  return {
    root,
    update,
    solidMeshes,
    setQuality: applyQuality,
  };
};
