/** Draws the enterable structures (shared/src/structures.ts): one merged mesh per surface material. */
import * as THREE from 'three';
import type { Island } from '../../../shared/src/island';
import { hash2 } from '../../../shared/src/rng';
import type { Solid, SolidMat } from '../../../shared/src/solids';
import { towerFlavour, type Structure } from '../../../shared/src/structures';
import { Soup } from './geom';
import { signTexture, surface } from './textures';

/** Texture and base tint per surface. `tinted`: takes the building's own wall colour. */
const LOOK: Record<Exclude<SolidMat, 'glass' | 'frosted'>, { tex: string | null; color: number; tinted?: boolean; rough?: number; metal?: number }> = {
  brick: { tex: 'brick', color: 0xb5604a, tinted: true },
  plaster: { tex: 'plaster', color: 0xe2dccd, tinted: true },
  concrete: { tex: 'concrete', color: 0xb9b6ad },
  formwork: { tex: 'formwork', color: 0xb4b2a8, tinted: true },
  siding: { tex: 'siding', color: 0xa5402f, tinted: true },
  log: { tex: 'log', color: 0xb98a5a, tinted: true },
  corrugated: { tex: 'corrugated', color: 0x9fb0b8, tinted: true, rough: 0.55, metal: 0.35 },
  tile: { tex: 'tile', color: 0xa9adb0, rough: 0.4 },
  plank: { tex: 'plank', color: 0xd0a878 },
  roof: { tex: 'roof', color: 0x77787a },
  shingle: { tex: 'shingle', color: 0x7a5a4a },
  metal: { tex: 'metal', color: 0x84898d, rough: 0.5, metal: 0.5 },
  trim: { tex: 'concrete', color: 0xd6d8da, tinted: true, rough: 0.6 },
  earth: { tex: 'grass', color: 0x84a84e },
  furniture: { tex: 'plank', color: 0xc9a57c },
  sandbag: { tex: 'hay', color: 0xa8976c },
};

const STAIRS = new Set<SolidMat>(['concrete', 'plank', 'tile', 'metal']);

const SHOP_NAMES = ['CORNER MARKET', 'PIXEL PAWN', 'RAMEN 88', 'HARDWARE', 'LAUNDROMAT', 'PHARMACY', 'RECORDS', 'DINER'];
const OFFICE_NAMES = ['KESTREL TOWER', 'NORTHWIND', 'HALCYON', 'MERIDIAN'];
const WAREHOUSE_NAMES: Record<string, string[]> = {
  tidewater: ['TIDEWATER FREIGHT', 'PIER 4 STORAGE'], copper: ['COPPER WORKS', 'WIRE & CABLE'], smelter: ['SMELTER WORKS', 'FOUNDRY 2'],
  granite: ['GRANITE SUPPLY'], hawkfield: ['HANGAR A', 'HANGAR B'], redoubt: ['MOTOR POOL'],
};

export interface BuildingView {
  group: THREE.Group;
  /** Meshes with a surface to hit (for impact effects). */
  meshes: THREE.Mesh[];
}

export function buildStructures(island: Island): BuildingView {
  const group = new THREE.Group();
  group.name = 'buildings';
  const soups = new Map<string, Soup>();
  const soup = (k: string) => { let s = soups.get(k); if (!s) soups.set(k, (s = new Soup())); return s; };
  const signs: { text: string; bg: string; fg: string; x: number; y: number; z: number; nx: number; nz: number; w: number; h: number }[] = [];
  const kindOf = new Map(island.pois.map(p => [p.id, p.kind]));

  const corners = (s: Solid): [number, number, number, number] => {
    const lo = s.minY, hi = s.maxY;
    switch (s.slope) {
      case 1: return [lo, hi, hi, lo];
      case 2: return [hi, lo, lo, hi];
      case 3: return [lo, lo, hi, hi];
      case 4: return [hi, hi, lo, lo];
      default: return [hi, hi, hi, hi];
    }
  };
  /** Walkable ramps are drawn as a flight of steps around the same slope. */
  const steps = (out: Soup, s: Solid) => {
    const n = Math.max(2, Math.round((s.maxY - s.minY) / 0.2)), alongX = s.slope === 1 || s.slope === 2, up = s.slope === 1 || s.slope === 3;
    for (let i = 0; i < n; i++) {
      const y = s.minY + ((i + 0.75) / n) * (s.maxY - s.minY), k = up ? i : n - 1 - i;
      const lo = alongX ? s.minX : s.minZ, len = (alongX ? s.maxX - s.minX : s.maxZ - s.minZ) / n;
      const a = lo + k * len, b = a + len, y0 = s.thick !== undefined ? y - s.thick - 0.1 : s.minY - 0.05;
      const T: [number, number, number, number] = [y, y, y, y], B: typeof T = [y0, y0, y0, y0];
      if (alongX) out.prism(a, b, s.minZ, s.maxZ, T, B); else out.prism(s.minX, s.maxX, a, b, T, B);
    }
  };
  // Textures are darker than white, so lift the tints a little.
  const wash = new THREE.Color(), WHITE = new THREE.Color(0xffffff);
  const solid = (s: Solid) => {
    const top = corners(s), b = s.minY;
    const bottom = s.slope && s.thick !== undefined ? top.map(t => t - s.thick!) as typeof top : [b, b, b, b] as typeof top;
    const k = s.mat;
    const look = k === 'glass' || k === 'frosted' ? null : LOOK[k];
    const out = soup(k);
    out.color(look ? wash.setHex(s.tint !== undefined && (look.tinted || k === 'furniture' || k === 'shingle') ? s.tint : look.color).lerp(WHITE, 0.16) : 0xffffff);
    if (s.slope && STAIRS.has(k)) { steps(out, s); return; }
    out.prism(s.minX, s.maxX, s.minZ, s.maxZ, top, bottom);
  };

  (island.structures ?? []).forEach((st: Structure, idx) => {
    const b = st.building, arch = b.arch!, kind = kindOf.get(b.poi) ?? 'urban';
    const r = (k: number) => hash2(idx, k, island.config.seed);
    for (const s of st.solids) solid(s);

    // Door and window frames, sills, roll-up shutters and open door leaves.
    const frame = soup('frame');
    for (const o of st.openings) {
      const alongX = o.axis === 'x', depth = o.t + 0.1, T = o.kind === 'window' && arch === 'office' ? 0.05 : 0.09;
      const put = (a: number, y: number, w: number, h: number, d = depth, off = 0) => {
        const x = o.x + (alongX ? a : o.nx * off), z = o.z + (alongX ? o.nz * off : a);
        frame.box(x, y, z, alongX ? w : d, h, alongX ? d : w);
      };
      const H = o.y1 - o.y0, mid = (o.y0 + o.y1) / 2;
      frame.color(o.kind === 'rollup' ? 0x8a6d2a : arch === 'cabin' || arch === 'barn' ? 0xe8e0cc : arch === 'office' ? 0x2c3238 : 0x4a4740);
      if (arch === 'bunker' && o.kind === 'open') continue;
      for (const s of [-1, 1]) put(s * (o.w / 2 - T / 2), mid, T, H);
      put(0, o.y1 - T / 2, o.w, T);
      if (o.kind === 'window') {
        put(0, o.y0 + T / 2, o.w + 0.16, T, depth + 0.12);
        if (arch !== 'office') { put(0, mid, 0.05, H, 0.1); put(0, mid, o.w, 0.05, 0.1); }
      } else if (o.kind === 'rollup' && arch === 'warehouse') {
        frame.color(0xb9bdbf);
        put(0, o.y1 - 0.18, o.w, 0.36, 0.42, 0.1); // shutter drum
      } else if (o.kind === 'door' && o.w < 2.2) {
        // The dark door leaf stands open, folded flat against the inside wall.
        frame.color(arch === 'bunker' ? 0x3c4638 : 0x2a211b);
        put(o.w / 2 + 0.52, mid - 0.03, 1, H - 0.06, 0.06, -(o.t / 2 + 0.05));
        frame.color(0xc9b04a);
        put(o.w / 2 + 0.9, o.y0 + 1.05, 0.05, 0.14, 0.12, -(o.t / 2 + 0.07));
      } else if (o.kind === 'rollup') {
        for (const s of [-1, 1]) { frame.color(0x7d2f24); put(s * (o.w / 2 + 0.85), mid, 1.6, H - 0.1, 0.07, o.t / 2 + 0.06); } // barn doors slid open
      }
    }

    // Ceiling panels.
    const glow = soup('glow').color(0xfff2d4);
    for (const l of st.lights) glow.box(l.x, l.y - 0.03, l.z, 1.2, 0.05, 0.5);

    const trim = soup('frame');
    for (const m of st.mounts) {
      const w = (across: number, thick: number) => (m.nz ? [across, thick] : [thick, across]);
      if (m.kind === 'balcony') { // Juliet railing in front of the window
        trim.color(0x2b2d30);
        const [bw, bd] = w(m.w, 0.05);
        for (const y of [0.45, 1.0]) trim.box(m.x + m.nx * 0.16, m.y + y, m.z + m.nz * 0.16, bw, 0.05, bd);
        for (let i = 0; i <= 8; i++) {
          const a = (i / 8 - 0.5) * m.w;
          trim.box(m.x + m.nx * 0.16 + (m.nz ? a : 0), m.y + 0.72, m.z + m.nz * 0.16 + (m.nz ? 0 : a), 0.03, 0.55, 0.03);
        }
      } else if (m.kind === 'ac') {
        const [aw, ad] = w(m.w, 0.4);
        trim.color(0xc7c9c8).box(m.x + m.nx * 0.2, m.y + 0.6, m.z + m.nz * 0.2, aw, m.h, ad);
        const [gw, gd] = w(m.w * 0.8, 0.02);
        trim.color(0x5a5f62).box(m.x + m.nx * 0.41, m.y + 0.6, m.z + m.nz * 0.41, gw, m.h * 0.7, gd);
      } else if (m.kind === 'poster') {
        const [pw, pd] = w(m.w + 0.1, 0.03), [iw, id] = w(m.w, 0.035);
        trim.color(0x33291f).box(m.x + m.nx * 0.02, m.y, m.z + m.nz * 0.02, pw, m.h + 0.1, pd);
        trim.color(new THREE.Color().setHSL(r(41), 0.45, 0.5)).box(m.x + m.nx * 0.025, m.y, m.z + m.nz * 0.025, iw, m.h, id);
        const [sw, sd] = w(m.w * 0.5, 0.04);
        trim.color(new THREE.Color().setHSL((r(41) + 0.45) % 1, 0.55, 0.62)).box(m.x + m.nx * 0.03, m.y + m.h * 0.12, m.z + m.nz * 0.03, sw, m.h * 0.35, sd);
      } else {
        const big = m.h > 1.4;
        const pick = (a: string[]) => a[Math.floor(r(51) * a.length)];
        const text = arch === 'gas' ? (big ? 'GAS 24H' : 'KESTREL FUEL') : arch === 'office' ? pick(OFFICE_NAMES)
          : arch === 'warehouse' ? pick(WAREHOUSE_NAMES[b.poi] ?? ['DEPOT', 'STORAGE']) : pick(SHOP_NAMES);
        const [bg, fg] = arch === 'gas' ? ['#b3261e', '#fff6dc'] : arch === 'warehouse' ? ['#f0e9d6', '#22323c']
          : arch === 'office' ? ['#1d2a35', '#dff1ff'] : pick(['#1f5c4a|#fff3c9', '#8c2f39|#ffe9d6', '#27406b|#f6f1de', '#d79a2b|#2a1c0c']).split('|');
        signs.push({ text, bg, fg, x: m.x + m.nx * 0.09, y: m.y, z: m.z + m.nz * 0.09, nx: m.nx, nz: m.nz, w: m.w, h: m.h });
        if (arch === 'gas' && big) signs.push({ text, bg, fg, x: m.x - m.nx * 0.29, y: m.y, z: m.z - m.nz * 0.29, nx: -m.nx, nz: -m.nz, w: m.w, h: m.h });
        const [sw, sd] = w(m.w + 0.14, 0.14);
        trim.color(0x2f3336).box(m.x, m.y, m.z, sw, m.h + 0.14, sd);
      }
    }
    dressRoof(st, kind, soup, r);
  });

  const meshes: THREE.Mesh[] = [];
  for (const [k, s] of soups) {
    if (s.empty) continue;
    let mat: THREE.Material;
    if (k === 'glass') {
      mat = new THREE.MeshStandardMaterial({ color: 0x86aebf, roughness: 0.04, metalness: 0.85, envMapIntensity: 2.4, transparent: true, opacity: 0.42, depthWrite: false });
    } else if (k === 'frosted') {
      mat = new THREE.MeshStandardMaterial({ color: 0xb8d3d8, roughness: 0.38, metalness: 0.3, envMapIntensity: 1.6, transparent: true, opacity: 0.8 });
    } else if (k === 'glow') {
      mat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    } else {
      const look = LOOK[k as keyof typeof LOOK];
      mat = new THREE.MeshStandardMaterial({
        vertexColors: true, map: look?.tex ? surface(look.tex) : null, roughness: look?.rough ?? 0.88, metalness: look?.metal ?? 0,
      });
    }
    const mesh = new THREE.Mesh(s.geometry(), mat);
    // Walls are closed boxes: casting from both sides stops light leaking along ceilings and floors.
    mat.shadowSide = THREE.DoubleSide;
    mesh.name = `building:${k}`;
    const clear = k === 'glass' || k === 'frosted';
    mesh.castShadow = !clear && k !== 'glow';
    mesh.receiveShadow = !clear;
    if (clear) mesh.renderOrder = 2;
    group.add(mesh);
    if (k !== 'glow') meshes.push(mesh);
  }

  // Signs share one mesh per lettering.
  const byText = new Map<string, typeof signs>();
  for (const s of signs) { const k = `${s.text}|${s.bg}|${(s.w / s.h).toFixed(2)}`; byText.set(k, [...(byText.get(k) ?? []), s]); }
  for (const list of byText.values()) {
    const s0 = list[0], q = new Soup().color(0xffffff);
    for (const s of list) {
      // Right-hand direction seen from the front.
      const rx = s.nz, rz = -s.nx, hw = s.w / 2, hh = s.h / 2;
      const p = (a: number, y: number): [number, number, number] => [s.x + rx * a, s.y + y, s.z + rz * a];
      q.quad(p(-hw, -hh), p(hw, -hh), p(hw, hh), p(-hw, hh), [[0, 0], [1, 0], [1, 1], [0, 1]]);
    }
    const tex = signTexture(s0.text, s0.bg, s0.fg, s0.w / s0.h);
    const mesh = new THREE.Mesh(q.geometry(), new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.6 }));
    mesh.name = 'signs';
    group.add(mesh);
  }
  return { group, meshes };
}

/** Purely visual extras that sit above head height or flush with walls, so they need no collision. */
function dressRoof(st: Structure, kind: string, soup: (k: string) => Soup, r: (k: number) => number): void {
  const b = st.building, top = b.y + b.h;
  const ring = (y: number, h: number, out: number, color: number) => {
    const s = soup('frame').color(color), t = 0.12;
    s.box(b.x, y, b.z + b.d / 2 + out / 2, b.w + out * 2, h, out + t); s.box(b.x, y, b.z - b.d / 2 - out / 2, b.w + out * 2, h, out + t);
    s.box(b.x + b.w / 2 + out / 2, y, b.z, out + t, h, b.d); s.box(b.x - b.w / 2 - out / 2, y, b.z, out + t, h, b.d);
  };
  if (b.arch === 'apartment') { ring(top + 0.72, 0.28, 0.22, 0xd8cdb8); ring(top - 0.2, 0.16, 0.1, 0xcbbfa8); }
  if (b.arch === 'office') ring(top + 0.86, 0.1, 0.06, 0x2c3238);
  if (b.arch === 'shop') ring(top + 0.86, 0.12, 0.08, 0xf0ebe0);
  if (b.arch !== 'tower') return;
  // Towers carry their landmark on four thin legs above the roof deck: headroom stays clear below.
  const f = soup('frame'), y = top, leg = b.w / 2 - 0.35;
  const legs = (h: number, color: number) => {
    f.color(color);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) f.box(b.x + sx * leg, y + h / 2, b.z + sz * leg, 0.16, h, 0.16);
  };
  switch (towerFlavour(kind as Parameters<typeof towerFlavour>[0])) {
    case 'lighthouse':
      legs(2.6, 0xe9e6de);
      f.color(0xe9e6de).cylinder(b.x, y + 2.6, y + 2.85, b.z, 3.2, 3.2, 20);
      soup('glow').color(0xffe7a0).cylinder(b.x, y + 2.85, y + 4.6, b.z, 1.1, 1.1, 14);
      f.color(0xb3322a).cylinder(b.x, y + 4.6, y + 6.2, b.z, 2, 0.1, 20);
      break;
    case 'water':
      legs(2.8, 0x6e5138);
      f.color(0x8a6a48).cylinder(b.x, y + 2.8, y + 6, b.z, 2.7, 2.7, 20);
      f.color(0x6b3b30).cylinder(b.x, y + 6, y + 7.4, b.z, 3, 0.1, 20);
      break;
    case 'comms': {
      legs(2.5, 0x5b6350);
      f.color(0x5b6350).box(b.x, y + 2.6, b.z, b.w, 0.2, b.d);
      f.color(0xa8322a).cylinder(b.x, y + 2.7, y + 11, b.z, 0.22, 0.06, 8);
      f.color(0xdfe3e6);
      for (let i = 0; i < 3; i++) f.box(b.x, y + 5 + i * 2, b.z, 1.6 - i * 0.4, 0.07, 0.07);
      f.cylinder(b.x + 1.8, y + 2.7, y + 3.5, b.z + 1.2, 0.15, 1.1, 14); // dish
      soup('glow').color(0xff4a3a).box(b.x, y + 11.1, b.z, 0.2, 0.2, 0.2);
      break;
    }
    default:
      legs(2.6, 0x5d5a52);
      f.color(r(3) < 0.5 ? 0x5a6b73 : 0x7a5a4a).cylinder(b.x, y + 2.6, y + 4.4, b.z, b.w * 0.76, 0.1, 4, true, Math.PI / 4);
  }
}
