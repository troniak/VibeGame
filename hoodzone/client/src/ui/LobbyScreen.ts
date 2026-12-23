/**
 * Front menu for Phase 2: callsign, offline Practice, Quick Play (Solo / Duos), custom lobbies
 * (create, join by invite code, public browser) and the lobby room. Purely a view: every action
 * is forwarded to LobbyActions, and the lead feeds server state back in with setStatus / setLobby /
 * setLobbyList / showError.
 */
import {
  CALLSIGN_RE, DEFAULT_LOBBY_CONFIG, INVITE_ALPHABET, LOBBY_SIZES,
  type LobbyConfig, type LobbyMember, type LobbySize, type LobbySummary, type LobbyView, type Mode,
} from '../../../shared/src/protocol';
import type { StormSpeed } from '../../../shared/src/rules';
import { controlsList, el } from './settings';

export interface LobbyActions {
  /** Start the offline practice island (Phase 1). */
  practice(): void;
  settings?(): void;
  quickPlay(mode: Mode): void;
  createLobby(config: LobbyConfig): void;
  joinLobby(code: string): void;
  listLobbies(): void;
  /** Host only. */
  updateLobby(config: LobbyConfig): void;
  /** Host only. */
  startLobby(): void;
  leaveLobby(): void;
  /** Save a new callsign. Returns an error to show, or null when accepted. */
  setCallsign(name: string): string | null;
}

export interface LobbyScreenOptions {
  /** Shows a "Back to game hall" link when set. */
  returnUrl?: string | null;
}

export type ConnectionStatus = 'connecting' | 'online' | 'offline';

const QUICK_CONTROLS: [string, string][] = [
  ['W A S D', 'Move'],
  ['LMB / RMB', 'Fire / aim'],
  ['Shift', 'Sprint'],
  ['F', 'Loot / revive'],
  ['X / H', 'Plate / medkit'],
  ['M', 'Map'],
  ['Esc', 'Menu'],
];

const MODE_OPTS: [Mode, string][] = [['solo', 'Solo'], ['duos', 'Duos']];
const SIZE_OPTS: [LobbySize, string][] = LOBBY_SIZES.map(n => [n, String(n)]);
const STORM_OPTS: [StormSpeed, string][] = [['relaxed', 'Relaxed'], ['normal', 'Normal'], ['fast', 'Fast'], ['blitz', 'Blitz']];
const ONOFF: [boolean, string][] = [[true, 'On'], [false, 'Off']];
const VIS_OPTS: [LobbyConfig['visibility'], string][] = [['public', 'Public'], ['private', 'Private']];

/** "Duos · 25 players · Normal storm · Bots on". */
export function describeConfig(c: LobbyConfig): string {
  const storm = STORM_OPTS.find(o => o[0] === c.stormSpeed)?.[1] ?? c.stormSpeed;
  return `${c.mode === 'duos' ? 'Duos' : 'Solo'} · ${c.maxPlayers} players · ${storm} storm · Bots ${c.bots ? 'on' : 'off'}${c.gulag ? ' · Gulag' : ''}`;
}

/** Quick play countdown line, e.g. "Launching in 23s · bots fill empty seats". */
export function countdownText(seconds: number, bots: boolean): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `Launching in ${s}s${bots ? ' · bots fill empty seats' : ''}`;
}

/** Uppercases and strips anything outside the invite alphabet, max 6 chars. */
export function cleanInviteCode(raw: string): string {
  let out = '';
  for (const ch of raw.toUpperCase()) {
    if (INVITE_ALPHABET.includes(ch)) out += ch;
    if (out.length === 6) break;
  }
  return out;
}

/** Local callsign check (the server repeats it). Returns error text or null. */
export function callsignError(name: string): string | null {
  const n = name.trim();
  if (n.length < 3) return 'Player name needs at least 3 characters';
  if (n.length > 16) return 'Player name can be at most 16 characters';
  if (!CALLSIGN_RE.test(n)) return 'Use letters, digits, spaces, _ or -';
  return null;
}

/** Keeps typing inside text fields away from the game's key handlers. */
function guardKeys(input: HTMLElement): void {
  for (const type of ['keydown', 'keyup', 'keypress'] as const) input.addEventListener(type, e => e.stopPropagation());
}

function button(label: string, cls = 'hz-btn', onClick?: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

interface Seg<T> { root: HTMLElement; set(v: T): void; setDisabled(d: boolean, disabledValues?: (v: T) => boolean): void }

function segmented<T>(opts: [T, string][], value: T, onChange: (v: T) => void): Seg<T> {
  const root = el('div', 'hz-seg');
  const btns = opts.map(([v, label]) => {
    const b = button(label, 'hz-seg-btn', () => { if (!b.disabled) { set(v); onChange(v); } });
    root.append(b);
    return { v, b };
  });
  const set = (v: T) => { for (const x of btns) x.b.classList.toggle('is-active', x.v === v); };
  set(value);
  return {
    root,
    set,
    setDisabled(d, disabledValues) {
      for (const x of btns) x.b.disabled = d || (disabledValues ? disabledValues(x.v) : false);
    },
  };
}

type View = 'home' | 'create' | 'room';

export class LobbyScreen {
  private readonly el: HTMLElement;
  private readonly body: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly statusText: HTMLElement;
  private readonly statusMsg: HTMLElement;
  private readonly errorEl: HTMLElement;
  private readonly errorText: HTMLElement;

  private view: View = 'home';
  private status: ConnectionStatus = 'connecting';
  private callsign = '';
  private lobby: LobbyView | null = null;
  private selfId = '';
  private list: LobbySummary[] = [];
  private draft: LobbyConfig = { ...DEFAULT_LOBBY_CONFIG };
  private joinCode = '';
  private callsignDraft: string | null = null;
  private callsignErr: string | null = null;
  private nameInput: HTMLInputElement | null = null;
  private nameSave: HTMLButtonElement | null = null;
  private nameError: HTMLElement | null = null;

  /** Local countdown between server updates. */
  private countdownEnd = 0;
  private countdownEl: HTMLElement | null = null;
  private timer = 0;

  // Elements that depend on the connection state (rebuilt with each render).
  private online: HTMLButtonElement[] = [];
  private offlineHint: HTMLElement | null = null;
  private browserEl: HTMLElement | null = null;

  constructor(root: HTMLElement, private readonly actions: LobbyActions, private readonly opts: LobbyScreenOptions = {}) {
    this.el = el('div', 'hz-start hz-lobby');
    this.el.id = 'hz-lobby';
    const inner = el('div', 'hz-lobby-inner');

    const top = el('div', 'hz-lobby-top');
    const brand = el('div', 'hz-lobby-brand');
    const word = el('h1', 'hz-wordmark');
    word.append(el('span', 'hz-wordmark-a', 'HOOD'), el('span', 'hz-wordmark-b', 'ZONE'));
    brand.append(word, el('p', 'hz-subtitle', 'Kestrel Isle · Battle royale'));
    this.statusEl = el('div', 'hz-status');
    this.statusText = el('span', '', '');
    this.statusMsg = el('span', 'hz-status-msg', '');
    this.statusEl.append(el('i'), this.statusText, this.statusMsg);
    top.append(brand, this.statusEl);

    this.errorEl = el('div', 'hz-lobby-error');
    this.errorText = el('span', '', '');
    const close = button('×', '', () => { this.errorEl.hidden = true; });
    close.setAttribute('aria-label', 'Dismiss');
    this.errorEl.append(this.errorText, close);
    this.errorEl.hidden = true;

    this.body = el('div', 'hz-lobby-body');
    inner.append(top, this.errorEl, this.renderIdentity(), this.body);

    if (opts.returnUrl) {
      const back = el('a', 'hz-link-back', '← Back to game hall');
      back.href = opts.returnUrl;
      inner.append(back);
    }

    this.el.append(inner);
    this.el.addEventListener('mousedown', e => e.stopPropagation());
    root.append(this.el);
    this.renderStatus();
    this.render();
  }

  // ---------- public API ----------
  show(): void {
    this.el.hidden = false;
    if (this.view === 'home' && this.status === 'online') this.actions.listLobbies();
  }

  hide(): void {
    this.el.hidden = true;
  }

  get isVisible(): boolean {
    return !this.el.hidden;
  }

  setIdentity(callsign: string): void {
    this.callsign = callsign;
    if (this.callsignDraft?.trim() === callsign) this.callsignDraft = null;
    this.callsignErr = null;
    this.refreshIdentity();
  }

  setStatus(status: ConnectionStatus, message?: string): void {
    const was = this.status;
    this.status = status;
    this.statusMsg.textContent = message ?? '';
    this.renderStatus();
    this.applyOnline();
    if (status === 'online' && was !== 'online' && this.view === 'home' && !this.el.hidden) this.actions.listLobbies();
  }

  /** null = not in a lobby (back to the home view). */
  setLobby(view: LobbyView | null, selfId: string): void {
    this.selfId = selfId;
    this.lobby = view;
    if (view) {
      this.errorEl.hidden = true;
      if (view.countdown !== null) this.countdownEnd = performance.now() + view.countdown * 1000;
      this.view = 'room';
    } else if (this.view === 'room') {
      this.view = 'home';
      if (this.status === 'online') this.actions.listLobbies();
    }
    this.render();
  }

  setLobbyList(list: LobbySummary[]): void {
    this.list = list;
    this.renderBrowser();
  }

  showError(text: string): void {
    this.errorText.textContent = text;
    this.errorEl.hidden = false;
  }

  dispose(): void {
    window.clearInterval(this.timer);
    this.el.remove();
  }

  // ---------- rendering ----------
  private renderStatus(): void {
    this.statusEl.className = `hz-status is-${this.status}`;
    this.statusText.textContent = this.status === 'online' ? 'Online' : this.status === 'connecting' ? 'Connecting…' : 'Offline';
  }

  private get canGoOnline(): boolean {
    return this.status === 'online';
  }

  private applyOnline(): void {
    for (const b of this.online) b.disabled = !this.canGoOnline;
    if (this.offlineHint) {
      this.offlineHint.hidden = this.status === 'online';
      this.offlineHint.textContent = this.status === 'connecting'
        ? 'Connecting to the HoodZone server… Practice is available right away.'
        : 'Server unreachable. Retrying in the background; reload the page to try again now. Practice still works offline.';
    }
    this.renderBrowser();
  }

  private render(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
    this.countdownEl = null;
    this.online = [];
    this.offlineHint = null;
    this.browserEl = null;
    this.body.replaceChildren(this.view === 'room' && this.lobby ? this.renderRoom(this.lobby) : this.view === 'create' ? this.renderCreate() : this.renderHome());
    this.applyOnline();
  }

  private onlineButton(label: string, cls: string, onClick: () => void): HTMLButtonElement {
    const b = button(label, cls, () => { if (this.commitCallsign()) onClick(); });
    this.online.push(b);
    return b;
  }

  /** Saves a pending callsign edit before going online. False if it is invalid. */
  private commitCallsign(): boolean {
    const d = this.callsignDraft;
    if (d === null || d.trim() === this.callsign) return true;
    const err = callsignError(d) ?? this.actions.setCallsign(d.trim());
    this.callsignErr = err;
    if (err) { this.refreshIdentity(); return false; }
    this.callsign = d.trim();
    this.callsignDraft = null;
    this.refreshIdentity();
    return true;
  }

  private refreshIdentity(): void {
    if (!this.nameInput || !this.nameSave || !this.nameError) return;
    this.nameInput.value = this.callsignDraft ?? this.callsign;
    this.nameError.textContent = this.callsignErr ?? '';
    this.nameInput.classList.toggle('is-invalid', this.callsignErr !== null);
    this.nameSave.disabled = !!callsignError(this.nameInput.value) || this.nameInput.value.trim() === this.callsign;
  }

  // This editor lives outside the rerendered lobby body, so countdown updates
  // never interrupt typing or remove focus while a player is choosing a name.
  private renderIdentity(): HTMLElement {
    const field = el('div', 'hz-field hz-panel hz-card hz-profile');
    field.append(el('span', 'hz-field-label', 'Player name'));
    const row = el('div', 'hz-card-row');
    const input = el('input', 'hz-input');
    input.type = 'text';
    input.maxLength = 16;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.placeholder = 'Your player name';
    input.setAttribute('aria-label', 'Player name');
    input.id = 'hz-player-name';
    input.value = this.callsignDraft ?? this.callsign;
    guardKeys(input);
    const err = el('span', 'hz-field-error', this.callsignErr ?? '');
    const save = button('Save name', 'hz-btn hz-btn-small');
    this.nameInput = input; this.nameSave = save; this.nameError = err;
    const validate = () => {
      this.callsignDraft = input.value;
      const e = callsignError(input.value);
      input.classList.toggle('is-invalid', !!e);
      err.textContent = e ?? '';
      save.disabled = !!e || input.value.trim() === this.callsign;
    };
    const commit = () => {
      if (callsignError(input.value)) return;
      const ok = this.commitCallsign();
      err.textContent = ok ? '' : this.callsignErr ?? '';
      input.classList.toggle('is-invalid', !ok);
      save.disabled = true;
    };
    input.addEventListener('input', validate);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { commit(); input.blur(); } });
    input.addEventListener('change', commit);
    save.addEventListener('click', commit);
    save.disabled = true;
    if (this.callsignErr) input.classList.add('is-invalid');
    row.append(input, save);
    field.append(row, err);
    if (this.actions.settings) row.append(button('Settings', 'hz-btn hz-btn-small', () => this.actions.settings?.()));
    field.append(el('span', 'hz-profile-hint', 'Your custom name is saved on this device. You can change it while waiting for a match.'));
    return field;
  }

  private renderHome(): HTMLElement {
    const grid = el('div', 'hz-lobby-grid');

    // ---- left: callsign + play
    const play = el('div', 'hz-panel hz-card');
    play.append(el('h2', 'hz-card-title', 'Play'));



    const practice = button('Practice (offline)', 'hz-btn hz-btn-big', () => this.actions.practice());
    practice.id = 'hz-play';
    play.append(practice);

    play.append(el('span', 'hz-field-label', 'Quick Play · 25 players · bots fill empty seats'));
    const qp = el('div', 'hz-card-row');
    qp.append(
      this.onlineButton('Solo', 'hz-btn hz-btn-primary hz-btn-big', () => this.actions.quickPlay('solo')),
      this.onlineButton('Duos', 'hz-btn hz-btn-primary hz-btn-big', () => this.actions.quickPlay('duos')),
    );
    play.append(qp);

    this.offlineHint = el('div', 'hz-offline-hint');
    play.append(this.offlineHint);

    const controls = el('div', 'hz-start-controls');
    controls.append(controlsList(QUICK_CONTROLS));
    play.append(controls);

    // ---- right: custom lobbies
    const custom = el('div', 'hz-panel hz-card');
    custom.append(el('h2', 'hz-card-title', 'Custom lobbies'));
    custom.append(this.onlineButton('Create lobby', 'hz-btn', () => { this.view = 'create'; this.render(); }));

    const join = el('label', 'hz-field');
    join.append(el('span', 'hz-field-label', 'Join by invite code'));
    const jrow = el('div', 'hz-card-row');
    const code = el('input', 'hz-input hz-input-code');
    code.type = 'text';
    code.maxLength = 6;
    code.spellcheck = false;
    code.autocomplete = 'off';
    code.placeholder = 'ABC234';
    code.value = this.joinCode;
    guardKeys(code);
    const joinBtn = this.onlineButton('Join', 'hz-btn', () => {
      if (this.joinCode.length === 6) this.actions.joinLobby(this.joinCode);
      else this.showError('Invite codes are 6 characters.');
    });
    code.addEventListener('input', () => {
      const c = cleanInviteCode(code.value);
      if (c !== code.value) code.value = c;
      this.joinCode = c;
    });
    code.addEventListener('keydown', e => { if (e.key === 'Enter' && !joinBtn.disabled) joinBtn.click(); });
    jrow.append(code, joinBtn);
    join.append(jrow);
    custom.append(join);

    const head = el('div', 'hz-card-row');
    head.append(el('span', 'hz-field-label', 'Public lobbies'));
    const refresh = this.onlineButton('Refresh', 'hz-btn hz-btn-small hz-btn-ghost', () => this.actions.listLobbies());
    refresh.style.marginLeft = 'auto';
    refresh.style.flex = '0 0 auto';
    head.append(refresh);
    custom.append(head);
    this.browserEl = el('div', 'hz-browser');
    custom.append(this.browserEl);

    grid.append(play, custom);
    return grid;
  }

  private renderBrowser(): void {
    const box = this.browserEl;
    if (!box) return;
    if (this.status !== 'online') {
      box.replaceChildren(el('div', 'hz-browser-empty', 'Lobby browser needs a server connection.'));
      return;
    }
    if (this.list.length === 0) {
      box.replaceChildren(el('div', 'hz-browser-empty', 'No public lobbies right now. Create one and share the code.'));
      return;
    }
    box.replaceChildren(...this.list.map(l => {
      const row = el('div', 'hz-browser-row');
      const info = el('div');
      info.append(el('div', 'hz-browser-host', `${l.hostName}'s lobby`), el('div', 'hz-browser-meta', describeConfig(l.config)));
      const count = el('span', 'hz-browser-count', `${l.players}/${l.config.maxPlayers}`);
      const full = l.players >= l.config.maxPlayers;
      const b = button(full ? 'Full' : 'Join', 'hz-btn hz-btn-small', () => { if (this.commitCallsign()) this.actions.joinLobby(l.code); });
      b.disabled = full;
      row.append(info, count, b);
      return row;
    }));
  }

  /** The six lobby settings. `onChange` gets the full new config; `minPlayers` blocks sizes below it. */
  private configForm(cfg: LobbyConfig, editable: boolean, onChange: (c: LobbyConfig) => void, minPlayers = 0): HTMLElement {
    const form = el('div', 'hz-form-grid');
    let cur = { ...cfg };
    const opt = <K extends keyof LobbyConfig>(label: string, key: K, opts: [LobbyConfig[K], string][], note?: string) => {
      const row = el('div', 'hz-opt');
      const lab = el('span', '', label);
      if (note) lab.append(el('span', 'hz-opt-note', note));
      const seg = segmented<LobbyConfig[K]>(opts, cfg[key], v => { cur = { ...cur, [key]: v }; onChange(cur); });
      if (key === 'maxPlayers') seg.setDisabled(!editable, v => Number(v) < minPlayers);
      else seg.setDisabled(!editable);
      row.append(lab, seg.root);
      form.append(row);
    };
    opt('Mode', 'mode', MODE_OPTS);
    opt('Players', 'maxPlayers', SIZE_OPTS);
    opt('Bots', 'bots', ONOFF);
    opt('Storm speed', 'stormSpeed', STORM_OPTS);
    opt('Gulag', 'gulag', ONOFF);
    opt('Visibility', 'visibility', VIS_OPTS);
    return form;
  }

  private renderCreate(): HTMLElement {
    const card = el('div', 'hz-panel hz-card');
    card.style.maxWidth = '620px';
    card.style.margin = '0 auto';
    card.style.width = '100%';
    card.append(el('h2', 'hz-card-title', 'Create lobby'));
    card.append(this.configForm(this.draft, true, c => { this.draft = c; }));
    card.append(el('div', 'hz-browser-meta', 'Gulag: your first elimination sends you to a 1v1. Win it to parachute back in (open until Circle 3).'));
    this.offlineHint = el('div', 'hz-offline-hint');
    card.append(this.offlineHint);
    const actions = el('div', 'hz-card-row');
    actions.append(
      button('Back', 'hz-btn hz-btn-ghost', () => { this.view = 'home'; this.render(); }),
      this.onlineButton('Create', 'hz-btn hz-btn-primary', () => this.actions.createLobby({ ...this.draft })),
    );
    card.append(actions);
    return card;
  }

  private renderRoom(l: LobbyView): HTMLElement {
    const me = l.members.find(m => m.id === this.selfId);
    const isHost = !!me?.host && l.kind === 'custom';
    const grid = el('div', 'hz-lobby-grid');

    // ---- left: who's here
    const left = el('div', 'hz-panel hz-card');
    const head = el('div', 'hz-room-head');
    const titles = el('div');
    titles.append(
      el('h2', 'hz-card-title', l.kind === 'quickplay' ? `Quick Play · ${l.config.mode === 'duos' ? 'Duos' : 'Solo'}` : 'Custom lobby'),
      el('div', 'hz-browser-meta', describeConfig(l.config)),
    );
    head.append(titles);
    if (l.kind === 'custom') {
      const box = el('div', 'hz-code-box');
      box.append(el('span', 'hz-field-label', 'Invite code'));
      const codeRow = el('div', 'hz-code');
      const copy = button('Copy', 'hz-btn hz-btn-small', () => {
        const done = () => { copy.textContent = 'Copied'; window.setTimeout(() => { copy.textContent = 'Copy'; }, 1500); };
        const clip = navigator.clipboard;
        if (clip) clip.writeText(l.code).then(done, () => this.showError(`Couldn't copy. The code is ${l.code}.`));
        else this.showError(`Copy isn't available here. The code is ${l.code}.`);
      });
      codeRow.append(el('span', 'hz-code-text', l.code), copy);
      box.append(codeRow);
      head.append(box);
    }
    left.append(head);

    if (l.hallRoom !== undefined) {
      left.append(el('div', 'hz-browser-meta', l.hallRoom === 'PUBLIC'
        ? 'Joined automatically from the public game hall. Friends entering before this countdown ends join this match.'
        : `Joined automatically from hall ${l.hallRoom}. Friends from this hall share this queue; other halls stay separate.`));
    }

    if (l.countdown !== null) {
      this.countdownEl = el('div', 'hz-countdown');
      left.append(this.countdownEl);
      this.tickCountdown();
      this.timer = window.setInterval(() => this.tickCountdown(), 250);
    }

    const seats = el('div', 'hz-seats', `${l.members.length}/${l.config.maxPlayers} players${l.config.bots ? ' · bots fill the rest at launch' : ''}`);
    left.append(seats, this.renderMembers(l));

    const actions = el('div', 'hz-card-row');
    actions.append(button('Leave', 'hz-btn hz-btn-ghost', () => this.actions.leaveLobby()));
    if (isHost) {
      const start = this.onlineButton('Start match', 'hz-btn hz-btn-primary hz-btn-big', () => this.actions.startLobby());
      actions.append(start);
    } else if (l.kind === 'custom') {
      actions.append(el('span', 'hz-browser-meta', 'Waiting for the host to start…'));
    }
    left.append(actions);

    // ---- right: settings
    const right = el('div', 'hz-panel hz-card');
    right.append(el('h2', 'hz-card-title', 'Settings'));
    if (!isHost) right.append(el('div', 'hz-browser-meta', l.kind === 'quickplay' ? 'Quick Play uses the standard rules.' : 'Only the host can change settings.'));
    right.append(this.configForm(l.config, isHost, c => this.actions.updateLobby(c), l.members.length));
    this.offlineHint = el('div', 'hz-offline-hint');
    right.append(this.offlineHint);

    grid.append(left, right);
    return grid;
  }

  private renderMembers(l: LobbyView): HTMLElement {
    const wrap = el('div', 'hz-members');
    const member = (m: LobbyMember) => {
      const row = el('div', `hz-member${m.id === this.selfId ? ' is-self' : ''}`);
      row.append(el('span', 'hz-member-name', m.name));
      if (m.host) row.append(el('span', 'hz-badge', 'Host'));
      if (m.id === this.selfId) row.append(el('span', 'hz-badge hz-badge-you', 'You'));
      return row;
    };
    if (l.config.mode !== 'duos') {
      const team = el('div', 'hz-team');
      for (const m of l.members) team.append(member(m));
      wrap.append(team);
      return wrap;
    }
    const teams = new Map<number, LobbyMember[]>();
    for (const m of l.members) {
      const t = teams.get(m.team);
      if (t) t.push(m); else teams.set(m.team, [m]);
    }
    const order = [...teams.keys()].sort((a, b) => a - b);
    order.forEach((id, i) => {
      const box = el('div', 'hz-team');
      box.append(el('span', 'hz-team-label', `Squad ${i + 1}`));
      for (const m of teams.get(id)!) box.append(member(m));
      if (teams.get(id)!.length < 2) box.append(el('div', 'hz-browser-meta', l.config.bots ? 'Open seat · a bot joins if empty' : 'Open seat'));
      wrap.append(box);
    });
    return wrap;
  }

  private tickCountdown(): void {
    if (!this.countdownEl || !this.lobby) return;
    const left = Math.max(0, (this.countdownEnd - performance.now()) / 1000);
    const t = countdownText(left, this.lobby.config.bots);
    const [lead, ...rest] = t.split(' · ');
    const m = /^(Launching in )(\d+s)$/.exec(lead);
    this.countdownEl.replaceChildren();
    if (m) this.countdownEl.append(m[1], el('b', '', m[2]));
    else this.countdownEl.append(lead);
    if (rest.length) this.countdownEl.append(` · ${rest.join(' · ')}`);
  }
}
