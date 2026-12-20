/**
 * Procedural low-poly placeholder models for every AssetKey. These are used whenever the
 * manifest does not provide a .glb for a key (or loading fails).
 *
 * Conventions
 *  - Weapons are built along -Z (forward), +Y up, roughly real-world scale in metres, with the
 *    pistol grip at the origin. Each weapon contains Object3D sockets named
 *    `socket:muzzle`, `socket:grip`, `socket:optic` and `socket:ads`.
 *    `socket:ads` is the point where the camera should sit when aiming (on the sight line,
 *    behind the optic).
 *  - Floor items (ammo, crates, caches, plate, medkit) have their origin at bottom-centre.
 *  - The training target has its origin at its feet and contains Meshes named `part:head`,
 *    `part:body` (may be several meshes with that name) and `part:base` (the stand).
 *  - Parts that share a material are merged into one mesh to keep draw calls low.
 *  - Arms: two groups, `arm_right` (hand at a weapon's grip socket) and `arm_left` (hand at its
 *    support socket), forearms running back toward the camera (+Z).
 *  - The operator fallback is the static training dummy (no skeleton, no clips).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AssetKey, SocketName } from '../types';
import type { AmmoType, WeaponId } from '../../../shared/src/weapons';
import { WEAPONS } from '../../../shared/src/weapons';
import { hash2 } from '../../../shared/src/rng';

type V3 = [number, number, number];

// ---------- Shared materials ----------
const materialCache = new Map<string, THREE.MeshStandardMaterial>();
export function flatMaterial(color: number, roughness = 0.75, metalness = 0, emissive = 0): THREE.MeshStandardMaterial {
  const key = `${color}|${roughness}|${metalness}|${emissive}`;
  let m = materialCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness, metalness, flatShading: true, emissive, emissiveIntensity: emissive ? 0.6 : 0 });
    materialCache.set(key, m);
  }
  return m;
}

const C = {
  gunmetal: 0x2a2d32,
  steel: 0x4a4f57,
  polymer: 0x34372f,
  black: 0x18191b,
  wood: 0x7a4b2a,
  woodDark: 0x5a361d,
  tan: 0x8f7d58,
  glass: 0x3a6e8f,
  olive: 0x4f5a36,
  oliveDark: 0x3a4227,
  crate: 0xa77a46,
  crateDark: 0x7a542c,
  metalTrim: 0x5c5f63,
};

// ---------- Geometry helpers ----------
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
/** Cylinder whose axis runs along Z. */
const cylZ = (r: number, len: number, seg = 8, r2 = r) => new THREE.CylinderGeometry(r, r2, len, seg).rotateX(Math.PI / 2);
const cylY = (r: number, len: number, seg = 8, r2 = r) => new THREE.CylinderGeometry(r, r2, len, seg);

/** Collects parts, then merges geometries sharing a material into one Mesh each. */
class PartBuilder {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private named: THREE.Mesh[] = [];
  private sockets: THREE.Object3D[] = [];

  add(geo: THREE.BufferGeometry, mat: THREE.Material, pos: V3 = [0, 0, 0], rot: V3 = [0, 0, 0], scale: V3 = [1, 1, 1]): this {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...scale),
    );
    const g = (geo.index ? geo.toNonIndexed() : geo.clone()).applyMatrix4(m);
    geo.dispose();
    let list = this.parts.get(mat);
    if (!list) this.parts.set(mat, (list = []));
    list.push(g);
    return this;
  }

  /** A separate, named mesh (not merged with the rest), e.g. `part:head`. */
  addNamed(name: string, geos: { geo: THREE.BufferGeometry; pos?: V3; rot?: V3; scale?: V3 }[], mat: THREE.Material): this {
    const temp = new PartBuilder();
    for (const p of geos) temp.add(p.geo, mat, p.pos, p.rot, p.scale);
    const merged = temp.mergedFor(mat);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.named.push(mesh);
    }
    return this;
  }

  socket(name: SocketName, pos: V3): this {
    const o = new THREE.Object3D();
    o.name = `socket:${name}`;
    o.position.set(...pos);
    this.sockets.push(o);
    return this;
  }

  private mergedFor(mat: THREE.Material): THREE.BufferGeometry | null {
    const list = this.parts.get(mat);
    if (!list || !list.length) return null;
    const g = mergeGeometries(list, false);
    if (!g) return null;
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  build(name: string, defaultPartName = ''): THREE.Group {
    const group = new THREE.Group();
    group.name = name;
    for (const mat of this.parts.keys()) {
      const g = this.mergedFor(mat);
      if (!g) continue;
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = defaultPartName;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    for (const m of this.named) group.add(m);
    for (const s of this.sockets) group.add(s);
    return group;
  }
}

// ---------- Weapons ----------
interface SightSpec { y: number; z: number }

/** Adds a small red-dot style sight; returns the sight line point. */
function redDot(b: PartBuilder, y: number, z: number): SightSpec {
  const body = flatMaterial(C.black, 0.6, 0.3);
  b.add(box(0.035, 0.012, 0.07), body, [0, y, z]); // mount
  b.add(box(0.034, 0.03, 0.05), body, [0, y + 0.022, z]); // housing
  b.add(box(0.028, 0.02, 0.004), flatMaterial(C.glass, 0.1, 0.2, 0x113344), [0, y + 0.024, z - 0.026]);
  return { y: y + 0.024, z };
}

/** Iron sights: front post + rear notch. Returns sight line. */
function ironSights(b: PartBuilder, y: number, frontZ: number, rearZ: number): SightSpec {
  const m = flatMaterial(C.black, 0.6, 0.3);
  b.add(box(0.006, 0.02, 0.008), m, [0, y + 0.01, frontZ]);
  b.add(box(0.008, 0.016, 0.01), m, [-0.008, y + 0.008, rearZ]);
  b.add(box(0.008, 0.016, 0.01), m, [0.008, y + 0.008, rearZ]);
  return { y: y + 0.017, z: rearZ };
}

function finishWeapon(b: PartBuilder, id: WeaponId, muzzle: V3, sight: SightSpec, eyeBack: number, support: V3): THREE.Group {
  b.socket('muzzle', muzzle)
    .socket('grip', [0, 0, 0])
    .socket('support', support)
    .socket('optic', [0, sight.y, sight.z])
    .socket('ads', [0, sight.y, sight.z + eyeBack]);
  const g = b.build(`weapon:${id}`);
  g.userData.weaponClass = WEAPONS[id].class;
  return g;
}

function pistolGrip(b: PartBuilder, mat: THREE.Material, angle = 0.28, h = 0.11) {
  // Grip centred near the origin, raked back.
  b.add(box(0.032, h, 0.042), mat, [0, -0.01, 0.01], [-angle, 0, 0]);
}

function buildRifle(): THREE.Group {
  const b = new PartBuilder();
  const metal = flatMaterial(C.gunmetal, 0.5, 0.5), poly = flatMaterial(C.polymer, 0.85), steel = flatMaterial(C.steel, 0.4, 0.6);
  const accent = flatMaterial(0x6b7a4a, 0.8);
  pistolGrip(b, poly);
  b.add(box(0.055, 0.075, 0.36), metal, [0, 0.075, -0.06]); // receiver
  b.add(box(0.05, 0.03, 0.34), metal, [0, 0.125, -0.06]); // top rail
  for (let i = 0; i < 8; i++) b.add(box(0.054, 0.006, 0.012), steel, [0, 0.142, -0.2 + i * 0.04]);
  b.add(box(0.06, 0.07, 0.26), accent, [0, 0.08, -0.37]); // handguard
  b.add(cylZ(0.011, 0.2), steel, [0, 0.085, -0.6]); // barrel
  b.add(cylZ(0.018, 0.05, 6), metal, [0, 0.085, -0.71]); // muzzle device
  b.add(box(0.036, 0.16, 0.065), poly, [0, -0.03, -0.12], [0.22, 0, 0]); // magazine
  b.add(box(0.04, 0.05, 0.12), poly, [0, 0.07, 0.17]); // buffer tube
  b.add(box(0.045, 0.12, 0.16), accent, [0, 0.05, 0.3]); // stock
  b.add(box(0.05, 0.13, 0.02), flatMaterial(C.black), [0, 0.05, 0.385]); // butt pad
  b.add(box(0.012, 0.035, 0.04), metal, [0, 0.03, -0.02]); // trigger guard
  const sight = redDot(b, 0.145, -0.04);
  return finishWeapon(b, 'ranger', [0, 0.085, -0.74], sight, 0.2, [0, 0.06, -0.36]);
}

function buildSmg(): THREE.Group {
  const b = new PartBuilder();
  const metal = flatMaterial(C.gunmetal, 0.5, 0.5), poly = flatMaterial(C.black, 0.85), steel = flatMaterial(C.steel, 0.4, 0.6);
  const accent = flatMaterial(0x8a5a2e, 0.8);
  pistolGrip(b, poly, 0.18);
  b.add(box(0.05, 0.085, 0.3), metal, [0, 0.07, -0.08]); // boxy receiver
  b.add(box(0.052, 0.022, 0.12), accent, [0, 0.07, -0.18]); // accent band
  b.add(cylZ(0.013, 0.07), steel, [0, 0.075, -0.265]); // short barrel
  b.add(cylZ(0.02, 0.06, 6), metal, [0, 0.075, -0.32]);
  b.add(box(0.03, 0.17, 0.035), poly, [0, -0.04, -0.03]); // straight magazine ahead of grip
  b.add(box(0.03, 0.06, 0.03), poly, [0, 0.0, -0.22]); // front vertical grip
  b.add(box(0.012, 0.012, 0.2), steel, [0.02, 0.06, 0.14]); // folding stock wire
  b.add(box(0.012, 0.012, 0.2), steel, [-0.02, 0.06, 0.14]);
  b.add(box(0.05, 0.07, 0.012), steel, [0, 0.04, 0.245]);
  const sight = redDot(b, 0.113, -0.08);
  return finishWeapon(b, 'ferret', [0, 0.075, -0.35], sight, 0.2, [0, -0.005, -0.22]);
}

function buildMarksman(): THREE.Group {
  const b = new PartBuilder();
  const metal = flatMaterial(C.gunmetal, 0.5, 0.5), wood = flatMaterial(C.tan, 0.8), steel = flatMaterial(C.steel, 0.4, 0.6);
  pistolGrip(b, wood, 0.3);
  b.add(box(0.055, 0.07, 0.34), metal, [0, 0.07, -0.05]);
  b.add(box(0.06, 0.075, 0.3), wood, [0, 0.07, -0.36]); // long handguard
  b.add(cylZ(0.012, 0.3), steel, [0, 0.08, -0.66]);
  b.add(box(0.035, 0.035, 0.07), metal, [0, 0.08, -0.84]); // muzzle brake
  b.add(box(0.034, 0.1, 0.07), metal, [0, 0.0, -0.11], [0.08, 0, 0]); // short box mag
  b.add(box(0.05, 0.11, 0.3), wood, [0, 0.045, 0.27]); // stock
  b.add(box(0.035, 0.035, 0.18), wood, [0, 0.12, 0.25]); // cheek rest
  // Medium scope (ring mounts).
  const sm = flatMaterial(C.black, 0.5, 0.3);
  b.add(cylZ(0.019, 0.22, 10), sm, [0, 0.15, -0.06]);
  b.add(cylZ(0.024, 0.05, 10, 0.019), sm, [0, 0.15, -0.19]);
  b.add(cylZ(0.022, 0.04, 10), sm, [0, 0.15, 0.06]);
  b.add(box(0.02, 0.04, 0.02), sm, [0, 0.12, -0.12]);
  b.add(box(0.02, 0.04, 0.02), sm, [0, 0.12, 0.0]);
  b.add(cylZ(0.021, 0.003, 10), flatMaterial(C.glass, 0.1, 0.2, 0x113344), [0, 0.15, -0.215]);
  return finishWeapon(b, 'mule', [0, 0.08, -0.88], { y: 0.15, z: 0.04 }, 0.12, [0, 0.04, -0.36]);
}

function buildShotgun(): THREE.Group {
  const b = new PartBuilder();
  const metal = flatMaterial(C.gunmetal, 0.5, 0.5), wood = flatMaterial(C.wood, 0.8), steel = flatMaterial(C.steel, 0.4, 0.6);
  pistolGrip(b, wood, 0.45, 0.1);
  b.add(box(0.055, 0.08, 0.26), metal, [0, 0.07, -0.08]); // receiver
  b.add(cylZ(0.017, 0.5, 10), steel, [0, 0.095, -0.45]); // barrel
  b.add(cylZ(0.015, 0.42, 10), metal, [0, 0.06, -0.42]); // magazine tube
  b.add(box(0.06, 0.055, 0.17), wood, [0, 0.055, -0.38], [0, 0, 0]); // pump
  for (let i = 0; i < 4; i++) b.add(box(0.062, 0.006, 0.01), flatMaterial(C.woodDark), [0, 0.055, -0.45 + i * 0.035]);
  b.add(box(0.05, 0.1, 0.32), wood, [0, 0.03, 0.24], [0.12, 0, 0]); // stock
  b.add(box(0.052, 0.11, 0.02), flatMaterial(C.black), [0, 0.01, 0.4], [0.12, 0, 0]);
  b.add(box(0.012, 0.035, 0.04), metal, [0, 0.025, -0.02]);
  b.add(box(0.008, 0.008, 0.008), flatMaterial(0xd8c070, 0.3, 0.8), [0, 0.117, -0.69]); // bead
  const sight = { y: 0.122, z: 0.04 };
  return finishWeapon(b, 'thumper', [0, 0.095, -0.71], sight, 0.18, [0, 0.03, -0.38]);
}

function buildSniper(): THREE.Group {
  const b = new PartBuilder();
  const metal = flatMaterial(C.gunmetal, 0.5, 0.5), stock = flatMaterial(0x50603e, 0.85), steel = flatMaterial(C.steel, 0.4, 0.6);
  pistolGrip(b, stock, 0.35);
  b.add(box(0.05, 0.065, 0.32), metal, [0, 0.07, -0.05]); // action
  b.add(box(0.06, 0.07, 0.4), stock, [0, 0.055, -0.33]); // fore-end
  b.add(cylZ(0.013, 0.55, 10, 0.011), steel, [0, 0.08, -0.78]); // long barrel
  b.add(box(0.04, 0.04, 0.09), metal, [0, 0.08, -1.08]); // brake
  b.add(box(0.055, 0.12, 0.32), stock, [0, 0.04, 0.27]); // thumbhole stock
  b.add(box(0.04, 0.04, 0.2), stock, [0, 0.13, 0.24]); // cheek riser
  b.add(cylZ(0.008, 0.06), steel, [0.035, 0.09, 0.03]); // bolt handle
  b.add(new THREE.SphereGeometry(0.012, 6, 4), steel, [0.065, 0.09, 0.03]);
  b.add(box(0.034, 0.08, 0.06), metal, [0, -0.01, -0.12]); // mag
  // Bipod folded under fore-end.
  b.add(box(0.01, 0.01, 0.22), steel, [0.02, 0.01, -0.58]);
  b.add(box(0.01, 0.01, 0.22), steel, [-0.02, 0.01, -0.58]);
  // Big scope.
  const sm = flatMaterial(C.black, 0.5, 0.3);
  b.add(cylZ(0.022, 0.3, 12), sm, [0, 0.16, -0.06]);
  b.add(cylZ(0.034, 0.08, 12, 0.022), sm, [0, 0.16, -0.25]);
  b.add(cylZ(0.028, 0.06, 12, 0.022), sm, [0, 0.16, 0.12]);
  b.add(cylZ(0.016, 0.03, 8), sm, [0, 0.188, -0.06], [Math.PI / 2, 0, 0]); // turret
  b.add(box(0.022, 0.05, 0.025), sm, [0, 0.12, -0.15]);
  b.add(box(0.022, 0.05, 0.025), sm, [0, 0.12, 0.02]);
  b.add(cylZ(0.033, 0.003, 12), flatMaterial(C.glass, 0.1, 0.2, 0x113344), [0, 0.16, -0.291]);
  return finishWeapon(b, 'heron', [0, 0.08, -1.13], { y: 0.16, z: 0.12 }, 0.1, [0, 0.03, -0.36]);
}

function buildPistol(): THREE.Group {
  const b = new PartBuilder();
  const slide = flatMaterial(C.steel, 0.45, 0.6), frame = flatMaterial(C.black, 0.85);
  b.add(box(0.03, 0.11, 0.045), frame, [0, -0.01, 0.005], [-0.2, 0, 0]); // grip
  b.add(box(0.03, 0.03, 0.17), frame, [0, 0.055, -0.06]); // frame
  b.add(box(0.03, 0.03, 0.19), slide, [0, 0.083, -0.065]); // slide
  for (let i = 0; i < 4; i++) b.add(box(0.031, 0.022, 0.004), flatMaterial(C.black), [0, 0.085, 0.0 + i * 0.008]);
  b.add(cylZ(0.008, 0.01), flatMaterial(C.black), [0, 0.083, -0.162]);
  b.add(box(0.01, 0.028, 0.04), frame, [0, 0.03, -0.03]); // trigger guard
  const sight = ironSights(b, 0.098, -0.15, 0.02);
  return finishWeapon(b, 'pocket', [0, 0.083, -0.168], sight, 0.28, [0, -0.02, 0]);
}

function buildRevolver(): THREE.Group {
  const b = new PartBuilder();
  const steel = flatMaterial(0x6a6e75, 0.35, 0.7), wood = flatMaterial(C.wood, 0.8);
  b.add(box(0.034, 0.12, 0.05), wood, [0, -0.015, 0.015], [-0.35, 0, 0]); // grip
  b.add(box(0.03, 0.05, 0.1), steel, [0, 0.06, -0.02]); // frame
  b.add(cylZ(0.028, 0.06, 6), steel, [0, 0.07, -0.08]); // cylinder (hex = low-poly fluting)
  b.add(cylZ(0.011, 0.17, 8), steel, [0, 0.083, -0.19]); // barrel
  b.add(box(0.012, 0.012, 0.16), steel, [0, 0.096, -0.19]); // top rib
  b.add(box(0.01, 0.02, 0.02), steel, [0, 0.095, 0.03], [0.6, 0, 0]); // hammer
  b.add(box(0.01, 0.03, 0.04), steel, [0, 0.025, -0.03]);
  const sight = ironSights(b, 0.102, -0.26, 0.02);
  return finishWeapon(b, 'bulldog', [0, 0.083, -0.28], sight, 0.28, [0, -0.02, 0]);
}

const WEAPON_BUILDERS: Record<WeaponId, () => THREE.Group> = {
  ranger: buildRifle,
  ferret: buildSmg,
  mule: buildMarksman,
  thumper: buildShotgun,
  heron: buildSniper,
  pocket: buildPistol,
  bulldog: buildRevolver,
};

// ---------- Floor items ----------
export const AMMO_COLORS: Record<AmmoType, number> = {
  light: 0xd9b23f,
  medium: 0x3f9c7f,
  heavy: 0x2f5596,
  shells: 0xb8402c,
  longshot: 0xc06a28,
};

function buildAmmo(type: AmmoType): THREE.Group {
  const b = new PartBuilder();
  const col = flatMaterial(AMMO_COLORS[type], 0.7);
  const dark = flatMaterial(new THREE.Color(AMMO_COLORS[type]).multiplyScalar(0.55).getHex(), 0.8);
  const brass = flatMaterial(0xc9a24a, 0.35, 0.8);
  const w = type === 'shells' ? 0.26 : 0.3, h = type === 'longshot' ? 0.12 : 0.15, d = 0.18;
  b.add(box(w, h, d), col, [0, h / 2, 0]);
  b.add(box(w + 0.01, 0.03, d + 0.01), dark, [0, h - 0.01, 0]); // lid
  b.add(box(0.08, 0.015, 0.03), dark, [0, h + 0.012, 0]); // handle
  // Rounds sticking out of a corner to signal "ammo".
  const n = type === 'shells' ? 3 : 4;
  for (let i = 0; i < n; i++) {
    const r = type === 'shells' ? 0.014 : 0.007;
    const len = type === 'longshot' ? 0.1 : type === 'shells' ? 0.06 : 0.05;
    b.add(cylY(r, len, 6), type === 'shells' ? flatMaterial(0xa8301f, 0.6) : brass, [w / 2 - 0.03 - i * (r * 2 + 0.006), h + len / 2 - 0.01, d / 2 - 0.03]);
  }
  b.add(box(0.005, h * 0.5, d * 0.6), flatMaterial(0xe8e4d8, 0.8), [w / 2 + 0.002, h * 0.45, 0]); // label
  return b.build(`ammo:${type}`);
}

function buildCrate(open: boolean): THREE.Group {
  const b = new PartBuilder();
  const wood = flatMaterial(C.crate, 0.85), dark = flatMaterial(C.crateDark, 0.9), metal = flatMaterial(C.metalTrim, 0.5, 0.6);
  const W = 1.0, H = 0.7, D = 0.7;
  const t = 0.05;
  if (open) {
    // Box without the lid, dark interior.
    b.add(box(W, 0.04, D), dark, [0, 0.02, 0]);
    b.add(box(W, H - 0.06, t), wood, [0, H / 2, D / 2 - t / 2]);
    b.add(box(W, H - 0.06, t), wood, [0, H / 2, -D / 2 + t / 2]);
    b.add(box(t, H - 0.06, D - 2 * t), wood, [W / 2 - t / 2, H / 2, 0]);
    b.add(box(t, H - 0.06, D - 2 * t), wood, [-W / 2 + t / 2, H / 2, 0]);
    b.add(box(W - 2 * t, 0.02, D - 2 * t), flatMaterial(0x2a1d10, 1), [0, 0.06, 0]);
    // Lid tipped open, hinged at the back edge.
    const ang = -1.9;
    const hz = -D / 2, hy = H;
    const lidCenter: V3 = [0, hy + Math.sin(-ang) * (D / 2) * 1, hz + Math.cos(-ang) * (D / 2)];
    b.add(box(W + 0.04, 0.06, D + 0.02), wood, lidCenter, [ang, 0, 0]);
    b.add(box(W + 0.06, 0.07, 0.08), dark, [0, lidCenter[1], lidCenter[2]], [ang, 0, 0]);
  } else {
    b.add(box(W, H, D), wood, [0, H / 2, 0]);
    b.add(box(W + 0.04, 0.06, D + 0.04), wood, [0, H + 0.01, 0]); // lid
    // Plank frame on front/back and sides.
    for (const s of [1, -1]) {
      b.add(box(W + 0.01, 0.08, 0.02), dark, [0, 0.08, s * (D / 2 + 0.005)]);
      b.add(box(W + 0.01, 0.08, 0.02), dark, [0, H - 0.08, s * (D / 2 + 0.005)]);
      b.add(box(0.08, H, 0.02), dark, [W / 2 - 0.04, H / 2, s * (D / 2 + 0.005)]);
      b.add(box(0.08, H, 0.02), dark, [-W / 2 + 0.04, H / 2, s * (D / 2 + 0.005)]);
      b.add(box(0.07, H * 1.12, 0.02), dark, [0, H / 2, s * (D / 2 + 0.006)], [0, 0, Math.atan2(H, W) * 1.0]);
      b.add(box(0.02, 0.08, D + 0.01), dark, [s * (W / 2 + 0.005), H - 0.08, 0]);
      b.add(box(0.02, 0.08, D + 0.01), dark, [s * (W / 2 + 0.005), 0.08, 0]);
    }
    b.add(box(0.1, 0.12, 0.03), metal, [0, H - 0.04, D / 2 + 0.02]); // latch
  }
  // Metal corner caps.
  for (const sx of [1, -1]) for (const sz of [1, -1]) b.add(box(0.07, 0.07, 0.07), metal, [sx * (W / 2 - 0.02), 0.035, sz * (D / 2 - 0.02)]);
  return b.build(open ? 'crate-open' : 'crate');
}

function buildCache(open: boolean): THREE.Group {
  const b = new PartBuilder();
  const olive = flatMaterial(C.olive, 0.7, 0.15), dark = flatMaterial(C.oliveDark, 0.75, 0.15), metal = flatMaterial(0x9a9c94, 0.4, 0.7);
  const stencil = flatMaterial(0xd8d2b0, 0.8);
  const W = 0.95, H = 0.3, D = 0.48;
  b.add(box(W, H, D), olive, [0, H / 2, 0]);
  b.add(box(W + 0.02, 0.04, D + 0.02), dark, [0, 0.03, 0]); // base rim
  b.add(box(W + 0.02, 0.04, D + 0.02), dark, [0, H - 0.02, 0]); // seam
  b.add(box(0.3, 0.05, 0.006), stencil, [0, H * 0.5, D / 2 + 0.003]);
  for (const sx of [1, -1]) {
    b.add(box(0.03, 0.06, 0.02), metal, [sx * 0.3, H - 0.02, D / 2 + 0.012]); // latches
    b.add(box(0.03, 0.03, 0.14), metal, [sx * (W / 2 + 0.02), H * 0.6, 0]); // side handles
  }
  if (open) {
    b.add(box(W - 0.06, 0.02, D - 0.06), flatMaterial(0x1e2214, 1), [0, H - 0.01, 0]); // interior foam
    const ang = -1.75;
    const lidH = 0.14;
    // Lid hinged at the back top edge.
    const cy = H + Math.sin(-ang) * D / 2;
    const cz = -D / 2 + Math.cos(-ang) * D / 2;
    b.add(box(W, lidH, D), olive, [0, cy, cz - lidH / 2], [ang, 0, 0]);
    b.add(box(0.3, 0.006, 0.05), stencil, [0, cy, cz - lidH - 0.004], [ang, 0, 0]);
  } else {
    b.add(box(W, 0.14, D), olive, [0, H + 0.07, 0]); // lid
    b.add(box(W - 0.2, 0.02, D - 0.2), dark, [0, H + 0.15, 0]); // lid panel
    b.add(box(0.2, 0.025, 0.035), metal, [0, H + 0.16, 0]); // carry handle
  }
  return b.build(open ? 'cache-open' : 'cache');
}

function buildPlate(): THREE.Group {
  const b = new PartBuilder();
  const shell = flatMaterial(0x3b4048, 0.6, 0.3), band = flatMaterial(0x4aa3d8, 0.5, 0.2, 0x0a2a3a);
  // Lying flat; taper the top corners with two angled blocks.
  b.add(box(0.25, 0.03, 0.24), shell, [0, 0.015, 0.03]);
  b.add(box(0.17, 0.03, 0.1), shell, [0, 0.015, -0.13]);
  b.add(box(0.07, 0.03, 0.07), shell, [0.08, 0.015, -0.1], [0, Math.PI / 4, 0]);
  b.add(box(0.07, 0.03, 0.07), shell, [-0.08, 0.015, -0.1], [0, Math.PI / 4, 0]);
  b.add(box(0.2, 0.008, 0.035), band, [0, 0.033, 0.02]);
  return b.build('plate');
}

function buildMedkit(): THREE.Group {
  const b = new PartBuilder();
  const body = flatMaterial(0xe6e2d8, 0.6), red = flatMaterial(0xc8302c, 0.6), dark = flatMaterial(0x6a6a66, 0.6);
  b.add(box(0.32, 0.12, 0.22), body, [0, 0.06, 0]);
  b.add(box(0.33, 0.02, 0.23), dark, [0, 0.07, 0]); // zip seam
  b.add(box(0.12, 0.006, 0.04), red, [0, 0.123, 0]);
  b.add(box(0.04, 0.006, 0.12), red, [0, 0.123, 0]);
  b.add(box(0.12, 0.02, 0.02), dark, [0, 0.13, -0.08]); // handle
  return b.build('medkit');
}

// ---------- Training target ----------
function buildTarget(): THREE.Group {
  const b = new PartBuilder();
  const bodyMat = flatMaterial(0xc98a4b, 0.85);
  const ringMat = flatMaterial(0xe8e0cc, 0.8);
  const redMat = flatMaterial(0xb33a2a, 0.8);
  const standMat = flatMaterial(0x3a3c40, 0.6, 0.4);
  b.addNamed('part:body', [
    { geo: box(0.13, 0.82, 0.15), pos: [-0.1, 0.43, 0] }, // legs
    { geo: box(0.13, 0.82, 0.15), pos: [0.1, 0.43, 0] },
    { geo: box(0.44, 0.62, 0.24), pos: [0, 1.15, 0] }, // torso
    { geo: box(0.34, 0.1, 0.22), pos: [0, 0.87, 0] }, // hips
    { geo: box(0.11, 0.6, 0.12), pos: [-0.29, 1.12, 0], rot: [0, 0, 0.12] }, // arms
    { geo: box(0.11, 0.6, 0.12), pos: [0.29, 1.12, 0], rot: [0, 0, -0.12] },
    { geo: cylY(0.06, 0.12, 6), pos: [0, 1.5, 0] }, // neck
  ], bodyMat);
  // Painted rings on the chest (still body hits).
  b.addNamed('part:body', [
    { geo: cylZ(0.15, 0.01, 12), pos: [0, 1.2, -0.122] },
    { geo: cylZ(0.05, 0.01, 10), pos: [0, 1.2, 0.122] },
  ], ringMat);
  b.addNamed('part:body', [
    { geo: cylZ(0.1, 0.012, 12), pos: [0, 1.2, -0.123] },
    { geo: cylZ(0.15, 0.01, 12), pos: [0, 1.2, 0.121] },
  ], redMat);
  b.addNamed('part:head', [
    { geo: new THREE.IcosahedronGeometry(0.13, 1), pos: [0, 1.66, 0], scale: [0.95, 1.08, 1] },
  ], bodyMat);
  b.addNamed('part:base', [
    { geo: cylY(0.3, 0.05, 8), pos: [0, 0.025, 0] },
  ], standMat);
  const g = b.build('target');
  return g;
}

// ---------- Nature ----------
function buildConifer(): THREE.Group {
  const b = new PartBuilder();
  const trunk = flatMaterial(0x5a3c26, 0.95), leaves = flatMaterial(0x2f5a32, 0.9);
  b.add(cylY(0.17, 2.2, 6, 0.26), trunk, [0, 1.1, 0]);
  b.add(new THREE.ConeGeometry(2.1, 3.0, 7), leaves, [0, 2.9, 0]);
  b.add(new THREE.ConeGeometry(1.65, 2.6, 7), leaves, [0, 4.4, 0], [0, 0.4, 0]);
  b.add(new THREE.ConeGeometry(1.1, 2.3, 7), leaves, [0, 5.8, 0], [0, 0.8, 0]);
  b.add(new THREE.ConeGeometry(0.55, 1.5, 6), leaves, [0, 7.0, 0]);
  return b.build('tree');
}

function buildBroadleaf(): THREE.Group {
  const b = new PartBuilder();
  const trunk = flatMaterial(0x6a4a30, 0.95), leaves = flatMaterial(0x4f7f36, 0.9);
  b.add(cylY(0.16, 3.0, 6, 0.28), trunk, [0, 1.5, 0]);
  b.add(cylY(0.07, 1.4, 5, 0.1), trunk, [0.4, 3.0, 0], [0, 0, -0.7]);
  b.add(new THREE.IcosahedronGeometry(1.9, 0), leaves, [0, 4.4, 0]);
  b.add(new THREE.IcosahedronGeometry(1.3, 0), leaves, [1.1, 3.9, 0.4], [0.5, 0.3, 0]);
  b.add(new THREE.IcosahedronGeometry(1.2, 0), leaves, [-0.9, 3.8, -0.6], [0.2, 1.1, 0]);
  b.add(new THREE.IcosahedronGeometry(1.0, 0), leaves, [0.2, 5.6, 0.3], [0.9, 0, 0.3]);
  return b.build('tree');
}

function jitter(geo: THREE.BufferGeometry, amount: number, seed: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // Hash on the rounded position so shared corners move together.
    const hx = Math.round(x * 1000), hy = Math.round(y * 1000), hz = Math.round(z * 1000);
    const s = 1 + (hash2(hx + hz * 7, hy, seed) - 0.5) * 2 * amount;
    p.setXYZ(i, x * s, y * s * 0.8, z * s);
  }
  p.needsUpdate = true;
  return g;
}

function buildRock(variant = 0): THREE.Group {
  const b = new PartBuilder();
  const stone = flatMaterial(0x8b8a84, 0.95);
  b.add(jitter(new THREE.DodecahedronGeometry(0.9, 0), 0.28, 17 + variant), stone, [0, 0.45, 0], [0, 0, 0], [1.25, 0.85, 1]);
  b.add(jitter(new THREE.IcosahedronGeometry(0.5, 0), 0.3, 31 + variant), stone, [0.75, 0.2, 0.3], [0.3, 0.7, 0]);
  return b.build('rock');
}

// ---------- First-person arms ----------
/** A forearm sleeve from `start` along `dir`, as a cylinder rotated from +Y. */
function forearm(b: PartBuilder, start: V3, dir: V3, sleeve: THREE.Material, cuff: THREE.Material) {
  const d = new THREE.Vector3(...dir).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
  const e = new THREE.Euler().setFromQuaternion(q);
  const at = (t: number): V3 => [start[0] + d.x * t, start[1] + d.y * t, start[2] + d.z * t];
  b.add(cylY(0.032, 0.05, 8), cuff, at(0.025), [e.x, e.y, e.z]);
  b.add(cylY(0.047, 0.3, 8, 0.036), sleeve, at(0.2), [e.x, e.y, e.z]);
}

function buildArms(): THREE.Group {
  const glove = flatMaterial(0x3b3a32, 0.85), sleeve = flatMaterial(0x5a6248, 0.95), cuff = flatMaterial(0x1d1e1c, 0.9);
  const right = new PartBuilder();
  right.add(box(0.054, 0.085, 0.056), glove, [0, -0.012, 0.03], [-0.28, 0, 0]);
  right.add(box(0.05, 0.07, 0.03), glove, [0, -0.015, -0.022], [-0.28, 0, 0]);
  right.add(box(0.016, 0.018, 0.07), glove, [0.022, 0.03, -0.04]);
  right.add(box(0.016, 0.018, 0.06), glove, [-0.026, 0.045, -0.008]);
  forearm(right, [0.012, -0.03, 0.07], [0.33, -0.42, 1], sleeve, cuff);
  const left = new PartBuilder();
  left.add(box(0.07, 0.03, 0.09), glove, [0, -0.022, 0]);
  left.add(box(0.014, 0.045, 0.085), glove, [0.036, 0, 0]);
  left.add(box(0.016, 0.04, 0.06), glove, [-0.037, -0.005, 0.012]);
  forearm(left, [-0.01, -0.04, 0.045], [-0.42, -0.5, 1], sleeve, cuff);
  const g = new THREE.Group();
  g.name = 'arms';
  g.add(right.build('arm_right'), left.build('arm_left'));
  return g;
}

// ---------- Drop vehicles (used from Phase 3) ----------
function buildPlane(): THREE.Group {
  const b = new PartBuilder();
  const hull = flatMaterial(0x6f7a68, 0.55, 0.4), dark = flatMaterial(0x3a4036, 0.6, 0.3);
  b.add(cylZ(1.6, 16, 12), hull);
  b.add(cylZ(1.6, 4, 12, 0.5), hull, [0, 0, -10]);
  b.add(cylZ(0.45, 6, 12, 1.6), hull, [0, 0.4, 11]);
  b.add(box(28, 0.35, 3.4), hull, [0, 1.2, -1.5]);
  for (const s of [1, -1]) for (const x of [4.5, 9]) b.add(cylZ(0.55, 3.2, 8), dark, [s * x, 0.7, -3.2]);
  b.add(box(0.3, 4, 3), hull, [0, 2.8, 12.6], [0.25, 0, 0]);
  b.add(box(9, 0.25, 2.2), hull, [0, 1, 12.8]);
  return b.build('plane');
}

function buildParachute(): THREE.Group {
  const b = new PartBuilder();
  const cells = [flatMaterial(0xd9572b, 0.8), flatMaterial(0xe8dcc0, 0.8)];
  const n = 9, span = 7, radius = 5;
  for (let i = 0; i < n; i++) {
    const ang = ((i + 0.5) / n - 0.5) * span / radius;
    b.add(box(span / n * 1.02, 0.32, 2.4), cells[i % 2], [Math.sin(ang) * radius, 4.2 + Math.cos(ang) * radius - radius, 0], [0, 0, -ang]);
  }
  return b.build('parachute');
}

// ---------- Public API ----------
/** Extra variants WorldView can use for visual variety (not part of the AssetKey set). */
export const proceduralExtras = {
  conifer: buildConifer,
  broadleaf: buildBroadleaf,
  rock: buildRock,
};

/** Build the procedural model for a key. Callers should cache the result and clone it. */
export function buildProcedural(key: AssetKey): THREE.Object3D {
  if (key.startsWith('weapon:')) {
    const id = key.slice(7) as WeaponId;
    const fn = WEAPON_BUILDERS[id];
    if (fn) return fn();
  }
  if (key.startsWith('ammo:')) return buildAmmo(key.slice(5) as AmmoType);
  switch (key) {
    case 'crate': return buildCrate(false);
    case 'crate-open': return buildCrate(true);
    case 'cache': return buildCache(false);
    case 'cache-open': return buildCache(true);
    case 'plate': return buildPlate();
    case 'medkit': return buildMedkit();
    case 'target': return buildTarget();
    case 'tree': return buildConifer();
    case 'rock': return buildRock();
    case 'arms': return buildArms();
    case 'plane': return buildPlane();
    case 'parachute': return buildParachute();
    case 'character:operator': {
      const g = buildTarget();
      g.name = 'character:operator';
      return g;
    }
  }
  // Unknown key: a visible magenta cube so mistakes are obvious.
  const g = new THREE.Group();
  g.name = String(key);
  g.add(new THREE.Mesh(box(0.3, 0.3, 0.3).translate(0, 0.15, 0), flatMaterial(0xff00ff)));
  return g;
}
