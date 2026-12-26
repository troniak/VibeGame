/**
 * Contracts between the server modules (lobby/, match/, bots/, net/). Built in parallel: keep stable.
 * Wire types live in shared/src/protocol.ts.
 */
import type { Island } from '../../shared/src/island';
import type {
  LobbyConfig, LobbySummary, LobbyView, MatchResult, MatchStart, Mode, MoveState, PlaneRoute, PlayerInput, Snapshot, SpectateView, StormView,
  Vitals, Zone,
} from '../../shared/src/protocol';
import type { FloorLoot, LootContainer } from '../../shared/src/loot';
import type { RarityId, WeaponId } from '../../shared/src/weapons';

/** Injectable clock so lobby and match logic is testable without real time. */
export interface Clock { now(): number }

// ---------- Lobby (server/src/lobby/LobbyManager.ts: export class LobbyManager implements LobbyManagerApi) ----------
export interface Guest { id: string; name: string }

/** A lobby that is ready to become a match: humans with teams assigned, plus how many bots to add. */
export interface LaunchPlan {
  lobbyId: string;
  config: LobbyConfig;
  humans: { id: string; name: string; team: number }[];
  /** Bots to create; their teams continue after the humans' (Duos: pairs). */
  bots: { id: string; name: string; team: number }[];
}

export interface LobbyEvents {
  /** Send the lobby's current view to every member (called after any change). */
  lobbyChanged(view: LobbyView): void;
  /** A member left or was removed (lobby closed). */
  memberLeft(playerId: string, lobbyId: string): void;
  /** The lobby launched; it is removed from the manager. */
  launch(plan: LaunchPlan): void;
}

export interface LobbyManagerApi {
  /** Joins (or creates) the open Quick Play lobby for this mode. Countdown starts at the first human. */
  quickPlay(guest: Guest, mode: Mode, hallRoom?: string): LobbyView;
  createLobby(guest: Guest, config: LobbyConfig): LobbyView;
  /** Case-insensitive code. Throws LobbyError('not-found' | 'full' | 'in-match'). */
  joinByCode(guest: Guest, code: string): LobbyView;
  /** Host only (LobbyError 'not-host'). Can't shrink below the current member count. */
  updateConfig(playerId: string, config: LobbyConfig): LobbyView;
  /** Host only. Custom lobbies launch on demand (with ≥1 human; bots fill when config.bots). */
  start(playerId: string): void;
  leave(playerId: string): void;
  listPublic(): LobbySummary[];
  lobbyOf(playerId: string): LobbyView | null;
  /** Advance countdowns; call about once a second (or every tick). */
  tick(): void;
}

// ---------- Bots (server/src/bots/BotBrain.ts: export function createBotBrain(id: string, seed: number): BotBrain) ----------
export interface BotSelf {
  id: string;
  team: number;
  move: MoveState;
  vitals: Vitals;
  weapon: WeaponId | null;
  rarity: RarityId | null;
  ammoInMag: number;
  reserve: number;
  /** Both slots, for deciding whether a floor weapon is an upgrade. */
  slots: [{ weapon: WeaponId; rarity: RarityId } | null, { weapon: WeaponId; rarity: RarityId } | null];
}
export interface BotSeenPlayer {
  id: string; team: number;
  x: number; y: number; z: number;
  life: 'alive' | 'downed';
  /** True if a ray from the bot's eye reaches this player (line of sight). */
  visible: boolean;
}
export interface BotView {
  tick: number;
  /** Seconds since match start. */
  time: number;
  dt: number;
  island: Island;
  self: BotSelf;
  /** Players within 150 m (match decides), excluding self. */
  players: BotSeenPlayer[];
  /** Floor loot / unopened containers within 60 m. */
  loot: FloorLoot[];
  containers: LootContainer[];
  storm: StormView;
  /** Downed teammates within 60 m (Duos). */
  downedTeammates: string[];
  /** Phase 3: 'gulag' while fighting in the arena (island is then the arena; no loot, no storm damage). */
  zone: Zone;
  /** Phase 3: the plane route and current route time while the bot is aboard (self.move.air === 'plane'), else null. */
  plane: { route: PlaneRoute; t: number } | null;
}
export interface BotBrain {
  readonly id: string;
  /** Produce this tick's input. Reaction time / aim spread are the brain's job (the match applies inputs as-is). */
  think(view: BotView): PlayerInput;
}

// ---------- Match (server/src/match/Match.ts: export class Match implements MatchApi) ----------
export interface MatchPlayerSpec { id: string; name: string; team: number; bot: boolean }

export interface MatchOptions {
  matchId: string;
  config: LobbyConfig;
  players: MatchPlayerSpec[];
  /** Island + loot + storm seed. */
  seed: number;
  islandSize?: number;
  clock: Clock;
  /** Factory so the match can run bots without importing bots/ directly (tests inject stubs). */
  createBot(id: string, seed: number): BotBrain;
}

export interface MatchOutput {
  /** One snapshot per connected human (bots get none). */
  snapshots: { playerId: string; snap: Snapshot }[];
  /** Set once, on the tick the match ends (one team or nobody left), for every human. */
  results: { playerId: string; result: MatchResult }[] | null;
}

export interface MatchApi {
  readonly id: string;
  readonly tick: number;
  readonly finished: boolean;
  /** The MatchStart to send to this human. */
  startFor(playerId: string): MatchStart;
  /** Queue inputs from a human (bad/out-of-order/huge batches are dropped; at most ~10 per tick applied). */
  pushInputs(playerId: string, inputs: PlayerInput[]): void;
  /** An eliminated human picks who to watch, or the free camera. Ignored for anyone still in the match. */
  spectate(playerId: string, view: SpectateView): void;
  /** An eliminated human's free camera moved. Ignored while they follow a player. */
  moveSpectator(playerId: string, x: number, z: number): void;
  /** A human disconnected or left: they stand still and can be killed; counts as eliminated after 60 s. */
  disconnect(playerId: string): void;
  /** Advance exactly one fixed tick (TICK_SECONDS). */
  step(): MatchOutput;
}
