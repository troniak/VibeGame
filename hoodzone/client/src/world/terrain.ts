/** Ground: terrain splatted with tiled grass, dirt, cliff, sand and concrete; textured roads with kerbs and paint. */
import * as THREE from 'three';
import type { Quality } from '../types';
import type { Island } from '../../../shared/src/island';
import { fbm } from '../../../shared/src/rng';
import { Soup } from './geom';
import { surface, TEXTURE_METRES } from './textures';

const TERRAIN_SPACING: Record<Quality, number> = { low: 4, medium: 3, high: 2.5 };
const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export interface GroundWeights { grass: number; dirt: number; cliff: number; sand: number; slab: number }

/** What the ground is made of at (x, z): used by the terrain shader's vertex weights, foliage and footsteps. */
export function groundWeights(island: Island, x: number, z: number, y = island.heightAt(x, z), slope = slopeAt(island, x, z)): GroundWeights {
  const k = island.size / 1000, seed = island.config.seed;
  const w: GroundWeights = { grass: 1, dirt: 0, cliff: 0, sand: 0, slab: 0 };
  const mix = (key: keyof GroundWeights, t: number) => {
    for (const q of Object.keys(w) as (keyof GroundWeights)[]) w[q] *= 1 - t;
    w[key] += t;
  };
  mix('dirt', sm(0.6, 0.72, fbm(x / (26 * k), z / (26 * k), seed + 303, 3)));
  for (const poi of island.pois) {
    const d = Math.hypot(x - poi.x, z - poi.z), R = poi.radius;
    if (d > R * 1.12) continue;
    const paved = poi.kind === 'urban' ? 0.94 : poi.kind === 'industrial' || poi.kind === 'military' ? 0.8 : 0;
    // A ragged edge: the plaza breaks up into dirt and grass.
    const edge = sm(1.06, 0.84, d / R + (fbm(x / 9, z / 9, seed + 77, 2) - 0.5) * 0.22);
    mix('dirt', edge * (paved ? 0.85 : 0.5));
    if (paved) mix('slab', sm(0.35, 0.6, edge) * paved);
  }
  mix('sand', sm(2.2, 1.4, y));
  if (y > 0) mix('cliff', sm(0.13, 0.27, slope));
  mix('cliff', sm(34, 44, y) * 0.8);
  return w;
}

/** 1 - normal.y of the ground at (x, z). */
export function slopeAt(island: Island, x: number, z: number): number {
  const e = 1.5;
  const dx = (island.heightAt(x + e, z) - island.heightAt(x - e, z)) / (2 * e), dz = (island.heightAt(x, z + e) - island.heightAt(x, z - e)) / (2 * e);
  return 1 - 1 / Math.sqrt(1 + dx * dx + dz * dz);
}

export function buildTerrain(island: Island, quality: Quality): THREE.Mesh {
  const size = island.size;
  const seg = Math.min(640, Math.round(size / TERRAIN_SPACING[quality]));
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) p.setY(i, island.heightAt(p.getX(i), p.getZ(i)));
  geo.computeVertexNormals();
  const n = geo.getAttribute('normal') as THREE.BufferAttribute;
  const seed = island.config.seed, k = size / 1000;
  const meadow = new THREE.Color(0xa3b862), grass = new THREE.Color(0x84a84e), forest = new THREE.Color(0x5b8440);
  const wet = new THREE.Color(0xa08e68), bed = new THREE.Color(0x4e6b6a), c = new THREE.Color();
  const color = new Float32Array(p.count * 3), splat = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const w = groundWeights(island, x, z, y, 1 - n.getY(i));
    splat.set([w.dirt, w.cliff, w.sand, w.slab], i * 4);
    const v = fbm(x / (60 * k), z / (60 * k), seed + 101, 3);
    c.copy(meadow).lerp(grass, sm(0.35, 0.6, v)).lerp(forest, Math.min(1, sm(8, 28, y) * 0.7 + sm(0.55, 0.75, v) * 0.4));
    if (y < 0.4) c.copy(wet).lerp(bed, sm(-0.2, -8, y));
    color.set([c.r, c.g, c.b], i * 3);
  }
  // `color` tints the grass (and the sea bed); the other layers bring their own colour.
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geo.setAttribute('splat', new THREE.BufferAttribute(splat, 4));
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const layers = ['grass', 'dirt', 'cliff', 'sand', 'slab'] as const;
  mat.onBeforeCompile = shader => {
    for (const l of layers) shader.uniforms[`t_${l}`] = { value: surface(l) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 splat;\nvarying vec4 vSplat;\nvarying vec3 vGround;\nvarying vec3 vUpN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = splat; vGround = position; vUpN = normal;');
    const m = TEXTURE_METRES;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec4 vSplat; varying vec3 vGround; varying vec3 vUpN;
        ${layers.map(l => `uniform sampler2D t_${l};`).join('\n')}
        // Two scales per layer hide the repeat.
        vec3 layer(sampler2D t, vec2 uv) { return texture2D(t, uv).rgb * (0.65 + 0.7 * texture2D(t, uv * 0.137 + 0.31).g); }`)
      .replace('#include <color_fragment>', `
        {
          vec2 g = vGround.xz;
          vec3 an = abs(normalize(vUpN));
          vec3 col = layer(t_grass, g / ${m.grass.toFixed(1)}) * vColor.rgb * vec3(1.2, 1.12, 1.15);
          float detail = texture2D(t_dirt, g / 7.0).g - 0.55;
          // Noise in the blend makes layers interlock instead of cross-fading.
          vec4 w = clamp((vSplat - 0.5 + detail * 0.55 * step(0.001, vSplat)) * 2.4 + 0.5, 0.0, 1.0);
          col = mix(col, layer(t_dirt, g / ${m.dirt.toFixed(1)}) * vec3(0.72, 0.55, 0.37), w.x);
          col = mix(col, layer(t_sand, g / ${m.sand.toFixed(1)}) * mix(vec3(0.55, 0.46, 0.3), vec3(0.98, 0.84, 0.56), smoothstep(-0.3, 0.7, vGround.y)), w.z * step(-3.0, vGround.y));
          col = mix(col, vColor.rgb * 0.8, step(vGround.y, -3.0));
          col = mix(col, texture2D(t_slab, g / ${m.slab.toFixed(1)}).rgb * (0.8 + 0.35 * texture2D(t_dirt, g / 37.0).g) * vec3(0.6, 0.595, 0.57), w.w);
          vec3 cx = texture2D(t_cliff, vGround.zy / ${m.cliff.toFixed(1)}).rgb, cz = texture2D(t_cliff, vGround.xy / ${m.cliff.toFixed(1)}).rgb;
          vec3 cliff = mix(cx, cz, smoothstep(-0.15, 0.15, an.z - an.x)) * (0.7 + 0.6 * texture2D(t_cliff, vGround.xy / 31.0 + vGround.z / 53.0).g);
          col = mix(col, cliff * vec3(0.58, 0.55, 0.49), w.y);
          diffuseColor.rgb = col;
        }`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'terrain';
  mesh.receiveShadow = true;
  return mesh;
}

/** Asphalt with painted lines, gravel shoulders outside towns and kerbed sidewalks inside them. */
export function buildRoads(island: Island): THREE.Group {
  const group = new THREE.Group();
  group.name = 'roads';
  const asphalt = new Soup(), paint = new Soup(), shoulder = new Soup(), walk = new Soup();
  asphalt.color(0x55575b); shoulder.color(0x9c8f78); walk.color(0xc9c6bd);
  const onBridge = (x: number, z: number) => island.bridges.some(b => {
    const rx = x - b.x, rz = z - b.z, along = rx * b.dirX + rz * b.dirZ, across = -rx * b.dirZ + rz * b.dirX;
    return Math.abs(along) <= b.length / 2 + 1 && Math.abs(across) <= b.width / 2 + 1;
  });
  const urban = island.pois.filter(p => p.kind === 'urban' || p.kind === 'industrial');
  const inTown = (x: number, z: number) => urban.some(p => Math.hypot(x - p.x, z - p.z) < p.radius * 1.05);
  const crossing = (x: number, z: number, self: number) => island.roads.some((r, i) => {
    if (i === self) return false;
    const dx = r.b.x - r.a.x, dz = r.b.z - r.a.z, L2 = dx * dx + dz * dz || 1;
    const t = Math.min(1, Math.max(0, ((x - r.a.x) * dx + (z - r.a.z) * dz) / L2));
    return Math.hypot(x - r.a.x - dx * t, z - r.a.z - dz * t) < r.width / 2 + 0.4;
  });
  island.roads.forEach((road, ri) => {
    const dx = road.b.x - road.a.x, dz = road.b.z - road.a.z, len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len, hw = road.width / 2, steps = Math.max(1, Math.ceil(len / 2.5));
    const lift = 0.1 + ri * 0.003; // avoid co-planar overlap at junctions
    // Point at `s` metres along, `o` metres to the left, `h` above the ground there.
    const at = (s: number, o: number, h: number): [number, number, number] => {
      const x = road.a.x + ux * s - uz * o, z = road.a.z + uz * s + ux * o;
      const c = island.heightAt(road.a.x + ux * s, road.a.z + uz * s);
      return [x, Math.max(island.heightAt(x, z), c - 0.4) + h, z];
    };
    const strip = (soup: Soup, s0: number, s1: number, o0: number, o1: number, h0: number, h1 = h0) =>
      soup.quad(at(s0, o1, h1), at(s1, o1, h1), at(s1, o0, h0), at(s0, o0, h0), [[s0, o1], [s1, o1], [s1, o0], [s0, o0]]);
    const ok = (s: number) => {
      const x = road.a.x + ux * s, z = road.a.z + uz * s;
      return island.heightAt(x, z) > 0.25 && !onBridge(x, z);
    };
    for (let i = 0; i < steps; i++) {
      const s0 = (i / steps) * len, s1 = ((i + 1) / steps) * len;
      if (!ok(s0) || !ok(s1)) continue;
      strip(asphalt, s0, s1, -hw, 0, lift); strip(asphalt, s0, s1, 0, hw, lift);
      const mx = road.a.x + ux * (s0 + s1) / 2, mz = road.a.z + uz * (s0 + s1) / 2;
      const junction = crossing(mx, mz, ri);
      if (!junction) {
        paint.color(0xe6e4da);
        for (const side of [-1, 1]) strip(paint, s0, s1, side * (hw - 0.28) - 0.06, side * (hw - 0.28) + 0.06, lift + 0.015);
        paint.color(0xe3b93a);
        if (i % 4 < 2) strip(paint, s0, s1, -0.07, 0.07, lift + 0.015);
      }
      const town = inTown(mx, mz);
      for (const side of [-1, 1]) {
        const o = side * (hw + 0.8);
        if (junction || crossing(mx - uz * o, mz + ux * o, ri)) continue;
        const a = side * hw, dir = (from: number, to: number): [number, number] => (side > 0 ? [from, to] : [to, from]);
        if (town) {
          // Rounded kerb (three facets) and a slab walk 1.5 m wide, low enough to stroll over.
          const prof: [number, number][] = [[0, lift], [0.05, lift + 0.05], [0.16, lift + 0.08], [1.6, lift + 0.08], [1.68, 0]];
          for (let q = 0; q < prof.length - 1; q++) {
            const [p0, p1] = dir(q, q + 1);
            strip(walk, s0, s1, a + side * prof[p0][0], a + side * prof[p1][0], prof[p0][1], prof[p1][1]);
          }
        } else {
          const [p0, p1] = dir(0, 1), off = [0, 1], h = [lift - 0.01, 0.0];
          strip(shoulder, s0, s1, a + side * off[p0], a + side * off[p1], h[p0], h[p1]);
        }
      }
    }
  });
  const add = (soup: Soup, tex: string | null, name: string, offset: number) => {
    if (soup.empty) return;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, map: tex ? surface(tex) : null, roughness: 0.94, polygonOffset: true, polygonOffsetFactor: -offset, polygonOffsetUnits: -offset * 2,
    });
    const mesh = new THREE.Mesh(soup.geometry(), mat);
    mesh.name = name;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  add(shoulder, 'dirt', 'shoulders', 1);
  add(asphalt, 'asphalt', 'asphalt', 2);
  add(paint, null, 'road-paint', 4);
  add(walk, 'slab', 'sidewalks', 2);
  return group;
}
