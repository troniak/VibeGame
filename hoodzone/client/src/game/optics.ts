/**
 * See-through optics for the first-person weapon.
 *
 *  - Holographic sights (rifle, SMG): the opaque sight in the model is cut away and replaced by a hollow, edge-worn
 *    housing around a clear window. The reticle is collimated: the shader draws it by viewing angle, so it stays on
 *    the target instead of sticking to the glass.
 *  - Scopes (DMR, sniper): a stencil disc behind the eyepiece stops the weapon being drawn inside it, so you look
 *    through the tube at the real (zoomed) world, with a crisp illuminated reticle and a soft shadow around it.
 */
import * as THREE from 'three';
import type { WeaponId } from '../../../shared/src/weapons';

const HOLO: Partial<Record<WeaponId, { y: number; z: number; cutY: number }>> = {
  ranger: { y: 0.172, z: -0.04, cutY: 0.1395 },
  ferret: { y: 0.14, z: -0.08, cutY: 0.1128 },
};
const SCOPE: Partial<Record<WeaponId, { y: number; z: number; r: number }>> = {
  mule: { y: 0.15, z: 0.1, r: 0.0205 },
  heron: { y: 0.16, z: 0.142, r: 0.026 },
};
/** Eye to window for the holographic sights (m). */
const HOLO_EYE = 0.2;
/** A scope's lens fills this fraction of the vertical field of view. */
const SCOPE_FILL = 0.8;
const STENCIL_REF = 1;

const VERT = /* glsl */`
varying vec3 vView; varying vec3 vGun; varying vec2 vPlane;
void main() {
  vPlane = position.xy;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = mv.xyz;
  vGun = position - (inverse(modelViewMatrix) * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  gl_Position = projectionMatrix * mv;
}`;

const HOLO_FRAG = /* glsl */`
varying vec3 vView; varying vec3 vGun; varying vec2 vPlane;
uniform float uAds;
float band(float d, float w, float aa) { return 1.0 - smoothstep(w - aa, w + aa, abs(d)); }
void main() {
  // Mostly steady on the point of aim, with a little of the gun's own movement.
  vec2 gun = vGun.xy / -vGun.z, eye = vView.xy / -vView.z;
  vec2 a = mix(gun, mix(eye, gun, 0.3), uAds);
  float r = length(a), aa = max(fwidth(a.x), 0.0002);
  float ring = band(r - 0.021, 0.0011, aa);
  float dot_ = 1.0 - smoothstep(0.0021 - aa, 0.0021 + aa, r);
  float ticks = step(0.021, r) * step(r, 0.0275) * max(band(a.x, 0.0009, aa), band(a.y, 0.0009, aa));
  float glow = exp(-r * r / 0.00003) * 0.35 + exp(-pow((r - 0.021) / 0.0022, 2.0)) * 0.35;
  float i = max(max(ring, dot_), ticks);
  gl_FragColor = vec4(mix(vec3(1.0, 0.03, 0.02), vec3(1.0, 0.16, 0.1), dot_), clamp(i + glow, 0.0, 1.0));
  #include <colorspace_fragment>
}`;

const SCOPE_FRAG = /* glsl */`
varying vec3 vView; varying vec3 vGun; varying vec2 vPlane;
uniform float uAds; uniform float uTan; uniform float uR;
void main() {
  vec2 a = (vView.xy / -vView.z) / uTan;             // -1..1 over the screen height
  float aa = max(fwidth(a.x), 0.0005);
  float rim = length(vPlane) / uR;
  vec2 d = abs(a);
  float hair = max(1.0 - smoothstep(aa * 0.6, aa * 1.6, d.x), 1.0 - smoothstep(aa * 0.6, aa * 1.6, d.y));
  float post = max((1.0 - smoothstep(0.009, 0.009 + aa, d.x)) * step(0.34, d.y), (1.0 - smoothstep(0.009, 0.009 + aa, d.y)) * step(0.34, d.x));
  // Range marks down the lower hair.
  float marks = 0.0;
  for (int i = 1; i <= 4; i++) marks = max(marks, (1.0 - smoothstep(aa * 0.6, aa * 1.6, abs(a.y + 0.065 * float(i)))) * step(d.x, 0.03 - 0.004 * float(i)));
  float gap = step(0.03, max(d.x, d.y));
  float ink = max(max(hair * gap, post), marks);
  float red = 1.0 - smoothstep(0.0075, 0.0075 + aa, length(a));
  red = max(red, (1.0 - smoothstep(aa, aa * 2.0, abs(length(a) - 0.03))) * 0.75);
  float shade = smoothstep(0.8, 1.0, rim);           // soft eye-relief shadow at the edge
  float dark = 1.0 - uAds;                            // coated glass until the eye is behind it
  vec3 col = mix(vec3(0.012, 0.02, 0.03), vec3(1.0, 0.08, 0.05), red * uAds);
  float alpha = max(max(max(ink * 0.92, red) * uAds, shade), max(dark, 0.05));
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}`;

const housing = new THREE.MeshStandardMaterial({ color: 0x23262a, roughness: 0.55, metalness: 0.55 });
const worn = new THREE.MeshStandardMaterial({ color: 0x8d9196, roughness: 0.4, metalness: 0.8 });

export interface Optic {
  /** Point the eye lines up with while aiming, in weapon space, and the eye's distance behind it. */
  readonly aim: THREE.Vector3;
  eyeDistance(fovDeg: number): number;
  /** Per frame: aim blend, camera FOV and muzzle-flash strength (0–1, lights the inner bevel). */
  update(adsT: number, fovDeg: number, flash: number): void;
  dispose(): void;
}

const rad = (d: number) => (d * Math.PI) / 180;

function box(parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

/** Remove the triangles of `model` whose centre (in weapon space) satisfies `cut`. Geometry is copied first. */
export function cutTriangles(model: THREE.Object3D, cut: (c: THREE.Vector3) => boolean): number {
  model.updateMatrixWorld(true);
  const inv = model.matrixWorld.clone().invert(), c = new THREE.Vector3(), v = new THREE.Vector3(), m = new THREE.Matrix4();
  let removed = 0;
  model.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    m.multiplyMatrices(inv, mesh.matrixWorld);
    const pos = mesh.geometry.getAttribute('position'), index = mesh.geometry.getIndex();
    const n = index ? index.count : pos.count, keep: number[] = [];
    for (let i = 0; i < n; i += 3) {
      c.set(0, 0, 0);
      const tri = [0, 1, 2].map(k => (index ? index.getX(i + k) : i + k));
      for (const t of tri) c.add(v.fromBufferAttribute(pos, t));
      if (cut(c.multiplyScalar(1 / 3).applyMatrix4(m))) removed++;
      else keep.push(...tri);
    }
    if (keep.length === n) return;
    mesh.geometry = mesh.geometry.clone();
    mesh.geometry.clearGroups();
    mesh.geometry.setIndex(keep);
  });
  return removed;
}

function buildHolo(model: THREE.Object3D, spec: { y: number; z: number; cutY: number }): Optic {
  cutTriangles(model, c => Math.abs(c.x) < 0.032 && c.y > spec.cutY && Math.abs(c.z - spec.z) < 0.038);
  const g = new THREE.Group();
  g.name = 'optic';
  g.position.set(0, spec.y, spec.z);
  const W = 0.027, H = 0.021, T = 0.0035, L = 0.046; // half window, wall, depth
  const base = spec.y - H - spec.cutY + 0.004;
  box(g, 0.036, base, 0.068, 0, -H - base / 2, 0, housing);
  for (const s of [-1, 1]) {
    box(g, T, H * 2 + T, L, s * (W + T / 2), 0, 0, housing);
    // Worn edges, front and back.
    for (const e of [-1, 1]) box(g, 0.0009, H * 2 + T, 0.0009, s * (W + T), 0, e * L / 2, worn);
    box(g, 0.006, 0.009, 0.009, s * (W + T + 0.002), -H * 0.55, 0.004, housing);
  }
  box(g, W * 2 + T * 2, T, L, 0, H + T / 2, 0, housing);
  box(g, W * 2 + T * 2, T, L, 0, -H - T / 2, 0, housing);
  for (const e of [-1, 1]) box(g, W * 2 + T * 2, 0.0009, 0.0009, 0, H + T, e * L / 2, worn);
  // Inner bevel: a thin lip around the window that catches the muzzle flash.
  const bevel = new THREE.MeshStandardMaterial({ color: 0x3a3e44, roughness: 0.35, metalness: 0.7, emissive: 0xff9a3c, emissiveIntensity: 0 });
  for (const s of [-1, 1]) {
    box(g, 0.0016, H * 2, 0.004, s * (W - 0.0008), 0, -0.014, bevel);
    box(g, W * 2, 0.0016, 0.004, 0, s * (H - 0.0008), -0.014, bevel);
  }
  const pane = new THREE.PlaneGeometry(W * 2, H * 2);
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x9fd8e0, roughness: 0.04, metalness: 0.1, transparent: true, opacity: 0.09, depthWrite: false });
  const glass = new THREE.Mesh(pane, glassMat);
  glass.position.z = -0.016;
  glass.renderOrder = 20;
  const uniforms = { uAds: { value: 0 } };
  const reticleMat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: HOLO_FRAG, uniforms, transparent: true, depthWrite: false, toneMapped: false });
  const reticle = new THREE.Mesh(pane, reticleMat);
  reticle.position.z = -0.0155;
  reticle.renderOrder = 21;
  g.add(glass, reticle);
  model.add(g);
  return {
    aim: new THREE.Vector3(0, spec.y, spec.z),
    eyeDistance: () => HOLO_EYE,
    update(adsT, _fov, flash) { uniforms.uAds.value = adsT; bevel.emissiveIntensity = flash * 1.6; },
    dispose() {
      g.traverse(o => (o as THREE.Mesh).geometry?.dispose());
      bevel.dispose(); glassMat.dispose(); reticleMat.dispose();
    },
  };
}

function buildScope(model: THREE.Object3D, spec: { y: number; z: number; r: number }): Optic {
  // The weapon is not drawn where the lens disc has marked the stencil buffer.
  const own: THREE.Material[] = [];
  model.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const swap = (m: THREE.Material) => {
      const c = m.clone();
      c.stencilWrite = true; c.stencilRef = STENCIL_REF; c.stencilFunc = THREE.NotEqualStencilFunc;
      own.push(c);
      return c;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  });
  const g = new THREE.Group();
  g.name = 'optic';
  g.position.set(0, spec.y, spec.z);
  const { r } = spec;
  // Eyepiece: a turned ring with a worn outer edge and a bevel that catches the flash.
  const lathe = (pts: [number, number][], mat: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 48).rotateX(Math.PI / 2), mat);
    g.add(m);
    return m;
  };
  const k = r * 0.09;
  lathe([[r, -0.012], [r + k * 1.7, -0.012], [r + k * 1.9, 0.001], [r + k * 1.5, 0.003]], housing).material = housing;
  lathe([[r + k * 1.5, 0.003], [r + k * 1.1, 0.0034]], worn);
  const bevel = new THREE.MeshStandardMaterial({ color: 0x30343a, roughness: 0.35, metalness: 0.7, emissive: 0xff9a3c, emissiveIntensity: 0, side: THREE.DoubleSide });
  lathe([[r + k * 1.1, 0.0034], [r, 0.0005]], bevel);
  const disc = new THREE.CircleGeometry(r, 48);
  const maskMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false });
  maskMat.stencilWrite = true; maskMat.stencilRef = STENCIL_REF; maskMat.stencilFunc = THREE.AlwaysStencilFunc; maskMat.stencilZPass = THREE.ReplaceStencilOp;
  // Covers the eyepiece ring too, so a cheek rest just below the scope never cuts across it.
  const mask = new THREE.Mesh(new THREE.CircleGeometry(r + k * 1.9, 48), maskMat);
  mask.renderOrder = -10;
  mask.visible = false;
  const uniforms = { uAds: { value: 0 }, uTan: { value: 1 }, uR: { value: r } };
  const lensMat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: SCOPE_FRAG, uniforms, transparent: true, depthWrite: false, toneMapped: false });
  const lens = new THREE.Mesh(disc, lensMat);
  lens.position.z = 0.0002;
  lens.renderOrder = 21;
  // Everything outside the eyepiece dims while the eye is on the scope.
  const surroundMat = new THREE.MeshBasicMaterial({ color: 0x04060a, transparent: true, opacity: 0, depthWrite: false, depthTest: false, fog: false });
  const surround = new THREE.Mesh(new THREE.RingGeometry(r + k * 1.8, r * 14, 48), surroundMat);
  surround.renderOrder = 22;
  surround.visible = false;
  g.add(mask, lens, surround);
  model.add(g);
  return {
    aim: new THREE.Vector3(0, spec.y, spec.z),
    eyeDistance: fov => Math.min(0.32, Math.max(0.09, r / Math.tan(rad((fov / 2) * SCOPE_FILL)))),
    update(adsT, fov, flash) {
      const see = Math.min(1, Math.max(0, (adsT - 0.6) / 0.3));
      mask.visible = see > 0;
      uniforms.uAds.value = see;
      uniforms.uTan.value = Math.tan(rad(fov / 2));
      surround.visible = see > 0;
      surroundMat.opacity = see * 0.8;
      bevel.emissiveIntensity = flash * 1.6;
    },
    dispose() {
      g.traverse(o => (o as THREE.Mesh).geometry?.dispose());
      for (const m of [...own, bevel, maskMat, lensMat, surroundMat]) m.dispose();
    },
  };
}

/** Fit a see-through optic to a first-person weapon model, or null for iron sights and the shotgun bead. */
export function fitOptic(model: THREE.Object3D, weapon: WeaponId): Optic | null {
  const holo = HOLO[weapon], scope = SCOPE[weapon];
  return holo ? buildHolo(model, holo) : scope ? buildScope(model, scope) : null;
}
