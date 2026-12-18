/** In-game heads-up display. update() runs every frame and only touches DOM that changed. */
import type { HitKind, HudApi, HudState, WeaponSlotView } from '../types';
import type { Island } from '../../../shared/src/island';
import { gridLabel } from '../../../shared/src/map';
import { AMMO_NAMES, RARITIES } from '../../../shared/src/weapons';
import { HEALTH } from '../../../shared/src/rules';
import { renderIslandCanvas } from './mapImage';
import { el } from './settings';

const ACCENT = '#ff6a3d';
/** Minimap shows this many metres from the player to the edge. */
const MINIMAP_RADIUS = 90;
const MINIMAP_SOURCE_PX = 1024;
/** Compass strip covers this many degrees across its width. */
const COMPASS_SPAN = 150;
const TOAST_MS = 3000;
const TOAST_MAX = 4;
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Caches the last value so the DOM is touched only on change. */
class Cell<T> {
  private v: T | undefined;
  private init = false;
  constructor(private readonly apply: (v: T) => void) {}
  set(v: T): void {
    if (this.init && this.v === v) return;
    this.init = true;
    this.v = v;
    this.apply(v);
  }
}

const text = (e: HTMLElement) => new Cell<string>(v => { e.textContent = v; });
const style = (e: HTMLElement, prop: string) => new Cell<string>(v => { e.style.setProperty(prop, v); });
const cls = (e: HTMLElement, name: string) => new Cell<boolean>(v => { e.classList.toggle(name, v); });
const shown = (e: HTMLElement) => new Cell<boolean>(v => { e.hidden = !v; });

function setupCanvas(c: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function normDeg(d: number): number {
  return ((d % 360) + 360) % 360;
}

interface SlotEls { root: HTMLElement; name: Cell<string>; rarity: Cell<string>; color: Cell<string>; active: Cell<boolean>; empty: Cell<boolean> }

export class Hud implements HudApi {
  private readonly el: HTMLElement;
  private readonly island: Island;
  private readonly mapSrc: HTMLCanvasElement;

  // minimap
  private readonly mmCanvas: HTMLCanvasElement;
  private mmCtx: CanvasRenderingContext2D;
  private mmSize = 200;
  private mmKey = '';
  private readonly mmGrid: Cell<string>;
  private readonly mmPoi: Cell<string>;

  // compass
  private readonly cpCanvas: HTMLCanvasElement;
  private cpCtx: CanvasRenderingContext2D;
  private cpW = 520;
  private readonly cpH = 46;
  private cpKey = '';
  private readonly cpDeg: Cell<string>;

  // info
  private readonly alive: Cell<string>;
  private readonly kills: Cell<string>;
  private readonly ping: Cell<string>;

  // vitals
  private readonly hpFill: Cell<string>;
  private readonly hpText: Cell<string>;
  private readonly hpLow: Cell<boolean>;
  private readonly armorFills: Cell<string>[] = [];
  private readonly armorText: Cell<string>;
  private readonly plates: Cell<string>;
  private readonly medkits: Cell<string>;
  private readonly platesZero: Cell<boolean>;
  private readonly medkitsZero: Cell<boolean>;

  // weapons
  private readonly slots: SlotEls[] = [];
  private readonly mag: Cell<string>;
  private readonly magLow: Cell<boolean>;
  private readonly reserve: Cell<string>;
  private readonly ammoType: Cell<string>;
  private readonly reloadShown: Cell<boolean>;
  private readonly reloadFill: Cell<string>;
  private readonly ammoShown: Cell<boolean>;

  // centre
  private readonly crosshair: HTMLElement;
  private readonly xhGap: Cell<string>;
  private readonly xhAds: Cell<boolean>;
  private readonly hitEl: HTMLElement;
  private readonly chShown: Cell<boolean>;
  private readonly chLabel: Cell<string>;
  private readonly chRing: Cell<string>;
  private readonly prompt: Cell<string>;
  private readonly promptShown: Cell<boolean>;

  private readonly toasts: HTMLElement;
  private readonly fps: HTMLElement;
  private readonly fpsText: Cell<string>;
  private readonly fpsShown: Cell<boolean>;
  private readonly visible: Cell<boolean>;

  private fovDeg = 80;
  private readonly onResize = () => this.layout();

  constructor(root: HTMLElement, island: Island) {
    this.island = island;
    this.mapSrc = renderIslandCanvas(island, MINIMAP_SOURCE_PX);
    this.el = el('div', 'hz-hud');
    this.el.id = 'hz-hud';

    // ---- top-left info
    const info = el('div', 'hz-info');
    const stat = (label: string) => {
      const box = el('div', 'hz-stat');
      const v = el('span', 'hz-stat-value', '0');
      box.append(v, el('span', 'hz-stat-label', label));
      info.append(box);
      return v;
    };
    this.alive = text(stat('Alive'));
    this.kills = text(stat('Kills'));
    this.ping = text(stat('Ping'));
    this.el.append(info);

    // ---- compass
    const compass = el('div', 'hz-compass');
    this.cpCanvas = el('canvas', 'hz-compass-canvas');
    const cpDeg = el('div', 'hz-compass-deg', '0');
    compass.append(this.cpCanvas, cpDeg);
    this.cpDeg = text(cpDeg);
    this.cpCtx = setupCanvas(this.cpCanvas, this.cpW, this.cpH);
    this.el.append(compass);

    // ---- toasts (under compass)
    this.toasts = el('div', 'hz-toasts');
    this.el.append(this.toasts);

    // ---- minimap
    const mm = el('div', 'hz-minimap');
    const frame = el('div', 'hz-panel hz-minimap-frame');
    this.mmCanvas = el('canvas', 'hz-minimap-canvas');
    frame.append(this.mmCanvas, el('span', 'hz-minimap-n', 'N'));
    const mmLoc = el('div', 'hz-minimap-loc');
    const gridEl = el('span', 'hz-minimap-grid');
    const poiEl = el('span', 'hz-minimap-poi');
    mmLoc.append(gridEl, poiEl);
    mm.append(frame, mmLoc);
    this.mmGrid = text(gridEl);
    this.mmPoi = text(poiEl);
    this.mmCtx = setupCanvas(this.mmCanvas, this.mmSize, this.mmSize);
    this.el.append(mm);

    // ---- vitals (bottom-left)
    const vit = el('div', 'hz-panel hz-vitals');
    const armorRow = el('div', 'hz-armor');
    for (let i = 0; i < HEALTH.plateSlots; i++) {
      const seg = el('div', 'hz-armor-seg');
      const fill = el('div', 'hz-armor-fill');
      seg.append(fill);
      armorRow.append(seg);
      this.armorFills.push(style(fill, '--v'));
    }
    const armorText = el('span', 'hz-armor-text', '0');
    armorRow.append(armorText);
    this.armorText = text(armorText);

    const hpRow = el('div', 'hz-hp');
    const hpBar = el('div', 'hz-hp-bar');
    const hpFill = el('div', 'hz-hp-fill');
    hpBar.append(hpFill);
    const hpText = el('span', 'hz-hp-text', '100');
    hpRow.append(hpBar, hpText);
    this.hpFill = style(hpFill, '--v');
    this.hpText = text(hpText);
    this.hpLow = cls(vit, 'is-low');

    const items = el('div', 'hz-items');
    const item = (key: string, label: string) => {
      const box = el('div', 'hz-item');
      const k = el('kbd', '', key);
      const v = el('span', 'hz-item-count', '0');
      box.append(k, el('span', 'hz-item-label', label), v);
      items.append(box);
      return { box, v };
    };
    const pl = item('X', 'Plates');
    const mk = item('H', 'Medkits');
    this.plates = text(pl.v);
    this.medkits = text(mk.v);
    this.platesZero = cls(pl.box, 'is-zero');
    this.medkitsZero = cls(mk.box, 'is-zero');

    vit.append(armorRow, hpRow, items);
    this.el.append(vit);

    // ---- weapons (bottom-right)
    const wp = el('div', 'hz-weapons');
    const slotsEl = el('div', 'hz-slots');
    for (let i = 0; i < 2; i++) {
      const s = el('div', 'hz-panel hz-slot');
      const stripe = el('div', 'hz-slot-stripe');
      const key = el('kbd', 'hz-slot-key', String(i + 1));
      const body = el('div', 'hz-slot-body');
      const name = el('span', 'hz-slot-name', 'Empty');
      const rar = el('span', 'hz-slot-rarity', '');
      body.append(name, rar);
      s.append(stripe, key, body);
      slotsEl.append(s);
      this.slots.push({
        root: s,
        name: text(name),
        rarity: text(rar),
        color: style(s, '--rarity'),
        active: cls(s, 'is-active'),
        empty: cls(s, 'is-empty'),
      });
    }
    const ammo = el('div', 'hz-panel hz-ammo');
    const nums = el('div', 'hz-ammo-nums');
    const mag = el('span', 'hz-ammo-mag', '0');
    const res = el('span', 'hz-ammo-res', '0');
    nums.append(mag, el('span', 'hz-ammo-sep', '/'), res);
    const ammoType = el('div', 'hz-ammo-type', '');
    const reload = el('div', 'hz-reload');
    const reloadFill = el('div', 'hz-reload-fill');
    reload.append(reloadFill, el('span', 'hz-reload-label', 'Reloading'));
    ammo.append(nums, ammoType, reload);
    this.mag = text(mag);
    this.magLow = cls(mag, 'is-low');
    this.reserve = text(res);
    this.ammoType = text(ammoType);
    this.reloadShown = shown(reload);
    this.reloadFill = style(reloadFill, '--v');
    this.ammoShown = shown(ammo);
    wp.append(ammo, slotsEl);
    this.el.append(wp);

    // ---- centre
    const centre = el('div', 'hz-centre');
    this.crosshair = el('div', 'hz-crosshair');
    for (const d of ['t', 'r', 'b', 'l']) this.crosshair.append(el('i', `hz-xh-${d}`));
    this.crosshair.append(el('b', 'hz-xh-dot'));
    this.xhGap = style(this.crosshair, '--gap');
    this.xhAds = cls(this.crosshair, 'is-ads');

    this.hitEl = el('div', 'hz-hit');
    for (let i = 0; i < 4; i++) this.hitEl.append(el('i'));

    const channel = el('div', 'hz-channel');
    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('class', 'hz-channel-ring');
    const bg = document.createElementNS(svgNs, 'circle');
    const fg = document.createElementNS(svgNs, 'circle');
    for (const c of [bg, fg]) {
      c.setAttribute('cx', '50');
      c.setAttribute('cy', '50');
      c.setAttribute('r', '44');
      c.setAttribute('pathLength', '100');
    }
    bg.setAttribute('class', 'hz-ring-bg');
    fg.setAttribute('class', 'hz-ring-fg');
    svg.append(bg, fg);
    const chLabel = el('span', 'hz-channel-label', '');
    channel.append(svg, chLabel);
    this.chShown = shown(channel);
    this.chLabel = text(chLabel);
    this.chRing = new Cell<string>(v => { fg.style.strokeDashoffset = v; });

    const prompt = el('div', 'hz-prompt');
    this.prompt = new Cell<string>(v => { renderPrompt(prompt, v); });
    this.promptShown = shown(prompt);

    centre.append(this.crosshair, this.hitEl, channel, prompt);
    this.el.append(centre);

    // ---- fps
    this.fps = el('div', 'hz-fps', '');
    this.fpsText = text(this.fps);
    this.fpsShown = shown(this.fps);
    this.fpsShown.set(false);
    this.el.append(this.fps);

    this.visible = new Cell<boolean>(v => { this.el.hidden = !v; });
    this.chShown.set(false);
    this.promptShown.set(false);
    this.reloadShown.set(false);

    root.append(this.el);
    window.addEventListener('resize', this.onResize);
    this.layout();
  }

  /** Optional: tell the HUD the current camera vertical FOV so the crosshair gap matches the real cone. */
  setFov(deg: number): void {
    if (Number.isFinite(deg) && deg > 1) this.fovDeg = deg;
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    this.el.remove();
  }

  private layout(): void {
    // Re-run on every resize: size depends on the viewport and devicePixelRatio may have changed.
    this.mmSize = Math.round(Math.min(280, Math.max(170, window.innerHeight * 0.2)));
    this.mmCtx = setupCanvas(this.mmCanvas, this.mmSize, this.mmSize);
    this.cpW = Math.round(Math.min(720, Math.max(380, window.innerWidth * 0.32)));
    this.cpCtx = setupCanvas(this.cpCanvas, this.cpW, this.cpH);
    this.mmKey = this.cpKey = '';
  }

  update(s: HudState, _dt: number): void {
    // info
    this.alive.set(String(s.alive));
    this.kills.set(String(s.kills));
    this.ping.set(`${Math.round(s.pingMs)}ms`);

    // vitals
    const hp = Math.max(0, Math.min(HEALTH.maxHp, s.hp));
    this.hpFill.set((hp / HEALTH.maxHp).toFixed(3));
    this.hpText.set(String(Math.ceil(hp)));
    this.hpLow.set(hp > 0 && hp <= 30);
    const armor = Math.max(0, s.armor);
    for (let i = 0; i < this.armorFills.length; i++) {
      const v = Math.max(0, Math.min(1, (armor - i * HEALTH.plateArmor) / HEALTH.plateArmor));
      this.armorFills[i].set(v.toFixed(3));
    }
    this.armorText.set(String(Math.ceil(armor)));
    this.plates.set(String(s.plates));
    this.medkits.set(String(s.medkits));
    this.platesZero.set(s.plates <= 0);
    this.medkitsZero.set(s.medkits <= 0);

    // weapons
    for (let i = 0; i < 2; i++) this.updateSlot(this.slots[i], s.slots[i], s.activeSlot === i);
    const active = s.slots[s.activeSlot];
    this.ammoShown.set(!!active);
    if (active) {
      this.mag.set(String(active.ammoInMag));
      this.magLow.set(active.ammoInMag <= Math.max(1, Math.floor(active.magSize * 0.25)));
      this.reserve.set(String(s.reserve));
      this.ammoType.set(s.ammoType ? AMMO_NAMES[s.ammoType] : '');
    }
    this.reloadShown.set(s.reloadProgress !== null);
    if (s.reloadProgress !== null) this.reloadFill.set(Math.max(0, Math.min(1, s.reloadProgress)).toFixed(3));

    // crosshair: convert cone half-angle to pixels at the current FOV
    const halfFov = (this.fovDeg * Math.PI) / 360;
    const px = (Math.tan((Math.max(0, s.spread) * Math.PI) / 180) / Math.tan(halfFov)) * (window.innerHeight / 2);
    this.xhGap.set(`${Math.round(Math.min(120, 3 + px))}px`);
    this.xhAds.set(s.ads);

    // channel
    this.chShown.set(!!s.channel);
    if (s.channel) {
      this.chLabel.set(s.channel.label);
      this.chRing.set(String(Math.round((1 - Math.max(0, Math.min(1, s.channel.progress))) * 1000) / 10));
    }

    // prompt
    this.promptShown.set(!!s.prompt);
    if (s.prompt) this.prompt.set(s.prompt);

    this.drawCompass(s);
    this.drawMinimap(s);
  }

  private updateSlot(e: SlotEls, v: WeaponSlotView | null, active: boolean): void {
    e.active.set(active && !!v);
    e.empty.set(!v);
    if (v) {
      const r = RARITIES[v.rarity];
      e.name.set(v.name);
      e.rarity.set(r ? r.name : '');
      e.color.set(r ? r.color : '#888');
    } else {
      e.name.set('Empty');
      e.rarity.set('');
      e.color.set('rgba(255,255,255,0.15)');
    }
  }

  private pingKey(s: HudState): string {
    let k = '';
    for (const p of s.pings) k += `${p.x.toFixed(1)},${p.z.toFixed(1)};`;
    return k;
  }

  private drawCompass(s: HudState): void {
    const heading = normDeg((s.yaw * 180) / Math.PI);
    const key = `${heading.toFixed(1)}|${s.x.toFixed(0)},${s.z.toFixed(0)}|${this.pingKey(s)}`;
    this.cpDeg.set(String(Math.round(heading) % 360));
    if (key === this.cpKey) return;
    this.cpKey = key;

    const ctx = this.cpCtx, W = this.cpW, H = this.cpH;
    ctx.clearRect(0, 0, W, H);
    const pxPerDeg = W / COMPASS_SPAN;
    const cx = W / 2;
    const fade = ctx.createLinearGradient(0, 0, W, 0);
    fade.addColorStop(0, 'rgba(255,255,255,0)');
    fade.addColorStop(0.15, 'rgba(255,255,255,1)');
    fade.addColorStop(0.85, 'rgba(255,255,255,1)');
    fade.addColorStop(1, 'rgba(255,255,255,0)');

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const start = Math.floor((heading - COMPASS_SPAN / 2) / 5) * 5;
    for (let d = start; d <= heading + COMPASS_SPAN / 2; d += 5) {
      const x = cx + (d - heading) * pxPerDeg;
      const nd = normDeg(d);
      const major = nd % 45 === 0;
      const mid = nd % 15 === 0;
      ctx.fillStyle = major ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.5)';
      const th = major ? 12 : mid ? 8 : 4;
      ctx.fillRect(Math.round(x) - 0.5, H - th, 1, th);
      if (major) {
        const label = DIRS[Math.round(nd / 45) % 8];
        ctx.font = `700 ${label.length === 1 ? 17 : 14}px "Barlow Condensed","Arial Narrow",system-ui,sans-serif`;
        ctx.fillStyle = label === 'N' ? ACCENT : '#fff';
        ctx.fillText(label, x, H - 16);
      } else if (mid) {
        ctx.font = `600 11px "Barlow Condensed","Arial Narrow",system-ui,sans-serif`;
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.fillText(String(nd), x, H - 16);
      }
    }

    // ping bearings
    for (const p of s.pings) {
      const bearing = normDeg((Math.atan2(p.x - s.x, -(p.z - s.z)) * 180) / Math.PI);
      let rel = bearing - heading;
      rel = ((rel + 540) % 360) - 180;
      const clamped = Math.max(-COMPASS_SPAN / 2 + 3, Math.min(COMPASS_SPAN / 2 - 3, rel));
      const x = cx + clamped * pxPerDeg;
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.moveTo(x, 10);
      ctx.lineTo(x - 5, 2);
      ctx.lineTo(x + 5, 2);
      ctx.closePath();
      ctx.fill();
      const dist = Math.hypot(p.x - s.x, p.z - s.z);
      ctx.font = `700 10px "Barlow Condensed","Arial Narrow",system-ui,sans-serif`;
      ctx.fillText(`${Math.round(dist)}m`, x, 20);
    }

    // edge fade
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  private drawMinimap(s: HudState): void {
    const key = `${s.x.toFixed(1)},${s.z.toFixed(1)},${s.yaw.toFixed(3)}|${this.pingKey(s)}`;
    if (key === this.mmKey) return;
    this.mmKey = key;

    const island = this.island;
    const S = this.mmSize;
    const ctx = this.mmCtx;
    const scale = S / (MINIMAP_RADIUS * 2); // css px per metre
    const srcPerM = MINIMAP_SOURCE_PX / island.size;

    ctx.fillStyle = '#0e263e';
    ctx.fillRect(0, 0, S, S);
    const sx = (s.x - MINIMAP_RADIUS + island.half) * srcPerM;
    const sz = (s.z - MINIMAP_RADIUS + island.half) * srcPerM;
    const sw = MINIMAP_RADIUS * 2 * srcPerM;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.mapSrc, sx, sz, sw, sw, 0, 0, S, S);

    const toMM = (x: number, z: number): [number, number] => [S / 2 + (x - s.x) * scale, S / 2 + (z - s.z) * scale];

    // POI names
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 11px "Barlow Condensed","Arial Narrow",system-ui,sans-serif`;
    for (const p of island.pois) {
      const [u, v] = toMM(p.x, p.z);
      if (u < -40 || u > S + 40 || v < -10 || v > S + 10) continue;
      const label = p.name.toUpperCase();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.65)';
      ctx.strokeText(label, u, v);
      ctx.fillStyle = p.lootTier === 2 ? '#ffd0c0' : 'rgba(255,255,255,0.9)';
      ctx.fillText(label, u, v);
    }

    // pings (clamped to the edge when outside)
    for (const p of s.pings) {
      let [u, v] = toMM(p.x, p.z);
      const m = 8;
      const outside = u < m || u > S - m || v < m || v > S - m;
      if (outside) {
        const dx = u - S / 2, dz = v - S / 2;
        const k = (S / 2 - m) / Math.max(Math.abs(dx), Math.abs(dz));
        u = S / 2 + dx * k;
        v = S / 2 + dz * k;
      }
      ctx.fillStyle = ACCENT;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      // drop-pin shape
      ctx.moveTo(u, v);
      ctx.arc(u, v - 7, 4.5, Math.PI * 0.8, Math.PI * 0.2);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
    }

    // player arrow (north-up map, arrow rotates with yaw)
    ctx.save();
    ctx.translate(S / 2, S / 2);
    // view cone
    ctx.rotate(s.yaw);
    const cone = ctx.createRadialGradient(0, 0, 0, 0, 0, S * 0.32);
    cone.addColorStop(0, 'rgba(255,255,255,0.28)');
    cone.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, S * 0.32, -Math.PI / 2 - 0.6, -Math.PI / 2 + 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(6, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-6, 6);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();

    // location readout
    this.mmGrid.set(gridLabel(s.x, s.z, island.size));
    let inside = '';
    for (const p of island.pois) {
      if (Math.hypot(s.x - p.x, s.z - p.z) <= p.radius) { inside = p.name; break; }
    }
    this.mmPoi.set(inside);
  }

  hit(kind: HitKind): void {
    const e = this.hitEl;
    e.className = `hz-hit is-${kind}`;
    // restart the CSS animation
    void e.offsetWidth;
    e.classList.add('is-on');
  }

  toast(msg: string): void {
    const t = el('div', 'hz-toast', msg);
    this.toasts.prepend(t);
    while (this.toasts.children.length > TOAST_MAX) this.toasts.lastElementChild!.remove();
    window.setTimeout(() => {
      t.classList.add('is-out');
      window.setTimeout(() => t.remove(), 300);
    }, TOAST_MS);
  }

  setFps(fps: number | null): void {
    this.fpsShown.set(fps !== null);
    if (fps !== null) this.fpsText.set(`${Math.round(fps)} FPS`);
  }

  setVisible(v: boolean): void {
    this.visible.set(v);
  }
}

/** Renders "[F] Pick up X" with the bracketed key as a keycap. */
function renderPrompt(e: HTMLElement, v: string): void {
  e.textContent = '';
  const m = /^\s*\[([^\]]+)\]\s*(.*)$/.exec(v);
  if (m) {
    e.append(el('kbd', '', m[1]), el('span', '', m[2]));
  } else {
    e.append(el('span', '', v));
  }
}
