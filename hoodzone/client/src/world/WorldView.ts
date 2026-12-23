/**
 * Renders Kestrel Isle from the shared deterministic Island: terrain, ocean, roads, bridges,
 * buildings, props, foliage, sky and lighting. Built for few draw calls (merged geometry and
 * InstancedMesh everywhere). Parts: terrain.ts, buildings.ts, propsView.ts, foliage.ts, textures.ts.
 *
 * Expects from main.ts: `renderer.shadowMap.enabled = true` (PCFShadowMap: soft-filtered in current three.js),
 * `installEnvironment(renderer, scene)` for reflections, `scene.fog = new THREE.Fog(0xbcd6e8, 180, 950)`, camera far >= ~1000.
 */
import * as THREE from 'three';
import type { AssetManagerApi, Quality, WorldViewApi, WorldViewFactory } from '../types';
import { bridgeDeckY, type Island } from '../../../shared/src/island';
import { buildStructures } from './buildings';
import { buildFoliage } from './foliage';
import { buildProps } from './propsView';
import { buildRoads, buildTerrain } from './terrain';

const SKY_HORIZON = 0xbcd6e8;
const SKY_ZENITH = 0x5b8fd0;
const SUN_DIR = new THREE.Vector3(0.42, 0.78, 0.46).normalize();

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
/** Gradient dome with drifting clouds and a sun disc (all in one shader). */
function buildSky(uniforms: { uTime: { value: number } }): THREE.Group {
  const group = new THREE.Group();
  group.name = 'sky';
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, fog: false, depthWrite: false, depthTest: false,
    uniforms: {
      uTime: uniforms.uTime, uSun: { value: SUN_DIR },
      uHorizon: { value: new THREE.Color(SKY_HORIZON) }, uZenith: { value: new THREE.Color(SKY_ZENITH) },
      uFog: { value: new THREE.Color(SKY_HORIZON).convertLinearToSRGB() },
    },
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      varying vec3 vDir; uniform float uTime; uniform vec3 uSun, uHorizon, uZenith, uFog;
      float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; } return v; }
      void main() {
        vec3 d = normalize(vDir);
        float up = max(d.y, 0.0);
        vec3 col = mix(uHorizon, uZenith, pow(up, 0.55));
        float s = max(dot(d, uSun), 0.0);
        col += vec3(1.0, 0.82, 0.55) * (pow(s, 24.0) * 0.12 + pow(s, 420.0) * 0.6);
        if (d.y > 0.015) {
          vec2 p = d.xz / (d.y + 0.12) * 1.15 + uTime * 0.004;
          float n = fbm(p), lit = fbm(p + uSun.xz * 0.22);
          float cover = smoothstep(0.5, 0.76, n) * smoothstep(0.04, 0.24, d.y);
          col = mix(col, mix(vec3(0.72, 0.77, 0.84), vec3(1.0, 0.985, 0.95), clamp(0.75 + (n - lit) * 3.0, 0.0, 1.0)), cover * 0.88);
        }
        col = mix(col, vec3(1.25, 1.15, 0.95), smoothstep(0.9993, 0.9997, s));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #ifdef TONE_MAPPING
          // Fog is added after tone mapping, so match its final colour here or the horizon shows a seam.
          gl_FragColor.rgb = mix(uFog, gl_FragColor.rgb, smoothstep(-0.01, 0.17, d.y));
        #endif
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 16), mat);
  dome.renderOrder = -1000;
  dome.frustumCulled = false;
  group.add(dome);
  return group;
}

/** Sky reflections for glass, metal and vehicle paint. Call once with the renderer; sets `scene.environment`. */
export function installEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene): void {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = new THREE.Scene();
  env.add(buildSky({ uTime: { value: 0 } }));
  // Below the horizon: ground colour, so undersides do not reflect sky.
  const ground = new THREE.Mesh(new THREE.CircleGeometry(300, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5c6146 }));
  ground.position.y = -8;
  env.add(ground);
  scene.environment = pmrem.fromScene(env, 0, 0.1, 1000).texture;
  scene.environmentIntensity = 0.38;
  pmrem.dispose();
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

// ---------- Factory ----------
export const createWorldView: WorldViewFactory = (island: Island, assets: AssetManagerApi, quality: Quality): WorldViewApi => {
  const root = new THREE.Group();
  root.name = 'world';
  const uniforms = { uTime: { value: 0 } };

  const sky = buildSky(uniforms);
  root.add(sky);

  // Lights.
  const hemi = new THREE.HemisphereLight(0xd4e6f7, 0xb0a996, 0.95);
  root.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.6);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.05;
  root.add(sun, sun.target);

  const terrain = buildTerrain(island, quality);
  root.add(terrain);
  root.add(buildWater(island, uniforms));
  root.add(buildRoads(island));
  const solidMeshes: THREE.Object3D[] = [terrain];
  const bridges = buildBridges(island);
  if (bridges) { root.add(bridges); solidMeshes.push(bridges); }
  const buildings = buildStructures(island);
  root.add(buildings.group);
  const props = buildProps(island);
  root.add(props.group);
  solidMeshes.push(...buildings.meshes, ...props.meshes);
  const foliage = buildFoliage(island, assets, quality);
  root.add(foliage.group);

  // Shadow-camera follow with texel snapping to avoid shimmering.
  const lightBasis = new THREE.Matrix4().lookAt(new THREE.Vector3(), SUN_DIR.clone().negate(), new THREE.Vector3(0, 1, 0));
  const lightBasisInv = lightBasis.clone().invert();
  const tmp = new THREE.Vector3();
  let shadowTexel = 0.1;

  function applyQuality(q: Quality): void {
    quality = q;
    foliage.setQuality(q);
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
    foliage.update(cameraPosition);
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
