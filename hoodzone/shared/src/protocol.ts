/**
 * Phase 2 wire protocol and simulation contracts, shared by the authoritative server (server/src) and
 * the browser client (client/src/net). JSON over WebSocket. Keep this file stable: several modules are
 * built against it in parallel.
 *
 * Module map (each implements the functions named in its section below, with exactly these names):
 *   shared/src/drop.ts       Phase 3: plane route, freefall and parachute (THREE-free, server sim + client prediction)
 *   shared/src/gulag.ts      Phase 3: the Gulag 1v1 arena (an Island of its own), pairing queue, loadouts, timing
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
import type { CoverState } from './cover';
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
/**
 * 2: enterable buildings and world props changed island generation, so older clients must reload.
 * 3: eliminated players get a spectator camera (SelfSnap.spectator / placed, 'spectate' messages).
 * 4: firing interrupts sprinting (MoveState.sprintLock / gunDelay / queuedShot), which the client has to predict.
 * 5: taking cover (BTN.cover, MoveState.cover / coverHeld / leanX / leanZ, EntitySnap.leanX / leanZ).
 */
export const PROTOCOL_VERSION = 5;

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
/** Shared public hall or an existing six-character private hall invite code. */
export const HALL_ROOM_RE = /^(?:PUBLIC|[A-Z2-9]{6})$/;

export interface LobbyConfig {
  mode: Mode;
  maxPlayers: LobbySize;
  /** Fill empty seats with bots at launch. */
  bots: boolean;
  stormSpeed: StormSpeed;
  /** Gulag (1v1 respawn arena): your first elimination sends you there; win to redeploy by parachute. */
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
  /** Portal visitors from this hall share a queue; absent for ordinary Quick Play/custom lobbies. */
  hallRoom?: string;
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
  /** H / 5: heal yourself, or a downed teammate in range. While downed: the one self-revive attempt. */
  medkit: 1 << 12,
  /** V: take cover against the wall next to you, or leave it (acts once per press). */
  cover: 1 << 13,
} as const;
/*
 * Phase 3 reuses BTN.jump (Space) in the air: in the plane it jumps out; in freefall it opens the parachute.
 * In freefall and under the parachute, PlayerInput.pitch steers the dive (looking down = faster, steeper)
 * and WASD steers horizontally relative to yaw. Nobody can fire, reload, plate or heal while airborne
 * (air !== null).
 */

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
  /** Seconds until sprinting is allowed again after the trigger was last held. */
  sprintLock: number;
  /** Seconds until the weapon is up after sprinting; nothing fires before that. */
  gunDelay: number;
  /** The trigger was pulled while the weapon was still coming up: fires once when it is, even if released. */
  queuedShot: boolean;
  /** Hugging a wall (shared/src/cover.ts), or null. */
  cover: CoverState | null;
  coverHeld: boolean;
  /** Horizontal offset of the eye while leaning out of cover (m). */
  leanX: number; leanZ: number;
  vault: { t: number; fromX: number; fromY: number; fromZ: number; toX: number; toY: number; toZ: number } | null;
  /**
   * Phase 3. null = on foot (all Phase 2 rules). 'plane' = riding the plane: the match sets x/y/z from
   * planeAt() every tick and stepMove does nothing. 'freefall' / 'parachute': stepMove delegates to
   * drop.ts stepAir(). Landing sets it back to null.
   */
  air: AirPhase | null;
}
export type AirPhase = 'plane' | 'freefall' | 'parachute';
export interface MoveOptions {
  ads: boolean;
  /** e.g. 0.55 while channelling. 0 = cannot move (downed players use DOWNED_SPEED_SCALE). */
  speedScale: number;
  canSprint: boolean;
}
/*
 * movement.ts exports:
 *   createMoveState(island: Island, x: number, z: number, yaw?: number): MoveState   // air: null
 *   stepMove(island: Island, s: MoveState, input: PlayerInput, opts: MoveOptions, props?: PropColliders | null): { fallDamage: number }
 *       mutates s; deterministic for the same inputs; uses input.dt, input.yaw/pitch, buttons.
 *       Phase 3: air === 'plane' → no-op; 'freefall' | 'parachute' → stepAir(island, s, input), fallDamage 0.
 *   eyePosition(s: MoveState): Vec3
 *   PLAYER_RADIUS, STAND_HEIGHT, CROUCH_HEIGHT constants.
 */

export interface Vec3 { x: number; y: number; z: number }

// ---------- Combat (shared/src/combat.ts) ----------
/** A player's hitbox at one moment: an upright capsule from the feet, plus a head sphere. */
export interface Hitbox {
  id: string; x: number; y: number; z: number; crouching: boolean; downed: boolean;
  /** Leaning out of cover: horizontal offset of the head (MoveState.leanX / leanZ). */
  leanX?: number; leanZ?: number;
}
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
/**
 * 'revive' = bare hands (hold interact), 'medkit-revive' = a medkit used on a downed teammate (full HP),
 * 'self-revive' = a downed player's one try at using a medkit on themselves (SELF_REVIVE_CHANCE).
 */
export type ChannelKind = 'plate' | 'medkit' | 'revive' | 'medkit-revive' | 'self-revive';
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
  /** Downed only: the self-revive attempt of this down has been spent. Reset each time the player goes down. */
  selfReviveUsed: boolean;
}
export const BLEED_OUT_SECONDS = 30;
export const REVIVE_SECONDS = 5;
export const REVIVE_RANGE = 2.2;
export const REVIVE_HP = 30;
/** Chance that a downed player's medkit works on themselves (one attempt per down, rolled by the server). */
export const SELF_REVIVE_CHANCE = 0.1;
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
 *   revive(v: Vitals, hp = REVIVE_HP): void   // downed → alive at hp, 0 armor (medkit revives: full hp)
 *   eliminate(v: Vitals): void
 */

// ---------- Drop (shared/src/drop.ts) ----------
/**
 * The plane flies in a straight line across a random chord of the island at a fixed altitude, starting
 * at match time 0. Route time t = seconds since match start.
 */
export interface PlaneRoute {
  /** Start and end points (outside the island edge), world metres. */
  ax: number; az: number; bx: number; bz: number;
  /** Feet height of riders / plane body height above sea level (m). */
  altitude: number;
  /** m/s along the route. */
  speed: number;
  /** Seconds from A to B. */
  duration: number;
  /** Route time when the doors open (plane over land); Space does nothing before this. */
  doorsOpen: number;
  /** Route time when everyone still aboard is ejected automatically (last land before B). */
  ejectAt: number;
  /** Heading (yaw, same convention as PlayerInput.yaw) from A to B. */
  yaw: number;
}
/*
 * drop.ts exports (suggested values; tune in drop.ts, everyone imports the constants):
 *   PLANE_ALTITUDE ≈ 450, PLANE_SPEED ≈ 32
 *   FREEFALL_MIN_FALL ≈ 18 (level glide), FREEFALL_MAX_FALL ≈ 55 (straight dive) m/s,
 *   FREEFALL_GLIDE_SPEED ≈ 22 m/s horizontal max, CHUTE_FALL ≈ 6, CHUTE_GLIDE_SPEED ≈ 11 m/s
 *   MIN_DEPLOY_HEIGHT ≈ 25 m above ground (Space below this does nothing; auto-deploy happens first)
 *   AUTO_DEPLOY_HEIGHT ≈ 90 m above ground (freefall becomes parachute automatically)
 *   REDEPLOY_HEIGHT ≈ 160 m above ground (Gulag winners come back under a parachute from here)
 *   planPlaneRoute(island: Island, seed: number): PlaneRoute   // random chord that crosses plenty of land
 *   planeAt(route: PlaneRoute, t: number): Vec3 & { yaw: number }  // clamped to [0, duration]
 *   createPlaneMove(island: Island, route: PlaneRoute, t: number): MoveState  // air 'plane', at planeAt
 *   eject(s: MoveState, route: PlaneRoute): void   // plane → freefall just below the plane, inheriting a little forward speed
 *   stepAir(island: Island, s: MoveState, input: PlayerInput): { landed: boolean; deployed: boolean }
 *       freefall/parachute physics; BTN.jump deploys (if above MIN_DEPLOY_HEIGHT); auto-deploys at AUTO_DEPLOY_HEIGHT;
 *       lands on island.surfaceAt (or water) with no fall damage, sets air = null, grounded = true; clamps to the island bounds
 *   heightAboveGround(island: Island, s: MoveState): number
 *   createRedeployMove(island: Island, x: number, z: number, yaw: number): MoveState  // air 'parachute' at REDEPLOY_HEIGHT above ground
 */

// ---------- Gulag (shared/src/gulag.ts) ----------
/**
 * The Gulag is a small, symmetric, walled arena that is its own Island (createGulagArena()), so movement,
 * raycastWorld and hitboxes work unchanged: a player's `zone` decides which Island they move and shoot in.
 * Players in different zones never see, hit or block each other.
 */
export type Zone = 'island' | 'gulag';
export type GulagState =
  /** Waiting for an opponent (a human, or a bot after GULAG_BOT_WAIT seconds). */
  | 'queued'
  /** In the arena, frozen, before the round starts. */
  | 'countdown'
  | 'fighting'
  /** Won: about to redeploy (the server moves you to the island under a parachute after GULAG_RESULT_SECONDS). */
  | 'won'
  /** Lost, or the Gulag closed while you were queued: eliminated for good. */
  | 'lost';
export interface GulagSelf {
  state: GulagState;
  opponentId: string | null;
  opponentName: string | null;
  /** Seconds left in the current state (queue wait estimate, countdown, round timer, result screen); 0 if none. */
  seconds: number;
}
/*
 * gulag.ts exports:
 *   GULAG_BOT_WAIT = 8           seconds a lone queued human waits before a bot opponent is created
 *   GULAG_COUNTDOWN = 3          frozen seconds in the arena before the round
 *   GULAG_ROUND_SECONDS = 60     round timer; at 0 the player with more hp+armor wins (tie: the one who has dealt more damage this round, else both lose)
 *   GULAG_RESULT_SECONDS = 3     seconds of the won/lost banner before redeploy / spectate
 *   createGulagArena(): Island   // flat walled arena about 48 × 32 m, mirror-symmetric cover; pois/roads/river/bridges empty;
 *                                // isLand always true inside; config { seed: -1, size }
 *   GULAG_SPAWNS: [{ x, z, yaw }, { x, z, yaw }]   // mirror images, facing each other
 *   gulagLoadout(rng: () => number): { weapon: WeaponId; rarity: RarityId; ammo: number }  // one random loadout shared by both fighters
 *       (ammo = reserve rounds of that weapon's ammo type); fighters get 0 plates, 0 medkits, full hp, 0 armor, slot 1 empty
 *   gulagOpen(plan: StormPlan, seconds: number): boolean   // false from the moment Circle 3 (index 2) starts shrinking
 *   class GulagQueue {
 *     add(id: string, human: boolean, time: number): void; remove(id: string): void; has(id: string): boolean;
 *     /// Pairs to start now: humans with humans first (oldest first); a human who has waited ≥ GULAG_BOT_WAIT
 *     /// gets { a: id, b: null } (null = create a bot). Non-humans are only ever paired with humans.
 *     take(time: number): { a: string; b: string | null }[];
 *     waitedFor(id: string, time: number): number;
 *     clear(): string[];   // everyone still queued (the Gulag closed)
 *   }
 * Rules (server/src/match): only humans go to the Gulag, once per match, when config.gulag is on, the Gulag is
 * open and they are fully eliminated (dead, not downed). A queued/fighting player's team is still in the
 * match for placement, but the match ends as soon as ≤ 1 team has anyone alive on the island; anyone left in
 * the Gulag then is placed with their team. The winner redeploys with createRedeployMove over a random land
 * point inside the current safe circle, keeping the Gulag loadout. Fall-back bots (ids 'gulag-bot-<n>') exist
 * only in the arena, count for nothing and are removed after their round.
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
  /** Teammates and the player you are spectating (else null): hp / armor / downedHp for the HUD. */
  hp: number | null; armor: number | null; downedHp: number | null;
  /** Phase 3: airborne state for remotes (freefall pose / parachute model). Players aboard the plane are not sent. */
  air: AirPhase | null;
  /** Leaning out of cover (MoveState.leanX / leanZ); absent when upright. */
  leanX?: number; leanZ?: number;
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
  /** Eliminated for good: free to watch the match (not set in the Gulag, where a win redeploys you). */
  spectator: boolean;
  /** Spectators: the player (human or bot) whose view is followed, or null while flying the free camera. */
  spectating: string | null;
  /** Your team's placement once everyone on it is out, else null. */
  placed: number | null;
  /** Phase 3: which Island this player is in. Entities, shots and loot in the snapshot are for this zone only. */
  zone: Zone;
  /** Phase 3: Gulag status while queued / in the arena / on the result banner, else null. */
  gulag: GulagSelf | null;
  /** Phase 3: total damage dealt to enemies (hp + armor), for the results screen. */
  damageDealt: number;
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
  | { type: 'shot'; id: string; from: Vec3; to: Vec3 }
  /** Phase 3, broadcast: a Gulag round finished (both fighters also get their result in SelfSnap.gulag). */
  | { type: 'gulag'; winner: string | null; loser: string | null };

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
  /** Phase 3: route time of the plane (MatchStart.plane), or null once it has passed B and despawned. */
  planeT: number | null;
  /** Phase 3: can eliminated players still go to the Gulag (config.gulag and Circle 3 not yet shrinking). */
  gulagOpen: boolean;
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
  /** Phase 3: everyone starts aboard this plane (MoveState.air = 'plane'). */
  plane: PlaneRoute;
}

export interface MatchResult {
  placement: number;
  kills: number;
  /** Ids of the winning team. */
  winners: string[];
  winnerNames: string[];
  /** Phase 3: hp + armor damage dealt to enemies over the whole match (Gulag rounds included). */
  damageDealt: number;
  /** Phase 3: seconds from match start to this player's final elimination (or to the end of the match). */
  survivalSeconds: number;
  /**
   * Set when the server ended the match because of an internal error: there is no real result (placement is
   * last, no winners). Optional, so older clients simply show the neutral result.
   */
  aborted?: boolean;
}

// ---------- Messages ----------
export type ClientMessage =
  | { t: 'hello'; v: number; id: string; name: string }
  | { t: 'setCallsign'; name: string }
  | { t: 'setProfile'; token: string }
  | { t: 'ping'; at: number }
  | { t: 'quickPlay'; mode: Mode; hallRoom?: string }
  | { t: 'createLobby'; config: LobbyConfig }
  | { t: 'joinLobby'; code: string }
  | { t: 'listLobbies' }
  | { t: 'updateLobby'; config: LobbyConfig }
  | { t: 'startLobby' }
  | { t: 'leaveLobby' }
  | { t: 'input'; inputs: PlayerInput[] }
  /** Spectators: follow the next / previous player still on the island, or fly freely from here. */
  | { t: 'spectate'; view: SpectateView }
  /** Spectators flying freely: where the camera is, so the server sends the players around it. */
  | { t: 'spectateMove'; x: number; z: number }
  | { t: 'leaveMatch' };

export type SpectateView = 'next' | 'prev' | 'free';

export type ErrorCode = 'bad-message' | 'bad-hello' | 'version' | 'not-found' | 'full' | 'not-host' | 'in-match' | 'not-in-lobby' | 'rate-limit';

export type ServerMessage =
  | { t: 'welcome'; id: string; name: string; time: number }
  | { t: 'callsign'; name: string }
  | { t: 'profileStatus'; linked: boolean }
  | { t: 'profileReceipts'; receipts: ProfileReceipt[] }
  | { t: 'pong'; at: number; time: number }
  | { t: 'error'; code: ErrorCode; message: string }
  | { t: 'lobby'; lobby: LobbyView }
  | { t: 'lobbyList'; lobbies: LobbySummary[] }
  | { t: 'lobbyLeft' }
  | { t: 'matchStart'; start: MatchStart }
  | { t: 'snapshot'; snap: Snapshot }
  | { t: 'matchEnd'; result: MatchResult };

export type { LootItem };
export interface ProfileReceipt {game:'hoodzone'|'bedwars'|'skywars';payload:string;signature:string}
