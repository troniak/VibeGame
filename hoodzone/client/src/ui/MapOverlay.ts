/** Full-screen island map (M). Click to ping, wheel to zoom, drag to pan. */
import type { HudState, MapOverlayApi } from '../types';
import type { Island } from '../../../shared/src/island';
import { GRID_COLUMNS, GRID_ROWS, gridLabel } from '../../../shared/src/map';
import { drawStormOverlay, drawTeammateMarkers, overlayKey, renderIslandCanvas } from './mapImage';
import { el } from './settings';

const ACCENT = '#ff6a3d';
const FONT = '"Barlow Condensed","Arial Narrow",system-ui,sans-serif';
const MAX_ZOOM = 4;
/** Pointer travel (CSS px) from mousedown beyond which a press is a drag, not a click/ping. */
export const DRAG_THRESHOLD_PX = 4;
/** Vertical space reserved for the title row, legend, footer and flex gaps at the preferred size. */
const CHROME_PX = 170;
/** Absolute minimum chrome (title 30 + legend 13 + foot 14 + 3×10 gaps + borders) that must always fit. */
const MIN_CHROME_PX = 96;
const SIDE_MARGIN_PX = 16;
const MIN_SIZE = 160;

/** True once the pointer has travelled far enough from mousedown to count as a drag (any zoom level). */
export function isDragGesture(dx: number, dy: number, threshold = DRAG_THRESHOLD_PX): boolean {
  return Math.hypot(dx, dy) > threshold;
}

/**
 * CSS size of the square map canvas for a viewport, chosen so the whole overlay
 * (title, canvas, legend, footer) fits in both width and height.
 */
export function computeMapSize(viewW: number, viewH: number): number {
  const preferred = Math.min(viewW * 0.9, viewH - CHROME_PX);
  const hardMax = Math.min(viewW - SIDE_MARGIN_PX, viewH - MIN_CHROME_PX);
  const size = Math.min(Math.max(MIN_SIZE, preferred), hardMax);
  return Math.max(1, Math.floor(size));
}

export class MapOverlay implements MapOverlayApi {
  private readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private readonly coords: HTMLElement;
  private readonly island: Island;
  private src: HTMLCanvasElement;
  private open_ = false;
  private state: HudState | null = null;
  private size = 600; // css px of the square canvas
  private zoom = 1;
  /** World point at the centre of the view. */
  private cx = 0;
  private cz = 0;
  private key = '';
  /** Legend entries for the storm and squad (shown only in online matches). */
  private readonly phase2Legend: HTMLElement[];
  private drag: { x: number; y: number; cx: number; cz: number; moved: boolean } | null = null;
  /** Cached canvas client rect; refreshed on open, resize, zoom change and mousedown. */
  private rect: DOMRect | null = null;
  private attached = false;
  private disposed = false;
  private readonly onResize = () => { if (this.open_) this.layout(); };
  private readonly onMoveBound = (e: MouseEvent) => this.onMove(e);
  private readonly onUpBound = (e: MouseEvent) => this.onUp(e);

  constructor(root: HTMLElement, island: Island, private readonly onPing: (x: number, z: number) => void) {
    this.island = island;
    this.src = renderIslandCanvas(island, 1024);

    this.el = el('div', 'hz-map');
    this.el.id = 'hz-map';
    this.el.hidden = true;

    const head = el('div', 'hz-map-head');
    head.append(el('span', 'hz-brand-mini', 'HoodZone'), el('h2', 'hz-map-title', 'Kestrel Isle'));
    this.coords = el('span', 'hz-map-coords', '');
    head.append(this.coords);

    const wrap = el('div', 'hz-map-wrap hz-panel');
    this.canvas = el('canvas', 'hz-map-canvas');
    wrap.append(this.canvas);

    const legend = el('div', 'hz-map-legend');
    const lg = (cls: string, label: string) => {
      const item = el('span', 'hz-legend-item');
      item.append(el('i', cls), document.createTextNode(label));
      legend.append(item);
    };
    lg('hz-lg-hot', 'Hot drop');
    lg('hz-lg-poi', 'Location');
    lg('hz-lg-ping', 'Ping');
    lg('hz-lg-you', 'You');
    this.phase2Legend = [];
    for (const [c, label] of [['hz-lg-zone', 'Safe zone'], ['hz-lg-next', 'Next circle'], ['hz-lg-mate', 'Squad']] as const) {
      const item = el('span', 'hz-legend-item');
      item.append(el('i', c), document.createTextNode(label));
      item.hidden = true;
      legend.append(item);
      this.phase2Legend.push(item);
    }

    const foot = el('div', 'hz-map-foot', 'Click to ping · Scroll to zoom · Drag to pan · M to close');

    this.el.append(head, wrap, legend, foot);
    this.ctx = this.canvas.getContext('2d')!;
    root.append(this.el);

    this.canvas.addEventListener('mousedown', e => this.onDown(e));
    this.canvas.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('contextmenu', e => e.preventDefault());
    this.el.addEventListener('mousedown', e => e.stopPropagation());
    window.addEventListener('resize', this.onResize);
  }

  get isOpen(): boolean {
    return this.open_;
  }

  open(state: HudState): void {
    if (this.disposed) return;
    this.state = state;
    this.open_ = true;
    this.el.hidden = false;
    this.zoom = 1;
    this.cx = 0;
    this.cz = 0;
    this.attachWindowListeners();
    this.layout();
  }

  close(): void {
    this.open_ = false;
    this.drag = null;
    this.rect = null;
    this.el.hidden = true;
    this.detachWindowListeners();
  }

  /** Remove all window listeners and the overlay element. The instance is unusable afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.close();
    this.disposed = true;
    window.removeEventListener('resize', this.onResize);
    this.el.remove();
  }

  private attachWindowListeners(): void {
    if (this.attached) return;
    window.addEventListener('mousemove', this.onMoveBound);
    window.addEventListener('mouseup', this.onUpBound);
    this.attached = true;
  }

  private detachWindowListeners(): void {
    if (!this.attached) return;
    window.removeEventListener('mousemove', this.onMoveBound);
    window.removeEventListener('mouseup', this.onUpBound);
    this.attached = false;
  }

  update(state: HudState): void {
    this.state = state;
    if (this.open_) this.draw();
  }

  // ---------- view math ----------
  private pxPerMetre(): number {
    return (this.size / this.island.size) * this.zoom;
  }

  private worldToScreen(x: number, z: number): [number, number] {
    const k = this.pxPerMetre();
    return [this.size / 2 + (x - this.cx) * k, this.size / 2 + (z - this.cz) * k];
  }

  private screenToWorld(u: number, v: number): [number, number] {
    const k = this.pxPerMetre();
    return [this.cx + (u - this.size / 2) / k, this.cz + (v - this.size / 2) / k];
  }

  private clampView(): void {
    const half = this.island.half;
    const visibleHalf = half / this.zoom;
    const lim = Math.max(0, half - visibleHalf);
    this.cx = Math.max(-lim, Math.min(lim, this.cx));
    this.cz = Math.max(-lim, Math.min(lim, this.cz));
  }

  private canvasRect(): DOMRect {
    return this.rect ?? (this.rect = this.canvas.getBoundingClientRect());
  }

  private local(e: MouseEvent): [number, number] {
    const r = this.canvasRect();
    return [((e.clientX - r.left) / r.width) * this.size, ((e.clientY - r.top) / r.height) * this.size];
  }

  // ---------- input ----------
  private onDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.rect = null; // re-measure once per press in case surrounding layout shifted
    this.drag = { x: e.clientX, y: e.clientY, cx: this.cx, cz: this.cz, moved: false };
  }

  private onMove(e: MouseEvent): void {
    if (!this.open_) return;
    const [u, v] = this.local(e);
    if (u >= 0 && v >= 0 && u <= this.size && v <= this.size) {
      const [x, z] = this.screenToWorld(u, v);
      this.coords.textContent = gridLabel(x, z, this.island.size);
    }
    const d = this.drag;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && isDragGesture(dx, dy)) d.moved = true;
    if (d.moved && this.zoom > 1) {
      const r = this.canvasRect();
      const k = this.pxPerMetre() * (r.width / this.size);
      this.cx = d.cx - dx / k;
      this.cz = d.cz - dy / k;
      this.clampView();
      this.draw();
    }
  }

  private onUp(e: MouseEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d || !this.open_ || e.button !== 0 || d.moved) return;
    const [u, v] = this.local(e);
    if (u < 0 || v < 0 || u > this.size || v > this.size) return;
    const [x, z] = this.screenToWorld(u, v);
    const h = this.island.half;
    if (Math.abs(x) > h || Math.abs(z) > h) return;
    this.onPing(x, z);
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const [u, v] = this.local(e);
    const [wx, wz] = this.screenToWorld(u, v);
    const next = Math.max(1, Math.min(MAX_ZOOM, this.zoom * Math.exp(-e.deltaY * 0.0015)));
    if (next === this.zoom) return;
    this.zoom = next;
    this.rect = null;
    // Build a sharper base image the first time the player zooms in (one-off cost, cached).
    if (next > 1.6 && this.src.width < 2048) this.src = renderIslandCanvas(this.island, 2048);
    // keep the point under the cursor fixed
    const k = this.pxPerMetre();
    this.cx = wx - (u - this.size / 2) / k;
    this.cz = wz - (v - this.size / 2) / k;
    this.clampView();
    this.draw();
  }

  // ---------- drawing ----------
  private layout(): void {
    this.size = computeMapSize(window.innerWidth, window.innerHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.size * dpr);
    this.canvas.height = Math.round(this.size * dpr);
    this.canvas.style.width = `${this.size}px`;
    this.canvas.style.height = `${this.size}px`;
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.rect = null; // canvas CSS size changed; measure lazily on next pointer event
    this.key = '';
    this.draw();
  }

  private draw(): void {
    const s = this.state;
    let key = `${this.size}|${this.zoom.toFixed(3)}|${this.cx.toFixed(1)},${this.cz.toFixed(1)}`;
    if (s) {
      key += `|${s.x.toFixed(1)},${s.z.toFixed(1)},${s.yaw.toFixed(2)}|`;
      for (const p of s.pings) key += `${p.x.toFixed(1)},${p.z.toFixed(1)};`;
      key += overlayKey(s.storm, s.teammates);
    }
    if (key === this.key) return;
    this.key = key;

    const ctx = this.ctx, S = this.size, island = this.island;
    ctx.fillStyle = '#0e263e';
    ctx.fillRect(0, 0, S, S);

    // island image
    const srcPx = this.src.width;
    const srcPerM = srcPx / island.size;
    const viewM = island.size / this.zoom;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(
      this.src,
      (this.cx - viewM / 2 + island.half) * srcPerM, (this.cz - viewM / 2 + island.half) * srcPerM,
      viewM * srcPerM, viewM * srcPerM,
      0, 0, S, S,
    );

    // grid
    const cell = island.size / GRID_ROWS;
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < GRID_ROWS; i++) {
      const [gx] = this.worldToScreen(-island.half + i * cell, 0);
      const [, gz] = this.worldToScreen(0, -island.half + i * cell);
      ctx.moveTo(Math.round(gx) + 0.5, 0);
      ctx.lineTo(Math.round(gx) + 0.5, S);
      ctx.moveTo(0, Math.round(gz) + 0.5);
      ctx.lineTo(S, Math.round(gz) + 0.5);
    }
    ctx.stroke();

    // grid labels along the top and left edges (pinned so they stay visible when zoomed)
    ctx.font = `700 ${Math.round(Math.max(12, S * 0.022))}px ${FONT}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    for (let i = 0; i < GRID_COLUMNS.length; i++) {
      const [gx] = this.worldToScreen(-island.half + (i + 0.5) * cell, 0);
      if (gx < 10 || gx > S - 10) continue;
      this.label(GRID_COLUMNS[i], gx, 6, 'rgba(255,255,255,0.85)');
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let j = 0; j < GRID_ROWS; j++) {
      const [, gz] = this.worldToScreen(0, -island.half + (j + 0.5) * cell);
      if (gz < 10 || gz > S - 10) continue;
      this.label(String(j + 1), 8, gz, 'rgba(255,255,255,0.85)');
    }

    // POIs
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fs = Math.round(Math.max(12, Math.min(22, S * 0.019 * Math.sqrt(this.zoom))));
    // Labels that would overlap an earlier one shift below (or above) their POI.
    const placed: { x0: number; x1: number; y0: number; y1: number }[] = [];
    for (const p of island.pois) {
      const [u, v] = this.worldToScreen(p.x, p.z);
      if (u < -100 || u > S + 100 || v < -20 || v > S + 20) continue;
      const hot = p.lootTier === 2;
      ctx.beginPath();
      ctx.arc(u, v, p.radius * this.pxPerMetre(), 0, Math.PI * 2);
      ctx.strokeStyle = hot ? 'rgba(255,106,61,0.55)' : 'rgba(255,255,255,0.18)';
      ctx.setLineDash(hot ? [] : [4, 4]);
      ctx.lineWidth = hot ? 1.5 : 1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `${hot ? 800 : 700} ${hot ? fs + 2 : fs}px ${FONT}`;
      const text = p.name.toUpperCase();
      const w = ctx.measureText(text).width, h = fs + 4;
      let ly = v;
      for (const dy of [0, h, -h, 2 * h, -2 * h]) {
        const r = { x0: u - w / 2 - 3, x1: u + w / 2 + 3, y0: v + dy - h / 2, y1: v + dy + h / 2 };
        if (!placed.some(o => r.x0 < o.x1 && r.x1 > o.x0 && r.y0 < o.y1 && r.y1 > o.y0)) { ly = v + dy; placed.push(r); break; }
      }
      this.label(text, u, ly, hot ? '#ffb39b' : '#ffffff');
    }

    if (s) this.drawPhase2(s);

    if (s) {
      // pings
      for (const p of s.pings) {
        const [u, v] = this.worldToScreen(p.x, p.z);
        ctx.fillStyle = ACCENT;
        ctx.strokeStyle = 'rgba(0,0,0,0.7)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(u, v);
        ctx.arc(u, v - 11, 7, Math.PI * 0.8, Math.PI * 0.2);
        ctx.closePath();
        ctx.stroke();
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(u, v - 11, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      // player
      const [u, v] = this.worldToScreen(s.x, s.z);
      ctx.save();
      ctx.translate(u, v);
      ctx.beginPath();
      ctx.arc(0, 0, 13, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.fill();
      ctx.rotate(s.yaw);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(7, 7);
      ctx.lineTo(0, 3.5);
      ctx.lineTo(-7, 7);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      ctx.restore();
    }
  }

  /** Storm circles and teammates (online matches only; no-op in practice mode). */
  private drawPhase2(s: HudState): void {
    const S = this.size;
    this.phase2Legend[0].hidden = this.phase2Legend[1].hidden = !s.storm;
    this.phase2Legend[2].hidden = !s.teammates || s.teammates.length === 0;
    if (s.storm) drawStormOverlay(this.ctx, s.storm, (x, z) => this.worldToScreen(x, z), this.pxPerMetre(), S, S);
    if (s.teammates && s.teammates.length) {
      drawTeammateMarkers(this.ctx, s.teammates, (x, z) => this.worldToScreen(x, z), {
        size: 7, font: `700 ${Math.round(Math.max(12, S * 0.02))}px ${FONT}`,
      });
    }
  }

  private label(t: string, x: number, y: number, color: string): void {
    const ctx = this.ctx;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(5,8,12,0.75)';
    ctx.strokeText(t, x, y);
    ctx.fillStyle = color;
    ctx.fillText(t, x, y);
  }
}
