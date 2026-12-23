/**
 * Trees (conifer, broadleaf, birch), rocks, bushes and grass tufts. Trees and rocks are instanced per map tile
 * and swap to simple far versions; undergrowth is only drawn near the camera.
 */
import * as THREE from 'three';
import type { AssetManagerApi, Quality } from '../types';
import type { Island } from '../../../shared/src/island';
import { PROP_ROCK_COUNT, PROP_TREE_COUNT, PROP_TREE_MAX, treeSpecies, type TreeSpecies } from '../../../shared/src/colliders';
import { hash2 } from '../../../shared/src/rng';
import { Soup } from './geom';
import { groundWeights, slopeAt } from './terrain';
import { h2, leafTexture, surface } from './textures';

interface Spot { x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number; tiltX: number; tiltZ: number; r: number; g: number; b: number }
interface Part { geo: THREE.BufferGeometry; mat: THREE.Material; shadow: boolean }

const TILE = 125;
/** Switch to the far version of trees beyond this many metres (from the tile's edge). */
const TREE_NEAR: Record<Quality, number> = { low: 40, medium: 70, high: 110 };
const UNDER_DIST: Record<Quality, number> = { low: 45, medium: 75, high: 110 };
const UNDER_DENSITY: Record<Quality, number> = { low: 0.35, medium: 0.7, high: 1 };

// ---------- Models ----------

/** Leaf cards: quads scattered over ellipsoid blobs, normals pointing out of the crown for soft shading. */
function cards(blobs: [number, number, number, number, number][], perBlob: number, size: number, seed: number, droop = 0): THREE.BufferGeometry {
  const s = new Soup().color(0xffffff);
  const normals: number[] = [];
  let k = 0;
  for (const [bx, by, bz, rh, rv] of blobs) for (let i = 0; i < perBlob; i++, k++) {
    const a = h2(k, 1, seed) * Math.PI * 2, cy = h2(k, 2, seed) * 2 - 1, q = Math.sqrt(1 - cy * cy), R = 0.55 + 0.35 * h2(k, 3, seed);
    const o = new THREE.Vector3(Math.cos(a) * q * rh * R, cy * rv * R, Math.sin(a) * q * rh * R);
    const c = o.clone().add(new THREE.Vector3(bx, by, bz));
    const rot = new THREE.Euler((h2(k, 4, seed) - 0.5) * 1.3 - droop, h2(k, 5, seed) * Math.PI, (h2(k, 6, seed) - 0.5) * 1.3);
    const u = new THREE.Vector3(1, 0, 0).applyEuler(rot), v = new THREE.Vector3(0, 1, 0).applyEuler(rot), w = (size * (0.8 + 0.5 * h2(k, 7, seed))) / 2;
    const p = (su: number, sv: number): [number, number, number] => [c.x + (u.x * su + v.x * sv) * w, c.y + (u.y * su + v.y * sv) * w, c.z + (u.z * su + v.z * sv) * w];
    // Darker toward the inside and underside of the crown.
    s.color(new THREE.Color().setScalar(0.62 + 0.38 * Math.min(1, Math.max(0, (cy + 1) / 2 * 0.7 + R * 0.4))));
    s.quad(p(-1, -1), p(1, -1), p(1, 1), p(-1, 1), [[0, 0], [1, 0], [1, 1], [0, 1]]);
    const n = o.setY(o.y + rv * 0.5).normalize();
    for (let j = 0; j < 4; j++) normals.push(n.x, n.y, n.z);
  }
  const g = s.geometry();
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return g;
}

/** A tapered limb between two points. */
function limb(s: Soup, a: [number, number, number], b: [number, number, number], r0: number, r1: number, n = 7): void {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), len = d.length();
  d.normalize();
  const u = new THREE.Vector3(0, 0, 1).cross(d).lengthSq() > 0.01 ? new THREE.Vector3(0, 0, 1).cross(d).normalize() : new THREE.Vector3(1, 0, 0);
  const v = d.clone().cross(u);
  const p = (P: THREE.Vector3, t: number, r: number): [number, number, number] => {
    const c = Math.cos(t) * r, q = Math.sin(t) * r;
    return [P.x + u.x * c + v.x * q, P.y + u.y * c + v.y * q, P.z + u.z * c + v.z * q];
  };
  for (let i = 0; i < n; i++) {
    const t0 = (i / n) * Math.PI * 2, t1 = ((i + 1) / n) * Math.PI * 2;
    s.quad(p(A, t0, r0), p(A, t1, r0), p(B, t1, r1), p(B, t0, r1), [[i / n, 0], [(i + 1) / n, 0], [(i + 1) / n, len], [i / n, len]]);
  }
}

const leafMats = new Map<string, THREE.MeshStandardMaterial>();
function leafMat(kind: Parameters<typeof leafTexture>[0], color: number): THREE.MeshStandardMaterial {
  const key = `${kind}:${color}`;
  let m = leafMats.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ map: leafTexture(kind), color, alphaTest: 0.42, side: THREE.DoubleSide, vertexColors: true, roughness: 0.9 });
    // Cards are lit by their crown normal on both sides (no back-face flip), or half of them would go black.
    m.onBeforeCompile = sh => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
    };
    leafMats.set(key, m);
  }
  return m;
}

/** Near and far models per species, 1 unit = 1 m at scale 1, base at the origin. */
function treeModels(): Record<TreeSpecies, { near: Part[]; far: Part[] }> {
  const wood = (tex: string, color: number) => new THREE.MeshStandardMaterial({ map: surface(tex), color, vertexColors: true, roughness: 0.95 });
  const bark = wood('bark', 0x8a6a4c), white = wood('birch', 0xffffff);
  const solidLeaf = (color: number) => new THREE.MeshStandardMaterial({ color, vertexColors: true, roughness: 1, flatShading: true });

  // Broadleaf: a short trunk forking into three, under a wide lobed crown.
  const oak = new Soup().color(0xffffff);
  limb(oak, [0, -0.4, 0], [0.05, 1.5, 0], 0.34, 0.24, 9);
  const forks: [number, number, number][] = [[1.15, 3.5, 0.35], [-0.85, 3.7, 0.75], [-0.15, 4.0, -1.05]];
  for (const f of forks) { limb(oak, [0.05, 1.4, 0], f, 0.2, 0.09); limb(oak, [f[0] * 0.7, 2.9, f[2] * 0.7], [f[0] * 1.8, 4.2, f[2] * 1.7], 0.09, 0.03, 5); }
  const crown: [number, number, number, number, number][] = [
    [0, 4.9, 0, 1.7, 1.3], [1.5, 4.2, 0.5, 1.4, 1.05], [-1.3, 4.3, 0.95, 1.4, 1.05], [-0.2, 4.35, -1.5, 1.4, 1.05], [0.2, 5.8, 0.1, 1.1, 0.8],
  ];
  // Birch: a slim leaning pair of white stems with small airy crowns.
  const birch = new Soup().color(0xffffff);
  limb(birch, [0, -0.4, 0], [0.12, 3.4, 0.05], 0.13, 0.09, 8); limb(birch, [0.12, 3.4, 0.05], [0.3, 6.6, 0.1], 0.09, 0.03, 6);
  for (let i = 0; i < 6; i++) {
    const a = i * 2.4, y = 2.9 + i * 0.55;
    limb(birch, [0.12, y, 0.05], [0.12 + Math.cos(a) * 0.95, y + 0.75, Math.sin(a) * 0.95], 0.035, 0.012, 4);
  }
  const airy: [number, number, number, number, number][] = [[0.2, 4.2, 0.1, 1.05, 0.9], [0.25, 5.4, 0.1, 0.95, 0.9], [0.3, 6.5, 0.1, 0.65, 0.75], [0.75, 4.7, 0.5, 0.6, 0.5], [-0.45, 4.9, -0.3, 0.6, 0.5]];
  // Conifer: six drooping tiers of needle cards round a straight trunk.
  const pine = new Soup().color(0xffffff);
  limb(pine, [0, -0.4, 0], [0, 7.8, 0], 0.24, 0.03, 8);
  const needles = new Soup();
  for (let t = 0; t < 7; t++) {
    const y = 1.7 + t * 0.95, R = 2.15 * (1 - t / 7.6), n = 9;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + t * 0.7 + (h2(i, t, 5) - 0.5) * 0.3, w = R * 0.62, c = Math.cos(a), q = Math.sin(a);
      needles.color(new THREE.Color().setScalar(0.62 + 0.38 * (t / 6)));
      const p = (r: number, side: number, yy: number): [number, number, number] => [c * r - q * side, yy, q * r + c * side];
      needles.quad(p(0, -w * 0.45, y + 0.75), p(R, -w * 0.8, y - 0.28), p(R, w * 0.8, y - 0.28), p(0, w * 0.45, y + 0.75), [[0.1, 0.5], [0.95, 0.1], [0.95, 0.9], [0.1, 0.6]]);
    }
  }
  const needleGeo = needles.geometry(), np = needleGeo.getAttribute('position'), nv = needleGeo.getAttribute('normal');
  for (let i = 0; i < np.count; i++) {
    const v = new THREE.Vector3(np.getX(i), 1.1, np.getZ(i)).normalize();
    nv.setXYZ(i, v.x, v.y, v.z);
  }
  const blobFar = (blobs: [number, number, number, number, number][], grow = 1.05) => {
    const s = new Soup();
    for (const [x, y, z, rh, rv] of blobs) {
      const g = new THREE.IcosahedronGeometry(1, 0), p = g.getAttribute('position');
      for (let i = 0; i < p.count; i += 3) {
        const v = (k: number): [number, number, number] => [x + p.getX(k) * rh * grow, y + p.getY(k) * rv * grow, z + p.getZ(k) * rh * grow];
        s.color(new THREE.Color().setScalar(0.7 + 0.25 * Math.max(0, p.getY(i))));
        s.quad(v(i), v(i + 1), v(i + 2), v(i));
      }
    }
    return s.geometry();
  };
  const cone = new Soup().color(0xdddddd);
  for (let t = 0; t < 3; t++) cone.cylinder(0, 1.3 + t * 2.1, 4.1 + t * 2.1, 0, 1.95 - t * 0.55, 0.02, 7, false);
  const stem = (r: number, h: number) => new Soup().color(0xffffff);
  const farTrunk = (r: number, h: number) => { const s = stem(r, h); s.cylinder(0, -0.4, h, 0, r, r * 0.7, 5, false); return s.geometry(); };
  return {
    broadleaf: {
      near: [{ geo: oak.geometry(), mat: bark, shadow: true }, { geo: cards(crown, 17, 1.75, 7), mat: leafMat('broad', 0x86a548), shadow: true }],
      far: [{ geo: farTrunk(0.28, 3.4), mat: bark, shadow: false }, { geo: blobFar(crown), mat: solidLeaf(0x5f7f35), shadow: true }],
    },
    birch: {
      near: [{ geo: birch.geometry(), mat: white, shadow: true }, { geo: cards(airy, 11, 1.15, 13), mat: leafMat('birch', 0xb4c25a), shadow: true }],
      far: [{ geo: farTrunk(0.12, 4.4), mat: white, shadow: false }, { geo: blobFar(airy, 0.95), mat: solidLeaf(0x8a9c45), shadow: true }],
    },
    conifer: {
      near: [{ geo: pine.geometry(), mat: bark, shadow: true }, { geo: needleGeo, mat: leafMat('needle', 0x7fa468), shadow: true }],
      far: [{ geo: farTrunk(0.2, 1.8), mat: bark, shadow: false }, { geo: cone.geometry(), mat: solidLeaf(0x4d7544), shadow: true }],
    },
  };
}

/** Three rock shapes inside the shared collider's envelope (radius ~1 m, 0.45 m centre, ~1.1 m tall). */
function rockModels(assets: AssetManagerApi): Part[][] {
  const mat = new THREE.MeshStandardMaterial({ map: surface('cliff'), color: 0xb0aa9e, vertexColors: true, roughness: 0.95, flatShading: true });
  const lump = (seed: number, jag: number, squash: number): THREE.BufferGeometry => {
    const s = new Soup(), g = new THREE.IcosahedronGeometry(1, 2), p = g.getAttribute('position');
    const at = (i: number): [number, number, number] => {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), q = (v: number) => Math.round(v * 40);
      const f = 1 - jag * h2(q(x), q(y) * 57 + q(z), seed);
      return [x * f, 0.45 + Math.max(-0.75, y * f * squash), z * f];
    };
    for (let i = 0; i < p.count; i += 3) {
      const a = at(i), b = at(i + 1), c = at(i + 2);
      s.color(new THREE.Color().setScalar(0.72 + 0.3 * h2(i, 2, seed) + (a[1] > 0.7 ? 0.08 : 0)));
      s.quad(a, b, c, a, [[a[0] + a[2], a[1] * 2], [b[0] + b[2], b[1] * 2], [c[0] + c[2], c[1] * 2], [a[0] + a[2], a[1] * 2]]);
    }
    return s.geometry();
  };
  const boulder: Part[] = [];
  if (assets.hasModel('rock')) {
    const model = assets.create('rock');
    model.updateMatrixWorld(true);
    model.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) boulder.push({ geo: m.geometry.clone().applyMatrix4(m.matrixWorld), mat: m.material as THREE.Material, shadow: true }); });
  }
  if (!boulder.length) boulder.push({ geo: lump(3, 0.2, 0.66), mat, shadow: true });
  // Layered slabs stepping back, each a little turned.
  const slabs = new Soup();
  for (let i = 0; i < 4; i++) {
    const w = 1.75 - i * 0.28, y = -0.25 + i * 0.33, o = (h2(i, 9, 4) - 0.5) * 0.25;
    slabs.color(new THREE.Color().setScalar(0.72 + 0.09 * i));
    const t = y + 0.33;
    slabs.prism(-w / 2 + o, w / 2 + o, -w * 0.42, w * 0.42 + o, [t, t + 0.04, t, t - 0.05], [y, y, y, y]);
  }
  // A cluster of three smaller stones.
  const cluster = new Soup();
  ([[-0.35, 0.2, 0.62], [0.45, -0.25, 0.5], [0.3, 0.55, 0.36]] as const).forEach(([x, z, r], k) => {
    const g = new THREE.DodecahedronGeometry(r, 0), p = g.getAttribute('position');
    for (let i = 0; i < p.count; i += 3) {
      const v = (j: number): [number, number, number] => [x + p.getX(j), r * 0.55 + p.getY(j) * 0.95, z + p.getZ(j)];
      cluster.color(new THREE.Color().setScalar(0.75 + 0.25 * h2(i, k, 8)));
      cluster.quad(v(i), v(i + 1), v(i + 2), v(i), [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0]]);
    }
  });
  return [boulder, [{ geo: slabs.geometry(), mat, shadow: true }], [{ geo: cluster.geometry(), mat, shadow: true }], [{ geo: lump(11, 0.34, 0.8), mat, shadow: true }]];
}

// ---------- Tiled instancing ----------

interface Tile { x: number; z: number; y: number; near: THREE.InstancedMesh[]; far: THREE.InstancedMesh[]; prefix: number[] }

const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), S = new THREE.Vector3(), C = new THREE.Color();

function instances(parts: Part[], spots: Spot[], name: string): THREE.InstancedMesh[] {
  return parts.map(part => {
    const im = new THREE.InstancedMesh(part.geo, part.mat, spots.length);
    spots.forEach((s, i) => {
      M.compose(P.set(s.x, s.y, s.z), Q.setFromEuler(E.set(s.tiltX, s.rot, s.tiltZ)), S.set(s.sx, s.sy, s.sz));
      im.setMatrixAt(i, M);
      im.setColorAt(i, C.setRGB(s.r, s.g, s.b));
    });
    im.castShadow = part.shadow;
    im.receiveShadow = true;
    im.name = name;
    im.computeBoundingSphere();
    return im;
  });
}

export interface Foliage {
  group: THREE.Group;
  update(camera: THREE.Vector3): void;
  setQuality(q: Quality): void;
}

export function buildFoliage(island: Island, assets: AssetManagerApi, initial: Quality): Foliage {
  const group = new THREE.Group();
  group.name = 'foliage';
  let quality = initial;
  const seed = island.config.seed;
  const all = island.treeSpots(PROP_TREE_MAX + PROP_ROCK_COUNT);
  const tileKey = (x: number, z: number) => `${Math.floor(x / TILE)},${Math.floor(z / TILE)}`;
  const tiles: Tile[] = [];
  const addTiles = (models: { near: Part[]; far: Part[] }, spots: { at: Spot; index: number }[], name: string) => {
    const cells = new Map<string, { at: Spot; index: number }[]>();
    for (const s of spots) { const k = tileKey(s.at.x, s.at.z); const c = cells.get(k); if (c) c.push(s); else cells.set(k, [s]); }
    for (const list of cells.values()) {
      const at = list.map(l => l.at);
      const near = instances(models.near, at, name), far = models.far === models.near ? near : instances(models.far, at, `${name}-far`);
      group.add(...near); if (far !== near) group.add(...far);
      const cx = Math.floor(at[0].x / TILE) * TILE + TILE / 2, cz = Math.floor(at[0].z / TILE) * TILE + TILE / 2;
      tiles.push({ x: cx, y: at[0].y, z: cz, near, far, prefix: list.map(l => l.index) });
    }
  };

  const models = treeModels();
  const bySpecies: Record<TreeSpecies, { at: Spot; index: number }[]> = { conifer: [], broadleaf: [], birch: [] };
  all.slice(0, PROP_TREE_MAX).forEach((t, i) => {
    const h = (k: number) => hash2(i, k, seed), shade = 0.8 + h(9) * 0.36, warm = (h(10) - 0.5) * 0.24;
    const at: Spot = {
      x: t.x, y: t.y - 0.25, z: t.z, sx: t.scale, sy: t.scale * (0.88 + h(11) * 0.3), sz: t.scale, rot: h(5) * Math.PI * 2,
      tiltX: (h(12) - 0.5) * 0.08, tiltZ: (h(13) - 0.5) * 0.08, r: shade * (1 + warm), g: shade, b: shade * (1 - warm),
    };
    bySpecies[treeSpecies(i, t.y, seed)].push({ at, index: i });
  });
  for (const sp of Object.keys(bySpecies) as TreeSpecies[]) addTiles(models[sp], bySpecies[sp], `trees:${sp}`);

  const rocks = rockModels(assets), byRock: { at: Spot; index: number }[][] = rocks.map(() => []);
  all.slice(PROP_TREE_MAX).forEach((r, i) => {
    const h = (k: number) => hash2(i, k, seed), s = 0.6 + h(41) * 1.7, shade = 0.78 + h(47) * 0.34, warm = (h(48) - 0.4) * 0.16;
    byRock[Math.floor(h(49) * rocks.length) % rocks.length].push({ index: -1, at: {
      x: r.x, y: r.y - 0.3, z: r.z, sx: s, sy: s, sz: s, rot: h(43) * Math.PI * 2, tiltX: (h(44) - 0.5) * 0.2, tiltZ: (h(45) - 0.5) * 0.2,
      r: shade * (1 + warm), g: shade, b: shade * (1 - warm),
    } });
  });
  rocks.forEach((parts, i) => addTiles({ near: parts, far: parts }, byRock[i], `rocks:${i}`));

  // ---------- Undergrowth: rebuilt around the camera from a deterministic grid ----------
  const bushGeo = cards([[0, 0.45, 0, 0.75, 0.5], [0.55, 0.35, 0.3, 0.5, 0.38], [-0.45, 0.32, -0.35, 0.5, 0.36]], 7, 0.95, 21);
  const tuft = new Soup().color(0xffffff);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI, c = Math.cos(a) * 0.5, s = Math.sin(a) * 0.5;
    tuft.quad([-c, -0.03, -s], [c, -0.03, s], [c, 0.62, s], [-c, 0.62, -s], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
  const tuftGeo = tuft.geometry(), nn = tuftGeo.getAttribute('normal');
  for (let i = 0; i < nn.count; i++) nn.setXYZ(i, 0, 1, 0);
  const TUFT_MAX = 7000, BUSH_MAX = 900;
  const under = [
    { im: new THREE.InstancedMesh(tuftGeo, leafMat('tuft', 0xa3b45c), TUFT_MAX), max: TUFT_MAX },
    { im: new THREE.InstancedMesh(bushGeo, leafMat('bush', 0x7f9a48), BUSH_MAX), max: BUSH_MAX },
  ];
  under.forEach(({ im }, i) => {
    im.name = i ? 'bushes' : 'grass';
    im.frustumCulled = false;
    im.receiveShadow = true;
    im.castShadow = i === 1;
    im.count = 0;
    im.setColorAt(0, C.setRGB(1, 1, 1));
    group.add(im);
  });

  /** One 10 m patch of undergrowth: matrices and colours, generated once. */
  interface Patch { m: Float32Array[]; c: Float32Array[] }
  const PATCH = 10, patches = new Map<string, Patch>();
  const blocked = (x: number, z: number) => island.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + 0.4 && Math.abs(z - b.z) < b.d / 2 + 0.4)
    || island.roads.some(r => {
      const dx = r.b.x - r.a.x, dz = r.b.z - r.a.z, L2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((x - r.a.x) * dx + (z - r.a.z) * dz) / L2));
      return Math.hypot(x - r.a.x - dx * t, z - r.a.z - dz * t) < r.width / 2 + 1.2;
    });
  const patchAt = (pi: number, pj: number): Patch => {
    const key = `${pi},${pj}`;
    let p = patches.get(key);
    if (p) return p;
    const m: number[][] = [[], []], c: number[][] = [[], []];
    const lush = hash2(pi >> 1, pj >> 1, seed + 5);
    for (let k = 0; k < 34; k++) {
      const h = (q: number) => hash2(pi * 71 + k, pj * 53 + q, seed + 900);
      const bush = k < 3;
      if (bush ? h(0) > 0.25 + lush * 0.3 : h(0) > 0.35 + lush * 0.65) continue;
      const x = (pi + h(1)) * PATCH, z = (pj + h(2)) * PATCH;
      if (Math.abs(x) > island.half - 2 || Math.abs(z) > island.half - 2) continue;
      const y = island.heightAt(x, z);
      if (y < 1.9 || y > 40) continue;
      const w = groundWeights(island, x, z, y, slopeAt(island, x, z));
      if (w.grass < (bush ? 0.45 : 0.4) || blocked(x, z)) continue;
      const s = bush ? 0.7 + h(3) * 0.9 : 0.7 + h(3) * 0.8, shade = 0.75 + h(4) * 0.4;
      M.compose(P.set(x, y - 0.03, z), Q.setFromEuler(E.set(0, h(5) * 6.283, 0)), S.set(s, s * (0.8 + h(6) * 0.5), s));
      m[+bush].push(...M.elements);
      c[+bush].push(shade * (0.95 + h(7) * 0.25), shade, shade * 0.8);
    }
    p = { m: m.map(a => new Float32Array(a)), c: c.map(a => new Float32Array(a)) };
    if (patches.size > 1600) for (const k of patches.keys()) { patches.delete(k); if (patches.size <= 1200) break; }
    patches.set(key, p);
    return p;
  };
  let lastX = Infinity, lastZ = Infinity;
  const fillUnder = (cam: THREE.Vector3) => {
    const R = UNDER_DIST[quality], keep = UNDER_DENSITY[quality], n = Math.ceil(R / PATCH);
    const ci = Math.floor(cam.x / PATCH), cj = Math.floor(cam.z / PATCH), count = [0, 0];
    const high = cam.y - island.heightAt(cam.x, cam.z) > 90;
    if (!high) for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      const d = Math.hypot(i, j) * PATCH;
      if (d > R) continue;
      const p = patchAt(ci + i, cj + j);
      // Thin out with distance.
      const share = keep * (d < R * 0.45 ? 1 : 0.5);
      under.forEach(({ im, max }, u) => {
        const total = p.m[u].length / 16, take = Math.min(Math.ceil(total * share), max - count[u]);
        if (take <= 0) return;
        im.instanceMatrix.array.set(p.m[u].subarray(0, take * 16), count[u] * 16);
        im.instanceColor!.array.set(p.c[u].subarray(0, take * 3), count[u] * 3);
        count[u] += take;
      });
    }
    under.forEach(({ im }, u) => { im.count = count[u]; im.instanceMatrix.needsUpdate = true; im.instanceColor!.needsUpdate = true; });
  };

  const cam = new THREE.Vector3();
  const update = (camera: THREE.Vector3, force = false) => {
    cam.copy(camera);
    if (!force && Math.hypot(cam.x - lastX, cam.z - lastZ) < 8) return;
    lastX = cam.x; lastZ = cam.z;
    const near = TREE_NEAR[quality] + TILE * 0.5;
    for (const t of tiles) {
      const close = Math.max(Math.abs(t.x - cam.x), Math.abs(t.z - cam.z)) < near && Math.abs(cam.y - t.y) < 160;
      if (t.near === t.far) continue;
      for (const im of t.near) im.visible = close;
      for (const im of t.far) im.visible = !close;
    }
    fillUnder(cam);
  };
  const setQuality = (q: Quality) => {
    quality = q;
    const limit = PROP_TREE_COUNT[q];
    for (const t of tiles) {
      // Spots are in index order, so the visible ones are a prefix.
      let n = 0;
      while (n < t.prefix.length && t.prefix[n] < limit) n++;
      for (const im of [...t.near, ...t.far]) im.count = n;
    }
    update(cam, true);
  };
  setQuality(initial);
  return { group, update: c => update(c), setQuality };
}
