/**
 * Phase 2 wire protocol and simulation contracts, shared by the authoritative server (server/src) and
 * the browser client (client/src/net). JSON over WebSocket. Keep this file stable: several modules are
 * built against it in parallel.
 *
 * Module map (each implements the functions named in its section below, with exactly these names):
 *   shared/src/movement.ts   THREE-free player movement (server sim + client prediction)
 *   shared/src/combat.ts     shots, hitboxes, lag-compensation history, damage vs armor
 *   shared/src/storm.ts      storm plan (seeded centres) and runtime state
 *   shared/src/survival.ts   plate / medkit / revive channels, Duos DBNO, storm damage
 *   server/src/lobby/        identity checks, Quick Play, custom lobbies, invite codes
 *   server/src/match/        authoritative Match (fixed tick, inputs → state → snapshots)
 *   server/src/bots/         bot brains (BotView → PlayerInput)
 *   server/src/net/          ws server, connections, routing lobby ↔ match
 *   client/src/net/          NetClient, guest identity, prediction/reconciliation, interpolation
 */
import type { IslandConfig } from './island';
import type { FloorLoot, LootItem } from './loot';
import type { StormSpeed } from './rules';
import type { AmmoType, RarityId, WeaponId } from './weapons';

// ---------- Timing ----------
/** Server simulation rate (Hz). */
export const TICK_RATE = 30;
export const TICK_SECONDS = 1 / TICK_RATE;
/** Snapshots are sent every SNAPSHOT_EVERY ticks (1 = every tick, 30 Hz, while player counts are small). */
export const SNAPSHOT_EVERY = 1;
/** Remote entities are rendered this many ms in the past (interpolation buffer). */
export const INTERP_DELAY_MS = 100;
/** Lag compensation rewinds at most this far (ms). */
export const MAX_REWIND_MS = 250;
export const DEFAULT_PORT = 5181;
export const PROTOCOL_VERSION = 1;

// ---------- Identity ----------
/** Callsigns: 3–16 chars of letters, digits, space, _ or -. Ids: 16–64 chars [A-Za-z0-9_-]. */
export const CALLSIGN_RE = /^[A-Za-z0-9 _-]{3,16}$/;
export const PLAYER_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

// ---------- Lobbies ----------
export type Mode = 'solo' | 'duos';
export type LobbySize = 10 | 25 | 40;
export const LOBBY_SIZES: LobbySize[] = [10, 25, 40];
/** Invite codes: 6 chars from this alphabet (no 0/O/1/I). */
export const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const QUICK_PLAY_SIZE: LobbySize = 25;
/** Quick Play launches this many seconds after the first human joins, filling empty seats with bots. */
export const QUICK_PLAY_COUNTDOWN = 30;

export interface LobbyConfig {
  mode: Mode;
  maxPlayers: LobbySize;
  /** Fill empty seats with bots at launch. */
  bots: boolean;
  stormSpeed: StormSpeed;
  /** Gulag (1v1 respawn arena) arrives in Phase 3; Phase 2 stores and shows the flag only. */
  gulag: boolean;
  visibility: 'public' | 'private';
}

export const DEFAULT_LOBBY_CONFIG: LobbyConfig = {
  mode: 'solo', maxPlayers: 25, bots: true, stormSpeed: 'normal', gulag: false, visibility: 'public',
};

export interface LobbyMember { id: string; name: string; team: number; host: boolean }

export interface LobbyView {
  id: string;
  kind: 'quickplay' | 'custom';
  /** 6-char invite code (custom lobbies; quick play lobbies have one too but never show it). */
  code: string;
  config: LobbyConfig;
  members: LobbyMember[];
  /** Seconds until auto-launch (quick play), else null. */
  countdown: number | null;
}

export interface LobbySummary { id: string; code: string; config: LobbyConfig; players: number; hostName: string }

// ---------- Input (client → server, one per client frame/tick) ----------
export const BTN = {
  forward: 1 << 0,
  back: 1 << 1,
  left: 1 << 2,
  right: 1 << 3,
  jump: 1 << 4,
  sprint: 1 << 5,
  crouch: 1 << 6,
  fire: 1 << 7,
  ads: 1 << 8,
  reload: 1 << 9,
  /** F / E: pick up, open crate, revive (held). */
  interact: 1 << 10,
  /** X / 4 (held to keep plating). */
  plate: 1 << 11,
  /** H / 5. */
  medkit: 1 << 12,
} as const;

export interface PlayerInput {
  /** Strictly increasing per client; the server acks the last one applied. */
  seq: number;
  /** Seconds this input covers (client frame dt, clamped to 0..0.05 by the server). */
  dt: number;
  /** Bitmask of BTN. */
  buttons: number;
  /** Absolute look angles (radians). Yaw: 0 = north (-z), clockwise toward +x. Pitch: + looks up. */
  yaw: number;
  pitch: number;
  /** Active weapon slot. */
  slot: 0 | 1;
  /** Server tick of the remote-entity view the client was rendering (for lag-compensated hits). */
  viewTick: number;
}

// ---------- Movement (shared/src/movement.ts) ----------
export interface MoveState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  grounded: boolean;
  swimming: boolean;
  crouching: boolean;
  sprinting: boolean;
  /** Current eye height above the feet (smoothed between stand 1.65 and crouch 1.1). */
  eyeHeight: number;
  airTime: number;
  peakY: number;
  /** Feet height when last on the ground: a mid-air mantle reaches at most VAULT_MAX above it. */
  takeoffY: number;
  /** Seconds a released jump still counts for a mid-air mantle (JUMP_BUFFER after release, else 0). */
  jumpBuffer: number;
  vault: { t: number; fromX: number; fromY: number; fromZ: number; toX: number; toY: number; toZ: number } | null;
}
export interface MoveOptions {
  ads: boolean;
  /** e.g. 0.55 while channelling. 0 = cannot move (downed players use DOWNED_SPEED_SCALE). */
  speedScale: number;
  canSprint: boolean;
}
/*
 * movement.ts exports:
 *   createMoveState(island: Island, x: number, z: number, yaw?: number): MoveState
 *   stepMove(island: Island, s: MoveState, input: PlayerInput, opts: MoveOptions, props?: PropColliders | null): { fallDamage: number }
 *       mutates s; deterministic for the same inputs; uses input.dt, input.yaw/pitch, buttons.
 *   eyePosition(s: MoveState): Vec3
 *   PLAYER_RADIUS, STAND_HEIGHT, CROUCH_HEIGHT constants.
 */

export interface Vec3 { x: number; y: number; z: number }

// ---------- Combat (shared/src/combat.ts) ----------
/** A player's hitbox at one moment: an upright capsule from the feet, plus a head sphere. */
export interface Hitbox { id: string; x: number; y: number; z: number; crouching: boolean; downed: boolean }
export interface RayHit { id: string; distance: number; headshot: boolean; point: Vec3 }
export type DamageKind = 'body' | 'head' | 'armor' | 'armor-break' | 'down' | 'kill';
/*
 * combat.ts exports:
 *   class HitboxHistory { constructor(maxTicks: number); record(tick: number, boxes: Hitbox[]): void;
 *                         at(tick: number): Hitbox[]  // nearest recorded <= tick, clamped to oldest }
 *   raycastHitboxes(origin: Vec3, dir: Vec3, maxRange: number, boxes: Hitbox[], ignoreId?: string): RayHit | null
 *   raycastWorld(island: Island, origin: Vec3, dir: Vec3, maxRange: number): number | null  // terrain + buildings
 *   shotDirections(weapon: WeaponDef, yaw: number, pitch: number, spreadDeg: number, rng: () => number): Vec3[]
 *       one unit vector per pellet inside the cone
 *   currentSpread(weapon: WeaponDef, ads: boolean, bloom: number, moving: boolean, airborne: boolean): number
 *   applyDamage(v: { hp: number; armor: number }, amount: number): { hp: number; armor: number; armorBroke: boolean; toArmor: number; toHp: number }
 *       armor absorbs first; storm damage does NOT use this (it is HP-only, see survival.ts)
 *   clampViewTick(currentTick: number, viewTick: number): number  // within MAX_REWIND_MS
 */

// ---------- Arsenal (shared/src/arsenal.ts): server-side inventory + weapon timing, mirrors client/src/game/weapons.ts ----------
export interface Arsenal {
  slots: [WeaponSlotSnap | null, WeaponSlotSnap | null];
  active: 0 | 1;
  ammo: Record<AmmoType, number>;
  /** Seconds until the active weapon may fire again. */
  cooldown: number;
  /** Seconds left in the current reload, or 0. Total = WEAPONS[w].reloadSeconds. */
  reloading: number;
  /** Extra spread from sustained fire, degrees; decays over time. */
  bloom: number;
  /** For semi/pump/bolt weapons: fire needs a fresh press. */
  triggerHeld: boolean;
  /**
   * Last slot the client asked for. A slot request is acted on only when it changes, so a
   * server-side switch (pickup into an empty slot) is not undone by inputs still in flight.
   */
  requestedSlot?: 0 | 1;
}
/*
 * arsenal.ts exports:
 *   createArsenal(): Arsenal   // starting loadout: Worn Pocket P9 + 45 light (same as Phase 1 Inventory.reset)
 *   tickArsenal(a: Arsenal, dt: number, input: PlayerInput, canFire: boolean, channelling?: boolean): { fired: boolean; shots: number; reloaded: boolean }
 *       handles slot switch (input.slot), reload (BTN.reload or empty mag + fire), fire rate, fire modes, bloom decay
 *   pickUp(a: Arsenal, v: Vitals, item: LootItem): { taken: boolean; dropped: LootItem | null; leftover: LootItem | null; message: string }
 *       weapons go to an empty slot or replace the active one (dropped = the replaced weapon with its ammo kept in reserve);
 *       ammo up to AMMO_CAP, plates up to HEALTH.carryPlates, medkits up to HEALTH.carryMedkits; leftover = what didn't fit
 *   deathDrops(a: Arsenal, v: Vitals): LootItem[]   // everything carried, for the loot pile on elimination
 */

// ---------- Storm (shared/src/storm.ts) ----------
export interface StormPlan {
  speed: StormSpeed;
  /** Island half-size (m). Circle radii are STORM_CIRCLES[i].radiusFraction * half. */
  half: number;
  /** Final centre of each of the 8 circles; each circle fits inside the previous one, on land when possible. */
  centers: { x: number; z: number }[];
  radii: number[];
}
export interface StormView {
  circle: number;
  closing: boolean;
  /** Current safe zone. */
  x: number; z: number; radius: number;
  /** Where the circle is heading (the end of this circle). */
  nextX: number; nextZ: number; nextRadius: number;
  /** Seconds until the current phase (hold or shrink) ends; 0 when the storm is finished. */
  phaseRemaining: number;
  damagePerSecond: number;
}
/*
 * storm.ts exports:
 *   planStorm(island: Island, seed: number, speed: StormSpeed): StormPlan
 *   stormAt(plan: StormPlan, seconds: number): StormView   // uses stormStateAt timing from rules.ts
 *   inStorm(view: StormView, x: number, z: number): boolean
 */

// ---------- Survival (shared/src/survival.ts) ----------
export type LifeState = 'alive' | 'downed' | 'dead';
export type ChannelKind = 'plate' | 'medkit' | 'revive';
export interface Vitals {
  hp: number;
  armor: number;
  plates: number;
  medkits: number;
  life: LifeState;
  /** Downed only: 100 → 0; drains over BLEED_OUT_SECONDS and from damage. 0 = eliminated. */
  downedHp: number;
  channel: { kind: ChannelKind; t: number; total: number; targetId: string | null } | null;
  /** Downed only: id of the teammate currently reviving this player. */
  revivedBy: string | null;
}
export const BLEED_OUT_SECONDS = 30;
export const REVIVE_SECONDS = 5;
export const REVIVE_RANGE = 2.2;
export const REVIVE_HP = 30;
export const DOWNED_SPEED_SCALE = 0.25;
/*
 * survival.ts exports:
 *   createVitals(): Vitals   // full hp, 0 armor, starting plates/medkits (match HEALTH in rules.ts, Phase 1 Inventory.reset)
 *   startChannel(v: Vitals, kind: ChannelKind, targetId?: string): string | null   // null = started, else reason
 *   tickChannel(v: Vitals, dt: number): ChannelKind | null      // returns kind on completion and applies it (plate/medkit)
 *   cancelChannel(v: Vitals): void
 *   hit(v: Vitals, amount: number, canBeDowned: boolean): DamageKind   // armor first; at 0 hp → 'down' (if canBeDowned) or 'kill'
 *   stormTick(v: Vitals, dps: number, dt: number, canBeDowned: boolean): DamageKind | null   // HP only
 *   tickDowned(v: Vitals, dt: number): boolean   // true when bled out (life becomes 'dead')
 *   revive(v: Vitals): void   // downed → alive at REVIVE_HP, 0 armor
 *   eliminate(v: Vitals): void
 */

// ---------- Snapshots (server → client) ----------
/** Everyone the client can see. Positions are feet. */
export interface EntitySnap {
  id: string;
  name: string;
  team: number;
  x: number; y: number; z: number;
  yaw: number; pitch: number;
  crouching: boolean;
  life: LifeState;
  weapon: WeaponId | null;
  rarity: RarityId | null;
  /** Fired this tick (for muzzle flash / tracer on remotes). */
  fired: boolean;
  /** Teammates only (else null): hp / armor / downedHp for the squad HUD. */
  hp: number | null; armor: number | null; downedHp: number | null;
}

export interface WeaponSlotSnap { weapon: WeaponId; rarity: RarityId; ammoInMag: number }

/** The receiving player's own authoritative state, for reconciliation and the HUD. */
export interface SelfSnap {
  /** Last PlayerInput.seq applied. */
  ack: number;
  move: MoveState;
  vitals: Vitals;
  slots: [WeaponSlotSnap | null, WeaponSlotSnap | null];
  active: 0 | 1;
  ammo: Record<AmmoType, number>;
  /** 0–1 while reloading, else null. */
  reload: number | null;
  kills: number;
  /** Who this player is watching after elimination (a surviving teammate), else null. */
  spectating: string | null;
}

export type MatchEvent =
  | { type: 'kill'; killer: string | null; victim: string; weapon: WeaponId | null; cause: 'weapon' | 'storm' | 'bleed' | 'fall' }
  | { type: 'down'; attacker: string | null; victim: string }
  | { type: 'revive'; reviver: string; target: string }
  /** Sent only to the shooter. */
  | { type: 'hit'; target: string; kind: DamageKind; amount: number }
  /** Sent only to the victim; from = attacker position for the damage indicator. */
  | { type: 'damaged'; amount: number; fromX: number; fromZ: number }
  | { type: 'toast'; text: string }
  | { type: 'shot'; id: string; from: Vec3; to: Vec3 };

export interface Snapshot {
  tick: number;
  /** Server time in ms at this tick. */
  time: number;
  self: SelfSnap;
  entities: EntitySnap[];
  storm: StormView;
  alive: number;
  teamsAlive: number;
  /** Loot changes since the previous snapshot sent to this client. */
  lootAdded: FloorLoot[];
  lootRemoved: number[];
  containersOpened: number[];
  events: MatchEvent[];
}

export interface MatchStart {
  matchId: string;
  island: IslandConfig;
  config: LobbyConfig;
  selfId: string;
  team: number;
  tick: number;
  tickRate: number;
  /** Loot is generateLoot(createIsland(island)) on both sides; this is just a checksum (floor.length). */
  lootCount: number;
  players: { id: string; name: string; team: number; bot: boolean }[];
}

export interface MatchResult {
  placement: number;
  kills: number;
  /** Ids of the winning team. */
  winners: string[];
  winnerNames: string[];
  /**
   * Set when the server ended the match because of an internal error: there is no real result (placement is
   * last, no winners). Optional, so older clients simply show the neutral result.
   */
  aborted?: boolean;
}

// ---------- Messages ----------
export type ClientMessage =
  | { t: 'hello'; v: number; id: string; name: string }
  | { t: 'ping'; at: number }
  | { t: 'quickPlay'; mode: Mode }
  | { t: 'createLobby'; config: LobbyConfig }
  | { t: 'joinLobby'; code: string }
  | { t: 'listLobbies' }
  | { t: 'updateLobby'; config: LobbyConfig }
  | { t: 'startLobby' }
  | { t: 'leaveLobby' }
  | { t: 'input'; inputs: PlayerInput[] }
  | { t: 'leaveMatch' };

export type ErrorCode = 'bad-message' | 'bad-hello' | 'version' | 'not-found' | 'full' | 'not-host' | 'in-match' | 'not-in-lobby' | 'rate-limit';

export type ServerMessage =
  | { t: 'welcome'; id: string; name: string; time: number }
  | { t: 'pong'; at: number; time: number }
  | { t: 'error'; code: ErrorCode; message: string }
  | { t: 'lobby'; lobby: LobbyView }
  | { t: 'lobbyList'; lobbies: LobbySummary[] }
  | { t: 'lobbyLeft' }
  | { t: 'matchStart'; start: MatchStart }
  | { t: 'snapshot'; snap: Snapshot }
  | { t: 'matchEnd'; result: MatchResult };

export type { LootItem };
