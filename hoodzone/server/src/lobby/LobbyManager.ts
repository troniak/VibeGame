/**
 * Quick Play and custom lobbies. Pure logic: no sockets, time comes from the injected Clock (ms).
 * The net layer turns LobbyEvents into ServerMessages and LobbyErrors into { t: 'error' }.
 */
import { randomInt } from 'node:crypto';
import {
  HALL_ROOM_RE, INVITE_ALPHABET, LOBBY_SIZES, QUICK_PLAY_COUNTDOWN, QUICK_PLAY_SIZE,
  type ErrorCode, type LobbyConfig, type LobbyMember, type LobbySummary, type LobbyView, type Mode,
} from '../../../shared/src/protocol';
import type { StormSpeed } from '../../../shared/src/rules';
import type { Clock, Guest, LaunchPlan, LobbyEvents, LobbyManagerApi } from '../contracts';
import { BOT_ID_PREFIX, uniqueName } from './identity';
import { pickBotNames } from './names';

export class LobbyError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'LobbyError';
  }
}

const STORM_SPEEDS: readonly StormSpeed[] = ['relaxed', 'normal', 'fast', 'blitz'];
const CODE_LENGTH = 6;
const MIN_BOT_ID = 16;

/** Validates an untrusted LobbyConfig and returns a clean copy (throws LobbyError('bad-message')). */
export function validateLobbyConfig(c: unknown): LobbyConfig {
  const bad = (why: string): never => { throw new LobbyError('bad-message', `Invalid lobby config: ${why}`); };
  if (typeof c !== 'object' || c === null) return bad('not an object');
  const o = c as Record<string, unknown>;
  if (o.mode !== 'solo' && o.mode !== 'duos') bad('mode');
  if (!LOBBY_SIZES.includes(o.maxPlayers as never)) bad('maxPlayers');
  if (typeof o.bots !== 'boolean') bad('bots');
  if (!STORM_SPEEDS.includes(o.stormSpeed as never)) bad('stormSpeed');
  if (typeof o.gulag !== 'boolean') bad('gulag');
  if (o.visibility !== 'public' && o.visibility !== 'private') bad('visibility');
  return {
    mode: o.mode as Mode,
    maxPlayers: o.maxPlayers as LobbyConfig['maxPlayers'],
    bots: o.bots as boolean,
    stormSpeed: o.stormSpeed as StormSpeed,
    gulag: o.gulag as boolean,
    visibility: o.visibility as LobbyConfig['visibility'],
  };
}

function quickPlayConfig(mode: Mode): LobbyConfig {
  return { mode, maxPlayers: QUICK_PLAY_SIZE, bots: true, stormSpeed: 'normal', gulag: true, visibility: 'public' };
}

/** Default RNG for invite codes and bot names: crypto-backed so private invite codes can't be predicted. */
function secureRandom(): number {
  return randomInt(0x1000000000000 - 1) / 0x1000000000000;
}

/** Team size for a mode. */
function teamSize(mode: Mode): number {
  return mode === 'duos' ? 2 : 1;
}

/**
 * Picks a team for a new member: the lowest team with an open seat (Duos: a partner who lost their
 * teammate gets the next joiner), otherwise the lowest unused team number. Teams are kept per member so
 * someone leaving never reshuffles the remaining pairs.
 */
function openTeam(mode: Mode, teams: readonly number[]): number {
  const size = teamSize(mode);
  const counts = new Map<number, number>();
  for (const t of teams) counts.set(t, (counts.get(t) ?? 0) + 1);
  let best = -1;
  for (const [t, n] of counts) if (n < size && (best < 0 || t < best)) best = t;
  if (best >= 0) return best;
  let t = 0;
  while (counts.has(t)) t++;
  return t;
}

interface Member extends Guest { team: number }

interface Lobby {
  id: string;
  kind: 'quickplay' | 'custom';
  code: string;
  config: LobbyConfig;
  /** Join order; members[0] is host for custom lobbies. */
  members: Member[];
  /** Quick play: clock ms when it auto-launches. */
  deadline: number | null;
  /** Last countdown second sent with lobbyChanged. */
  shownCountdown: number | null;
  hallRoom?: string;
}

function quickPlayKey(mode: Mode, hallRoom?: string): string {
  return hallRoom === undefined ? mode : `${mode}:${hallRoom}`;
}

export class LobbyManager implements LobbyManagerApi {
  private readonly lobbies = new Map<string, Lobby>();
  private readonly byCode = new Map<string, Lobby>();
  private readonly byPlayer = new Map<string, Lobby>();
  private readonly openQuickPlay = new Map<string, Lobby>();
  private nextId = 1;

  constructor(private readonly events: LobbyEvents, private readonly clock: Clock, private readonly rng: () => number = secureRandom) {}

  /** Change only the display name; keep the seat, team and countdown intact. */
  rename(playerId: string, name: string): void {
    const lobby = this.byPlayer.get(playerId);
    const member = lobby?.members.find(p => p.id === playerId);
    if (!lobby || !member) return;
    member.name = name;
    this.events.lobbyChanged(this.view(lobby));
  }

  quickPlay(guest: Guest, mode: Mode, hallRoom?: string): LobbyView {
    if (mode !== 'solo' && mode !== 'duos') throw new LobbyError('bad-message', 'Unknown mode');
    if (hallRoom !== undefined && (typeof hallRoom !== 'string' || !HALL_ROOM_RE.test(hallRoom))) {
      throw new LobbyError('bad-message', 'Invalid game hall room');
    }
    const key = quickPlayKey(mode, hallRoom);
    let lobby = this.openQuickPlay.get(key);
    const current = this.byPlayer.get(guest.id);
    if (current && current === lobby) return this.view(lobby);
    this.leave(guest.id);
    if (!lobby) {
      lobby = this.newLobby('quickplay', quickPlayConfig(mode));
      lobby.hallRoom = hallRoom;
      if (hallRoom !== undefined && hallRoom !== 'PUBLIC') lobby.config.visibility = 'private';
      lobby.deadline = this.clock.now() + QUICK_PLAY_COUNTDOWN * 1000;
      this.openQuickPlay.set(key, lobby);
    }
    this.addMember(lobby, guest);
    const view = this.view(lobby);
    lobby.shownCountdown = view.countdown;
    this.events.lobbyChanged(view);
    if (lobby.members.length >= lobby.config.maxPlayers) this.launch(lobby, true);
    return view;
  }

  createLobby(guest: Guest, config: LobbyConfig): LobbyView {
    const clean = validateLobbyConfig(config);
    this.leave(guest.id);
    const lobby = this.newLobby('custom', clean);
    this.addMember(lobby, guest);
    const view = this.view(lobby);
    this.events.lobbyChanged(view);
    return view;
  }

  joinByCode(guest: Guest, code: string): LobbyView {
    if (typeof code !== 'string') throw new LobbyError('bad-message', 'Invite code must be a string');
    const lobby = this.byCode.get(code.trim().toUpperCase());
    if (!lobby || lobby.kind !== 'custom') throw new LobbyError('not-found', 'No lobby with that code');
    if (this.byPlayer.get(guest.id) === lobby) return this.view(lobby);
    if (lobby.members.length >= lobby.config.maxPlayers) throw new LobbyError('full', 'That lobby is full');
    this.leave(guest.id);
    this.addMember(lobby, guest);
    const view = this.view(lobby);
    this.events.lobbyChanged(view);
    return view;
  }

  updateConfig(playerId: string, config: LobbyConfig): LobbyView {
    const lobby = this.requireHost(playerId);
    const clean = validateLobbyConfig(config);
    if (clean.maxPlayers < lobby.members.length) {
      throw new LobbyError('bad-message', 'Lobby size is smaller than the number of players in it');
    }
    const modeChanged = clean.mode !== lobby.config.mode;
    lobby.config = clean;
    if (modeChanged) {
      // Re-pair everyone in join order for the new team size.
      const teams: number[] = [];
      for (const m of lobby.members) teams.push(m.team = openTeam(clean.mode, teams));
    }
    const view = this.view(lobby);
    this.events.lobbyChanged(view);
    return view;
  }

  start(playerId: string): void {
    const lobby = this.requireHost(playerId);
    // Without bots a match needs two sides, or it would end on its first tick.
    if (!lobby.config.bots && new Set(lobby.members.map((m) => m.team)).size < 2) {
      throw new LobbyError('bad-message', 'Need at least two teams to start without bots');
    }
    this.launch(lobby, lobby.config.bots);
  }

  leave(playerId: string): void {
    const lobby = this.byPlayer.get(playerId);
    if (!lobby) return;
    this.byPlayer.delete(playerId);
    lobby.members = lobby.members.filter((m) => m.id !== playerId);
    this.events.memberLeft(playerId, lobby.id);
    if (lobby.members.length === 0) this.drop(lobby);
    else this.events.lobbyChanged(this.view(lobby));
  }

  listPublic(): LobbySummary[] {
    const out: LobbySummary[] = [];
    for (const l of this.lobbies.values()) {
      if (l.kind !== 'custom' || l.config.visibility !== 'public') continue;
      out.push({ id: l.id, code: l.code, config: { ...l.config }, players: l.members.length, hostName: l.members[0]?.name ?? '' });
    }
    return out;
  }

  lobbyOf(playerId: string): LobbyView | null {
    const lobby = this.byPlayer.get(playerId);
    return lobby ? this.view(lobby) : null;
  }

  tick(): void {
    for (const lobby of [...this.lobbies.values()]) {
      if (lobby.deadline === null) continue;
      if (this.clock.now() >= lobby.deadline) {
        lobby.shownCountdown = 0;
        this.events.lobbyChanged(this.view(lobby));
        this.launch(lobby, true);
        continue;
      }
      const shown = this.countdownOf(lobby);
      if (shown !== lobby.shownCountdown) {
        lobby.shownCountdown = shown;
        this.events.lobbyChanged(this.view(lobby));
      }
    }
  }

  // ---------- internals ----------

  private newLobby(kind: Lobby['kind'], config: LobbyConfig): Lobby {
    const lobby: Lobby = {
      id: `L${this.nextId++}`, kind, code: this.newCode(), config, members: [], deadline: null, shownCountdown: null,
    };
    this.lobbies.set(lobby.id, lobby);
    this.byCode.set(lobby.code, lobby);
    return lobby;
  }

  private newCode(): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) code += INVITE_ALPHABET[Math.floor(this.rng() * INVITE_ALPHABET.length) % INVITE_ALPHABET.length];
      if (!this.byCode.has(code)) return code;
    }
  }

  private addMember(lobby: Lobby, guest: Guest): void {
    const taken = new Set(lobby.members.map((m) => m.name));
    const team = openTeam(lobby.config.mode, lobby.members.map((m) => m.team));
    lobby.members.push({ id: guest.id, name: uniqueName(guest.name, taken), team });
    this.byPlayer.set(guest.id, lobby);
  }

  private requireHost(playerId: string): Lobby {
    const lobby = this.byPlayer.get(playerId);
    if (!lobby) throw new LobbyError('not-in-lobby', 'You are not in a lobby');
    if (lobby.kind !== 'custom' || lobby.members[0]?.id !== playerId) throw new LobbyError('not-host', 'Only the host can do that');
    return lobby;
  }

  /** Removes the lobby from every index (members' mappings too). */
  private drop(lobby: Lobby): void {
    this.lobbies.delete(lobby.id);
    this.byCode.delete(lobby.code);
    const key = quickPlayKey(lobby.config.mode, lobby.hallRoom);
    if (this.openQuickPlay.get(key) === lobby) this.openQuickPlay.delete(key);
    for (const m of lobby.members) if (this.byPlayer.get(m.id) === lobby) this.byPlayer.delete(m.id);
  }

  private launch(lobby: Lobby, fillBots: boolean): void {
    const plan = this.plan(lobby, fillBots);
    this.drop(lobby);
    this.events.launch(plan);
  }

  private plan(lobby: Lobby, fillBots: boolean): LaunchPlan {
    const { mode, maxPlayers } = lobby.config;
    const size = teamSize(mode);
    // Renumber teams 0..n-1 in order of first appearance (leaves can leave gaps).
    const renumber = new Map<number, number>();
    for (const m of lobby.members) if (!renumber.has(m.team)) renumber.set(m.team, renumber.size);
    const humans = lobby.members.map((m) => ({ id: m.id, name: m.name, team: renumber.get(m.team)! }));
    const bots: LaunchPlan['bots'] = [];
    if (fillBots) {
      const count = Math.max(0, maxPlayers - humans.length);
      const names = pickBotNames(count, new Set(humans.map((h) => h.name)), this.rng);
      const idBase = `${BOT_ID_PREFIX}${lobby.id}-`;
      const digits = Math.max(1, MIN_BOT_ID - idBase.length);
      // Bots first complete half-filled human teams (Duos), then form new teams after the humans'.
      const filled = new Map<number, number>();
      for (const h of humans) filled.set(h.team, (filled.get(h.team) ?? 0) + 1);
      const seats: number[] = [];
      for (const [team, n] of [...filled].sort((a, b) => a[0] - b[0])) for (let k = n; k < size; k++) seats.push(team);
      let nextTeam = renumber.size;
      while (seats.length < count) {
        for (let k = 0; k < size; k++) seats.push(nextTeam);
        nextTeam++;
      }
      for (let i = 0; i < count; i++) {
        bots.push({ id: idBase + String(i).padStart(digits, '0'), name: names[i], team: seats[i] });
      }
    }
    return { lobbyId: lobby.id, config: { ...lobby.config }, humans, bots };
  }

  private countdownOf(lobby: Lobby): number | null {
    if (lobby.deadline === null) return null;
    return Math.max(0, Math.ceil((lobby.deadline - this.clock.now()) / 1000));
  }

  private view(lobby: Lobby): LobbyView {
    const members: LobbyMember[] = lobby.members.map((m, seat) => ({
      id: m.id,
      name: m.name,
      team: m.team,
      host: lobby.kind === 'custom' && seat === 0,
    }));
    return { id: lobby.id, kind: lobby.kind, code: lobby.code, config: { ...lobby.config }, members, countdown: this.countdownOf(lobby),
      ...(lobby.hallRoom === undefined ? {} : { hallRoom: lobby.hallRoom }) };
  }
}
