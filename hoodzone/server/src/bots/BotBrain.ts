/**
 * Bot brain: BotView → PlayerInput, deterministic per seed (all randomness from createRng(seed)).
 *
 * State machine (re-evaluated every tick, highest priority first):
 *   dead       → idle input.
 *   plane      → aboard the plane: pick a POI near the route (randomised per bot), jump when the plane is
 *                about closest to it (with jitter).
 *   skydive    → freefall / parachute: steer toward the drop POI, dive when roughly above it, let the chute
 *                auto-deploy; then loot that POI first.
 *   duel       → in the Gulag arena: no loot or storm logic; fight the opponent when visible, else close in.
 *   downed     → crawl toward the nearest standing teammate, else away from the nearest enemy, else straight on.
 *   fight      → a visible enemy (other team) the bot is aware of is within weapon range. Awareness needs line
 *                of sight plus one of: inside the ~130° view cone, within earshot (20 m), the bot took damage
 *                in the last 2.5 s (the damage indicator), or it is the target already being tracked.
 *                During the reaction time (≈250–600 ms, shorter with skill) the bot carries on with what it
 *                was doing; then it turns toward the target with an aim error that shrinks with time on
 *                target to a per-bot residual wobble (gaussian, worse at range and while moving),
 *                ADS at range, fires bursts (auto) or paced presses (semi/pump/bolt, released between
 *                presses), strafes, sometimes crouch-peeks, heads for cover when hurt, reloads when dry.
 *                Alive enemies are preferred; a downed enemy is finished off when no one else is visible.
 *                The current target is kept unless another is much closer (no reaction reset ping-pong).
 *                Never fires with a teammate in the line of fire.
 *   storm      → outside the current safe zone: sprint toward the next centre (still shooting back).
 *   revive     → a downed teammate within 60 m: walk next to them and use a medkit on them, or hold interact without one.
 *   sustain    → no enemy seen for 3 s: medkit when hp < 60, plate when armor < 150 (buttons held).
 *                Reload when the mag is low and nothing is around.
 *   rotate     → outside the next circle (with margin), or the shrink is nearly done: path to the next centre.
 *   loot       → the most wanted floor item / unopened container nearby: walk up, look at it, press interact
 *                within ~2 m (blacklisted after a few failed tries).
 *   travel     → head to a chosen POI (weighted toward nearer, richer ones inside the next circle).
 *   wander     → visit buildings of the POI one after another, then pick a new POI.
 *
 * Movement: samples ahead and sidesteps around tall buildings, the sea and the island edge (the river is
 * swum across); jumps when stuck for 1 s and picks a detour waypoint after 2 s without progress.
 * Whatever the state, a bot that has stayed on one spot for a few seconds without a reason (healing, reviving)
 * gives up its goal and walks off in the clearest direction (`keepMoving`).
 * Uses only BotView data and island queries; does not touch the match.
 */
import type { Building, Poi } from '../../../shared/src/island';
import { islandSolids } from '../../../shared/src/solids';
import { BTN, REVIVE_RANGE, type PlayerInput } from '../../../shared/src/protocol';
import { createRng } from '../../../shared/src/rng';
import { HEALTH } from '../../../shared/src/rules';
import { fireIntervalSeconds, magazineSize, WEAPONS, type RarityId, type WeaponDef, type WeaponId } from '../../../shared/src/weapons';
import type { BotBrain, BotSeenPlayer, BotView } from '../contracts';
import {
  angleDiff, blockedAt, clampToIsland, cornerAround, coverSpot, DEG, gaussian, moveButtons, nearestBuilding, pitchTo, steer,
  turnToward, wrapAngle, yawDir, yawTo,
} from './geom';
import { interiorStep, structureAt } from './interior';
import { lootDesire, upgradeSlot, weaponValue } from './lootValue';

export type BotState = 'dead' | 'downed' | 'plane' | 'skydive' | 'duel' | 'fight' | 'storm' | 'revive' | 'rotate' | 'loot' | 'travel' | 'wander';

export interface BotDebug {
  state: BotState;
  skill: number;
  poi: string | null;
  goal: { x: number; z: number } | null;
  targetId: string | null;
}

export interface DebuggableBotBrain extends BotBrain {
  debug(): BotDebug;
}

const EDGE = 14;
/** Edge margin inside the Gulag arena (its walls do the blocking). */
const ARENA_EDGE = 2;
/** Half-angle of the view cone in which a bot notices players (≈130° total, like a first-person camera). */
const VIEW_HALF_ANGLE = 65 * DEG;
/** Players this close are noticed in any direction (footsteps, gunfire). */
const HEARING_RANGE = 20;
/** After taking damage, every visible enemy counts as noticed for this long (stand-in for the damage indicator). */
const HURT_AWARE_SECONDS = 2.5;
/** Standing within STILL_RADIUS of one spot for this long without a reason means the bot is stuck. */
const STILL_SECONDS = 3.5;
const STILL_RADIUS = 1.2;
/** Clearest walk (m) looked for when moving off a stuck spot. */
const ESCAPE_REACH = 5;
const MOVE_BUTTONS = BTN.forward | BTN.back | BTN.left | BTN.right;
const PREFERRED_RANGE: Record<WeaponDef['class'], number> = {
  shotgun: 6, smg: 12, pistol: 14, revolver: 16, rifle: 25, marksman: 50, sniper: 80,
};

interface LootTarget { key: string; kind: 'floor' | 'container'; id: number; x: number; y: number; z: number; since: number; nearSince: number | null; slot: 0 | 1 | null }

class Bot implements DebuggableBotBrain {
  readonly id: string;
  private readonly rng: () => number;
  private readonly skill: number;
  private seq = 0;
  private slot: 0 | 1 = 0;
  private slotChangedAt = -Infinity;
  private dryUntil: [number, number] = [-Infinity, -Infinity];
  private yaw = NaN;
  private pitch = 0;
  private state: BotState = 'travel';
  private t = 0;
  private dt = 1 / 30;
  private edge = EDGE;

  // Drop
  private dropPoi: Poi | null = null;
  private jumpAt = Infinity;

  // Navigation
  private poi: Poi | null = null;
  /** `y` set: a spot on some floor of a building. */
  private wanderGoal: { x: number; y?: number; z: number; until: number } | null = null;
  private visits = 0;
  private visitsWanted = 3;
  private goal: { x: number; z: number } | null = null;
  private checkX = NaN;
  private checkZ = NaN;
  private checkT = 0;
  private lastJump = -Infinity;
  private jumpUntil = -Infinity;
  private detour: { x: number; z: number; until: number } | null = null;
  private prefer: 1 | -1 = 1;
  private still: { x: number; z: number; t: number } | null = null;
  private escape: { yaw: number; until: number } | null = null;
  /** Heading a downed bot with no one to crawl to or from keeps to. */
  private crawlYaw: number | null = null;

  // Loot
  private lootTarget: LootTarget | null = null;
  /** The last loot target dropped by a state change, so re-picking it keeps its timers (no endless retries). */
  private lootMemory: LootTarget | null = null;
  private prevSlots: [{ weapon: WeaponId; rarity: RarityId } | null, { weapon: WeaponId; rarity: RarityId } | null] = [null, null];
  private lootMemoryAt = -Infinity;
  private rotating = false;
  private urgentRotation = false;
  private blacklist = new Map<string, number>();
  private interactToggle = false;

  // Combat
  private targetId: string | null = null;
  private lastTargetSeen = -Infinity;
  private seenSince = 0;
  private reaction = 0.4;
  private engaged = false;
  private engagedSince = 0;
  private err0Yaw = 0;
  private err0Pitch = 0;
  private lastThreat = -Infinity;
  private burstUntil = -Infinity;
  private pauseUntil = -Infinity;
  private nextShotAt = -Infinity;
  private firedLast = false;
  private strafeDir = 0;
  private strafeUntil = -Infinity;
  private crouchUntil = -Infinity;
  private nextCrouchRoll = 0;
  private reloadToggle = false;
  private lastReloadPress = -Infinity;
  private driftYaw = 0;
  private driftPitch = 0;
  private driftUntil = -Infinity;
  private lastHealth = NaN;
  private lastKnown: { x: number; y: number; z: number; t: number } | null = null;
  private poiRetryAt = -Infinity;
  private lastHurt = -Infinity;

  constructor(id: string, seed: number, skill?: number) {
    this.id = id;
    this.rng = createRng(seed ^ 0x5bd1e995);
    const s = skill ?? 0.35 + this.rng() * 0.5;
    this.skill = Number.isFinite(s) ? Math.min(1, Math.max(0, s)) : 0.5;
    this.prefer = this.rng() < 0.5 ? 1 : -1;
  }

  debug(): BotDebug {
    return {
      state: this.state, skill: this.skill, poi: this.poi?.id ?? null,
      goal: this.goal ? { ...this.goal } : null, targetId: this.targetId,
    };
  }

  private rand(lo: number, hi: number): number { return lo + (hi - lo) * this.rng(); }

  think(view: BotView): PlayerInput {
    this.t = view.time;
    this.dt = Number.isFinite(view.dt) && view.dt > 0 ? view.dt : 1 / 30;
    const m = view.self.move;
    if (!Number.isFinite(this.yaw)) this.yaw = Number.isFinite(m.yaw) ? wrapAngle(m.yaw) : 0;
    let buttons = 0;
    this.goal = null;

    this.edge = view.zone === 'gulag' ? ARENA_EDGE : EDGE;
    const v = view.self.vitals;
    const health = v.life === 'downed' ? v.downedHp : v.hp + v.armor;
    if (health < this.lastHealth - 0.5) this.lastHurt = this.t;
    this.lastHealth = health;

    const life = view.self.vitals.life;
    if (life === 'dead') {
      this.state = 'dead';
    } else if (m.air === 'plane') {
      this.state = 'plane';
      buttons = this.ridePlane(view);
    } else if (m.air === 'freefall' || m.air === 'parachute') {
      this.state = 'skydive';
      buttons = this.skydive(view);
    } else if (view.zone === 'gulag') {
      this.state = 'duel';
      buttons = this.duel(view);
    } else if (life === 'downed') {
      this.state = 'downed';
      buttons = this.downed(view);
    } else {
      buttons = this.alive(view);
    }
    if (life !== 'downed') this.crawlYaw = null;
    buttons = this.keepMoving(view, buttons);

    if (!Number.isFinite(this.yaw)) this.yaw = 0;
    if (!Number.isFinite(this.pitch)) this.pitch = 0;
    this.pitch = Math.max(-89 * DEG, Math.min(89 * DEG, this.pitch));
    return {
      seq: ++this.seq,
      dt: view.dt,
      buttons,
      yaw: this.yaw,
      pitch: this.pitch,
      slot: this.slot,
      viewTick: view.tick,
    };
  }

  // ---------------------------------------------------------------- drop
  /**
   * Aboard the plane: pick a POI near the route (weighted toward close, richer ones, randomised per team) and
   * jump around the moment the plane passes closest to it, with a little jitter so bots don't all leave together.
   * Teammates make the same pick (the choice is seeded by team and route), so a Duos squad lands together and
   * can revive each other, as squads did with the Phase 2 ground spawns.
   */
  private ridePlane(view: BotView): number {
    const plane = view.plane;
    if (!plane) return 0;
    const r = plane.route;
    if (!this.dropPoi) {
      const dx = r.bx - r.ax, dz = r.bz - r.az;
      const len = Math.hypot(dx, dz) || 1;
      const ux = dx / len, uz = dz / len;
      const pois = view.island.pois;
      const cand = pois.map(p => {
        const along = (p.x - r.ax) * ux + (p.z - r.az) * uz;
        const off = Math.abs((p.x - r.ax) * -uz + (p.z - r.az) * ux);
        const tClosest = along / r.speed;
        const ok = tClosest > r.doorsOpen && tClosest < r.ejectAt + 4;
        return { p, tClosest, w: ok ? Math.exp(-off / 160) * (1 + 0.4 * p.lootTier) : 0 };
      });
      const total = cand.reduce((a, c) => a + c.w, 0);
      let pick = cand.find(c => c.w > 0) ?? null;
      const teamRng = createRng((Math.imul(view.self.team + 1, 0x9e3779b1) ^ Math.round(r.ax * 7 + r.bz * 13)) >>> 0);
      const teamJitter = -1.5 + 3 * teamRng();
      if (total > 0) {
        let x = teamRng() * total;
        for (const c of cand) { x -= c.w; if (x <= 0 && c.w > 0) { pick = c; break; } }
      }
      if (pick) {
        this.dropPoi = pick.p;
        this.jumpAt = Math.min(r.ejectAt - 0.2, Math.max(r.doorsOpen + 0.2, pick.tClosest - 4 + teamJitter + this.rand(-0.3, 0.3)));
      } else {
        this.jumpAt = r.doorsOpen + this.rand(0.5, Math.max(0.6, r.ejectAt - r.doorsOpen - 0.5));
      }
      // After landing, loot the drop POI first.
      if (this.dropPoi) { this.poi = this.dropPoi; this.visits = 0; this.visitsWanted = 3 + Math.floor(this.rng() * 4); }
    }
    // Look along the route; jump once (a single press so the chute isn't opened straight away).
    this.yaw = turnToward(this.yaw, r.yaw, 180 * DEG * this.dt);
    this.pitch = -0.2;
    return plane.t >= this.jumpAt && plane.t >= r.doorsOpen ? BTN.jump : 0;
  }

  /** Freefall / parachute: steer toward the drop target, dive when roughly above it; the chute opens by itself. */
  private skydive(view: BotView): number {
    const m = view.self.move;
    const target = this.dropPoi ?? this.poi ?? this.choosePoi(view);
    if (!target) { this.pitch = -0.6; return 0; }
    const d = Math.hypot(target.x - m.x, target.z - m.z);
    this.yaw = turnToward(this.yaw, yawTo(m.x, m.z, target.x, target.z), 240 * DEG * this.dt);
    if (m.air === 'freefall') {
      // Far: glide (level-ish); close: dive straight down.
      this.pitch = d > 90 ? -0.25 : d > 40 ? -0.8 : -1.45;
      return d > 25 ? BTN.forward : 0;
    }
    this.pitch = -0.35;
    return d > 4 ? BTN.forward : 0;
  }

  // ---------------------------------------------------------------- gulag
  /** 1v1 in the arena: no loot, no storm; fight when the opponent is in sight, else push toward them around cover. */
  private duel(view: BotView): number {
    const self = view.self, m = self.move;
    if (self.vitals.life !== 'alive') return 0;
    this.lootTarget = null;
    this.manageSlots(view);
    const foes = view.players.filter(p => p.team !== self.team && p.life === 'alive');
    const seen = foes.filter(p => p.visible);
    const target = seen.length ? nearest(seen, m.x, m.z) : null;
    this.trackTarget(target);
    const weapon = self.weapon ? WEAPONS[self.weapon] : null;
    if (target && weapon) {
      if (self.ammoInMag > 0 || self.reserve > 0) {
        return this.fight(view, target, weapon, Math.hypot(target.x - m.x, target.z - m.z), false);
      }
    }
    this.engaged = false;
    let buttons = 0;
    if (weapon && self.reserve > 0 && self.ammoInMag < magazineSize(weapon, self.rarity ?? 'worn') * 0.5 && this.t - this.lastReloadPress > 1.5) {
      buttons |= BTN.reload;
      this.lastReloadPress = this.t;
    }
    if (!foes.length) { this.resetProgress(view); return buttons; }
    const f = nearest(foes, m.x, m.z);
    return buttons | this.navigate(view, f.x, f.z, false);
  }

  // ---------------------------------------------------------------- downed
  private downed(view: BotView): number {
    const m = view.self.move, v = view.self.vitals;
    this.resetCombat();
    // One try at a medkit (pressed on alternate ticks: the match acts on the press, not the hold).
    const heal = v.medkits > 0 && !v.selfReviveUsed && !v.channel && !v.revivedBy && view.tick % 2 === 0 ? BTN.medkit : 0;
    const mates = view.players.filter(p => p.team === view.self.team && p.life === 'alive');
    let goal: { x: number; z: number } | null = null;
    if (mates.length) {
      const mate = nearest(mates, m.x, m.z);
      if (Math.hypot(mate.x - m.x, mate.z - m.z) > 1.5) goal = { x: mate.x, z: mate.z };
    } else if (!v.channel && !v.revivedBy) {
      // Only enemies the bot can actually see: a downed player has no wallhack either.
      const foes = view.players.filter(p => p.team !== view.self.team && p.life === 'alive' && p.visible);
      if (foes.length) {
        const f = nearest(foes, m.x, m.z);
        const away = yawTo(f.x, f.z, m.x, m.z);
        const d = yawDir(away);
        goal = { x: m.x + d.x * 10, z: m.z + d.z * 10 };
        this.crawlYaw = away;
      } else {
        // Nobody around: keep crawling one way rather than lie still.
        this.crawlYaw ??= this.rng() * Math.PI * 2;
        const d = yawDir(this.crawlYaw);
        goal = { x: m.x + d.x * 10, z: m.z + d.z * 10 };
      }
    }
    if (!goal) { this.resetProgress(view); return heal; }
    return heal | this.navigate(view, goal.x, goal.z, false);
  }

  // ---------------------------------------------------------------- alive
  private alive(view: BotView): number {
    const self = view.self, m = self.move, storm = view.storm;
    this.expireBlacklist();
    this.syncSlots(view);
    this.manageSlots(view);

    const enemies = view.players.filter(p => p.team !== self.team && this.notices(p, m.x, m.z));
    const aliveEnemies = enemies.filter(p => p.life === 'alive');
    if (aliveEnemies.length) this.lastThreat = this.t;
    const target = this.chooseTarget(aliveEnemies.length ? aliveEnemies : enemies, m.x, m.z);
    this.trackTarget(target);
    // Still reacting: carry on as before (no freeze, no turning toward someone not yet registered).
    const reacting = target !== null && this.t - this.seenSince < this.reaction;

    const distCur = Math.hypot(m.x - storm.x, m.z - storm.z);
    const inStorm = storm.radius > 0 && distCur > storm.radius;
    const safe = this.t - this.lastThreat >= 3 && !inStorm;
    const channel = self.vitals.channel;

    // --- Rotation need (decided first: it also steers fights)
    const distNext = Math.hypot(m.x - storm.nextX, m.z - storm.nextZ);
    const margin = Math.min(15, storm.nextRadius * 0.15);
    // Hysteresis: once rotating, keep going until well inside. Without it a bot sitting on the margin flipped
    // between rotate and loot every tick (opposite headings) and stood still for 15+ s.
    const deeper = this.rotating ? 8 : 0;
    const outsideNext = distNext > storm.nextRadius - margin - deeper;
    // Getting out of a building (stairs, doors) takes a while: leave earlier from indoors.
    const travel = Math.max(0, distNext - storm.nextRadius + margin) / 6 + (structureAt(view.island, m.x, m.z) ? 12 : 0);
    const closingSoon = storm.closing && storm.phaseRemaining < 15 && distNext > storm.nextRadius * (this.rotating ? 0.6 : 0.7);
    const urgent = closingSoon || (outsideNext && (this.urgentRotation || storm.closing || storm.phaseRemaining < travel + 25));
    const rotate = outsideNext || closingSoon;
    this.rotating = rotate;
    this.urgentRotation = rotate && urgent;

    // --- Fight
    const weapon = self.weapon ? WEAPONS[self.weapon] : null;
    const hasAmmo = self.ammoInMag > 0 || self.reserve > 0;
    if (target && weapon && hasAmmo && !reacting) {
      const d = Math.hypot(target.x - m.x, target.z - m.z);
      if (d <= Math.min(weapon.maxRange, 150)) {
        this.state = 'fight';
        return this.fight(view, target, weapon, d, inStorm || urgent);
      }
    }
    this.engaged = false;

    let buttons = 0;
    // Sustain: held buttons while safe (movement continues, without sprint).
    let channelling = false;
    if (safe || channel) {
      if (self.vitals.hp < 60 && self.vitals.medkits > 0 && safe && (!channel || channel.kind === 'medkit')) {
        buttons |= BTN.medkit; channelling = true;
      } else if (self.vitals.armor < HEALTH.plateSlots * HEALTH.plateArmor && self.vitals.plates > 0 && safe && (!channel || channel.kind === 'plate')) {
        buttons |= BTN.plate; channelling = true;
      }
    }
    // Out-of-combat reload (a single press every so often; not while channelling).
    if (!channelling && !channel && weapon && self.reserve > 0 && this.t - this.lastThreat > 2 &&
      self.ammoInMag < magazineSize(weapon, self.rarity ?? 'worn') * 0.7 && this.t - this.lastReloadPress > 1.5) {
      buttons |= BTN.reload;
      this.lastReloadPress = this.t;
    }

    // --- Storm
    if (inStorm) {
      this.state = 'storm';
      this.dropLoot();
      const g = this.pointToward(m.x, m.z, storm.nextX, storm.nextZ, storm.nextRadius * 0.4);
      return buttons | this.navigate(view, g.x, g.z, !channelling);
    }

    // --- Revive
    const downedMate = this.downedMate(view);
    if (downedMate && (!channel || channel.targetId)) {
      this.state = 'revive';
      const d = Math.hypot(downedMate.x - m.x, downedMate.z - m.z);
      if (d <= REVIVE_RANGE - 0.6 && Math.abs(downedMate.y - m.y) < 1.5) {
        this.resetProgress(view);
        this.lookAt(view, downedMate.x, downedMate.y + 0.3, downedMate.z, 720);
        const rest = buttons & ~(BTN.plate | BTN.medkit);
        if (channel?.kind === 'medkit-revive') return rest;
        if (self.vitals.medkits > 0) return view.tick % 2 === 0 ? rest | BTN.medkit : rest;
        return rest | BTN.interact;
      }
      return (buttons & ~(BTN.plate | BTN.medkit)) | this.navigate(view, downedMate.x, downedMate.z, true, downedMate.y);
    }

    // --- Loot (skipped when the rotation is urgent; only nearby while rotating)
    if (!urgent && !channelling) {
      const loot = this.pickLoot(view, rotate ? 20 : 45, storm);
      if (loot) {
        this.state = 'loot';
        return buttons | this.goLoot(view, loot);
      }
    } else if (urgent) {
      this.dropLoot();
    }

    if (rotate) {
      this.state = 'rotate';
      const g = this.pointToward(m.x, m.z, storm.nextX, storm.nextZ, storm.nextRadius * 0.5);
      return buttons | this.navigate(view, g.x, g.z, urgent && !channelling);
    }

    // --- Approach a visible enemy we can't reach yet, or where one was last seen (a few seconds' memory, so
    // losing sight behind a ridge doesn't flip the bot between chasing and wandering the other way).
    if (target && target.life === 'alive' && !reacting) this.lastKnown = { x: target.x, y: target.y, z: target.z, t: this.t };
    const chase = target && target.life === 'alive' && !reacting ? target
      : this.lastKnown && this.t - this.lastKnown.t < 6 ? this.lastKnown : null;
    if (chase && weapon && hasAmmo && !channelling) {
      const d = Math.hypot(chase.x - m.x, chase.z - m.z);
      if (chase !== target && d < 4) this.lastKnown = null;
      else if (d < 140) {
        this.state = 'travel';
        return buttons | this.navigate(view, chase.x, chase.z, true, chase.y);
      }
    }

    // --- Travel / wander
    return buttons | this.travel(view, !channelling);
  }

  // ---------------------------------------------------------------- combat
  /** Would a player in this seat notice `p` this tick? Needs line of sight, plus view cone, earshot, damage or tracking. */
  private notices(p: BotSeenPlayer, x: number, z: number): boolean {
    if (!p.visible) return false;
    if (p.id === this.targetId && this.t - this.lastTargetSeen < 1.5) return true;
    if (this.t - this.lastHurt < HURT_AWARE_SECONDS) return true;
    const dx = p.x - x, dz = p.z - z;
    if (dx * dx + dz * dz <= HEARING_RANGE * HEARING_RANGE) return true;
    return Math.abs(angleDiff(this.yaw, yawTo(x, z, p.x, p.z))) <= VIEW_HALF_ANGLE;
  }

  /** Nearest candidate, but keep the current target unless another one is much closer. */
  private chooseTarget(list: BotSeenPlayer[], x: number, z: number): BotSeenPlayer | null {
    if (!list.length) return null;
    const best = nearest(list, x, z);
    if (this.targetId === null || best.id === this.targetId) return best;
    const cur = list.find(p => p.id === this.targetId);
    if (!cur) return best;
    const dCur = Math.hypot(cur.x - x, cur.z - z), dBest = Math.hypot(best.x - x, best.z - z);
    return dBest < dCur * 0.6 - 2 ? best : cur;
  }

  private trackTarget(target: BotSeenPlayer | null): void {
    if (target) {
      if (target.id !== this.targetId) {
        const quickSwitch = this.targetId !== null && this.t - this.lastTargetSeen < 1;
        this.seenSince = this.t;
        this.reaction = quickSwitch
          ? 0.25
          : Math.min(0.65, Math.max(0.25, 0.6 - 0.35 * this.skill + this.rand(-0.05, 0.05)));
        this.engaged = false;
        this.targetId = target.id;
      }
      this.lastTargetSeen = this.t;
    } else if (this.targetId !== null && this.t - this.lastTargetSeen > 1.5) {
      this.resetCombat();
    }
  }

  private resetCombat(): void {
    this.targetId = null;
    this.engaged = false;
    this.firedLast = false;
  }

  /** `rotateNow`: in the storm, or the rotation is urgent: keep shooting but move toward the next circle. */
  private fight(view: BotView, target: BotSeenPlayer, weapon: WeaponDef, d: number, rotateNow: boolean): number {
    const self = view.self, m = self.move;
    let buttons = 0;
    this.dropLoot();

    const eyeY = m.y + (Number.isFinite(m.eyeHeight) ? m.eyeHeight : 1.65);
    const aimY = target.y + (target.life === 'downed' ? 0.35 : 1.25);
    const idealYaw = yawTo(m.x, m.z, target.x, target.z);
    const idealPitch = pitchTo(eyeY, aimY, d);
    const moving = Math.hypot(m.vx, m.vz) > 1;
    const scale = Math.min(4, (1 + d / 40) * (moving ? 1.5 : 1) * (1.4 - 0.8 * this.skill));
    if (!this.engaged) {
      this.engaged = true;
      this.engagedSince = this.t;
      this.err0Yaw = gaussian(this.rng) * 4 * DEG * scale;
      this.err0Pitch = gaussian(this.rng) * 2.5 * DEG * scale;
    }
    const tOn = this.t - this.engagedSince;
    const settle = 0.9 - 0.5 * this.skill;
    const decay = Math.exp(-tOn / settle);
    // Residual wobble that never settles (no laser aim): re-rolled every 0.3–0.7 s, smaller with skill.
    if (this.t >= this.driftUntil) {
      const sd = (0.35 + 0.75 * (1 - this.skill)) * DEG * scale;
      this.driftYaw = gaussian(this.rng) * sd;
      this.driftPitch = gaussian(this.rng) * sd * 0.6;
      this.driftUntil = this.t + this.rand(0.3, 0.7);
    }
    const jitter = 0.25 * DEG * scale;
    const wantYaw = idealYaw + this.err0Yaw * decay + this.driftYaw + gaussian(this.rng) * jitter;
    const wantPitch = idealPitch + this.err0Pitch * decay + this.driftPitch + gaussian(this.rng) * jitter * 0.6;
    const turnRate = (420 + 480 * this.skill) * DEG * this.dt;
    this.yaw = turnToward(this.yaw, wantYaw, turnRate);
    this.pitch = this.pitch + Math.max(-turnRate, Math.min(turnRate, wantPitch - this.pitch));
    const onTarget = Math.abs(angleDiff(this.yaw, wantYaw)) < 3 * DEG;

    // Teammate in the line of fire?
    const blocked = view.players.some(p => {
      if (p.team !== self.team || p.id === self.id) return false;
      const pd = Math.hypot(p.x - m.x, p.z - m.z);
      if (pd > d + 1) return false;
      const off = Math.abs(angleDiff(yawTo(m.x, m.z, p.x, p.z), this.yaw));
      return off < Math.atan2(1.0, Math.max(0.5, pd)) + 1 * DEG;
    });

    // Fire
    if (self.ammoInMag <= 0) {
      this.firedLast = false;
      if (self.reserve > 0) {
        this.reloadToggle = !this.reloadToggle;
        if (this.reloadToggle) buttons |= BTN.reload;
      }
    } else if (onTarget && !blocked) {
      if (weapon.mode === 'auto') {
        const far = d > 40;
        if (this.t >= this.pauseUntil) {
          this.burstUntil = this.t + this.rand(0.2, 0.5) * (far ? 0.6 : 1);
          this.pauseUntil = this.burstUntil + this.rand(0.12, 0.3) * (far ? 1.8 : 1);
        }
        if (this.t < this.burstUntil) buttons |= BTN.fire;
      } else if (this.firedLast) {
        this.firedLast = false; // release between presses
      } else if (this.t >= this.nextShotAt) {
        buttons |= BTN.fire;
        this.firedLast = true;
        const interval = fireIntervalSeconds(weapon);
        this.nextShotAt = this.t + (weapon.mode === 'semi'
          ? Math.max(interval, this.rand(0.14, 0.3) * (1.25 - 0.4 * this.skill) * (d > 40 ? 1.5 : 1))
          : interval + this.rand(0.05, 0.2));
      }
    } else {
      this.firedLast = false;
    }

    // ADS at range
    const ads = weapon.class !== 'shotgun' && (d > 22 || ((weapon.class === 'sniper' || weapon.class === 'marksman') && d > 12));
    if (ads) buttons |= BTN.ads;

    // Movement
    const hurt = self.vitals.hp < 50 && self.vitals.hp + self.vitals.armor < 80;
    let moveYaw: number | null = null;
    const indoors = structureAt(view.island, m.x, m.z, 0.4) !== null;
    if (rotateNow) {
      const step = indoors ? interiorStep(view.island, m.x, m.y, m.z, view.storm.nextX, undefined, view.storm.nextZ) : null;
      if (step) {
        buttons |= moveButtons(this.yaw, yawTo(m.x, m.z, step.at.x, step.at.z));
        if (this.watchProgress(view, false)) buttons |= BTN.jump;
        return buttons;
      }
      moveYaw = yawTo(m.x, m.z, view.storm.nextX, view.storm.nextZ);
    } else if (hurt && target.life === 'alive' && !indoors) {
      const b = nearestBuilding(view.island, m.x, m.z, 30);
      if (b) {
        const c = coverSpot(b, target.x, target.z);
        if (Math.hypot(c.x - m.x, c.z - m.z) > 1.2) moveYaw = yawTo(m.x, m.z, c.x, c.z);
      }
    }
    if (moveYaw !== null) {
      const head = steer(view.island, m.x, m.z, m.y, moveYaw, this.edge, this.prefer);
      buttons |= moveButtons(this.yaw, head);
      this.watchProgress(view, true);
      return buttons;
    }

    // Strafe / range keeping / crouch-peek
    if (this.t >= this.strafeUntil) {
      const r = this.rng();
      this.strafeDir = r < 0.42 ? -1 : r < 0.84 ? 1 : 0;
      this.strafeUntil = this.t + this.rand(0.35, 1.1);
    }
    if (this.t >= this.nextCrouchRoll) {
      this.nextCrouchRoll = this.t + this.rand(1.2, 2.5);
      if (this.rng() < 0.15 + 0.3 * this.skill) this.crouchUntil = this.t + this.rand(0.4, 0.9);
    }
    const crouched = this.t < this.crouchUntil;
    if (crouched) buttons |= BTN.crouch;
    const pref = target.life === 'downed' ? 4 : PREFERRED_RANGE[weapon.class];
    let fwd = 0;
    if (d > pref * 1.6) fwd = 1;
    else if (d < pref * 0.4 && weapon.class !== 'shotgun') fwd = -1;
    let side = crouched ? 0 : this.strafeDir;
    if (side !== 0) {
      const sideYaw = this.yaw + side * Math.PI / 2;
      const sd = yawDir(sideYaw);
      if (this.fightBlocked(view, m.x + sd.x * 1.5, m.z + sd.z * 1.5)) {
        side = -side;
        // Walled in on both sides: stop flipping left and right on the spot.
        if (this.fightBlocked(view, m.x - sd.x * 1.5, m.z - sd.z * 1.5)) side = 0;
        this.strafeDir = side;
      }
    }
    if (fwd !== 0) {
      const fd = yawDir(this.yaw + (fwd < 0 ? Math.PI : 0));
      if (this.fightBlocked(view, m.x + fd.x * 1.5, m.z + fd.z * 1.5)) fwd = 0;
    }
    if (fwd > 0) buttons |= BTN.forward;
    if (fwd < 0) buttons |= BTN.back;
    if (side > 0) buttons |= BTN.right;
    if (side < 0) buttons |= BTN.left;
    this.watchProgress(view, false);
    return buttons;
  }

  /** Is a step to (x, z) a bad idea mid-fight: out of bounds, water, a wall, or (upstairs) a drop? */
  private fightBlocked(view: BotView, x: number, z: number): boolean {
    const m = view.self.move, island = view.island;
    if (!island.structures || !structureAt(island, x, z, 0.6)) {
      // Already swimming: water is no reason to stay put.
      return blockedAt(island, x, z, m.y, this.edge, !m.swimming);
    }
    return islandSolids(island).blocks(x, z, 0.35, m.y + 0.6, m.y + 1.8) || island.surfaceAt(x, z, m.y) < m.y - 1.5;
  }

  // ---------------------------------------------------------------- slots
  /**
   * Re-sync `this.slot` with the server's active slot. Slot requests are edge-triggered (the arsenal only acts
   * when the requested slot changes) and a pickup into an empty slot makes that slot active on its own, so the
   * brain's idea of the active slot drifted: it then "chose" slot 0 for a swap while the server swapped slot 1,
   * and the bot stood on the spot swapping two guns back and forth for the rest of the match.
   * Also remembers a weapon that a swap dropped, so it is not picked straight back up.
   */
  private syncSlots(view: BotView): void {
    const self = view.self;
    const [a, b] = self.slots;
    if (self.weapon !== null) {
      const is = (s: typeof a) => !!s && s.weapon === self.weapon && s.rarity === self.rarity;
      if (!is(self.slots[this.slot])) {
        const other: 0 | 1 = this.slot === 0 ? 1 : 0;
        if (is(self.slots[other])) this.slot = other;
      }
    }
    for (let i = 0; i < 2; i++) {
      const was = this.prevSlots[i], now = i === 0 ? a : b;
      if (was && now && (was.weapon !== now.weapon || was.rarity !== now.rarity)) {
        this.blacklist.set(`drop:${was.weapon}:${was.rarity}`, this.t + 30);
      }
    }
    this.prevSlots[0] = a ? { weapon: a.weapon, rarity: a.rarity } : null;
    this.prevSlots[1] = b ? { weapon: b.weapon, rarity: b.rarity } : null;
  }

  private manageSlots(view: BotView): void {
    const self = view.self;
    if (this.lootTarget?.slot != null) return; // loot logic picks the slot for a weapon swap
    if (this.t - this.slotChangedAt < 0.6) return;
    const other: 0 | 1 = this.slot === 0 ? 1 : 0;
    const otherSlot = self.slots[other];
    const dry = self.weapon !== null && self.ammoInMag <= 0 && self.reserve <= 0;
    if (dry) this.dryUntil[this.slot] = this.t + 20;
    if (!otherSlot || this.t < this.dryUntil[other]) {
      if (!self.slots[this.slot] && otherSlot) this.setSlot(other);
      return;
    }
    if (dry) { this.setSlot(other); return; }
    // Out of combat, hold the better gun.
    const cur = self.slots[this.slot];
    if (cur && this.t - this.lastThreat > 3 &&
      weaponValue(otherSlot.weapon, otherSlot.rarity) > weaponValue(cur.weapon, cur.rarity) + 0.3) {
      this.setSlot(other);
    }
  }

  private setSlot(s: 0 | 1): void {
    if (s === this.slot) return;
    this.slot = s;
    this.slotChangedAt = this.t;
  }

  // ---------------------------------------------------------------- loot
  private expireBlacklist(): void {
    for (const [k, until] of this.blacklist) if (until <= this.t) this.blacklist.delete(k);
  }

  private pickLoot(view: BotView, maxDist: number, storm: BotView['storm']): LootTarget | null {
    const m = view.self.move;
    // Keep the current target while it still exists.
    if (this.lootTarget) {
      const lt = this.lootTarget;
      const still = lt.kind === 'floor' ? view.loot.some(l => l.id === lt.id) : view.containers.some(c => c.id === lt.id);
      if (still && this.t - lt.since < 20) return lt;
      if (still) this.blacklist.set(lt.key, this.t + 30);
      this.lootTarget = null;
    }
    let best: LootTarget | null = null, bestScore = 0;
    const consider = (kind: 'floor' | 'container', id: number, x: number, y: number, z: number, desire: number, slot: 0 | 1 | null) => {
      if (desire <= 0) return;
      const key = `${kind}:${id}`;
      if (this.blacklist.has(key)) return;
      // Other floors count as further away: there are stairs in between.
      const dy = Math.abs(y - m.y), d = Math.hypot(x - m.x, z - m.z) + (dy > 1.6 ? dy * 2.5 : 0);
      if (d > maxDist || dy > 12) return;
      if (storm.radius > 0 && Math.hypot(x - storm.x, z - storm.z) > storm.radius) return;
      const score = desire / (1 + d / 12);
      if (score > bestScore) { bestScore = score; best = { key, kind, id, x, y, z, since: this.t, nearSince: null, slot }; }
    };
    for (const l of view.loot) {
      if (l.item.kind === 'weapon' && this.blacklist.has(`drop:${l.item.weapon}:${l.item.rarity}`)) continue;
      const slot = l.item.kind === 'weapon' ? upgradeSlot(view.self, l.item.weapon, l.item.rarity) : null;
      consider('floor', l.id, l.x, l.y, l.z, lootDesire(view.self, l.item), slot);
    }
    for (const c of view.containers) consider('container', c.id, c.x, c.y, c.z, c.kind === 'cache' ? 8 : 6, null);
    const mem = this.lootMemory;
    if (best && mem && mem.key === (best as LootTarget).key && this.t - this.lootMemoryAt < 5) {
      (best as LootTarget).since = mem.since;
      (best as LootTarget).nearSince = mem.nearSince;
    }
    this.lootTarget = best;
    return best;
  }

  /** Abandon the loot target for now (another state took over); remembered briefly so its timers carry on. */
  private dropLoot(): void {
    if (this.lootTarget) { this.lootMemory = this.lootTarget; this.lootMemoryAt = this.t; }
    this.lootTarget = null;
  }

  private goLoot(view: BotView, lt: LootTarget): number {
    const m = view.self.move;
    const d = Math.hypot(lt.x - m.x, lt.z - m.z);
    if (d > 2.0 || Math.abs(lt.y - m.y) > 1.6) {
      // Right above or below it with no way up or down (loot on top of a prop or a roof edge): leave it.
      if (d < 0.8 && !interiorStep(view.island, m.x, m.y, m.z, lt.x, lt.y, lt.z)) {
        this.blacklist.set(lt.key, this.t + 45);
        this.lootTarget = null;
        return 0;
      }
      lt.nearSince = null;
      return this.navigate(view, lt.x, lt.z, d > 12, lt.y);
    }
    // Close: face it and press interact (pressed every other tick so edge-triggered pickups work too).
    if (lt.nearSince === null) lt.nearSince = this.t;
    const self = view.self;
    if (lt.slot !== null && self.slots[0] && self.slots[1]) this.setSlot(lt.slot);
    this.lookAt(view, lt.x, lt.y + 0.2, lt.z, 900);
    let buttons = 0;
    if (d > 1.1) buttons |= BTN.forward;
    this.resetProgress(view);
    const facing = Math.abs(angleDiff(this.yaw, yawTo(m.x, m.z, lt.x, lt.z))) < 25 * DEG || d < 0.5;
    this.interactToggle = !this.interactToggle;
    if (facing && this.interactToggle) buttons |= BTN.interact;
    if (this.t - lt.nearSince > 1.5) {
      this.blacklist.set(lt.key, this.t + 45);
      this.lootTarget = null;
    }
    return buttons;
  }

  // ---------------------------------------------------------------- revive
  private downedMate(view: BotView): BotSeenPlayer | null {
    if (!view.downedTeammates.length) return null;
    const m = view.self.move;
    const mates = view.players.filter(p => p.team === view.self.team && p.life === 'downed' && view.downedTeammates.includes(p.id));
    return mates.length ? nearest(mates, m.x, m.z) : null;
  }

  // ---------------------------------------------------------------- travel
  private choosePoi(view: BotView): Poi | null {
    const m = view.self.move, s = view.storm, island = view.island;
    const pois = island.pois;
    if (!pois.length) return null;
    // Only POIs inside the next circle: one outside made the bot walk out, rotate back in, walk out again...
    const weights = pois.map(p => {
      const d = Math.hypot(p.x - m.x, p.z - m.z);
      if (!poiInside(p, s)) return 0;
      return Math.exp(-d / 250) * (1 + 0.4 * p.lootTier) * (p === this.poi ? 0.05 : 1);
    });
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0) return null;
    let r = this.rng() * total;
    for (let i = 0; i < pois.length; i++) {
      r -= weights[i];
      if (r <= 0) return pois[i];
    }
    return pois[pois.length - 1];
  }

  private travel(view: BotView, allowSprint: boolean): number {
    const m = view.self.move, s = view.storm;
    if (this.poi && !poiInside(this.poi, s)) { this.poi = null; this.wanderGoal = null; this.poiRetryAt = -Infinity; }
    if (!this.poi && this.t >= this.poiRetryAt) {
      this.poi = this.choosePoi(view);
      this.visits = 0;
      this.visitsWanted = 3 + Math.floor(this.rng() * 4);
      this.wanderGoal = null;
      if (!this.poi) this.poiRetryAt = this.t + 5;
    }
    const poi = this.poi;
    if (!poi) {
      // No POI left inside the next circle: roam inside it.
      this.state = 'wander';
      const wg = this.wanderGoal;
      if (!wg || this.t > wg.until || Math.hypot(wg.x - m.x, wg.z - m.z) < 2.5 ||
        (s.nextRadius > 0 && Math.hypot(wg.x - s.nextX, wg.z - s.nextZ) > s.nextRadius * 0.8)) {
        const a = this.rng() * Math.PI * 2, r = Math.sqrt(this.rng()) * Math.max(0, s.nextRadius) * 0.6;
        const c = clampToIsland(view.island, s.nextX + Math.cos(a) * r, s.nextZ + Math.sin(a) * r, EDGE + 6);
        this.wanderGoal = { x: c.x, z: c.z, until: this.t + 15 };
      }
      return this.navigate(view, this.wanderGoal!.x, this.wanderGoal!.z, false);
    }
    const dPoi = Math.hypot(poi.x - m.x, poi.z - m.z);
    if (!this.wanderGoal && dPoi > poi.radius * 0.5) {
      this.state = 'travel';
      return this.navigate(view, poi.x, poi.z, allowSprint);
    }
    this.state = 'wander';
    if (!this.wanderGoal || this.t > this.wanderGoal.until || (Math.hypot(this.wanderGoal.x - m.x, this.wanderGoal.z - m.z) < 2.5 && Math.abs((this.wanderGoal.y ?? m.y) - m.y) < 1.5)) {
      if (this.wanderGoal) this.visits++;
      if (this.visits >= this.visitsWanted) {
        this.wanderGoal = null;
        this.poi = this.choosePoi(view);
        this.visits = 0;
        this.visitsWanted = 3 + Math.floor(this.rng() * 4);
        this.state = 'travel';
        return this.poi ? this.navigate(view, this.poi.x, this.poi.z, allowSprint) : 0;
      }
      this.wanderGoal = this.pickWanderGoal(view, poi);
    }
    return this.navigate(view, this.wanderGoal.x, this.wanderGoal.z, false, this.wanderGoal.y);
  }

  private pickWanderGoal(view: BotView, poi: Poi): { x: number; y?: number; z: number; until: number } {
    const island = view.island;
    const near = island.buildings.filter(b => b.poi === poi.id);
    let x: number, z: number;
    if (near.length) {
      const b: Building = near[Math.floor(this.rng() * near.length)];
      const spots = island.structures?.[island.buildings.indexOf(b)]?.spots;
      if (spots?.length && this.rng() < 0.45) {
        // Look around inside, on any floor.
        const s = spots[Math.floor(this.rng() * spots.length)];
        return { x: s.x, y: s.y, z: s.z, until: this.t + 30 };
      }
      const side = Math.floor(this.rng() * 4);
      const along = this.rand(-0.4, 0.4);
      if (side === 0) { x = b.x + along * b.w; z = b.z - b.d / 2 - 2; }
      else if (side === 1) { x = b.x + b.w / 2 + 2; z = b.z + along * b.d; }
      else if (side === 2) { x = b.x + along * b.w; z = b.z + b.d / 2 + 2; }
      else { x = b.x - b.w / 2 - 2; z = b.z + along * b.d; }
    } else {
      const a = this.rng() * Math.PI * 2, r = Math.sqrt(this.rng()) * poi.radius * 0.8;
      x = poi.x + Math.cos(a) * r; z = poi.z + Math.sin(a) * r;
    }
    const c = clampToIsland(island, x, z, this.edge + 6);
    return { x: c.x, z: c.z, until: this.t + 20 };
  }

  // ---------------------------------------------------------------- movement
  /** Point `inset` metres inside a circle, on the line from (x, z) to its centre (or the point itself if already that deep). */
  private pointToward(x: number, z: number, cx: number, cz: number, inset: number): { x: number; z: number } {
    const d = Math.hypot(cx - x, cz - z);
    if (d <= inset || d < 1e-6) return { x: cx, z: cz };
    const k = (d - inset) / d;
    return { x: x + (cx - x) * k, z: z + (cz - z) * k };
  }

  /** Face `(x, y, z)` with a capped turn rate (deg/s). */
  private lookAt(view: BotView, x: number, y: number, z: number, degPerSec: number): void {
    const m = view.self.move;
    const eyeY = m.y + (Number.isFinite(m.eyeHeight) ? m.eyeHeight : 1.65);
    const d = Math.hypot(x - m.x, z - m.z);
    const step = degPerSec * DEG * this.dt;
    if (d > 0.05) this.yaw = turnToward(this.yaw, yawTo(m.x, m.z, x, z), step);
    const p = pitchTo(eyeY, y, Math.max(0.3, d));
    this.pitch = this.pitch + Math.max(-step, Math.min(step, p - this.pitch));
  }

  /** Walk toward (gx, gz): sidestep obstacles, jump/detour when stuck. Sets yaw; returns buttons. */
  private navigate(view: BotView, gx: number, gz: number, sprint: boolean, gy?: number): number {
    const m = view.self.move, island = view.island;
    const g = clampToIsland(island, gx, gz, this.edge);
    this.goal = g;
    let tx = g.x, tz = g.z;
    // Buildings: follow the indoor grid through doors and stairs, or head for the right door first.
    const step = interiorStep(island, m.x, m.y, m.z, g.x, gy, g.z);
    if (step?.kind === 'hop') {
      this.detour = null;
      const want = yawTo(m.x, m.z, step.at.x, step.at.z);
      if (Math.hypot(step.at.x - m.x, step.at.z - m.z) < 0.15) { this.resetProgress(view); this.levelPitch(); return 0; }
      this.yaw = turnToward(this.yaw, want, 600 * DEG * this.dt);
      this.levelPitch();
      const jump = this.watchProgress(view, true);
      return moveButtons(this.yaw, want) | (jump || m.swimming ? BTN.jump : 0);
    }
    if (step) { tx = step.at.x; tz = step.at.z; }
    if (this.detour) {
      if (this.t > this.detour.until || Math.hypot(this.detour.x - m.x, this.detour.z - m.z) < 2) this.detour = null;
      else { tx = this.detour.x; tz = this.detour.z; }
    }
    let dist = Math.hypot(tx - m.x, tz - m.z);
    if (dist < 0.8 && !step) { this.resetProgress(view); this.levelPitch(); return 0; }
    if (!this.detour) {
      const c = cornerAround(island, m.x, m.z, tx, tz, m.y, 40, 1.6);
      if (c) { tx = c.x; tz = c.z; dist = Math.hypot(tx - m.x, tz - m.z); }
    }
    const want = yawTo(m.x, m.z, tx, tz);
    const head = dist < 3 ? want : steer(island, m.x, m.z, m.y, want, this.edge, this.prefer);
    this.yaw = turnToward(this.yaw, head, 600 * DEG * this.dt);
    this.levelPitch();
    let buttons = moveButtons(this.yaw, head);
    if (sprint && (buttons & BTN.forward) && !(buttons & BTN.back) && view.self.vitals.life === 'alive') buttons |= BTN.sprint;
    if (this.watchProgress(view, true) || m.swimming) buttons |= BTN.jump;
    return buttons;
  }

  /**
   * Last line of defence against a bot standing around: each state above decides for itself when it has "arrived" or
   * is stuck, and a wrong answer froze bots for minutes. This only looks at where the body has been. After
   * STILL_SECONDS on one spot it drops the current goals and walks off for a moment; aiming and firing carry on.
   */
  private keepMoving(view: BotView, buttons: number): number {
    const m = view.self.move, v = view.self.vitals;
    // Healing, plating, reviving and being revived are reasons to stay; downed bots crawl too slowly to judge.
    if (v.life !== 'alive' || m.air || v.channel || v.revivedBy) {
      this.still = this.escape = null;
      return buttons;
    }
    if (this.escape && this.t < this.escape.until) {
      const jump = m.swimming || this.t < this.jumpUntil ? BTN.jump : 0;
      return (buttons & ~(MOVE_BUTTONS | BTN.crouch | BTN.sprint)) | moveButtons(this.yaw, this.escape.yaw) | jump;
    }
    this.escape = null;
    if (!this.still || Math.hypot(m.x - this.still.x, m.z - this.still.z) > STILL_RADIUS) {
      this.still = { x: m.x, z: m.z, t: this.t };
      return buttons;
    }
    if (this.t - this.still.t < STILL_SECONDS) return buttons;
    if (this.lootTarget) this.blacklist.set(this.lootTarget.key, this.t + 45);
    this.lootTarget = this.lootMemory = null;
    this.wanderGoal = this.detour = this.lastKnown = null;
    this.escape = { yaw: this.clearestYaw(view), until: this.t + this.rand(0.8, 1.6) };
    this.jumpUntil = this.t + 0.2;
    this.still = null;
    this.resetProgress(view);
    return buttons;
  }

  /** The heading, out of a random dozen, with the longest walk before a wall, a big drop or the island edge. */
  private clearestYaw(view: BotView): number {
    const m = view.self.move, island = view.island, solids = islandSolids(island);
    const from = this.rng() * Math.PI * 2;
    let best = from, bestReach = -1;
    for (let k = 0; k < 12; k++) {
      const yaw = from + (k / 12) * Math.PI * 2, d = yawDir(yaw);
      let reach = 0, y = m.y;
      for (let r = 0.5; r <= ESCAPE_REACH; r += 0.5) {
        const x = m.x + d.x * r, z = m.z + d.z * r;
        if (Math.max(Math.abs(x), Math.abs(z)) > island.half - this.edge || solids.blocks(x, z, 0.35, y + 0.6, y + 1.8)) break;
        const top = island.surfaceAt(x, z, y + 0.5);
        if (!m.swimming && (top < y - 1.5 || top < -1.2)) break;
        y = m.swimming ? m.y : top;
        reach = r;
      }
      if (reach > bestReach) { bestReach = reach; best = yaw; }
    }
    return best;
  }

  private levelPitch(): void {
    const step = 200 * DEG * this.dt;
    this.pitch += Math.max(-step, Math.min(step, -0.05 - this.pitch));
  }

  private resetProgress(view: BotView): void {
    this.checkX = view.self.move.x;
    this.checkZ = view.self.move.z;
    this.checkT = this.t;
  }

  /**
   * Stuck detection while trying to move. Returns true when the bot should jump this tick.
   * After 2 s without 1 m of progress, picks a sideways detour waypoint (and drops the loot target).
   */
  private watchProgress(view: BotView, allowDetour: boolean): boolean {
    const m = view.self.move;
    if (!Number.isFinite(this.checkX) || Math.hypot(m.x - this.checkX, m.z - this.checkZ) > 1) {
      this.resetProgress(view);
      return this.t < this.jumpUntil;
    }
    const stuckFor = this.t - this.checkT;
    if (stuckFor > 1 && this.t - this.lastJump > 0.8) {
      this.lastJump = this.t;
      this.jumpUntil = this.t + 0.2;
    }
    if (stuckFor > 2 && allowDetour) {
      if (this.lootTarget) { this.blacklist.set(this.lootTarget.key, this.t + 30); this.lootTarget = null; }
      if (this.wanderGoal) this.wanderGoal.until = this.t; // try another building
      this.prefer = this.prefer === 1 ? -1 : 1;
      const base = this.goal ? yawTo(m.x, m.z, this.goal.x, this.goal.z) : this.yaw;
      const yaw = base + this.prefer * this.rand(60, 120) * DEG;
      const dir = yawDir(yaw);
      const r = this.rand(8, 16);
      const c = clampToIsland(view.island, m.x + dir.x * r, m.z + dir.z * r, this.edge + 4);
      this.detour = { x: c.x, z: c.z, until: this.t + 3 };
      this.resetProgress(view);
    }
    return this.t < this.jumpUntil;
  }
}

/** Is the POI comfortably inside the next safe circle (always, once the storm has no next circle)? */
function poiInside(p: Poi, s: BotView['storm']): boolean {
  return s.nextRadius <= 0 || Math.hypot(p.x - s.nextX, p.z - s.nextZ) < s.nextRadius - 10;
}

function nearest<T extends { x: number; z: number }>(list: T[], x: number, z: number): T {
  let best = list[0], bestD = Infinity;
  for (const p of list) {
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

/** A bot brain. Deterministic for the same seed and the same sequence of views. skill 0–1 (default: rolled from the seed). */
export function createBotBrain(id: string, seed: number, skill?: number): DebuggableBotBrain {
  return new Bot(id, seed, skill);
}
