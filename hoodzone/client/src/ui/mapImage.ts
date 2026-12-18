/**
 * Stylised top-down render of Kestrel Isle for the minimap and the full map.
 * Canvas pixel (0,0) is the north-west corner (x = -half, z = -half); +x east → right, +z south → down.
 * Labels are drawn by consumers so they stay crisp at any zoom.
 */
import type { Island } from '../../../shared/src/island';

const cache = new WeakMap<Island, Map<number, HTMLCanvasElement>>();

type RGB = [number, number, number];

const DEEP: RGB = [14, 38, 62];
const SHALLOW: RGB = [40, 108, 132];
const SURF: RGB = [92, 166, 170];
const SAND: RGB = [196, 184, 140];
const GRASS_LOW: RGB = [86, 122, 70];
const GRASS_MID: RGB = [104, 126, 72];
const ROCK: RGB = [128, 120, 104];
const PEAK: RGB = [176, 170, 158];

function mix(a: RGB, b: RGB, t: number): RGB {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function landColor(h: number): RGB {
  if (h < 1.2) return mix(SAND, GRASS_LOW, (h - 0.2) / 1.0);
  if (h < 14) return mix(GRASS_LOW, GRASS_MID, (h - 1.2) / 12.8);
  if (h < 30) return mix(GRASS_MID, ROCK, (h - 14) / 16);
  return mix(ROCK, PEAK, (h - 30) / 18);
}

function waterColor(h: number): RGB {
  // h <= 0. Shallow near the shore and in the river, deep offshore.
  const d = -h;
  if (d < 1.2) return mix(SURF, SHALLOW, d / 1.2);
  return mix(SHALLOW, DEEP, (d - 1.2) / 10);
}

export function worldToMap(island: Island, px: number, x: number, z: number): { u: number; v: number } {
  return { u: ((x + island.half) / island.size) * px, v: ((z + island.half) / island.size) * px };
}

export function mapToWorld(island: Island, px: number, u: number, v: number): { x: number; z: number } {
  return { x: (u / px) * island.size - island.half, z: (v / px) * island.size - island.half };
}

export function renderIslandCanvas(island: Island, px: number): HTMLCanvasElement {
  px = Math.max(16, Math.round(px));
  let byPx = cache.get(island);
  if (!byPx) cache.set(island, (byPx = new Map()));
  const hit = byPx.get(px);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(px, px);
  const data = img.data;
  const mpp = island.size / px; // metres per pixel
  const e = Math.max(1, mpp); // gradient sample offset

  // Light from the north-west.
  const lx = -0.6, lz = -0.6, ly = 0.55;
  const ll = Math.hypot(lx, ly, lz);

  for (let j = 0; j < px; j++) {
    const z = -island.half + (j + 0.5) * mpp;
    for (let i = 0; i < px; i++) {
      const x = -island.half + (i + 0.5) * mpp;
      const h = island.heightAt(x, z);
      let c: RGB;
      if (h <= 0) {
        c = waterColor(h);
      } else {
        c = landColor(h);
        const dx = (island.heightAt(x + e, z) - island.heightAt(x - e, z)) / (2 * e);
        const dz = (island.heightAt(x, z + e) - island.heightAt(x, z - e)) / (2 * e);
        // Normal of the surface y = h(x,z): (-dx, 1, -dz).
        const nl = Math.hypot(dx, 1, dz);
        const lambert = (-dx * lx + ly - dz * lz) / (nl * ll);
        const shade = 0.55 + 0.6 * lambert;
        c = [c[0] * shade, c[1] * shade, c[2] * shade];
        // Faint contour every 6 m.
        if (h > 2 && (h % 6) < 0.25 * Math.max(1, mpp)) c = [c[0] * 0.88, c[1] * 0.88, c[2] * 0.88];
      }
      const o = (j * px + i) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const s = px / island.size;
  const toPx = (x: number, z: number): [number, number] => [(x + island.half) * s, (z + island.half) * s];

  // POI ground tint.
  for (const p of island.pois) {
    const [u, v] = toPx(p.x, p.z);
    const g = ctx.createRadialGradient(u, v, 0, u, v, p.radius * s);
    g.addColorStop(0, 'rgba(210,200,180,0.22)');
    g.addColorStop(1, 'rgba(210,200,180,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(u, v, p.radius * s, 0, Math.PI * 2);
    ctx.fill();
  }

  // Roads: dark casing then light fill.
  ctx.lineCap = 'round';
  for (const pass of [0, 1]) {
    for (const r of island.roads) {
      const [ax, az] = toPx(r.a.x, r.a.z);
      const [bx, bz] = toPx(r.b.x, r.b.z);
      ctx.strokeStyle = pass === 0 ? 'rgba(30,30,28,0.45)' : 'rgba(232,226,208,0.85)';
      ctx.lineWidth = Math.max(pass === 0 ? 2.2 : 1, r.width * s * (pass === 0 ? 1.35 : 0.85));
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(bx, bz);
      ctx.stroke();
    }
  }

  // Bridges.
  ctx.fillStyle = 'rgba(160,140,110,0.95)';
  for (const b of island.bridges) {
    const [u, v] = toPx(b.x, b.z);
    ctx.save();
    ctx.translate(u, v);
    ctx.rotate(Math.atan2(b.dirZ, b.dirX));
    const L = b.length * s, W = Math.max(1.5, b.width * s);
    ctx.fillRect(-L / 2, -W / 2, L, W);
    ctx.restore();
  }

  // Buildings.
  for (const b of island.buildings) {
    const [u, v] = toPx(b.x - b.w / 2, b.z - b.d / 2);
    const w = Math.max(1.5, b.w * s), d = Math.max(1.5, b.d * s);
    ctx.fillStyle = 'rgba(28,30,36,0.88)';
    ctx.fillRect(u, v, w, d);
    if (w > 4) {
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(u + 0.5, v + 0.5, w - 1, d - 1);
    }
  }

  byPx.set(px, canvas);
  return canvas;
}
