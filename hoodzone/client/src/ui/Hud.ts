/** In-game heads-up display. update() runs every frame and only touches DOM that changed. */
import type { HitKind, HudApi, HudState, WeaponSlotView } from '../types';
import type { Island } from '../../../shared/src/island';
import { gridLabel } from '../../../shared/src/map';
import { AMMO_NAMES, RARITIES } from '../../../shared/src/weapons';
import { HEALTH, STORM_CIRCLES } from '../../../shared/src/rules';
import { AUTO_DEPLOY_HEIGHT, PLANE_ALTITUDE } from '../../../shared/src/drop';
import type { GulagSelf } from '../../../shared/src/protocol';
import { drawStormOverlay, drawTeammateMarkers, overlayKey, renderIslandCanvas } from './mapImage';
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
/** Kill feed lines stay this long, then fade. */
const FEED_MS = 6000;
const FEED_MAX = 5;

// ---------- Pure formatting helpers (tested in tests/ui-format.test.ts) ----------

/** 42 → "0:42", 90 → "1:30", 3725 → "62:05". Negative / NaN → "0:00". Rounds up so 0.2 s shows "0:01". */
export function formatClock(seconds: number): string {
  const t = Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0;
  const m = Math.floor(t / 60), sec = t % 60;
  return `${m}:${sec < 10 ? '0' : ''}${sec}`;
}

/** Storm panel text: "Circle 3/8" and "Storm closing 0:42" / "Next circle 1:30" / "Final circle". `circle` is 0-based. */
export function stormStatus(storm: { circle: number; closing: boolean; phaseRemaining: number }, total = STORM_CIRCLES.length): { circle: string; timer: string } {
  const n = Math.max(1, Math.min(total, Math.floor(storm.circle) + 1));
  const circle = `Circle ${n}/${total}`;
  if (storm.phaseRemaining <= 0) return { circle, timer: 'Final circle' };
  return { circle, timer: `${storm.closing ? 'Storm closing' : 'Next circle'} ${formatClock(storm.phaseRemaining)}` };
}

/** Kill feed line, e.g. killFeedLine('Hawk', 'Moss', 'Ranger') → "Hawk ⟶ Moss (Ranger)", storm deaths "Moss ⟶ storm". */
export function killFeedLine(killer: string | null, victim: string, how: string | null, cause: 'weapon' | 'storm' | 'bleed' | 'fall' = 'weapon'): string {
  if (cause === 'storm') return `${victim} lost to the storm`;
  if (cause === 'fall') return `${victim} fell too far`;
  if (cause === 'bleed' && !killer) return `${victim} bled out`;
  if (!killer || killer === victim) return `${victim} was eliminated`;
  return how ? `${killer} ⟶ ${victim} (${how})` : `${killer} ⟶ ${victim}`;
}

/**
 * Line-level diff for the kill feed: which lines of `next` (newest first) are new compared to
 * `prev`, honouring duplicates. Returns the indices into `next` that are new.
 */
export function newFeedLines(prev: readonly string[], next: readonly string[]): number[] {
  const left = new Map<string, number>();
  for (const p of prev) left.set(p, (left.get(p) ?? 0) + 1);
  const out: number[] = [];
  for (let i = 0; i < next.length; i++) {
    const c = left.get(next[i]) ?? 0;
    if (c > 0) left.set(next[i], c - 1);
    else out.push(i);
  }
  return out;
}

// ---------- Phase 3 helpers (tested in tests/drop-hud.test.ts) ----------

/** Altimeter readout: 312.4 → "312 m", negative → "0 m". */
export function formatAltitude(m: number): string {
  return `${Math.max(0, Math.round(Number.isFinite(m) ? m : 0))} m`;
}

/** Speed readout in m/s, e.g. "22 m/s". */
export function formatSpeed(v: number): string {
  return `${Math.max(0, Math.round(Number.isFinite(v) ? v : 0))} m/s`;
}

export function airPhaseLabel(phase: 'plane' | 'freefall' | 'parachute'): string {
  return phase === 'plane' ? 'Drop plane' : phase === 'freefall' ? 'Freefall' : 'Parachute';
}

/** Plane timer line: "Doors open in 0:05", then "Auto-eject in 0:12". */
export function planeTimerText(doorsIn: number, ejectIn: number): string {
  return doorsIn > 0 ? `Doors open in ${formatClock(doorsIn)}` : `Auto-eject in ${formatClock(ejectIn)}`;
}

export interface GulagBanner {
  /** Small label above the title. */
  tag: string;
  title: string;
  detail: string;
  /** The big centre number during the countdown, else null. */
  big: string | null;
  tone: 'neutral' | 'fight' | 'win' | 'lose';
}

/** What the Gulag banner shows for a GulagSelf. */
export function gulagBanner(g: GulagSelf): GulagBanner {
  const vs = g.opponentName ? `vs ${g.opponentName}` : '';
  switch (g.state) {
    case 'queued':
      return { tag: 'Gulag', title: 'Waiting for an opponent…', detail: g.seconds > 0 ? `About ${formatClock(g.seconds)}` : 'Hang tight', big: null, tone: 'neutral' };
    case 'countdown':
      return { tag: 'Gulag', title: vs ? `1v1 ${vs}` : '1v1', detail: 'Win to get back in the match', big: String(Math.max(1, Math.ceil(g.seconds))), tone: 'fight' };
    case 'fighting':
      return { tag: 'Gulag', title: vs ? `Fight ${vs}` : 'Fight!', detail: formatClock(g.seconds), big: null, tone: 'fight' };
    case 'won':
      return { tag: 'Gulag', title: 'You won the Gulag', detail: 'Redeploying…', big: null, tone: 'win' };
    case 'lost':
      return { tag: 'Gulag', title: 'Eliminated', detail: 'Better luck next drop', big: null, tone: 'lose' };
  }
}

/** HUD chip for online matches with the Gulag on. */
export function gulagOpenText(open: boolean): string {
  return open ? 'Gulag open until Circle 3' : 'Gulag closed';
}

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

  // ---- Phase 2 (online only; every element stays hidden while the optional HudState fields are undefined)
  private readonly teamsBox: Cell<boolean>;
  private readonly teams: Cell<string>;
  private readonly stormPanel: Cell<boolean>;
  private readonly stormCircle: Cell<string>;
  private readonly stormTimer: Cell<string>;
  private readonly stormIn: Cell<boolean>;
  private readonly stormClosing: Cell<boolean>;
  private readonly vignette: Cell<boolean>;
  private readonly feedEl: HTMLElement;
  private feed: { text: string; el: HTMLElement; born: number }[] = [];
  private readonly squadEl: HTMLElement;
  private squadKey = '';
  private readonly downedShown: Cell<boolean>;
  private readonly downedBleed: Cell<string>;
  private readonly downedRevive: Cell<string>;
  private readonly downedReviving: Cell<boolean>;
  private readonly downedLabel: Cell<string>;
  private readonly downedHint: Cell<string>;
  private readonly specShown: Cell<boolean>;
  private readonly specName: Cell<string>;
  private readonly specLabel: Cell<string>;
  private readonly specInfo: Cell<string>;
  private readonly specKeys: Cell<string>;
  private readonly isSpectator: Cell<boolean>;

  // ---- Phase 3
  private readonly airShown: Cell<boolean>;
  private readonly airPhase: Cell<string>;
  private readonly airAlt: Cell<string>;
  private readonly airSpeed: Cell<string>;
  private readonly airFall: Cell<string>;
  private readonly airTimer: Cell<string>;
  private readonly airTimerShown: Cell<boolean>;
  private readonly airBar: Cell<string>;
  private readonly airLow: Cell<boolean>;
  private readonly gulagShown: Cell<boolean>;
  private readonly gulagTag: Cell<string>;
  private readonly gulagTitle: Cell<string>;
  private readonly gulagDetail: Cell<string>;
  private readonly gulagTone: Cell<string>;
  private readonly gulagBig: Cell<string>;
  private readonly gulagBigShown: Cell<boolean>;
  private readonly gulagChipShown: Cell<boolean>;
  private readonly gulagChip: Cell<string>;
  private readonly gulagChipOpen: Cell<boolean>;
  private readonly inGulag: Cell<boolean>;

  private fovDeg = 80;
  private readonly onResize = () => this.layout();

  constructor(root: HTMLElement, island: Island) {
    this.island = island;
    this.mapSrc = renderIslandCanvas(island, MINIMAP_SOURCE_PX);
    this.el = el('div', 'hz-hud');
    this.el.id = 'hz-hud';

    // ---- storm vignette (under everything else)
    const vig = el('div', 'hz-storm-vignette');
    this.vignette = shown(vig);
    this.vignette.set(false);
    this.el.append(vig);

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
    const teamsV = stat('Teams');
    this.teams = text(teamsV);
    this.teamsBox = shown(teamsV.parentElement!);
    this.teamsBox.set(false);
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
    // storm panel under the minimap
    const sp = el('div', 'hz-panel hz-storm');
    const spHead = el('div', 'hz-storm-head');
    const spCircle = el('span', 'hz-storm-circle', '');
    const spIn = el('span', 'hz-storm-in', 'In storm');
    spHead.append(el('i', 'hz-storm-icon'), spCircle, spIn);
    const spTimer = el('div', 'hz-storm-timer', '');
    sp.append(spHead, spTimer);
    mm.append(sp);
    this.stormPanel = shown(sp);
    this.stormPanel.set(false);
    this.stormCircle = text(spCircle);
    this.stormTimer = text(spTimer);
    this.stormIn = cls(sp, 'is-in');
    this.stormClosing = cls(sp, 'is-closing');
    // Gulag open / closed chip under the storm panel.
    const chip = el('div', 'hz-panel hz-gulag-chip');
    const chipText = el('span', '', '');
    chip.append(el('i', 'hz-gulag-chip-icon'), chipText);
    mm.append(chip);
    this.gulagChipShown = shown(chip);
    this.gulagChipShown.set(false);
    this.gulagChip = text(chipText);
    this.gulagChipOpen = cls(chip, 'is-open');
    this.mmGrid = text(gridEl);
    this.mmPoi = text(poiEl);
    this.mmCtx = setupCanvas(this.mmCanvas, this.mmSize, this.mmSize);
    this.el.append(mm);

    // ---- kill feed (left of the minimap)
    this.feedEl = el('div', 'hz-feed');
    this.el.append(this.feedEl);

    // ---- squad (above vitals)
    this.squadEl = el('div', 'hz-squad');
    this.squadEl.hidden = true;
    this.el.append(this.squadEl);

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

    // ---- downed (DBNO) overlay
    const dn = el('div', 'hz-downed');
    dn.append(el('div', 'hz-downed-title', 'Downed'));
    const bleed = el('div', 'hz-downed-bar hz-downed-bleed');
    const bleedFill = el('div', 'hz-downed-fill');
    bleed.append(bleedFill);
    const rev = el('div', 'hz-downed-bar hz-downed-revive');
    const revFill = el('div', 'hz-downed-fill');
    const revLabel = el('span', 'hz-downed-label', 'Bleeding out');
    rev.append(revFill);
    const hint = el('div', 'hz-downed-hint');
    dn.append(revLabel, bleed, rev, hint);
    this.downedHint = text(hint);
    this.downedShown = shown(dn);
    this.downedShown.set(false);
    this.downedBleed = style(bleedFill, '--v');
    this.downedRevive = style(revFill, '--v');
    this.downedReviving = cls(dn, 'is-reviving');
    this.downedLabel = text(revLabel);
    this.el.append(dn);

    // ---- air panel (right side): phase, altimeter bar, speeds, plane timer
    const airP = el('div', 'hz-panel hz-air');
    const airPhase = el('div', 'hz-air-phase', '');
    const airAlt = el('div', 'hz-air-alt', '0 m');
    const airBarEl = el('div', 'hz-air-bar');
    const airFill = el('div', 'hz-air-fill');
    const airMark = el('div', 'hz-air-mark');
    airMark.style.setProperty('--v', String(Math.min(1, AUTO_DEPLOY_HEIGHT / PLANE_ALTITUDE)));
    airMark.title = 'Auto-deploy';
    airBarEl.append(airFill, airMark);
    const airRows = el('div', 'hz-air-rows');
    const row = (label: string) => {
      const r = el('div', 'hz-air-row');
      const v = el('b', '', '0');
      r.append(el('span', '', label), v);
      airRows.append(r);
      return v;
    };
    const airSpeed = row('Speed');
    const airFall = row('Fall');
    const airTimer = el('div', 'hz-air-timer', '');
    airP.append(airPhase, airAlt, airBarEl, airRows, airTimer);
    this.airShown = shown(airP);
    this.airShown.set(false);
    this.airPhase = text(airPhase);
    this.airAlt = text(airAlt);
    this.airSpeed = text(airSpeed);
    this.airFall = text(airFall);
    this.airTimer = text(airTimer);
    this.airTimerShown = shown(airTimer);
    this.airBar = style(airFill, '--v');
    this.airLow = cls(airP, 'is-low');
    this.el.append(airP);

    // ---- Gulag banner (top centre) and countdown number
    const gb = el('div', 'hz-gulag');
    const gTag = el('span', 'hz-gulag-tag', 'Gulag');
    const gTitle = el('div', 'hz-gulag-title', '');
    const gDetail = el('div', 'hz-gulag-detail', '');
    gb.append(gTag, gTitle, gDetail);
    this.gulagShown = shown(gb);
    this.gulagShown.set(false);
    this.gulagTag = text(gTag);
    this.gulagTitle = text(gTitle);
    this.gulagDetail = text(gDetail);
    this.gulagTone = new Cell<string>(v => { gb.dataset.tone = v; });
    const gBig = el('div', 'hz-gulag-big', '');
    this.gulagBig = new Cell<string>(v => {
      gBig.textContent = v;
      gBig.classList.remove('is-pop');
      void gBig.offsetWidth;
      gBig.classList.add('is-pop');
    });
    this.gulagBigShown = shown(gBig);
    this.gulagBigShown.set(false);
    this.inGulag = cls(this.el, 'is-gulag');
    this.el.append(gb, gBig);

    // ---- spectating banner
    const spec = el('div', 'hz-spectate');
    const specLabel = el('span', 'hz-spectate-label', '');
    const specName = el('b', 'hz-spectate-name', '');
    const specInfo = el('span', 'hz-spectate-info', '');
    const specHead = el('div', 'hz-spectate-head');
    specHead.append(specLabel, specName, specInfo);
    const specKeys = el('div', 'hz-spectate-keys');
    spec.append(specHead, specKeys);
    this.specLabel = text(specLabel);
    this.specInfo = text(specInfo);
    this.specKeys = new Cell<string>(v => {
      specKeys.replaceChildren(...v.split('|').map(k => { const e = el('span'); renderPrompt(e, k); return e; }));
    });
    this.isSpectator = cls(this.el, 'is-spectator');
    this.specShown = shown(spec);
    this.specShown.set(false);
    this.specName = text(specName);
    this.el.append(spec);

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
    this.el.style.setProperty('--mm', `${this.mmSize}px`);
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

    this.updatePhase2(s);
    this.updatePhase3(s);
    this.drawCompass(s);
    if (s.zone !== 'gulag') this.drawMinimap(s);
  }

  /** Air panel, Gulag banner / countdown and the Gulag open chip. All hidden when the fields are undefined. */
  private updatePhase3(s: HudState): void {
    const air = s.air ?? null;
    this.airShown.set(!!air);
    if (air) {
      this.airPhase.set(airPhaseLabel(air.phase));
      this.airAlt.set(formatAltitude(air.altitude));
      this.airSpeed.set(formatSpeed(air.speed));
      this.airFall.set(formatSpeed(air.fallSpeed));
      this.airBar.set(Math.max(0, Math.min(1, air.altitude / PLANE_ALTITUDE)).toFixed(3));
      this.airLow.set(air.phase === 'freefall' && air.altitude <= AUTO_DEPLOY_HEIGHT * 1.4);
      const plane = air.phase === 'plane';
      this.airTimerShown.set(plane);
      if (plane) this.airTimer.set(planeTimerText(air.doorsIn, air.ejectIn));
    }
    // The crosshair means nothing in the air or on a free camera.
    this.crosshair.hidden = !!air || (!!s.spectating && !s.spectating.target);

    const inGulag = s.zone === 'gulag';
    this.inGulag.set(inGulag);
    if (inGulag) {
      this.mmGrid.set('Gulag');
      this.mmPoi.set('1v1 arena');
    }
    const g = s.gulag ?? null;
    this.gulagShown.set(!!g);
    if (g) {
      const b = gulagBanner(g);
      this.gulagTag.set(b.tag);
      this.gulagTitle.set(b.title);
      this.gulagDetail.set(b.detail);
      this.gulagTone.set(b.tone);
      this.gulagBigShown.set(b.big !== null);
      if (b.big !== null) this.gulagBig.set(b.big);
    } else {
      this.gulagBigShown.set(false);
    }

    const open = s.gulagOpen;
    this.gulagChipShown.set(open !== undefined && !inGulag);
    if (open !== undefined) {
      this.gulagChip.set(gulagOpenText(open));
      this.gulagChipOpen.set(open);
    }
  }

  /** Storm panel, counters, kill feed, squad, DBNO and spectating. All hidden when the fields are undefined. */
  private updatePhase2(s: HudState): void {
    this.teamsBox.set(s.teamsAlive !== undefined);
    if (s.teamsAlive !== undefined) this.teams.set(String(s.teamsAlive));

    const st = s.storm;
    this.stormPanel.set(!!st);
    this.vignette.set(!!st?.inStorm);
    if (st) {
      const txt = stormStatus(st);
      this.stormCircle.set(txt.circle);
      this.stormTimer.set(txt.timer);
      this.stormIn.set(st.inStorm);
      this.stormClosing.set(st.closing);
    }

    this.updateFeed(s.killFeed ?? []);
    this.updateSquad(s.squad);

    const d = s.downed ?? null;
    this.downedShown.set(!!d);
    if (d) {
      this.downedBleed.set(Math.max(0, Math.min(1, d.bleed)).toFixed(3));
      const reviving = d.revive !== null;
      this.downedReviving.set(reviving);
      this.downedRevive.set(Math.max(0, Math.min(1, d.revive ?? 0)).toFixed(3));
      this.downedLabel.set(reviving ? 'Being revived' : 'Bleeding out');
      this.downedHint.set(d.hint);
    }

    const spec = s.spectating ?? null;
    this.specShown.set(!!spec);
    this.isSpectator.set(!!spec);
    if (spec) {
      const b = spectatorBanner(spec);
      this.specLabel.set(b.label);
      this.specName.set(b.name);
      this.specInfo.set(b.info);
      this.specKeys.set(b.keys.join('|'));
    }
  }

  private updateFeed(lines: string[]): void {
    const now = performance.now();
    const shownLines = lines.slice(0, FEED_MAX);
    const prev = this.feed.map(f => f.text);
    if (prev.length !== shownLines.length || prev.some((t, i) => t !== shownLines[i])) {
      const fresh = new Set(newFeedLines(prev, shownLines));
      const pool = this.feed.slice();
      const next: typeof this.feed = [];
      for (let i = 0; i < shownLines.length; i++) {
        if (!fresh.has(i)) {
          const j = pool.findIndex(f => f.text === shownLines[i]);
          if (j >= 0) { next.push(pool[j]); pool.splice(j, 1); continue; }
        }
        next.push({ text: shownLines[i], el: el('div', 'hz-feed-line', shownLines[i]), born: now });
      }
      for (const f of pool) f.el.remove();
      this.feed = next;
      this.feedEl.replaceChildren(...next.map(f => f.el));
    }
    for (const f of this.feed) f.el.classList.toggle('is-old', now - f.born > FEED_MS);
  }

  private updateSquad(squad: HudState['squad']): void {
    const list = squad ?? [];
    let key = '';
    for (const m of list) key += `${m.name}|${Math.ceil(m.hp)}|${Math.ceil(m.armor)}|${m.life};`;
    if (key === this.squadKey) return;
    this.squadKey = key;
    this.squadEl.hidden = list.length === 0;
    const rows = list.map(m => {
      const row = el('div', `hz-panel hz-mate is-${m.life}`);
      const icon = el('i', 'hz-mate-icon');
      icon.title = m.life;
      const name = el('span', 'hz-mate-name', m.name);
      const tag = el('span', 'hz-mate-tag', m.life === 'downed' ? 'Downed' : m.life === 'dead' ? 'Out' : '');
      const head = el('div', 'hz-mate-head');
      head.append(icon, name, tag);
      const armor = el('div', 'hz-mate-bar hz-mate-armor');
      const af = el('div', 'hz-mate-fill');
      af.style.setProperty('--v', String(Math.max(0, Math.min(1, m.armor / (HEALTH.plateSlots * HEALTH.plateArmor)))));
      armor.append(af);
      const hp = el('div', 'hz-mate-bar hz-mate-hp');
      const hf = el('div', 'hz-mate-fill');
      hf.style.setProperty('--v', String(m.life === 'dead' ? 0 : Math.max(0, Math.min(1, m.hp / HEALTH.maxHp))));
      hp.append(hf);
      row.append(head, armor, hp);
      return row;
    });
    this.squadEl.replaceChildren(...rows);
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
    const key = `${s.x.toFixed(1)},${s.z.toFixed(1)},${s.yaw.toFixed(3)}|${this.pingKey(s)}|${overlayKey(s.storm, s.teammates)}`;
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

    // storm (online only)
    if (s.storm) drawStormOverlay(ctx, s.storm, toMM, scale, S, S);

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

    // teammates (online only), pinned to the edge when out of range
    if (s.teammates && s.teammates.length) drawTeammateMarkers(ctx, s.teammates, toMM, { size: 4, clampTo: S });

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

/** Spectator banner: whose view this is, their health when known, and the controls ("[key] action"). */
export function spectatorBanner(s: NonNullable<HudState['spectating']>): { label: string; name: string; info: string; keys: string[] } {
  const results = s.results ? ['[R] Results / leave'] : [];
  const t = s.target;
  if (!t) {
    return {
      label: 'Spectating', name: 'Free camera', info: '',
      keys: ['[WASD] Fly', '[Space] Up', '[C] Down', '[Shift] Faster', '[Click] Watch a player', ...results],
    };
  }
  const info: string[] = [];
  if (t.kind !== 'player') info.push(t.kind === 'bot' ? 'Bot' : 'Teammate');
  if (t.downed) info.push('Downed');
  else if (t.hp !== null) info.push(`${Math.ceil(t.hp)} HP`, `${Math.ceil(t.armor ?? 0)} armor`);
  return { label: 'Spectating', name: t.name, info: info.join(' · '), keys: ['[Click] Next', '[Right-click] Previous', '[F] Fly around', ...results] };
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
