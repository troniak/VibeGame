/** Persisted player settings and the Esc "Paused" menu. */
import type { Quality, Settings } from '../types';

const STORAGE_KEY = 'hoodzone.settings';

export const DEFAULT_SETTINGS: Settings = {
  sensitivity: 1,
  adsSensitivity: 0.8,
  fov: 80,
  invertY: false,
  showFps: false,
  volume: 0.7,
  quality: 'medium',
};

const QUALITIES: Quality[] = ['low', 'medium', 'high'];

function num(v: unknown, min: number, max: number, def: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** Coerce any value into a valid Settings object. */
export function sanitizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  return {
    sensitivity: num(r.sensitivity, 0.1, 3, d.sensitivity),
    adsSensitivity: num(r.adsSensitivity, 0.2, 1.5, d.adsSensitivity),
    fov: Math.round(num(r.fov, 60, 100, d.fov)),
    invertY: typeof r.invertY === 'boolean' ? r.invertY : d.invertY,
    showFps: typeof r.showFps === 'boolean' ? r.showFps : d.showFps,
    volume: num(r.volume, 0, 1, d.volume),
    quality: QUALITIES.includes(r.quality as Quality) ? (r.quality as Quality) : d.quality,
  };
}

export function loadSettings(): Settings {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    if (!text) return { ...DEFAULT_SETTINGS };
    return sanitizeSettings(JSON.parse(text));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizeSettings(s)));
    return true;
  } catch {
    /* storage unavailable (private mode, quota) — settings stay in memory */
    return false;
  }
}

export const CONTROLS: [string, string][] = [
  ['W A S D', 'Move'],
  ['Mouse', 'Look'],
  ['LMB', 'Fire'],
  ['RMB', 'Aim'],
  ['Space', 'Jump / vault'],
  ['Shift', 'Sprint'],
  ['C', 'Crouch'],
  ['V', 'Take / leave cover (aim or fire to peek)'],
  ['R', 'Reload'],
  ['F / E', 'Pick up / open'],
  ['Q', 'Swap weapon'],
  ['1 / 2', 'Weapon slot'],
  ['X / 4', 'Apply plate'],
  ['H / 5', 'Use medkit (you or a downed teammate)'],
  ['MMB', 'Ping'],
  ['M', 'Map'],
  ['Esc', 'Menu'],
];

export function controlsList(rows: [string, string][] = CONTROLS): HTMLElement {
  const dl = document.createElement('dl');
  dl.className = 'hz-controls';
  for (const [key, action] of rows) {
    const dt = document.createElement('dt');
    for (const part of key.split(' / ')) {
      if (dt.childNodes.length) dt.append(' / ');
      const kbd = document.createElement('kbd');
      kbd.textContent = part;
      dt.append(kbd);
    }
    const dd = document.createElement('dd');
    dd.textContent = action;
    dl.append(dt, dd);
  }
  return dl;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export interface SettingsMenuOptions {
  onChange(s: Settings): void;
  onResume(): void;
  onRestart(): void;
  returnUrl: string | null;
  onReturn?(): void;
  canReturn?(): boolean;
  returnBlockedReason?(): string;
  /** Whether the running WebGL context was created with MSAA (it cannot change until reload). */
  antialiasAtBoot?: boolean;
}

/** Note for the Quality row when the chosen quality wants different MSAA than the running context. */
export function antialiasNote(quality: Quality, antialiasAtBoot: boolean | undefined): string | null {
  if (antialiasAtBoot === undefined) return null;
  return (quality !== 'low') !== antialiasAtBoot ? 'Antialiasing applies after reload' : null;
}

type NumKey = 'sensitivity' | 'adsSensitivity' | 'fov' | 'volume';
type BoolKey = 'invertY' | 'showFps';

export class SettingsMenu {
  private readonly el: HTMLElement;
  private readonly title: HTMLElement;
  private readonly resumeButton: HTMLButtonElement;
  private readonly restartButton: HTMLButtonElement;
  private readonly saveStatus: HTMLElement;
  private settings: Settings;
  private open_ = false;
  private refreshExit = () => {};
  private readonly refreshers: (() => void)[] = [];

  constructor(root: HTMLElement, settings: Settings, private readonly opts: SettingsMenuOptions) {
    this.settings = sanitizeSettings(settings);
    this.el = el('div', 'hz-menu-backdrop');
    this.el.id = 'hz-settings';
    this.el.hidden = true;

    const panel = el('div', 'hz-panel hz-menu');
    const main = el('section', 'hz-menu-main');
    const side = el('aside', 'hz-menu-side');

    const head = el('header', 'hz-menu-head');
    this.title = el('h2', 'hz-menu-title', 'Settings');
    head.append(el('span', 'hz-brand-mini', 'HoodZone'), this.title);
    main.append(head);

    const resume = el('button', 'hz-btn hz-btn-primary', 'Resume');
    this.resumeButton = resume;
    resume.type = 'button';
    resume.addEventListener('click', () => this.opts.onResume());
    main.append(resume);

    const form = el('div', 'hz-form');
    form.append(el('h3', 'hz-section', 'Controls & view'));
    form.append(this.slider('Sensitivity', 'sensitivity', 0.1, 3, 0.05, v => v.toFixed(2) + '×'));
    form.append(this.slider('ADS sensitivity', 'adsSensitivity', 0.2, 1.5, 0.05, v => v.toFixed(2) + '×'));
    form.append(this.slider('Field of view', 'fov', 60, 100, 1, v => `${Math.round(v)}°`));
    form.append(this.toggle('Invert Y', 'invertY'));
    form.append(el('h3', 'hz-section', 'Audio & video'));
    form.append(this.slider('Volume', 'volume', 0, 1, 0.01, v => `${Math.round(v * 100)}%`));
    form.append(this.qualitySelect());
    form.append(this.toggle('Show FPS', 'showFps'));
    this.saveStatus = el('p', 'hz-settings-status', 'Changes save automatically on this device.');
    this.saveStatus.setAttribute('role', 'status');
    form.append(this.saveStatus);
    main.append(form);

    const actions = el('div', 'hz-menu-actions');
    const restart = el('button', 'hz-btn hz-btn-ghost', 'Restart');
    this.restartButton = restart;
    restart.type = 'button';
    restart.addEventListener('click', () => { if (this.opts.canReturn?.() !== false) this.opts.onRestart(); });
    actions.append(restart);
    if (this.opts.returnUrl !== null) {
      const back = el('button', 'hz-btn hz-btn-ghost', 'Leave game · Return to game hall');
      back.type = 'button';
      const note = el('p', 'hz-hall-exit-note');
      note.id = 'hz-hall-exit-note';
      back.setAttribute('aria-describedby', note.id);
      back.addEventListener('click', () => {
        if (this.opts.canReturn?.() === false) { this.refreshExit(); return; }
        if (this.opts.onReturn) this.opts.onReturn(); else location.assign(this.opts.returnUrl!);
      });
      this.refreshExit = () => {
        const allowed = this.opts.canReturn?.() !== false;
        back.disabled = !allowed;
        restart.disabled = !allowed;
        note.hidden = allowed;
        note.textContent = allowed ? '' : this.opts.returnBlockedReason?.() || 'Return when leaving cannot affect the match.';
      };
      actions.append(back, note);
    }
    main.append(actions);

    side.append(el('h3', 'hz-section', 'Controls'), controlsList());

    panel.append(main, side);
    this.el.append(panel);
    // Clicks inside the menu must not reach the game (pointer-lock requests etc.).
    this.el.addEventListener('mousedown', e => e.stopPropagation());
    this.el.addEventListener('keydown', e => {
      if (e.code === 'Escape') { e.preventDefault(); this.opts.onResume(); }
      e.stopPropagation();
    });
    root.append(this.el);
  }

  get isOpen(): boolean {
    return this.open_;
  }

  refreshReturnAvailability(): void { this.refreshExit(); }

  open(inGame = true): void {
    this.title.textContent = 'Settings';
    this.resumeButton.textContent = inGame ? 'Resume' : 'Back to lobby';
    this.restartButton.hidden = !inGame;
    this.refreshExit();
    this.open_ = true;
    for (const r of this.refreshers) r();
    this.el.hidden = false;
  }

  close(): void {
    this.open_ = false;
    this.el.hidden = true;
    if (document.activeElement instanceof HTMLElement && this.el.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  private commit(patch: Partial<Settings>): void {
    this.settings = sanitizeSettings({ ...this.settings, ...patch });
    const saved = saveSettings(this.settings);
    this.opts.onChange({ ...this.settings });
    this.saveStatus.textContent = saved ? 'Saved automatically.' : 'Applied for this visit. Browser storage is unavailable, so these changes cannot survive a reload.';
  }

  private row(label: string, tag: 'label' | 'div' = 'label'): { row: HTMLElement; control: HTMLElement } {
    const row = el(tag, 'hz-row');
    row.append(el('span', 'hz-row-label', label));
    const control = el('span', 'hz-row-control');
    row.append(control);
    return { row, control };
  }

  private slider(label: string, key: NumKey, min: number, max: number, step: number, fmt: (v: number) => string): HTMLElement {
    const { row, control } = this.row(label);
    const input = el('input', 'hz-slider');
    input.type = 'range';
    input.setAttribute('aria-label', label);
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    const out = el('output', 'hz-value');
    const paint = (v: number) => {
      out.textContent = fmt(v);
      input.style.setProperty('--fill', `${((v - min) / (max - min)) * 100}%`);
    };
    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      paint(v);
      this.commit({ [key]: v } as Partial<Settings>);
    });
    this.refreshers.push(() => {
      input.value = String(this.settings[key]);
      paint(this.settings[key]);
    });
    control.append(input, out);
    return row;
  }

  private toggle(label: string, key: BoolKey): HTMLElement {
    const { row, control } = this.row(label);
    row.classList.add('hz-row-toggle');
    const input = el('input', 'hz-toggle');
    input.type = 'checkbox';
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => this.commit({ [key]: input.checked } as Partial<Settings>));
    this.refreshers.push(() => { input.checked = this.settings[key]; });
    control.append(input);
    return row;
  }

  private qualitySelect(): HTMLElement {
    const { row, control } = this.row('Quality', 'div');
    const seg = el('span', 'hz-seg');
    const buttons = QUALITIES.map(q => {
      const b = el('button', 'hz-seg-btn', q);
      b.type = 'button';
      b.addEventListener('click', e => {
        e.preventDefault();
        this.commit({ quality: q });
        paint();
      });
      seg.append(b);
      return b;
    });
    const note = el('span', 'hz-row-note');
    const paint = () => {
      buttons.forEach((b, i) => b.classList.toggle('is-active', QUALITIES[i] === this.settings.quality));
      const text = antialiasNote(this.settings.quality, this.opts.antialiasAtBoot);
      note.textContent = text ?? '';
      note.hidden = text === null;
    };
    this.refreshers.push(paint);
    control.append(seg);
    row.append(note);
    return row;
  }
}
