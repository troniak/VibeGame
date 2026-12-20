/**
 * The authoritative HoodZone match on Kestrel Isle: a fixed 30 Hz tick that turns queued human inputs and
 * bot decisions into movement, lag-compensated combat, survival (plates, medkits, Duos DBNO and revives),
 * the storm and loot, then builds one snapshot per human. Deterministic for the same seed and inputs.
 */
import { DEFAULT_ISLAND, createIsland, type Island } from '../../../shared/src/island';
import { generateLoot, type FloorLoot, type LootContainer } from '../../../shared/src/loot';
import { createRng } from '../../../shared/src/rng';
import { WEAPONS, damageAt, type RarityId, type WeaponId } from '../../../shared/src/weapons';
import {
  BTN, DOWNED_SPEED_SCALE, REVIVE_RANGE, TICK_RATE, TICK_SECONDS,
  type Arsenal, type DamageKind, type EntitySnap, type Hitbox, type LobbyConfig, type MatchEvent, type MatchResult,
  type MatchStart, type MoveOptions, type MoveState, type PlayerInput, type Snapshot, type StormPlan, type StormView,
  type Vec3, type Vitals,
} from '../../../shared/src/protocol';
import { createMoveState, eyePosition, stepMove } from '../../../shared/src/movement';
import { buildPropColliders, type PropColliders } from '../../../shared/src/colliders';
import { HEALTH } from '../../../shared/src/rules';
import {
  HitboxHistory, clampViewTick, currentSpread, raycastHitboxes, raycastWorld, shotDirections,
} from '../../../shared/src/combat';
import { BLOOM_MAX, createArsenal, deathDrops, pickUp, reloadProgress, tickArsenal } from '../../../shared/src/arsenal';
import { inStorm, planStorm, stormAt } from '../../../shared/src/storm';
import {
  cancelChannel, createVitals, eliminate, hit, revive, startChannel, stormTick, tickChannel, tickDowned,
} from '../../../shared/src/survival';
import type {
  BotBrain, BotSeenPlayer, BotView, Clock, MatchApi, MatchOptions, MatchOutput, MatchPlayerSpec,
} from '../contracts';
import { LootState } from './lootState';
import { pickTeamSpawns } from './spawns';

// ---------- Tuning ----------
const MAX_INPUTS_PER_TICK = 10;
const MAX_BATCH = 64;
const MAX_QUEUE = 120;
const DISCONNECT_GRACE_TICKS = 60 * TICK_RATE;
const VIEW_RADIUS = 400;
const BOT_SIGHT = 150;
const BOT_LOOT_RADIUS = 60;
const REACH = 2.5;
const HISTORY_TICKS = TICK_RATE + 4;
/** Bots refresh line of sight to each nearby player every this many ticks (staggered). */
const BOT_VIS_EVERY = 3;
const CHANNEL_SPEED = 0.55;
const MAX_PITCH = 1.55;
const VALID_BUTTONS = 0x1fff;
/**
 * Simulated seconds a human may bank for network bursts. Each tick adds TICK_SECONDS; each applied input spends
 * its dt (clipped to what is left), so a client can't run its movement, fire rate or channels faster than real time.
 */
const MAX_INPUT_BUDGET = 0.5;

type Cause = 'weapon' | 'storm' | 'bleed' | 'fall' | 'disconnect';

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
  // internals
  queue: PlayerInput[];
  lastQueued: number;
  /** Seconds of simulation this human may still spend on inputs (see MAX_INPUT_BUDGET). */
  budget: number;
  prevButtons: number;
  fired: boolean;
  disconnectedTick: number;
  downedBy: string | null;
  downedWeapon: WeaponId | null;
  downedCause: 'weapon' | 'storm' | 'fall' | null;
  out: boolean;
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
const copyMove = (m: MoveState): MoveState => ({ ...m, vault: m.vault ? { ...m.vault } : null });
const copyVitals = (v: Vitals): Vitals => ({ ...v, channel: v.channel ? { ...v.channel } : null });

export class Match implements MatchApi {
  readonly id: string;
  readonly island: Island;
  readonly loot: LootState;
  /** Trees, rocks and crates: block movement and shots exactly as client prediction / practice see them. */
  readonly props: PropColliders;
  readonly config: LobbyConfig;
  private readonly seed: number;
  private readonly clock: Clock;
  private readonly rng: () => number;
  private readonly players: MatchPlayer[] = [];
  private readonly humans: MatchPlayer[] = [];
  private readonly bots: MatchPlayer[] = [];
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
  /** Bot line-of-sight cache: [botIndex * n + targetIndex] = 0 unknown, 1 hidden, 2 visible. */
  private readonly vis: Uint8Array;
  private readonly scratchFloor: FloorLoot[] = [];
  private readonly scratchContainers: LootContainer[] = [];

  constructor(opts: MatchOptions) {
    this.id = opts.matchId;
    this.config = opts.config;
    this.seed = opts.seed >>> 0;
    this.clock = opts.clock;
    this.rng = createRng(this.seed ^ 0x9e3779b9);
    // Kestrel Isle is a fixed map (the client builds it once at boot); opts.seed varies spawns, storm and rng only.
    this.island = createIsland({ seed: DEFAULT_ISLAND.seed, size: opts.islandSize ?? DEFAULT_ISLAND.size });
    const layout = generateLoot(this.island);
    this.initialLootCount = layout.floor.length;
    this.loot = new LootState(this.island, layout);
    // Every tree WorldView can show (high quality), so a player never passes through a visible trunk.
    this.props = buildPropColliders(this.island, layout.containers);
    this.stormPlan = planStorm(this.island, opts.seed, opts.config.stormSpeed);
    this.storm = stormAt(this.stormPlan, 0);
    this.specs = opts.players.map(p => ({ ...p }));

    // Teams in first-appearance order.
    for (const spec of opts.players) {
      if (!this.teams.has(spec.team)) { this.teams.set(spec.team, []); this.teamOrder.push(spec.team); }
    }
    const spawns = pickTeamSpawns(this.island, this.teamOrder.map(t => opts.players.filter(p => p.team === t).length), this.rng);
    const teamFill = new Map<number, number>();
    opts.players.forEach((spec, index) => {
      const ti = this.teamOrder.indexOf(spec.team);
      const k = teamFill.get(spec.team) ?? 0;
      teamFill.set(spec.team, k + 1);
      const sp = spawns[ti][k];
      const botSeed = Math.floor(this.rng() * 0xffffffff) >>> 0;
      const p: MatchPlayer = {
        id: spec.id, name: spec.name, team: spec.team, bot: spec.bot, index,
        move: createMoveState(this.island, sp.x, sp.z, sp.yaw),
        vitals: createVitals(),
        arsenal: createArsenal(),
        kills: 0,
        connected: !spec.bot,
        ack: 0,
        brain: spec.bot ? opts.createBot(spec.id, botSeed) : null,
        queue: [], lastQueued: -1, budget: MAX_INPUT_BUDGET / 2, prevButtons: 0, fired: false, disconnectedTick: 0,
        downedBy: null, downedWeapon: null, downedCause: null, out: false, events: [],
      };
      this.players.push(p);
      this.byId.set(p.id, p);
      this.teams.get(p.team)!.push(p);
      if (p.bot) this.bots.push(p);
      else { this.humans.push(p); this.loot.track(p.id); }
    });
    this.vis = new Uint8Array(this.players.length * this.players.length);
    this.history.record(0, this.hitboxes());
  }

  get tick(): number { return this._tick; }
  get finished(): boolean { return this._finished; }

  /** Internal state of a player (read-only use; tests may adjust it to stage situations). */
  inspect(playerId: string): MatchPlayer | undefined { return this.byId.get(playerId); }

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
    this.storm = stormAt(this.stormPlan, time);
    for (const p of this.players) p.fired = false;

    // 1. Inputs.
    for (const p of this.players) {
      if (p.vitals.life === 'dead') {
        if (p.queue.length) { p.ack = p.queue[p.queue.length - 1].seq; p.queue.length = 0; }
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
        const n = Math.min(MAX_INPUTS_PER_TICK, p.queue.length);
        for (let i = 0; i < n; i++) {
          const inp = p.queue[i];
          p.ack = inp.seq;
          if (isDead(p)) continue; // may change mid-batch
          inp.dt = Math.min(inp.dt, p.budget);
          p.budget -= inp.dt;
          this.applyInput(p, inp, clampViewTick(t, inp.viewTick));
        }
        p.queue.splice(0, n);
      }
    }

    // 2. Storm (HP only, alive players outside the safe zone).
    const dps = this.storm.damagePerSecond;
    if (dps > 0) {
      for (const p of this.players) {
        if (p.vitals.life !== 'alive' || !inStorm(this.storm, p.move.x, p.move.z)) continue;
        const kind = stormTick(p.vitals, dps, TICK_SECONDS, this.canBeDowned(p));
        if (kind === 'down') this.onDowned(p, null, null, 'storm');
        else if (kind === 'kill') this.eliminatePlayer(p, 'storm', null, null);
      }
    }

    // 3. Downed bleed-out, stale revives, disconnect timeouts.
    for (const p of this.players) {
      const v = p.vitals;
      if (v.life === 'downed') {
        if (v.revivedBy) {
          const r = this.byId.get(v.revivedBy);
          if (!r || r.vitals.life !== 'alive' || r.vitals.channel?.kind !== 'revive' || r.vitals.channel.targetId !== p.id) v.revivedBy = null;
        }
        if (tickDowned(v, TICK_SECONDS)) this.eliminatePlayer(p, 'bleed', p.downedBy, p.downedWeapon);
      }
      if (!p.bot && !p.connected && v.life !== 'dead' && t - p.disconnectedTick >= DISCONNECT_GRACE_TICKS) {
        this.eliminatePlayer(p, 'disconnect', null, null);
      }
    }

    // 4. History + snapshots.
    this.history.record(t, this.hitboxes());
    let alive = 0;
    for (const p of this.players) if (p.vitals.life !== 'dead') alive++;
    const teamsAlive = this.teamsIn();
    const now = this.clock.now();
    const snapshots: MatchOutput['snapshots'] = [];
    for (const h of this.humans) {
      snapshots.push({ playerId: h.id, snap: this.snapshotFor(h, t, now, alive, teamsAlive) });
      h.events = [];
    }

    // 5. End.
    let results: MatchOutput['results'] = null;
    if (teamsAlive <= 1) {
      this._finished = true;
      for (const team of this.teamOrder) if (!this.placements.has(team)) this.placements.set(team, 1);
      const winTeam = this.teamOrder.find(team => this.placements.get(team) === 1);
      const winners = winTeam === undefined ? [] : this.teams.get(winTeam)!;
      results = this.humans.map(h => ({
        playerId: h.id,
        result: {
          placement: this.placements.get(h.team) ?? 1,
          kills: h.kills,
          winners: winners.map(w => w.id),
          winnerNames: winners.map(w => w.name),
        } satisfies MatchResult,
      }));
    }
    return { snapshots, results };
  }

  // ======================================================================
  // Per-input simulation

  private idleInput(p: MatchPlayer, t: number): PlayerInput {
    return { seq: p.ack, dt: TICK_SECONDS, buttons: 0, yaw: p.move.yaw, pitch: p.move.pitch, slot: p.arsenal.active, viewTick: t };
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

    // --- Channels (alive only) ---
    if (!downed) {
      const ch = v.channel;
      if (ch && ch.kind === 'revive') {
        const target = ch.targetId ? this.byId.get(ch.targetId) : undefined;
        if (!held(BTN.interact) || !target || target.vitals.life !== 'downed' || this.dist2(p, target) > REVIVE_RANGE * REVIVE_RANGE) {
          this.cancelChannelOf(p);
        }
      }
      if (held(BTN.interact) && !v.channel) {
        const target = this.reviveTarget(p);
        if (target) {
          if (startChannel(v, 'revive', target.id) === null) target.vitals.revivedBy = p.id;
        } else if (pressed(BTN.interact)) {
          this.interact(p);
        }
      } else if (pressed(BTN.interact) && v.channel?.kind !== 'revive') {
        this.interact(p);
      }
      if (held(BTN.plate) && !v.channel) {
        const reason = startChannel(v, 'plate');
        if (reason && pressed(BTN.plate)) this.toast(p, reason);
      }
      if (pressed(BTN.medkit) && v.channel?.kind !== 'medkit' && v.channel?.kind !== 'revive') {
        // Only a medkit that can actually start replaces a running plate channel.
        const reason = v.medkits <= 0 ? 'No medkits' : v.hp >= HEALTH.maxHp ? 'Health is full' : null;
        if (reason) this.toast(p, reason);
        else {
          if (v.channel) cancelChannel(v);
          startChannel(v, 'medkit');
        }
      }
      // Plates and medkits put the weapon down: starting one stops a reload (Phase 1 beginChannel).
      if (v.channel && v.channel.kind !== 'revive') p.arsenal.reloading = 0;
      if (v.channel) {
        const ch2 = v.channel;
        const done = tickChannel(v, input.dt);
        if (done === 'revive' && ch2.targetId) {
          const target = this.byId.get(ch2.targetId);
          if (target && target.vitals.life === 'downed') {
            revive(target.vitals);
            target.downedBy = null; target.downedWeapon = null; target.downedCause = null;
            this.broadcast({ type: 'revive', reviver: p.id, target: target.id });
          }
        }
      }
    }

    // --- Movement ---
    const channelling = v.channel !== null;
    const opts: MoveOptions = downed
      ? { ads: false, speedScale: DOWNED_SPEED_SCALE, canSprint: false }
      : { ads: held(BTN.ads), speedScale: channelling ? CHANNEL_SPEED : 1, canSprint: !channelling };
    const { fallDamage } = stepMove(this.island, p.move, input, opts, this.props);
    if (fallDamage > 0 && v.life === 'alive') {
      const kind = stormTick(v, fallDamage, 1, this.canBeDowned(p));
      if (kind === 'down') this.onDowned(p, null, null, 'fall');
      else if (kind === 'kill') { this.eliminatePlayer(p, 'fall', null, null); return; }
      else this.toast(p, `Hard landing: -${Math.round(fallDamage)} HP`);
    }

    // --- Weapons ---
    const a = p.arsenal;
    const bloom = a.bloom;
    const m = p.move;
    const activeBefore = a.active;
    const reloadingBefore = a.reloading > 0;
    // No shooting mid-vault (Phase 1: fire is skipped while player.vaulting). The automatic reload of an
    // empty magazine waits for a plate / medkit channel to finish (main's WeaponSystem rule).
    const healing = v.channel !== null && v.channel.kind !== 'revive';
    const { fired, shots } = tickArsenal(a, input.dt, input, v.life === 'alive' && !m.vault, healing);
    if (v.channel) {
      // Swapping weapons cancels any channel (Phase 1: inv.select clears the channel).
      if (a.active !== activeBefore) this.cancelChannelOf(p);
      else if (v.channel.kind !== 'revive' && a.reloading > 0) {
        // A reload and a heal never run together: a deliberate reload (R, or a fresh trigger pull on an empty
        // magazine) cancels the heal; anything else (a trigger held through the channel) waits.
        if (!reloadingBefore && (pressed(BTN.reload) || pressed(BTN.fire))) this.cancelChannelOf(p);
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
      return !!q && q.team !== p.team && q.vitals.life !== 'dead';
    });
    const victims: MatchPlayer[] = [];
    const dmg: number[] = [];
    const head: boolean[] = [];
    for (let i = 0; i < dirs.length; i++) {
      const dir = dirs[i];
      const world = raycastWorld(this.island, eye, dir, def.maxRange, this.props);
      const range = world ?? def.maxRange;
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
    let kind: DamageKind = hit(victim.vitals, amount, this.canBeDowned(victim));
    if (kind === 'body' && headshot) kind = 'head';
    // Only humans' event buffers are drained (per snapshot); bots would just accumulate these.
    if (!shooter.bot) shooter.events.push({ type: 'hit', target: victim.id, kind, amount });
    if (!victim.bot) victim.events.push({ type: 'damaged', amount, fromX: shooter.move.x, fromZ: shooter.move.z });
    if (kind === 'down') this.onDowned(victim, shooter.id, weapon, 'weapon');
    else if (kind === 'kill') this.eliminatePlayer(victim, 'weapon', shooter.id, weapon);
  }

  private interact(p: MatchPlayer): void {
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
      if (q === p || q.vitals.life !== 'downed' || q.vitals.revivedBy) continue;
      const d = this.dist2(p, q);
      if (d <= bestD) { bestD = d; best = q; }
    }
    return best;
  }

  private cancelChannelOf(p: MatchPlayer): void {
    const ch = p.vitals.channel;
    if (ch?.kind === 'revive' && ch.targetId) {
      const target = this.byId.get(ch.targetId);
      if (target && target.vitals.revivedBy === p.id) target.vitals.revivedBy = null;
    }
    cancelChannel(p.vitals);
  }

  /** Duos only, and only while a teammate is still up (alive, not downed). */
  private canBeDowned(p: MatchPlayer): boolean {
    if (this.config.mode !== 'duos') return false;
    for (const q of this.teams.get(p.team)!) if (q !== p && q.vitals.life === 'alive') return true;
    return false;
  }

  private onDowned(p: MatchPlayer, attacker: string | null, weapon: WeaponId | null, cause: 'weapon' | 'storm' | 'fall'): void {
    p.downedBy = attacker; p.downedWeapon = weapon; p.downedCause = cause;
    this.broadcast({ type: 'down', attacker, victim: p.id });
  }

  private eliminatePlayer(p: MatchPlayer, cause: Cause, killerId: string | null, weapon: WeaponId | null): void {
    if (p.out) return;
    p.out = true;
    if (p.vitals.life !== 'dead') eliminate(p.vitals);
    // Anyone reviving this player stops.
    for (const q of this.teams.get(p.team)!) {
      if (q.vitals.channel?.kind === 'revive' && q.vitals.channel.targetId === p.id) cancelChannel(q.vitals);
    }
    const drops = deathDrops(p.arsenal, p.vitals);
    if (drops.length) this.loot.scatter(drops, p.move.x, p.move.y, p.move.z, this.rng() * Math.PI * 2);
    p.arsenal.slots = [null, null];
    for (const k of Object.keys(p.arsenal.ammo) as (keyof Arsenal['ammo'])[]) p.arsenal.ammo[k] = 0;
    p.vitals.plates = 0; p.vitals.medkits = 0;

    const killer = killerId ? this.byId.get(killerId) : undefined;
    if (killer && killer !== p) killer.kills++;
    if (cause === 'disconnect') this.broadcast({ type: 'toast', text: `${p.name} left the match` });
    else this.broadcast({ type: 'kill', killer: killer && killer !== p ? killer.id : null, victim: p.id, weapon, cause });

    const team = this.teams.get(p.team)!;
    if (!team.some(m => m.vitals.life === 'alive')) {
      for (const m of team) {
        if (m.vitals.life === 'downed') this.eliminatePlayer(m, m.downedCause === 'weapon' || !m.downedCause ? 'bleed' : m.downedCause, m.downedBy, m.downedWeapon);
      }
    }
    if (!this.placements.has(p.team) && !team.some(m => m.vitals.life !== 'dead')) {
      this.placements.set(p.team, this.teamsIn() + 1);
    }
  }

  private teamsIn(): number {
    let n = 0;
    for (const team of this.teamOrder) {
      if (this.teams.get(team)!.some(m => m.vitals.life !== 'dead')) n++;
    }
    return n;
  }

  // ======================================================================
  // Events

  private toast(p: MatchPlayer, text: string): void {
    if (!p.bot) p.events.push({ type: 'toast', text });
  }

  private broadcast(ev: MatchEvent): void {
    for (const h of this.humans) h.events.push(ev);
  }

  /** To humans within view range of `src`, except `skip` (the shooter draws its own tracer). */
  private broadcastNear(ev: MatchEvent, src: MatchPlayer, skip: MatchPlayer | null): void {
    const r2 = VIEW_RADIUS * VIEW_RADIUS;
    for (const h of this.humans) {
      if (h === skip) continue;
      const c = this.viewCenter(h);
      const dx = c.x - src.move.x, dz = c.z - src.move.z;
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
      if (p.vitals.life === 'dead') continue;
      out.push({ id: p.id, x: p.move.x, y: p.move.y, z: p.move.z, crouching: p.move.crouching, downed: p.vitals.life === 'downed' });
    }
    return out;
  }

  private spectatingTarget(h: MatchPlayer): MatchPlayer | null {
    if (h.vitals.life !== 'dead') return null;
    const team = this.teams.get(h.team)!;
    return team.find(m => m !== h && m.vitals.life === 'alive') ?? team.find(m => m !== h && m.vitals.life === 'downed') ?? null;
  }

  private viewCenter(h: MatchPlayer): MoveState {
    return (this.spectatingTarget(h) ?? h).move;
  }

  private snapshotFor(h: MatchPlayer, t: number, now: number, alive: number, teamsAlive: number): Snapshot {
    const spec = this.spectatingTarget(h);
    const c = (spec ?? h).move;
    const r2 = VIEW_RADIUS * VIEW_RADIUS;
    const entities: EntitySnap[] = [];
    for (const q of this.players) {
      if (q === h) continue;
      const mate = q.team === h.team;
      if (!mate) {
        if (q.vitals.life === 'dead') continue;
        const dx = q.move.x - c.x, dz = q.move.z - c.z;
        if (dx * dx + dz * dz > r2) continue;
      }
      const slot = q.arsenal.slots[q.arsenal.active];
      entities.push({
        id: q.id, name: q.name, team: q.team,
        x: q.move.x, y: q.move.y, z: q.move.z, yaw: q.move.yaw, pitch: q.move.pitch,
        crouching: q.move.crouching, life: q.vitals.life,
        weapon: slot?.weapon ?? null, rarity: slot?.rarity ?? null,
        fired: q.fired,
        hp: mate ? q.vitals.hp : null, armor: mate ? q.vitals.armor : null, downedHp: mate ? q.vitals.downedHp : null,
      });
    }
    const a = h.arsenal;
    const delta = this.loot.take(h.id);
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
        spectating: spec?.id ?? null,
      },
      entities,
      storm: this.storm,
      alive,
      teamsAlive,
      lootAdded: delta.added,
      lootRemoved: delta.removed,
      containersOpened: delta.opened,
      events: h.events,
    };
  }

  private botView(p: MatchPlayer, t: number, time: number): BotView {
    const n = this.players.length;
    const m = p.move;
    const eye = eyePosition(m);
    const players: BotSeenPlayer[] = [];
    const refresh = (t + p.index) % BOT_VIS_EVERY === 0;
    const r2 = BOT_SIGHT * BOT_SIGHT;
    for (const q of this.players) {
      if (q === p || q.vitals.life === 'dead') continue;
      const d2 = this.dist2(p, q);
      if (d2 > r2) continue;
      const slot = p.index * n + q.index;
      if (refresh || this.vis[slot] === 0) {
        const tx = q.move.x - eye.x, ty = q.move.y + q.move.eyeHeight * 0.8 - eye.y, tz = q.move.z - eye.z;
        const dist = Math.hypot(tx, ty, tz);
        let visible = true;
        if (dist > 0.5) {
          const dir = { x: tx / dist, y: ty / dist, z: tz / dist };
          const w = raycastWorld(this.island, eye, dir, dist, this.props);
          visible = w === null || w >= dist - 0.3;
        }
        this.vis[slot] = visible ? 2 : 1;
      }
      players.push({ id: q.id, team: q.team, x: q.move.x, y: q.move.y, z: q.move.z, life: q.vitals.life as 'alive' | 'downed', visible: this.vis[slot] === 2 });
    }
    const downedTeammates: string[] = [];
    for (const q of this.teams.get(p.team)!) {
      if (q !== p && q.vitals.life === 'downed' && this.dist2(p, q) <= BOT_LOOT_RADIUS * BOT_LOOT_RADIUS) downedTeammates.push(q.id);
    }
    const a = p.arsenal;
    const active = a.slots[a.active];
    return {
      tick: t,
      time,
      dt: TICK_SECONDS,
      island: this.island,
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
      loot: this.loot.floorNear(m.x, m.z, BOT_LOOT_RADIUS),
      containers: this.loot.containersNear(m.x, m.z, BOT_LOOT_RADIUS),
      storm: this.storm,
      downedTeammates,
    };
  }
}
