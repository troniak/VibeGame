/**
 * Tileable surface textures generated in code (no image files, works without a DOM). Each covers `metres` of
 * wall or ground per repeat; geometry carries UVs in metres and materials scale them. Colours are close to
 * neutral so vertex colours can tint them. Built on first use and shared.
 */
import * as THREE from 'three';

const SIZE = 256;
type Px = [number, number, number];
/** Colour (0-255 sRGB) at pixel (x, y); alpha optional. */
type Shader = (x: number, y: number) => Px | [number, number, number, number];

/** Integer hash to 0..1. */
export function h2(x: number, y: number, s: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 2147483647 - 1640531527);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise that repeats every `cells` cells over the texture. */
function noise(x: number, y: number, cells: number, s: number): number {
  const fx = (x / SIZE) * cells, fy = (y / SIZE) * cells;
  const ix = Math.floor(fx), iy = Math.floor(fy);
  const tx = fx - ix, ty = fy - iy, u = tx * tx * (3 - 2 * tx), v = ty * ty * (3 - 2 * ty);
  const w = (a: number) => ((a % cells) + cells) % cells;
  const a = h2(w(ix), w(iy), s), b = h2(w(ix + 1), w(iy), s), c = h2(w(ix), w(iy + 1), s), d = h2(w(ix + 1), w(iy + 1), s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** 0..1 fractal noise, tileable. */
function fractal(x: number, y: number, cells: number, s: number, oct = 4): number {
  let v = 0, a = 0.5, n = 0;
  for (let i = 0; i < oct; i++) { v += noise(x, y, cells << i, s + i * 17) * a; n += a; a *= 0.5; }
  return v / n;
}

const grey = (v: number, r = 1, g = 1, b = 1): Px => [v * r, v * g, v * b];

const SHADERS: Record<string, Shader> = {
  grass: (x, y) => {
    const n = fractal(x, y, 6, 1), blade = h2(x, y >> 2, 3) * 0.6 + noise(x, y, 96, 4) * 0.4;
    const v = 150 + n * 60 + blade * 62 - 40;
    return [v * 0.94, v, v * 0.82];
  },
  dirt: (x, y) => {
    const v = 150 + fractal(x, y, 5, 11) * 90 - 30 + (h2(x, y, 12) - 0.5) * 22;
    const stone = noise(x, y, 40, 14) > 0.83 ? 34 : 0;
    return [v + stone, v * 0.97 + stone, v * 0.92 + stone];
  },
  cliff: (x, y) => {
    // Horizontal strata, broken by warping and vertical cracks.
    const warp = fractal(x, y, 4, 21) * 46;
    const layer = Math.floor(y / 14 + warp / 14);
    const strata = h2(layer % 18, 5, 22) * 60, edge = ((y + warp) % 14) < 2 ? -46 : 0;
    const crack = Math.abs(fractal(x, y, 7, 23) - 0.5) < 0.012 ? -50 : 0;
    const v = 138 + strata + edge + crack + fractal(x, y, 16, 24) * 40;
    return [v, v * 0.97, v * 0.92];
  },
  sand: (x, y) => { const v = 208 + fractal(x, y, 8, 31) * 34 + (h2(x, y, 32) - 0.5) * 16; return grey(v, 1, 0.99, 0.95); },
  asphalt: (x, y) => {
    const v = 150 + (h2(x, y, 41) - 0.5) * 60 + fractal(x, y, 5, 42) * 50 - (Math.abs(fractal(x, y, 5, 44) - 0.5) < 0.006 ? 60 : 0);
    return grey(v);
  },
  /** Cast slabs with an expansion joint around the tile (one slab per repeat). */
  slab: (x, y) => {
    const e = Math.min(x, y, SIZE - 1 - x, SIZE - 1 - y);
    const stain = fractal(x, y, 4, 51) * 34 + (h2(x, y, 52) - 0.5) * 12;
    return grey(e < 2 ? 96 : e < 4 ? 232 : 196 + stain, 1, 0.99, 0.96);
  },
  plaster: (x, y) => grey(206 + fractal(x, y, 5, 61) * 42 - (fractal(x, y, 9, 63) > 0.68 ? 14 : 0) + (h2(x, y, 62) - 0.5) * 9),
  concrete: (x, y) => grey(186 + fractal(x, y, 4, 71) * 56 + (h2(x, y, 72) - 0.5) * 16 - (noise(x, y, 60, 73) > 0.93 ? 34 : 0), 1, 0.99, 0.97),
  /** Precast concrete: panel joints and four tie holes. */
  formwork: (x, y) => {
    const e = Math.min(x, y, SIZE - x, SIZE - y);
    let v = 188 + fractal(x, y, 4, 81) * 48 + (h2(x, y, 82) - 0.5) * 14 - fractal(x, 0, 24, 83) * 16;
    if (e < 3) v = 116;
    for (const cx of [56, 200]) for (const cy of [56, 200]) {
      const d = Math.hypot(x - cx, y - cy);
      if (d < 7) v = d < 5 ? 82 : 150;
    }
    return grey(v, 1, 0.99, 0.97);
  },
  brick: (x, y) => {
    const row = Math.floor(y / 16), bx = (x + (row % 2) * 24) % SIZE, col = Math.floor(bx / 48);
    const mx = bx % 48, my = y % 16;
    // (48 px does not divide 256: the last brick of a row is a short one, as at a real corner.)
    if (my < 2 || mx < 2) return grey(202 + (h2(x, y, 91) - 0.5) * 20);
    const v = 176 + h2(col, row, 92) * 62 + fractal(x, y, 16, 93) * 26 + (h2(x, y, 94) - 0.5) * 18;
    return [v, v * (0.9 + h2(col, row, 95) * 0.1), v * 0.9];
  },
  plank: (x, y) => {
    const row = Math.floor(y / 32), joint = (h2(row, 3, 101) * SIZE) | 0;
    if (y % 32 < 2 || Math.abs(x - joint) < 1.5) return grey(92, 1, 0.9, 0.8);
    const grain = noise(x, y * 6, 8, 102 + row) * 34 + noise(x * 0.5, y * 14, 16, 104) * 26;
    const v = 176 + h2(row, x > joint ? 1 : 0, 103) * 44 + grain - 24;
    return [v, v * 0.84, v * 0.64];
  },
  tile: (x, y) => {
    const e = Math.min(x % 64, y % 64);
    return grey(e < 2 ? 142 : 196 + h2(x >> 6, y >> 6, 111) * 18 + fractal(x, y, 8, 112) * 18);
  },
  siding: (x, y) => { // vertical timber boards
    const col = Math.floor(x / 32);
    if (x % 32 < 3) return grey(96);
    return grey(178 + h2(col, 1, 121) * 44 + noise(x * 10, y, 8, 122) * 30 - (fractal(x, y, 6, 123) > 0.66 ? 26 : 0));
  },
  log: (x, y) => { // stacked round logs, chinked with clay
    const t = (y % 64) / 64, r = Math.sin(t * Math.PI);
    if (t < 0.07 || t > 0.95) return grey(214, 1, 0.97, 0.9);
    return grey(96 + r * 120 + noise(x, y * 5, 8, 131) * 36 - 18, 1, 0.97, 0.92);
  },
  corrugated: (x, y) => {
    const w = Math.sin((x / 16) * Math.PI * 2);
    return grey(182 + w * 44 + fractal(x, y, 5, 141) * 26 - (y < 2 ? 50 : 0) - (fractal(x, y, 7, 142) > 0.7 ? 26 : 0));
  },
  metal: (x, y) => grey(188 + fractal(x, y, 6, 151) * 34 + ((x + y) % 32 < 2 || (x - y + SIZE) % 32 < 2 ? 18 : 0) + (h2(x, y, 152) - 0.5) * 10),
  shingle: (x, y) => {
    const row = Math.floor(y / 32), sx = (x + (row % 2) * 16) % SIZE, col = Math.floor(sx / 32);
    const edge = y % 32 < 3 || sx % 32 < 2 ? -60 : 0;
    return grey(160 + h2(col, row, 161) * 60 + edge + (h2(x, y, 162) - 0.5) * 24);
  },
  roof: (x, y) => grey(150 + (h2(x, y, 171) - 0.5) * 70 + fractal(x, y, 5, 172) * 40),
  bark: (x, y) => grey(120 + noise(x * 4, y, 16, 181) * 90 + (h2(x, y, 182) - 0.5) * 24),
  birch: (x, y) => { const s = noise(x, y * 5, 6, 191) > 0.74 && noise(x, y, 5, 192) > 0.4; return grey(s ? 58 : 222 + noise(x, y, 40, 193) * 24, 1, 0.99, 0.96); },
  hay: (x, y) => grey(150 + noise(x, y * 8, 16, 201) * 100, 1, 0.98, 0.9),
};

/** Metres covered by one repeat. */
export const TEXTURE_METRES: Record<string, number> = {
  grass: 4, dirt: 5, cliff: 9, sand: 5, asphalt: 5, slab: 4, plaster: 4, concrete: 4, formwork: 2.4, brick: 2, plank: 1.6,
  tile: 2.4, siding: 1.8, log: 1.1, corrugated: 2, metal: 2, shingle: 1.8, roof: 4, bark: 1, birch: 1.5, hay: 1,
};

const cache = new Map<string, THREE.DataTexture>();

function make(shader: Shader, size = SIZE): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = shader(x, y), i = (y * size + x) * 4;
    for (let k = 0; k < 3; k++) data[i + k] = Math.max(0, Math.min(255, c[k]));
    data[i + 3] = c.length > 3 ? Math.max(0, Math.min(255, c[3]!)) : 255;
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** A surface texture whose UVs are in metres. */
export function surface(name: string): THREE.DataTexture {
  let t = cache.get(name);
  if (!t) {
    t = make(SHADERS[name]);
    t.name = name;
    const m = TEXTURE_METRES[name] ?? 1;
    t.repeat.set(1 / m, 1 / m);
    cache.set(name, t);
  }
  return t;
}

/** Alpha-cutout leaf cluster: overlapping leaves thinning out toward the edge. `kind` picks the leaf shape. */
export function leafTexture(kind: 'broad' | 'needle' | 'birch' | 'bush' | 'tuft'): THREE.DataTexture {
  const key = `leaf:${kind}`;
  let t = cache.get(key);
  if (t) return t;
  const n = 256, buf = new Float32Array(n * n * 4);
  const seed = kind.length * 31;
  const leaf = (cx: number, cy: number, len: number, wid: number, ang: number, shade: number) => {
    const c = Math.cos(ang), s = Math.sin(ang), R = Math.ceil(len);
    for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(n - 1, cy + R); y++) {
      for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(n - 1, cx + R); x++) {
        const u = ((x - cx) * c + (y - cy) * s) / len, v = (-(x - cx) * s + (y - cy) * c) / wid;
        const w = 1 - u * u;
        if (w <= 0 || Math.abs(v) > w) continue;
        const i = (y * n + x) * 4, g = shade * (0.88 + 0.24 * (1 - Math.abs(v)) - (Math.abs(v) < 0.1 ? 0.12 : 0));
        buf[i] = g * 0.93; buf[i + 1] = g; buf[i + 2] = g * 0.8; buf[i + 3] = 1;
      }
    }
  };
  if (kind === 'tuft') {
    // Grass blades fanning up from the bottom edge (v = 0).
    for (let i = 0; i < 46; i++) {
      const x0 = n * (0.2 + 0.6 * h2(i, 1, seed)), lean = (h2(i, 2, seed) - 0.5) * 1.1, H = n * (0.45 + 0.5 * h2(i, 3, seed));
      const sh = 150 + 90 * h2(i, 4, seed);
      for (let y = 0; y < H; y++) {
        const t2 = y / H, x = x0 + lean * t2 * t2 * n * 0.45, w = 4.2 * (1 - t2) + 0.6;
        for (let xx = Math.floor(x - w); xx <= x + w; xx++) {
          if (xx < 0 || xx >= n) continue;
          const k = (y * n + xx) * 4, g = sh * (0.55 + 0.45 * t2);
          buf[k] = g * 0.95; buf[k + 1] = g; buf[k + 2] = g * 0.7; buf[k + 3] = 1;
        }
      }
    }
  } else {
    const count = kind === 'needle' ? 520 : kind === 'birch' ? 210 : 250;
    for (let i = 0; i < count; i++) {
      const a = h2(i, 1, seed) * Math.PI * 2, r = Math.sqrt(h2(i, 2, seed)) * n * 0.41;
      const depth = i / count, shade = 120 + depth * 105 + h2(i, 3, seed) * 25;
      const cx = n / 2 + Math.cos(a) * r, cy = n / 2 + Math.sin(a) * r;
      if (kind === 'needle') leaf(cx, cy, 20 + 14 * h2(i, 4, seed), 2.4, a + (h2(i, 5, seed) - 0.5), shade);
      else if (kind === 'birch') leaf(cx, cy, 9 + 5 * h2(i, 4, seed), 6, h2(i, 5, seed) * 6.3, shade);
      else leaf(cx, cy, 14 + 9 * h2(i, 4, seed), 8, h2(i, 5, seed) * 6.3, shade);
    }
  }
  // Bleed colour into transparent texels so mipmaps do not darken the edges.
  const avg = [kind === 'needle' ? 150 : 165, 180, 140];
  t = make((x, y) => {
    const i = (y * n + x) * 4;
    return buf[i + 3] ? [buf[i], buf[i + 1], buf[i + 2], 255] : [avg[0], avg[1], avg[2], 0];
  }, n);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.name = key;
  cache.set(key, t);
  return t;
}

/** Bold sign lettering on a coloured panel. A plain panel where there is no DOM (tests). */
export function signTexture(text: string, bg: string, fg: string, aspect: number): THREE.Texture {
  const key = `sign:${text}:${bg}:${fg}:${aspect.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let t: THREE.Texture;
  if (typeof document === 'undefined') {
    t = make(() => [90, 90, 90], 2);
  } else {
    const c = document.createElement('canvas');
    c.height = 128; c.width = Math.round(Math.min(1024, 128 * aspect));
    const g = c.getContext('2d')!;
    g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = fg; g.lineWidth = 6; g.strokeRect(8, 8, c.width - 16, c.height - 16);
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    let px = 84;
    do { g.font = `900 ${px}px Impact, "Arial Black", Arial, sans-serif`; px -= 4; } while (px > 18 && g.measureText(text).width > c.width - 44);
    g.fillText(text, c.width / 2, c.height / 2 + 4);
    t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
  }
  t.name = key;
  cache.set(key, t as THREE.DataTexture);
  return t;
}
