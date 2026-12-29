/**
 * The authoritative HoodZone match on Kestrel Isle: a fixed 30 Hz tick that turns queued human inputs and
 * bot decisions into movement, lag-compensated combat, survival (plates, medkits, bleeding out and revives),
 * the storm and loot, then builds one snapshot per human. Deterministic for the same seed and inputs.
 *
 * Phase 3:
 *  - Everyone starts aboard the transport plane (MatchStart.plane). Riders follow planeAt(); Space after
 *    doorsOpen jumps out (eject); everyone left is ejected at ejectAt. Riders are invisible, can't be hit and
 *    ignore the storm. Nobody airborne can fire, reload, plate, heal, interact or revive.
 *  - Stats: damageDealt (hp + armor removed from enemies, Gulag included) and survivalSeconds.
 *  - The Gulag (config.gulag): a human's first full elimination while the Gulag is open queues them for a
 *    1v1 in the arena (its own Island). Every round is its own "space": players only see, hit and block
 *    players in the same space (0 = Kestrel Isle, n > 0 = Gulag round n, -1 = waiting in the queue).
 */
import { DEFAULT_ISLAND, createIsland, type Island } from '../../../shared/src/island';
import { generateLoot, type FloorLoot, type LootContainer } from '../../../shared/src/loot';
import { createRng } from '../../../shared/src/rng';
import { WEAPONS, damageAt, magazineSize, type RarityId, type WeaponId } from '../../../shared/src/weapons';
import {
  BTN, DOWNED_SPEED_SCALE, REVIVE_RANGE, TICK_RATE, TICK_SECONDS,
  type Arsenal, type DamageKind, type EntitySnap, type GulagSelf, type GulagState, type Hitbox, type LobbyConfig,
  type MatchEvent, type MatchResult, type MatchStart, type MoveOptions, type MoveState, type PlaneRoute, type PlayerInput,
  type Snapshot, type SpectateView, type StormPlan, type StormView, type Vec3, type Vitals, type Zone,
} from '../../../shared/src/protocol';
import { createMoveState, eyePosition, stepMove, weaponButtons } from '../../../shared/src/movement';
import { buildPropColliders, type PropColliders } from '../../../shared/src/colliders';
import { HEALTH } from '../../../shared/src/rules';
import {
  HitboxHistory, clampViewTick, currentSpread, raycastHitboxes, raycastWorld, shotDirections,
} from '../../../shared/src/combat';
import { BLOOM_MAX, createArsenal, deathDrops, pickUp, reloadProgress, tickArsenal } from '../../../shared/src/arsenal';
import { inStorm, planStorm, stormAt } from '../../../shared/src/storm';
import {
  cancelChannel, createVitals, eliminate, hit, resolveSelfRevive, revive, startChannel, stormTick, tickChannel, tickDowned,
} from '../../../shared/src/survival';
import { createPlaneMove, createRedeployMove, eject, planPlaneRoute, planeAt } from '../../../shared/src/drop';
import {
  GULAG_BOT_WAIT, GULAG_COUNTDOWN, GULAG_RESULT_SECONDS, GULAG_ROUND_SECONDS, GULAG_SPAWNS, GulagQueue,
  createGulagArena, gulagLoadout, gulagOpen,
} from '../../../shared/src/gulag';
import type {
  BotBrain, BotSeenPlayer, BotView, Clock, MatchApi, MatchOptions, MatchOutput, MatchPlayerSpec,
} from '../contracts';
import { LootState } from './lootState';

// ---------- Tuning ----------
const MAX_INPUTS_PER_TICK = 10;
const MAX_BATCH = 64;
const MAX_QUEUE = 120;
const DISCONNECT_GRACE_TICKS = 60 * TICK_RATE;
/**
 * A connected human in freefall / under the parachute whose inputs stop arriving for longer than this keeps
 * falling on idle inputs (else they would hang in mid-air). The simulated time is owed back from the next
 * real inputs if they turn out to be a delayed backlog (MatchPlayer.airIdleDebt), so a late burst doesn't make
 * them fall twice.
 */
const AIR_IDLE_TICKS = Math.ceil(0.25 * TICK_RATE);
/** Input time per tick (s) above which a batch counts as a delayed backlog (repays airIdleDebt). */
const AIR_LIVE_BATCH = 1.5 * TICK_SECONDS;
const VIEW_RADIUS = 400;
/** Free spectator cameras may fly this far (m) past the island edge. */
const SPECTATOR_MARGIN = 100;
const BOT_SIGHT = 150;
const BOT_LOOT_RADIUS = 60;
const REACH = 2.5;
const HISTORY_TICKS = TICK_RATE + 4;
/** Bots refresh line of sight to each nearby player every this many ticks (staggered). */
const BOT_VIS_EVERY = 3;
const CHANNEL_SPEED = 0.55;
const MAX_PITCH = 1.55;
const VALID_BUTTONS = Object.values(BTN).reduce((m, b) => m | b, 0);
/** Space ids: Kestrel Isle, and the Gulag waiting room (queued players watch the oldest round). */
const ISLAND_SPACE = 0;
const QUEUE_SPACE = -1;
/** Queued players' camera: this high above the arena floor. */
const GALLERY_HEIGHT = 9;
/** Teams of fall-back Gulag bots (never in teamOrder, so they count for nothing). */
const GULAG_BOT_TEAM_BASE = -1000;
/** A storm view that never hurts (bots in the arena). */
const ARENA_STORM: StormView = {
  circle: 0, closing: false, x: 0, z: 0, radius: 1e4, nextX: 0, nextZ: 0, nextRadius: 1e4, phaseRemaining: 0, damagePerSecond: 0,
};
/**
 * Simulated seconds a human may bank for network bursts. Each tick adds TICK_SECONDS; each applied input spends
 * its dt (clipped to what is left), so a client can't run its movement, fire rate or channels faster than real time.
 */
const MAX_INPUT_BUDGET = 0.5;

type Cause = 'weapon' | 'storm' | 'bleed' | 'fall' | 'disconnect';

interface GulagRound {
  id: number;
  a: MatchPlayer;
  b: MatchPlayer;
  phase: 'countdown' | 'fighting' | 'result';
  /** Match time when the current phase ends. */
  until: number;
  /** Damage dealt this round by a / b (timeout tie-break). */
  dmgA: number;
  dmgB: number;
}

interface GulagStatus {
  state: GulagState;
  round: GulagRound | null;
  /** Match time when the state ends (countdown / fight / banner); 0 while queued. */
  until: number;
}

/** Internal per-player state. Exposed read-only through Match.inspect() for tests and tooling. */
export interface MatchPlayer {
  readonly id: string;
  readonly name: string;
  readonly team: number;
  readonly bot: boolean;
  readonly index: number;
  move: MoveState;
  vitals: Vitals;
  arsenal: Arsenal;
  kills: number;
  connected: boolean;
  /** Last input seq applied (SelfSnap.ack). */
  ack: number;
  brain: BotBrain | null;
  /** Which Island this player is in, and the finer-grained space (0 island, n Gulag round n, -1 queue). */
  zone: Zone;
  space: number;
  /** A fall-back Gulag bot: exists only in the arena, counts for nothing. */
  temp: boolean;
  /** Already been to the Gulag this match. */
  gulagUsed: boolean;
  gulag: GulagStatus | null;
  /** hp + armor removed from enemies (Gulag included). */
  damageDealt: number;
  /** Match seconds of the final elimination, else null. */
  eliminatedAt: number | null;
  // internals
  queue: PlayerInput[];
  lastQueued: number;
  /** Tick when queued inputs were last applied. */
  lastInputTick: number;
  /** Seconds of idle air steps applied while inputs were missing; taken off the next real inputs' dt. */
  airIdleDebt: number;
  /** Seconds of simulation this human may still spend on inputs (see MAX_INPUT_BUDGET). */
  budget: number;
  prevButtons: number;
  fired: boolean;
  disconnectedTick: number;
  downedBy: string | null;
  downedWeapon: WeaponId | null;
  out: boolean;
  /** Spectator camera once eliminated for good: the followed player (null = flying freely) and where it is. */
  spec: { target: string | null; x: number; z: number } | null;
  events: MatchEvent[];
}

function finite(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }

/** Validates and normalises one wire input; null = drop it. */
export function sanitizeInput(raw: unknown): PlayerInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!finite(r.seq) || !Number.isInteger(r.seq) || r.seq < 0) return null;
  if (!finite(r.dt) || !finite(r.buttons) || !finite(r.yaw) || !finite(r.pitch) || !finite(r.viewTick)) return null;
  if (r.slot !== 0 && r.slot !== 1) return null;
  return {
    seq: r.seq,
    dt: Math.min(0.05, Math.max(0, r.dt)),
    buttons: (r.buttons | 0) & VALID_BUTTONS,
    yaw: r.yaw,
    pitch: Math.max(-MAX_PITCH, Math.min(MAX_PITCH, r.pitch)),
    slot: r.slot,
    viewTick: Math.floor(r.viewTick),
  };
}

const isDead = (p: MatchPlayer) => p.vitals.life === 'dead';
/** In freefall or under the parachute (the plane itself is driven by the match). */
const falling = (m: MoveState) => m.air === 'freefall' || m.air === 'parachute';
const copyMove = (m: MoveState): MoveState => ({ ...m, vault: m.vault ? { ...m.vault } : null });
const copyVitals = (v: Vitals): Vitals => ({ ...v, channel: v.channel ? { ...v.channel } : null });
/** Still in the match for placement: up, or on the way through the Gulag. */
const standing = (p: MatchPlayer) => !p.temp && (p.vitals.life !== 'dead' || (p.gulag !== null && p.gulag.state !== 'lost'));
/** Up (alive or downed) on Kestrel Isle. */
const onIsland = (p: MatchPlayer) => p.space === ISLAND_SPACE && p.vitals.life !== 'dead';
/** Frozen in the arena (countdown or result banner): looks around, nothing else. */
const frozen = (p: MatchPlayer) => p.gulag !== null && p.gulag.state !== 'fighting';
const zeroAmmo = (a: Arsenal) => { for (const k of Object.keys(a.ammo) as (keyof Arsenal['ammo'])[]) a.ammo[k] = 0; };

export class Match implements MatchApi {
  readonly id: string;
  readonly island: Island;
  readonly loot: LootState;
  /** Trees, rocks and crates: block movement and shots exactly as client prediction / practice see them. */
  readonly props: PropColliders;
  readonly config: LobbyConfig;
  readonly plane: PlaneRoute;
  private readonly seed: number;
  private readonly clock: Clock;
  private readonly rng: () => number;
  private readonly createBot: MatchOptions['createBot'];
  private readonly players: MatchPlayer[] = [];
  private readonly humans: MatchPlayer[] = [];
  private readonly byId = new Map<string, MatchPlayer>();
  private readonly teams = new Map<number, MatchPlayer[]>();
  private readonly teamOrder: number[] = [];
  /** Team → placement, set when the team is eliminated (winners get 1 at the end). */
  private readonly placements = new Map<number, number>();
  private readonly history = new HitboxHistory(HISTORY_TICKS);
  private readonly stormPlan: StormPlan;
  private readonly initialLootCount: number;
  private readonly specs: MatchPlayerSpec[];
  private storm: StormView;
  private _tick = 0;
  private _finished = false;
  /** Match seconds of the current tick. */
  private time = 0;
  /** Bot line-of-sight cache: [botIndex * visN + targetIndex] = 0 unknown, 1 hidden, 2 visible. */
  private readonly vis: Uint8Array;
  private readonly visN: number;
  private readonly scratchFloor: FloorLoot[] = [];
  private readonly scratchContainers: LootContainer[] = [];
  // Gulag
  private readonly arena: Island | null;
  private readonly gulagQueue = new GulagQueue();
  private readonly rounds: GulagRound[] = [];
  private gulagIsOpen: boolean;
  private roundCounter = 0;
  private gulagBotCounter = 0;

  constructor(opts: MatchOptions) {
    this.id = opts.matchId;
    this.config = opts.config;
    this.seed = opts.seed >>> 0;
    this.clock = opts.clock;
    this.createBot = opts.createBot;
    this.rng = createRng(this.seed ^ 0x9e3779b9);
    // Kestrel Isle is a fixed map (the client builds it once at boot); opts.seed varies the plane, storm and rng only.
    this.island = createIsland({ seed: DEFAULT_ISLAND.seed, size: opts.islandSize ?? DEFAULT_ISLAND.size });
    const layout = generateLoot(this.island);
    this.initialLootCount = layout.floor.length;
    this.loot = new LootState(this.island, layout);
    // Every tree WorldView can show (high quality), so a player never passes through a visible trunk.
    this.props = buildPropColliders(this.island, layout.containers);
    this.stormPlan = planStorm(this.island, opts.seed, opts.config.stormSpeed);
    this.storm = stormAt(this.stormPlan, 0);
    this.plane = planPlaneRoute(this.island, opts.seed);
    this.specs = opts.players.map(p => ({ ...p }));
    this.arena = opts.config.gulag ? createGulagArena() : null;
    this.gulagIsOpen = !!opts.config.gulag && gulagOpen(this.stormPlan, 0);

    // Teams in first-appearance order.
    for (const spec of opts.players) {
      if (!this.teams.has(spec.team)) { this.teams.set(spec.team, []); this.teamOrder.push(spec.team); }
    }
    opts.players.forEach((spec, index) => {
      const botSeed = Math.floor(this.rng() * 0xffffffff) >>> 0;
      const brain = spec.bot ? opts.createBot(spec.id, botSeed) : null;
      const p = this.newPlayer(spec, index, createPlaneMove(this.island, this.plane, 0), brain);
      this.players.push(p);
      this.byId.set(p.id, p);
      this.teams.get(p.team)!.push(p);
      if (!p.bot) { this.humans.push(p); this.loot.track(p.id); }
    });
    this.visN = this.players.length;
    this.vis = new Uint8Array(this.visN * this.visN);
    this.history.record(0, this.hitboxes());
  }

  /** Static props (trees, rocks, crates) collide on Kestrel Isle only; the Gulag arena has none. */
  private propsOf(p: MatchPlayer): PropColliders | null {
    return p.space === ISLAND_SPACE ? this.props : null;
  }

  private newPlayer(spec: MatchPlayerSpec, index: number, move: MoveState, brain: BotBrain | null): MatchPlayer {
    return {
      id: spec.id, name: spec.name, team: spec.team, bot: spec.bot, index,
      move,
      vitals: createVitals(),
      arsenal: createArsenal(),
      kills: 0,
      connected: !spec.bot,
      ack: 0,
      brain,
      zone: 'island', space: ISLAND_SPACE, temp: false, gulagUsed: false, gulag: null,
      damageDealt: 0, eliminatedAt: null,
      queue: [], lastQueued: -1, budget: MAX_INPUT_BUDGET / 2, lastInputTick: 0, airIdleDebt: 0, prevButtons: 0, fired: false, disconnectedTick: 0,
      downedBy: null, downedWeapon: null, out: false, spec: null, events: [],
    };
  }

  get tick(): number { return this._tick; }
  get finished(): boolean { return this._finished; }

  /** Internal state of a player (read-only use; tests may adjust it to stage situations). */
  inspect(playerId: string): MatchPlayer | undefined { return this.byId.get(playerId); }

  /** The Gulag arena Island (null when config.gulag is off). */
  get gulagArena(): Island | null { return this.arena; }

  startFor(playerId: string): MatchStart {
    const p = this.byId.get(playerId);
    return {
      matchId: this.id,
      island: { ...this.island.config },
      config: { ...this.config },
      selfId: playerId,
      team: p?.team ?? -1,
      tick: this._tick,
      tickRate: TICK_RATE,
      lootCount: this.initialLootCount,
      players: this.specs.map(s => ({ id: s.id, name: s.name, team: s.team, bot: s.bot })),
      plane: { ...this.plane },
    };
  }

  pushInputs(playerId: string, inputs: PlayerInput[]): void {
    const p = this.byId.get(playerId);
    if (!p || p.bot || !p.connected || this._finished) return;
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_BATCH) return;
    const clean: PlayerInput[] = [];
    for (const raw of inputs) {
      const inp = sanitizeInput(raw);
      if (inp) clean.push(inp);
    }
    clean.sort((a, b) => a.seq - b.seq);
    for (const inp of clean) {
      if (inp.seq <= p.lastQueued || inp.seq <= p.ack) continue;
      p.queue.push(inp);
      p.lastQueued = inp.seq;
    }
    if (p.queue.length > MAX_QUEUE) p.queue.splice(0, p.queue.length - MAX_QUEUE);
  }

  disconnect(playerId: string): void {
    const p = this.byId.get(playerId);
    if (!p || p.bot || !p.connected) return;
    p.connected = false;
    p.disconnectedTick = this._tick;
    p.queue.length = 0;
    p.prevButtons = 0;
    if (p.vitals.channel) this.cancelChannelOf(p);
  }

  // ======================================================================
  step(): MatchOutput {
    if (this._finished) return { snapshots: [], results: null };
    const t = ++this._tick;
    const time = t * TICK_SECONDS;
    this.time = time;
    this.storm = stormAt(this.stormPlan, time);
    for (const p of this.players) p.fired = false;

    // 0. Gulag closing; plane riders follow the plane.
    this.checkGulagClosing(time);
    const planePos = planeAt(this.plane, time);
    const flying = time < this.plane.duration;
    const fx = flying ? Math.sin(this.plane.yaw) * this.plane.speed : 0;
    const fz = flying ? -Math.cos(this.plane.yaw) * this.plane.speed : 0;
    for (const p of this.players) {
      if (p.move.air !== 'plane') continue;
      const m = p.move;
      m.x = planePos.x; m.y = planePos.y; m.z = planePos.z; m.peakY = m.y;
      m.vx = fx; m.vy = 0; m.vz = fz;
    }

    // 1. Inputs.
    for (const p of this.players) {
      if (p.vitals.life === 'dead') {
        if (p.queue.length) { p.ack = p.queue[p.queue.length - 1].seq; p.queue.length = 0; }
        continue;
      }
      if (frozen(p)) {
        // Countdown / result banner: look around, nothing else.
        const last = p.queue.length ? p.queue[p.queue.length - 1] : null;
        if (last) { p.ack = last.seq; p.move.yaw = last.yaw; p.move.pitch = last.pitch; p.queue.length = 0; }
        p.prevButtons = 0;
        continue;
      }
      if (p.bot) {
        const raw = p.brain!.think(this.botView(p, t, time));
        const inp = sanitizeInput(raw) ?? this.idleInput(p, t);
        inp.dt = TICK_SECONDS;
        this.applyInput(p, inp, t - 1);
      } else if (!p.connected) {
        this.applyInput(p, this.idleInput(p, t), t - 1);
      } else {
        p.budget = Math.min(MAX_INPUT_BUDGET, p.budget + TICK_SECONDS);
        if (p.queue.length) {
        p.lastInputTick = t;
        const n = Math.min(MAX_INPUTS_PER_TICK, p.queue.length);
        let batch = 0;
        for (let i = 0; i < n; i++) {
          let inp = p.queue[i];
          p.ack = inp.seq;
          if (isDead(p) || frozen(p)) continue; // may change mid-batch
          batch += inp.dt;
          // Only a backlog (more than a tick and a half of input time at once: the inputs were held up in the
          // network) repays idle air time; a client that simply stopped (hidden tab) resumes normally.
          if (p.airIdleDebt > 0 && batch > AIR_LIVE_BATCH) {
            if (falling(p.move)) {
              // Time already simulated on idle inputs: keep the buttons and look, not the elapsed time.
              const owed = Math.min(p.airIdleDebt, inp.dt);
              p.airIdleDebt -= owed;
              inp = { ...inp, dt: inp.dt - owed };
            } else p.airIdleDebt = 0;
          }
          // Input-time budget: a client can't simulate faster than real time.
          inp.dt = Math.min(inp.dt, p.budget);
          p.budget -= inp.dt;
          this.applyInput(p, inp, clampViewTick(t, inp.viewTick));
        }
        if (batch <= AIR_LIVE_BATCH) p.airIdleDebt = 0;
        p.queue.splice(0, n);
        } else if (falling(p.move) && t - p.lastInputTick > AIR_IDLE_TICKS) {
          // Inputs stopped arriving mid-air: keep falling (steering released). Repaid through airIdleDebt,
          // so this does not spend the input budget.
          this.applyInput(p, this.idleInput(p, t), t - 1);
          p.airIdleDebt += TICK_SECONDS;
        }
      }
    }

    // 1b. Everyone still aboard jumps at ejectAt.
    if (time >= this.plane.ejectAt) {
      for (const p of this.players) if (p.move.air === 'plane') eject(p.move, this.plane);
    }

    // 2. Storm (HP only, alive players on the island outside the safe zone; not aboard the plane).
    const dps = this.storm.damagePerSecond;
    if (dps > 0) {
      for (const p of this.players) {
        if (p.vitals.life !== 'alive' || p.space !== ISLAND_SPACE || p.move.air === 'plane') continue;
        if (!inStorm(this.storm, p.move.x, p.move.z)) continue;
        const kind = stormTick(p.vitals, dps, TICK_SECONDS, this.canBeDowned(p));
        if (kind === 'down') this.onDowned(p, null, null);
        else if (kind === 'kill') this.eliminatePlayer(p, 'storm', null, null);
      }
    }

    // 3. Downed bleed-out, stale revives, disconnect timeouts.
    for (const p of this.players) {
      const v = p.vitals;
      if (v.life === 'downed') {
        if (v.revivedBy) {
          const r = this.byId.get(v.revivedBy);
          if (!r || r.vitals.life !== 'alive' || r.vitals.channel?.targetId !== p.id) v.revivedBy = null;
        }
        if (tickDowned(v, TICK_SECONDS)) this.eliminatePlayer(p, 'bleed', p.downedBy, p.downedWeapon);
      }
      if (!p.bot && !p.connected && v.life !== 'dead' && !p.gulag && t - p.disconnectedTick >= DISCONNECT_GRACE_TICKS) {
        this.eliminatePlayer(p, 'disconnect', null, null);
      }
    }

    // 3b. Gulag pairing and rounds.
    if (this.arena) this.stepGulag(time);

    // 4. History + snapshots.
    this.history.record(t, this.hitboxes());
    let alive = 0;
    for (const p of this.players) if (standing(p)) alive++;
    const teamsAlive = this.teamsIn();
    const now = this.clock.now();
    const planeT = time <= this.plane.duration ? time : null;
    const snapshots: MatchOutput['snapshots'] = [];
    for (const h of this.humans) {
      this.updateSpectator(h);
      snapshots.push({ playerId: h.id, snap: this.snapshotFor(h, t, now, alive, teamsAlive, planeT) });
      h.events = [];
    }

    // 5. End: at most one team still has anyone up on Kestrel Isle.
    let results: MatchOutput['results'] = null;
    if (this.teamsOnIsland() <= 1) {
      this._finished = true;
      // Unplaced teams: the one on the island first, then those still in the Gulag (team order).
      const unplaced = this.teamOrder.filter(team => !this.placements.has(team));
      const islandTeams = unplaced.filter(team => this.teams.get(team)!.some(onIsland));
      const rest = unplaced.filter(team => !islandTeams.includes(team));
      let place = 1;
      for (const team of [...islandTeams, ...rest]) this.placements.set(team, place++);
      const winTeam = this.teamOrder.find(team => this.placements.get(team) === 1);
      const winners = winTeam === undefined ? [] : this.teams.get(winTeam)!;
      results = this.humans.map(h => ({
        playerId: h.id,
        result: {
          placement: this.placements.get(h.team) ?? 1,
          kills: h.kills,
          winners: winners.map(w => w.id),
          winnerNames: winners.map(w => w.name),
          damageDealt: Math.round(h.damageDealt),
          survivalSeconds: Math.round((h.eliminatedAt ?? time) * 10) / 10,
        } satisfies MatchResult,
      }));
    }
    return { snapshots, results };
  }

  // ======================================================================
  // Per-input simulation

  private idleInput(p: MatchPlayer, t: number): PlayerInput {
    // A held cover key stays held: letting go here would turn the next late input into a second press.
    return { seq: p.ack, dt: TICK_SECONDS, buttons: p.prevButtons & BTN.cover, yaw: p.move.yaw, pitch: p.move.pitch, slot: p.arsenal.active, viewTick: t };
  }

  private islandOf(p: MatchPlayer): Island {
    return p.zone === 'gulag' && this.arena ? this.arena : this.island;
  }

  private applyInput(p: MatchPlayer, input: PlayerInput, rewindTick: number): void {
    const v = p.vitals;
    if (v.life === 'dead') return;
    const btn = input.buttons;
    const prev = p.prevButtons;
    p.prevButtons = btn;
    const held = (b: number) => (btn & b) !== 0;
    const pressed = (b: number) => (btn & b) !== 0 && (prev & b) === 0;
    const downed = v.life === 'downed';
    const m = p.move;

    // --- Airborne: aboard the plane, freefall, parachute. Steering only. ---
    if (m.air !== null) {
      if (v.channel) this.cancelChannelOf(p);
      if (m.air === 'plane') {
        m.yaw = input.yaw; m.pitch = input.pitch;
        if (pressed(BTN.jump) && this.time >= this.plane.doorsOpen) eject(m, this.plane);
        return;
      }
      stepMove(this.islandOf(p), m, input, { ads: false, speedScale: 1, canSprint: false });
      return;
    }

    // --- Channels (alive only) ---
    if (!downed) {
      const ch = v.channel;
      if (ch?.targetId) {
        // Bare hands: interact stays held. A medkit runs on its own, like using one on yourself.
        const target = this.byId.get(ch.targetId);
        if ((ch.kind === 'revive' && !held(BTN.interact)) || !target || target.vitals.life !== 'downed' || this.dist2(p, target) > REVIVE_RANGE * REVIVE_RANGE) {
          this.cancelChannelOf(p);
        }
      }
      if (held(BTN.interact) && !v.channel) {
        const target = this.reviveTarget(p);
        if (target) {
          this.startRevive(p, target, 'revive');
        } else if (pressed(BTN.interact)) {
          this.interact(p);
        }
      } else if (pressed(BTN.interact) && !v.channel?.targetId) {
        this.interact(p);
      }
      if (held(BTN.plate) && !v.channel) {
        const reason = startChannel(v, 'plate');
        if (reason && pressed(BTN.plate)) this.toast(p, reason);
      }
      if (pressed(BTN.medkit) && v.channel?.kind !== 'medkit' && v.channel?.kind !== 'medkit-revive') {
        // A downed teammate in reach comes first (also mid bare-hands revive).
        const mate = v.channel?.targetId ? this.byId.get(v.channel.targetId) : this.reviveTarget(p);
        // Only a medkit that can actually start replaces a running channel.
        const reason = v.medkits <= 0 ? 'No medkits' : !mate && v.hp >= HEALTH.maxHp ? 'Health is full' : null;
        if (reason) this.toast(p, reason);
        else {
          if (v.channel) this.cancelChannelOf(p);
          if (mate) this.startRevive(p, mate, 'medkit-revive');
          else startChannel(v, 'medkit');
        }
      }
      // Plates and medkits put the weapon down: starting one stops a reload (Phase 1 beginChannel).
      if (v.channel && v.channel.kind !== 'revive') p.arsenal.reloading = 0;
      if (v.channel) {
        const ch2 = v.channel;
        const done = tickChannel(v, input.dt);
        if (ch2.targetId && (done === 'revive' || done === 'medkit-revive')) {
          const target = this.byId.get(ch2.targetId);
          if (target && target.vitals.life === 'downed') {
            revive(target.vitals, done === 'medkit-revive' ? HEALTH.maxHp : undefined);
            this.onRevived(target, p.id);
          }
        }
      }
    } else {
      // --- Bleeding out: one try at a medkit on yourself. Crawling and the bleed-out go on meanwhile. ---
      if (pressed(BTN.medkit) && !v.channel && !v.revivedBy) {
        const reason = startChannel(v, 'self-revive');
        if (reason) this.toast(p, reason);
      }
      if (tickChannel(v, input.dt) === 'self-revive') {
        if (resolveSelfRevive(v, this.rng())) this.onRevived(p, p.id);
        else this.toast(p, "The medkit didn't take. You are still bleeding out");
      }
    }

    // --- Movement ---
    const channelling = v.channel !== null;
    const opts: MoveOptions = downed
      ? { ads: false, speedScale: DOWNED_SPEED_SCALE, canSprint: false }
      : { ads: held(BTN.ads), speedScale: channelling ? CHANNEL_SPEED : 1, canSprint: !channelling };
    const { fallDamage } = stepMove(this.islandOf(p), m, input, opts, this.propsOf(p));
    if (fallDamage > 0 && v.life === 'alive' && p.space === ISLAND_SPACE) {
      const kind = stormTick(v, fallDamage, 1, this.canBeDowned(p));
      if (kind === 'down') this.onDowned(p, null, null);
      else if (kind === 'kill') { this.eliminatePlayer(p, 'fall', null, null); return; }
      else this.toast(p, `Hard landing: -${Math.round(fallDamage)} HP`);
    }

    // --- Weapons ---
    const a = p.arsenal;
    const bloom = a.bloom;
    const activeBefore = a.active;
    const reloadingBefore = a.reloading > 0;
    // No shooting mid-vault (Phase 1: fire is skipped while player.vaulting). The automatic reload of an
    // empty magazine waits for a plate / medkit channel to finish (main's WeaponSystem rule).
    const healing = v.channel !== null && v.channel.kind !== 'revive';
    const { fired, shots } = tickArsenal(a, input.dt, { ...input, buttons: weaponButtons(m, btn) }, v.life === 'alive' && !m.vault, healing);
    if (v.channel) {
      // Swapping weapons cancels any channel (Phase 1: inv.select clears the channel).
      if (a.active !== activeBefore) this.cancelChannelOf(p);
      else if (v.channel.kind !== 'revive' && a.reloading > 0) {
        // A reload and a heal never run together: a deliberate reload (R, or a fresh trigger pull on an empty
        // magazine) cancels the heal; anything else (a trigger held through the channel) waits.
        if (!downed && !reloadingBefore && (pressed(BTN.reload) || pressed(BTN.fire))) this.cancelChannelOf(p);
        else a.reloading = 0;
      }
    }
    if (fired) {
      const slot = a.slots[a.active];
      if (v.channel) this.cancelChannelOf(p);
      p.fired = true;
      if (slot) {
        const def = WEAPONS[slot.weapon];
        const moving = m.vx * m.vx + m.vz * m.vz > 25;
        const airborne = !m.grounded && !m.swimming;
        // Each shot of a multi-shot step uses the bloom it was fired with.
        let shotBloom = bloom;
        for (let i = 0; i < shots; i++) {
          this.fire(p, slot.weapon, slot.rarity, currentSpread(def, opts.ads, shotBloom, moving, airborne), rewindTick);
          shotBloom = Math.min(BLOOM_MAX, shotBloom + def.bloomPerShot);
        }
      }
    }
  }

  private fire(p: MatchPlayer, weapon: WeaponId, rarity: RarityId, spreadDeg: number, rewindTick: number): void {
    const def = WEAPONS[weapon];
    const eye = eyePosition(p.move);
    const dirs = shotDirections(def, p.move.yaw, p.move.pitch, spreadDeg, this.rng);
    const boxes = this.history.at(rewindTick).filter(b => {
      const q = this.byId.get(b.id);
      return !!q && q.space === p.space && q.team !== p.team && q.vitals.life !== 'dead';
    });
    const world = this.islandOf(p);
    const victims: MatchPlayer[] = [];
    const dmg: number[] = [];
    const head: boolean[] = [];
    for (let i = 0; i < dirs.length; i++) {
      const dir = dirs[i];
      const wall = raycastWorld(world, eye, dir, def.maxRange, this.propsOf(p));
      const range = wall ?? def.maxRange;
      const h = boxes.length ? raycastHitboxes(eye, dir, range, boxes, p.id) : null;
      if (i === 0) {
        const d = h ? h.distance : range;
        const to: Vec3 = { x: eye.x + dir.x * d, y: eye.y + dir.y * d, z: eye.z + dir.z * d };
        this.broadcastNear({ type: 'shot', id: p.id, from: eye, to }, p, p);
      }
      if (!h) continue;
      const victim = this.byId.get(h.id);
      if (!victim) continue;
      const amount = damageAt(def, rarity, h.distance, h.headshot);
      if (amount <= 0) continue;
      let k = victims.indexOf(victim);
      if (k < 0) { k = victims.length; victims.push(victim); dmg.push(0); head.push(false); }
      dmg[k] += amount;
      head[k] = head[k] || h.headshot;
    }
    for (let k = 0; k < victims.length; k++) this.damage(p, victims[k], Math.round(dmg[k] * 10) / 10, head[k], weapon);
  }

  private damage(shooter: MatchPlayer, victim: MatchPlayer, amount: number, headshot: boolean, weapon: WeaponId): void {
    if (victim.vitals.life === 'dead') return;
    const before = victim.vitals.life === 'alive' ? victim.vitals.hp + victim.vitals.armor : 0;
    let kind: DamageKind = hit(victim.vitals, amount, this.canBeDowned(victim));
    const after = victim.vitals.life === 'alive' ? victim.vitals.hp + victim.vitals.armor : 0;
    const dealt = Math.max(0, before - after);
    if (victim.team !== shooter.team) {
      shooter.damageDealt += dealt;
      const round = victim.gulag?.round;
      if (round) { if (round.a === shooter) round.dmgA += dealt; else if (round.b === shooter) round.dmgB += dealt; }
    }
    if (kind === 'body' && headshot) kind = 'head';
    // Only humans' event buffers are drained (per snapshot); bots would just accumulate these.
    if (!shooter.bot) shooter.events.push({ type: 'hit', target: victim.id, kind, amount });
    if (!victim.bot) victim.events.push({ type: 'damaged', amount, fromX: shooter.move.x, fromZ: shooter.move.z });
    if (victim.gulag?.round && victim.gulag.state === 'fighting') {
      if (kind === 'kill' || kind === 'down') this.endRound(victim.gulag.round, shooter, [victim]);
      return;
    }
    if (kind === 'down') this.onDowned(victim, shooter.id, weapon);
    else if (kind === 'kill') this.eliminatePlayer(victim, 'weapon', shooter.id, weapon);
  }

  private interact(p: MatchPlayer): void {
    if (p.space !== ISLAND_SPACE) return; // no loot in the arena
    const m = p.move;
    const eye = eyePosition(m);
    const cp = Math.cos(m.pitch);
    const fx = Math.sin(m.yaw) * cp, fy = Math.sin(m.pitch), fz = -Math.cos(m.yaw) * cp;
    let best: FloorLoot | LootContainer | null = null;
    let bestIsContainer = false;
    let bestScore = Infinity;
    const consider = (e: FloorLoot | LootContainer, container: boolean) => {
      const dx = e.x - m.x, dz = e.z - m.z;
      const horiz = Math.hypot(dx, dz);
      if (horiz > REACH || Math.abs(e.y - m.y) > 2.2) return;
      const vx = e.x - eye.x, vy = e.y + (container ? 0.45 : 0.35) - eye.y, vz = e.z - eye.z;
      const len = Math.hypot(vx, vy, vz) || 1;
      const dot = (vx * fx + vy * fy + vz * fz) / len;
      if (dot < 0.35 && horiz > 0.8) return;
      const score = (1 - dot) * 4 + horiz * 0.35;
      if (score < bestScore) { bestScore = score; best = e; bestIsContainer = container; }
    };
    for (const f of this.loot.floorNear(m.x, m.z, REACH, this.scratchFloor)) consider(f, false);
    for (const c of this.loot.containersNear(m.x, m.z, REACH, this.scratchContainers)) consider(c, true);
    const target = best as FloorLoot | LootContainer | null;
    if (!target) return;
    if (bestIsContainer) {
      this.loot.open(target.id, this.rng() * Math.PI * 2);
      return;
    }
    const f = target as FloorLoot;
    const r = pickUp(p.arsenal, p.vitals, f.item);
    if (r.taken) {
      this.loot.remove(f.id);
      if (r.leftover) this.loot.add(r.leftover, f.x, f.y, f.z);
      if (r.dropped) {
        const ang = this.rng() * Math.PI * 2;
        const x = m.x + Math.cos(ang) * 0.6, z = m.z + Math.sin(ang) * 0.6;
        this.loot.add(r.dropped, x, Math.max(this.island.surfaceAt(x, z, m.y + 0.5), 0), z);
      }
    }
    if (r.message) this.toast(p, r.message);
  }

  // ======================================================================
  // Survival helpers

  private reviveTarget(p: MatchPlayer): MatchPlayer | null {
    let best: MatchPlayer | null = null, bestD = REVIVE_RANGE * REVIVE_RANGE;
    for (const q of this.teams.get(p.team)!) {
      if (q === p || q.vitals.life !== 'downed' || q.vitals.revivedBy || q.space !== p.space) continue;
      const d = this.dist2(p, q);
      if (d <= bestD) { bestD = d; best = q; }
    }
    return best;
  }

  /** Starts reviving a downed teammate; it interrupts (but doesn't spend) their own self-revive attempt. */
  private startRevive(p: MatchPlayer, target: MatchPlayer, kind: 'revive' | 'medkit-revive'): void {
    if (startChannel(p.vitals, kind, target.id) !== null) return;
    target.vitals.revivedBy = p.id;
    cancelChannel(target.vitals);
  }

  private onRevived(p: MatchPlayer, reviver: string): void {
    p.downedBy = null; p.downedWeapon = null;
    this.broadcast({ type: 'revive', reviver, target: p.id });
  }

  private cancelChannelOf(p: MatchPlayer): void {
    const ch = p.vitals.channel;
    if (ch?.targetId) {
      const target = this.byId.get(ch.targetId);
      if (target && target.vitals.revivedBy === p.id) target.vitals.revivedBy = null;
    }
    cancelChannel(p.vitals);
  }

  /**
   * Everyone on the island bleeds out before being eliminated, Solo included and even with no teammate up:
   * a medkit can still save them. A Gulag round ends at 0 HP.
   */
  private canBeDowned(p: MatchPlayer): boolean {
    return p.space === ISLAND_SPACE;
  }

  private onDowned(p: MatchPlayer, attacker: string | null, weapon: WeaponId | null): void {
    p.downedBy = attacker; p.downedWeapon = weapon;
    this.broadcast({ type: 'down', attacker, victim: p.id });
  }

  private eliminatePlayer(p: MatchPlayer, cause: Cause, killerId: string | null, weapon: WeaponId | null): void {
    if (p.out) return;
    p.out = true;
    if (p.vitals.life !== 'dead') eliminate(p.vitals);
    // Anyone reviving this player stops.
    for (const q of this.teams.get(p.team)!) {
      if (q.vitals.channel?.targetId === p.id) cancelChannel(q.vitals);
    }
    const drops = deathDrops(p.arsenal, p.vitals);
    if (drops.length) this.loot.scatter(drops, p.move.x, p.move.y, p.move.z, this.rng() * Math.PI * 2);
    p.arsenal.slots = [null, null];
    zeroAmmo(p.arsenal);
    p.vitals.plates = 0; p.vitals.medkits = 0;

    const killer = killerId ? this.byId.get(killerId) : undefined;
    if (killer && killer !== p) killer.kills++;
    if (cause === 'disconnect') this.broadcast({ type: 'toast', text: `${p.name} left the match` });
    else this.broadcast({ type: 'kill', killer: killer && killer !== p ? killer.id : null, victim: p.id, weapon, cause });

    if (cause !== 'disconnect' && this.canGoToGulag(p)) this.sendToGulag(p);
    else p.eliminatedAt = this.time;

    this.placeTeamIfOut(p.team);
  }

  /** Sets the team's placement once nobody on it is standing (up, or still on the way through the Gulag). */
  private placeTeamIfOut(team: number): void {
    if (this.placements.has(team) || !this.teamOrder.includes(team)) return;
    if (this.teams.get(team)!.some(standing)) return;
    this.placements.set(team, this.teamsIn() + 1);
  }

  /** Teams with anyone standing (for placement and Snapshot.teamsAlive). */
  private teamsIn(): number {
    let n = 0;
    for (const team of this.teamOrder) if (this.teams.get(team)!.some(standing)) n++;
    return n;
  }

  /** Teams with anyone up on Kestrel Isle (the match ends when this is ≤ 1). */
  private teamsOnIsland(): number {
    let n = 0;
    for (const team of this.teamOrder) if (this.teams.get(team)!.some(onIsland)) n++;
    return n;
  }

  // ======================================================================
  // Gulag

  private canGoToGulag(p: MatchPlayer): boolean {
    return !!this.arena && this.gulagIsOpen && !p.bot && !p.temp && !p.gulagUsed && p.connected && p.space === ISLAND_SPACE;
  }

  /** The waiting room: a camera spot above the arena (queued players are out of play). */
  private galleryMove(): MoveState {
    const m = createMoveState(this.arena!, 0, GULAG_SPAWNS[0].z, Math.PI / 2);
    m.y += GALLERY_HEIGHT;
    m.peakY = m.y;
    m.pitch = -0.5;
    return m;
  }

  private sendToGulag(p: MatchPlayer): void {
    p.gulagUsed = true;
    p.gulag = { state: 'queued', round: null, until: 0 };
    p.zone = 'gulag';
    p.space = QUEUE_SPACE;
    p.move = this.galleryMove();
    p.prevButtons = 0;
    this.gulagQueue.add(p.id, true, this.time);
    this.toast(p, 'Sent to the Gulag: win the 1v1 to redeploy');
  }

  private checkGulagClosing(time: number): void {
    if (!this.gulagIsOpen || !this.arena) return;
    if (gulagOpen(this.stormPlan, time)) return;
    this.gulagIsOpen = false;
    this.broadcast({ type: 'toast', text: 'The Gulag is closed' });
    for (const id of this.gulagQueue.clear()) {
      const p = this.byId.get(id);
      if (!p) continue;
      p.gulag = { state: 'lost', round: null, until: time + GULAG_RESULT_SECONDS };
      this.toast(p, 'The Gulag closed before you got a fight');
      this.finalElimination(p);
    }
  }

  private stepGulag(time: number): void {
    // Queued players who left: out for good.
    for (const h of this.humans) {
      if (!h.connected && h.gulag?.state === 'queued') {
        this.gulagQueue.remove(h.id);
        this.leaveGulag(h);
        this.finalElimination(h);
      }
    }
    // New rounds.
    if (this.gulagIsOpen) {
      for (const pair of this.gulagQueue.take(time)) {
        const a = this.byId.get(pair.a);
        if (!a) continue;
        const b = pair.b === null ? this.spawnGulagBot() : this.byId.get(pair.b);
        if (b) this.startRound(a, b, time);
      }
    }
    // Rounds.
    for (let i = 0; i < this.rounds.length; i++) {
      const r = this.rounds[i];
      if (time < r.until) continue;
      if (r.phase === 'countdown') {
        r.phase = 'fighting';
        r.until = time + GULAG_ROUND_SECONDS;
        for (const p of [r.a, r.b]) { p.gulag = { state: 'fighting', round: r, until: r.until }; this.toast(p, 'Fight!'); }
      } else if (r.phase === 'fighting') {
        // Timeout: more hp + armor wins; tie → more damage dealt this round; else both lose.
        const va = r.a.vitals.hp + r.a.vitals.armor, vb = r.b.vitals.hp + r.b.vitals.armor;
        if (va !== vb) this.endRound(r, va > vb ? r.a : r.b, [va > vb ? r.b : r.a]);
        else if (r.dmgA !== r.dmgB) this.endRound(r, r.dmgA > r.dmgB ? r.a : r.b, [r.dmgA > r.dmgB ? r.b : r.a]);
        else this.endRound(r, null, [r.a, r.b]);
      } else {
        this.finishRound(r);
        this.rounds.splice(i, 1);
        i--;
      }
    }
    // Closed-queue banners end: back to spectating on the island.
    for (const h of this.humans) {
      if (h.gulag?.state === 'lost' && h.gulag.round === null && time >= h.gulag.until) this.leaveGulag(h);
    }
  }

  /** A fall-back opponent that exists only in the arena. */
  private spawnGulagBot(): MatchPlayer {
    const n = ++this.gulagBotCounter;
    const id = `gulag-bot-${n}`;
    const team = GULAG_BOT_TEAM_BASE - n;
    const seed = Math.floor(this.rng() * 0xffffffff) >>> 0;
    const spec: MatchPlayerSpec = { id, name: `Warden ${n}`, team, bot: true };
    const p = this.newPlayer(spec, this.players.length, this.galleryMove(), this.createBot(id, seed));
    p.temp = true;
    p.gulagUsed = true;
    this.players.push(p);
    this.byId.set(id, p);
    this.teams.set(team, [p]);
    return p;
  }

  private removeGulagBot(p: MatchPlayer): void {
    const i = this.players.indexOf(p);
    if (i >= 0) this.players.splice(i, 1);
    this.byId.delete(p.id);
    this.teams.delete(p.team);
  }

  private startRound(a: MatchPlayer, b: MatchPlayer, time: number): void {
    const r: GulagRound = { id: ++this.roundCounter, a, b, phase: 'countdown', until: time + GULAG_COUNTDOWN, dmgA: 0, dmgB: 0 };
    this.rounds.push(r);
    const kit = gulagLoadout(this.rng);
    const def = WEAPONS[kit.weapon];
    [a, b].forEach((p, k) => {
      const sp = GULAG_SPAWNS[k];
      p.zone = 'gulag';
      p.space = r.id;
      p.move = createMoveState(this.arena!, sp.x, sp.z, sp.yaw);
      const v = createVitals();
      v.armor = 0; v.plates = 0; v.medkits = 0;
      p.vitals = v;
      const ar = createArsenal();
      zeroAmmo(ar);
      ar.slots = [{ weapon: kit.weapon, rarity: kit.rarity, ammoInMag: magazineSize(def, kit.rarity) }, null];
      ar.active = 0;
      ar.ammo[def.ammo] = kit.ammo;
      p.arsenal = ar;
      p.gulag = { state: 'countdown', round: r, until: r.until };
      p.prevButtons = 0;
      p.downedBy = null; p.downedWeapon = null;
      const foe = k === 0 ? b : a;
      this.toast(p, `Gulag: 1v1 vs ${foe.name}. Win to redeploy!`);
    });
  }

  private endRound(r: GulagRound, winner: MatchPlayer | null, losers: MatchPlayer[]): void {
    if (r.phase === 'result') return;
    r.phase = 'result';
    r.until = this.time + GULAG_RESULT_SECONDS;
    if (winner) {
      winner.gulag = { state: 'won', round: r, until: r.until };
      if (winner.vitals.channel) this.cancelChannelOf(winner);
      this.toast(winner, 'You won the Gulag! Redeploying...');
    }
    for (const l of losers) {
      if (l.vitals.life !== 'dead') eliminate(l.vitals);
      l.gulag = { state: 'lost', round: r, until: r.until };
      this.toast(l, winner ? 'You lost the Gulag' : 'Time ran out: nobody wins the Gulag');
      this.finalElimination(l);
      this.broadcast({ type: 'gulag', winner: winner?.id ?? null, loser: l.id });
    }
  }

  private finishRound(r: GulagRound): void {
    for (const p of [r.a, r.b]) {
      if (p.temp) { this.removeGulagBot(p); continue; }
      if (p.gulag?.state === 'won') this.redeploy(p);
      else this.leaveGulag(p);
    }
  }

  /** Out of the Gulag for good (lost): back to the island to spectate. */
  private leaveGulag(p: MatchPlayer): void {
    p.gulag = null;
    p.zone = 'island';
    p.space = ISLAND_SPACE;
    // Arena coordinates mean nothing here: the spectator camera starts over the safe zone.
    p.move = createMoveState(this.island, this.storm.x, this.storm.z, 0);
    p.arsenal.slots = [null, null];
    zeroAmmo(p.arsenal);
  }

  private finalElimination(p: MatchPlayer): void {
    if (p.temp) return;
    p.eliminatedAt = this.time;
    this.placeTeamIfOut(p.team);
  }

  /** Gulag winner: back to Kestrel Isle under a parachute over a random land point inside the safe circle. */
  private redeploy(p: MatchPlayer): void {
    const s = this.storm;
    let x = s.x, z = s.z;
    const lim = this.island.half - 30;
    for (let i = 0; i < 40; i++) {
      const ang = this.rng() * Math.PI * 2, rr = Math.sqrt(this.rng()) * s.radius * 0.7;
      const cx = s.x + Math.cos(ang) * rr, cz = s.z + Math.sin(ang) * rr;
      if (Math.abs(cx) > lim || Math.abs(cz) > lim || !this.island.isLand(cx, cz)) continue;
      if (this.island.buildings.some(b => Math.abs(cx - b.x) < b.w / 2 + 2 && Math.abs(cz - b.z) < b.d / 2 + 2)) continue;
      x = cx; z = cz;
      break;
    }
    p.move = createRedeployMove(this.island, x, z, this.rng() * Math.PI * 2);
    p.airIdleDebt = 0;
    p.zone = 'island';
    p.space = ISLAND_SPACE;
    p.gulag = null;
    p.out = false;
    const v = createVitals();
    v.armor = 0; v.plates = 0; v.medkits = 0;
    p.vitals = v;
    p.prevButtons = 0;
    p.arsenal.reloading = 0;
    this.toast(p, 'Back in the fight!');
  }

  private gulagSelf(h: MatchPlayer): GulagSelf | null {
    const g = h.gulag;
    if (!g) return null;
    const foe = g.round ? (g.round.a === h ? g.round.b : g.round.a) : null;
    const seconds = g.state === 'queued'
      ? Math.max(0, GULAG_BOT_WAIT - this.gulagQueue.waitedFor(h.id, this.time))
      : Math.max(0, g.until - this.time);
    return { state: g.state, opponentId: foe?.id ?? null, opponentName: foe?.name ?? null, seconds: Math.round(seconds * 10) / 10 };
  }

  // ======================================================================
  // Events

  private toast(p: MatchPlayer, text: string): void {
    if (!p.bot) p.events.push({ type: 'toast', text });
  }

  private broadcast(ev: MatchEvent): void {
    for (const h of this.humans) h.events.push(ev);
  }

  /** To humans watching `src`'s space within view range, except `skip` (the shooter draws its own tracer). */
  private broadcastNear(ev: MatchEvent, src: MatchPlayer, skip: MatchPlayer | null): void {
    const r2 = VIEW_RADIUS * VIEW_RADIUS;
    for (const h of this.humans) {
      if (h === skip) continue;
      const watch = this.watched(h);
      if (watch.space !== src.space) continue;
      const dx = watch.x - src.move.x, dz = watch.z - src.move.z;
      if (dx * dx + dz * dz <= r2) h.events.push(ev);
    }
  }

  // ======================================================================
  // Views

  private dist2(a: MatchPlayer, b: MatchPlayer): number {
    const dx = a.move.x - b.move.x, dz = a.move.z - b.move.z;
    return dx * dx + dz * dz;
  }

  private hitboxes(): Hitbox[] {
    const out: Hitbox[] = [];
    for (const p of this.players) {
      if (p.vitals.life === 'dead' || p.move.air === 'plane') continue;
      out.push({ id: p.id, x: p.move.x, y: p.move.y, z: p.move.z, crouching: p.move.crouching, downed: p.vitals.life === 'downed', leanX: p.move.leanX, leanZ: p.move.leanZ });
    }
    return out;
  }

  // ---------- Spectators (eliminated for good) ----------

  private isSpectator(h: MatchPlayer): boolean {
    return h.vitals.life === 'dead' && !h.gulag && h.eliminatedAt !== null;
  }

  /** Players (humans and bots) a spectator can follow: up or downed on the island, and out of the plane. */
  private watchable(q: MatchPlayer | undefined): q is MatchPlayer {
    return !!q && onIsland(q) && !q.temp && q.move.air !== 'plane';
  }

  private watchableMate(h: MatchPlayer): MatchPlayer | null {
    const mates = this.teams.get(h.team)!.filter(m => m !== h && this.watchable(m));
    return mates.find(m => m.vitals.life === 'alive') ?? mates[0] ?? null;
  }

  /** The next (step 1) or previous (-1) watchable player in match order after `from`. */
  private cycleFrom(from: number, step: 1 | -1): MatchPlayer | null {
    const n = this.players.length;
    for (let i = 1; i <= n; i++) {
      const q = this.players[(((from + step * i) % n) + n) % n];
      if (this.watchable(q)) return q;
    }
    return null;
  }

  /**
   * New spectators follow a teammate who is still up, else fly freely from where they fell. When the followed
   * player is eliminated, move on to a teammate, else to the next player.
   */
  private updateSpectator(h: MatchPlayer): void {
    if (!this.isSpectator(h)) return;
    if (!h.spec) {
      h.spec = { target: this.watchableMate(h)?.id ?? null, x: h.move.x, z: h.move.z };
    }
    const spec = h.spec;
    if (spec.target === null) return;
    let q = this.byId.get(spec.target);
    if (!this.watchable(q)) {
      const next = this.watchableMate(h) ?? this.cycleFrom(q ? this.players.indexOf(q) : 0, 1);
      spec.target = next?.id ?? null;
      if (!next) return;
      q = next;
    }
    spec.x = q.move.x; spec.z = q.move.z;
  }

  spectate(playerId: string, view: SpectateView): void {
    const h = this.byId.get(playerId);
    if (!h || h.bot || !h.connected || this._finished) return;
    this.updateSpectator(h);
    const spec = h.spec;
    if (!spec) return;
    if (view === 'free') { spec.target = null; return; }
    const current = spec.target === null ? undefined : this.byId.get(spec.target);
    let next: MatchPlayer | null = null;
    if (current) next = this.cycleFrom(this.players.indexOf(current), view === 'next' ? 1 : -1);
    else {
      // From the free camera: whoever is closest to it.
      let best = Infinity;
      for (const q of this.players) {
        if (!this.watchable(q)) continue;
        const d = Math.hypot(q.move.x - spec.x, q.move.z - spec.z);
        if (d < best) { best = d; next = q; }
      }
    }
    if (next) spec.target = next.id;
    this.updateSpectator(h);
  }

  moveSpectator(playerId: string, x: number, z: number): void {
    const spec = this.byId.get(playerId)?.spec;
    if (!spec || spec.target !== null || !finite(x) || !finite(z)) return;
    const lim = this.island.half + SPECTATOR_MARGIN;
    spec.x = Math.max(-lim, Math.min(lim, x));
    spec.z = Math.max(-lim, Math.min(lim, z));
  }

  /** Whose space and position this human's view follows: their spectator camera, the oldest Gulag round (queued), or self. */
  private watched(h: MatchPlayer): { space: number; x: number; z: number } {
    if (h.gulag?.state === 'queued') {
      const r = this.rounds[0];
      return { space: r ? r.id : QUEUE_SPACE, x: h.move.x, z: h.move.z };
    }
    if (h.spec) return { space: ISLAND_SPACE, x: h.spec.x, z: h.spec.z };
    return { space: h.space, x: h.move.x, z: h.move.z };
  }

  private snapshotFor(h: MatchPlayer, t: number, now: number, alive: number, teamsAlive: number, planeT: number | null): Snapshot {
    const following = h.spec?.target ?? null;
    const c = this.watched(h);
    const r2 = VIEW_RADIUS * VIEW_RADIUS;
    const entities: EntitySnap[] = [];
    for (const q of this.players) {
      if (q === h || q.space !== c.space || q.move.air === 'plane') continue;
      const mate = q.team === h.team;
      if (!mate) {
        if (q.vitals.life === 'dead' && !q.gulag) continue;
        const dx = q.move.x - c.x, dz = q.move.z - c.z;
        if (dx * dx + dz * dz > r2) continue;
      }
      const slot = q.arsenal.slots[q.arsenal.active];
      const stats = mate || q.id === following;
      entities.push({
        id: q.id, name: q.name, team: q.team,
        x: q.move.x, y: q.move.y, z: q.move.z, yaw: q.move.yaw, pitch: q.move.pitch,
        crouching: q.move.crouching, life: q.vitals.life,
        weapon: slot?.weapon ?? null, rarity: slot?.rarity ?? null,
        fired: q.fired,
        hp: stats ? q.vitals.hp : null, armor: stats ? q.vitals.armor : null, downedHp: stats ? q.vitals.downedHp : null,
        air: q.move.air,
        ...(q.move.leanX || q.move.leanZ ? { leanX: q.move.leanX, leanZ: q.move.leanZ } : null),
      });
    }
    const a = h.arsenal;
    // Loot changes on Kestrel Isle wait while this player is in the Gulag, and arrive when they are back.
    const delta = h.zone === 'island' ? this.loot.take(h.id) : { added: [], removed: [], opened: [] };
    return {
      tick: t,
      time: now,
      self: {
        ack: h.ack,
        move: copyMove(h.move),
        vitals: copyVitals(h.vitals),
        slots: [a.slots[0] ? { ...a.slots[0] } : null, a.slots[1] ? { ...a.slots[1] } : null],
        active: a.active,
        ammo: { ...a.ammo },
        reload: reloadProgress(a),
        kills: h.kills,
        spectator: h.spec !== null,
        spectating: following,
        placed: this.placements.get(h.team) ?? null,
        zone: h.zone,
        gulag: this.gulagSelf(h),
        damageDealt: Math.round(h.damageDealt),
      },
      entities,
      storm: this.storm,
      alive,
      teamsAlive,
      lootAdded: delta.added,
      lootRemoved: delta.removed,
      containersOpened: delta.opened,
      events: h.events,
      planeT,
      gulagOpen: this.gulagIsOpen,
    };
  }

  private botView(p: MatchPlayer, t: number, time: number): BotView {
    const m = p.move;
    const world = this.islandOf(p);
    const eye = eyePosition(m);
    const players: BotSeenPlayer[] = [];
    const cached = p.space === ISLAND_SPACE && p.index < this.visN;
    const refresh = (t + p.index) % BOT_VIS_EVERY === 0;
    const r2 = BOT_SIGHT * BOT_SIGHT;
    // Airborne bots can't fight and only steer toward their drop (skip the line-of-sight work; aboard the plane
    // everyone also shares one spot).
    if (m.air === null) {
      for (const q of this.players) {
        if (q === p || q.vitals.life === 'dead' || q.space !== p.space || q.move.air === 'plane') continue;
        const d2 = this.dist2(p, q);
        if (d2 > r2) continue;
        // Someone leaning out of cover is seen, and aimed at, where their chest is.
        const qx = q.move.x + q.move.leanX * 0.8, qz = q.move.z + q.move.leanZ * 0.8;
        const slot = cached && q.index < this.visN ? p.index * this.visN + q.index : -1;
        let visible: boolean;
        if (slot < 0 || refresh || this.vis[slot] === 0) {
          const tx = qx - eye.x, ty = q.move.y + q.move.eyeHeight * 0.8 - eye.y, tz = qz - eye.z;
          const dist = Math.hypot(tx, ty, tz);
          visible = true;
          if (dist > 0.5) {
            const dir = { x: tx / dist, y: ty / dist, z: tz / dist };
            const w = raycastWorld(world, eye, dir, dist, this.propsOf(p));
            visible = w === null || w >= dist - 0.3;
          }
          if (slot >= 0) this.vis[slot] = visible ? 2 : 1;
        } else {
          visible = this.vis[slot] === 2;
        }
        players.push({ id: q.id, team: q.team, x: qx, y: q.move.y, z: qz, life: q.vitals.life as 'alive' | 'downed', visible });
      }
    }
    const downedTeammates: string[] = [];
    for (const q of this.teams.get(p.team)!) {
      if (q !== p && q.vitals.life === 'downed' && q.space === p.space && this.dist2(p, q) <= BOT_LOOT_RADIUS * BOT_LOOT_RADIUS) downedTeammates.push(q.id);
    }
    const a = p.arsenal;
    const active = a.slots[a.active];
    const onIsle = p.space === ISLAND_SPACE;
    return {
      tick: t,
      time,
      dt: TICK_SECONDS,
      island: world,
      self: {
        id: p.id, team: p.team, move: p.move, vitals: p.vitals,
        weapon: active?.weapon ?? null, rarity: active?.rarity ?? null,
        ammoInMag: active?.ammoInMag ?? 0,
        reserve: active ? a.ammo[WEAPONS[active.weapon].ammo] : 0,
        slots: [
          a.slots[0] ? { weapon: a.slots[0].weapon, rarity: a.slots[0].rarity } : null,
          a.slots[1] ? { weapon: a.slots[1].weapon, rarity: a.slots[1].rarity } : null,
        ],
      },
      players,
      loot: onIsle && m.air === null ? this.loot.floorNear(m.x, m.z, BOT_LOOT_RADIUS) : [],
      containers: onIsle && m.air === null ? this.loot.containersNear(m.x, m.z, BOT_LOOT_RADIUS) : [],
      storm: onIsle ? this.storm : ARENA_STORM,
      downedTeammates,
      zone: p.zone,
      plane: m.air === 'plane' ? { route: this.plane, t: time } : null,
    };
  }
}
