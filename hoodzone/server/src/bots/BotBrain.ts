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
 *   downed     → crawl toward the nearest standing teammate, else away from the nearest enemy.
 *   fight      → a visible enemy (other team) is within weapon range. After a reaction time
 *                (≈250–600 ms, shorter with skill) the bot turns toward it with an aim error that
 *                shrinks with time on target (per-bot gaussian spread, worse at range and while moving),
 *                ADS at range, fires bursts (auto) or paced presses (semi/pump/bolt, released between
 *                presses), strafes, sometimes crouch-peeks, heads for cover when hurt, reloads when dry.
 *                Alive enemies are preferred; a downed enemy is finished off when no one else is visible.
 *                Never fires with a teammate in the line of fire.
 *   storm      → outside the current safe zone: sprint toward the next centre (still shooting back).
 *   revive     → a downed teammate within 60 m: walk next to them and hold interact.
 *   sustain    → no enemy seen for 3 s: medkit when hp < 60, plate when armor < 150 (buttons held).
 *                Reload when the mag is low and nothing is around.
 *   rotate     → outside the next circle (with margin), or the shrink is nearly done: path to the next centre.
 *   loot       → the most wanted floor item / unopened container nearby: walk up, look at it, press interact
 *                within ~2 m (blacklisted after a few failed tries).
 *   travel     → head to a chosen POI (weighted toward nearer, richer ones inside the next circle).
 *   wander     → visit buildings of the POI one after another, then pick a new POI.
 *
 * Movement: samples ahead and sidesteps around tall buildings, deep water and the island edge; jumps when
 * stuck for 1 s and picks a detour waypoint after 2 s without progress.
 * Uses only BotView data and island queries; does not touch the match.
 */
import type { Building, Poi } from '../../../shared/src/island';
import { BTN, REVIVE_RANGE, type PlayerInput } from '../../../shared/src/protocol';
import { createRng } from '../../../shared/src/rng';
import { HEALTH } from '../../../shared/src/rules';
import { fireIntervalSeconds, magazineSize, WEAPONS, type WeaponDef } from '../../../shared/src/weapons';
import type { BotBrain, BotSeenPlayer, BotView } from '../contracts';
import {
  angleDiff, blockedAt, clampToIsland, coverSpot, DEG, gaussian, moveButtons, nearestBuilding, pitchTo, steer,
  turnToward, wrapAngle, yawDir, yawTo,
} from './geom';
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
  private wanderGoal: { x: number; z: number; until: number } | null = null;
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

  // Loot
  private lootTarget: LootTarget | null = null;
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
   * Aboard the plane: pick a POI near the route (weighted toward close, richer ones, randomised per bot) and
   * jump around the moment the plane passes closest to it, with a little jitter so bots don't all leave together.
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
      if (total > 0) {
        let x = this.rng() * total;
        for (const c of cand) { x -= c.w; if (x <= 0 && c.w > 0) { pick = c; break; } }
      }
      if (pick) {
        this.dropPoi = pick.p;
        this.jumpAt = Math.min(r.ejectAt - 0.2, Math.max(r.doorsOpen + 0.2, pick.tClosest - 4 + this.rand(-1.5, 1.5)));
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
    const m = view.self.move;
    this.resetCombat();
    const mates = view.players.filter(p => p.team === view.self.team && p.life === 'alive');
    let goal: { x: number; z: number } | null = null;
    if (mates.length) {
      const mate = nearest(mates, m.x, m.z);
      if (Math.hypot(mate.x - m.x, mate.z - m.z) > 1.5) goal = { x: mate.x, z: mate.z };
    } else {
      const foes = view.players.filter(p => p.team !== view.self.team && p.life === 'alive');
      if (foes.length) {
        const f = nearest(foes, m.x, m.z);
        const away = yawTo(f.x, f.z, m.x, m.z);
        const d = yawDir(away);
        goal = { x: m.x + d.x * 10, z: m.z + d.z * 10 };
      }
    }
    if (!goal) { this.resetProgress(view); return 0; }
    return this.navigate(view, goal.x, goal.z, false);
  }

  // ---------------------------------------------------------------- alive
  private alive(view: BotView): number {
    const self = view.self, m = self.move, storm = view.storm;
    this.manageSlots(view);
    this.expireBlacklist();

    const enemies = view.players.filter(p => p.team !== self.team && p.visible);
    const aliveEnemies = enemies.filter(p => p.life === 'alive');
    if (aliveEnemies.length) this.lastThreat = this.t;
    const target = aliveEnemies.length ? nearest(aliveEnemies, m.x, m.z) : enemies.length ? nearest(enemies, m.x, m.z) : null;
    this.trackTarget(target);

    const distCur = Math.hypot(m.x - storm.x, m.z - storm.z);
    const inStorm = storm.radius > 0 && distCur > storm.radius;
    const safe = this.t - this.lastThreat >= 3 && !inStorm;
    const channel = self.vitals.channel;

    // --- Fight
    const weapon = self.weapon ? WEAPONS[self.weapon] : null;
    const hasAmmo = self.ammoInMag > 0 || self.reserve > 0;
    if (target && weapon && hasAmmo) {
      const d = Math.hypot(target.x - m.x, target.z - m.z);
      if (d <= Math.min(weapon.maxRange, 150)) {
        this.state = 'fight';
        return this.fight(view, target, weapon, d, inStorm);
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
      this.lootTarget = null;
      const g = this.pointToward(m.x, m.z, storm.nextX, storm.nextZ, storm.nextRadius * 0.4);
      return buttons | this.navigate(view, g.x, g.z, !channelling);
    }

    // --- Revive
    const downedMate = this.downedMate(view);
    if (downedMate && (!channel || channel.kind === 'revive')) {
      this.state = 'revive';
      const d = Math.hypot(downedMate.x - m.x, downedMate.z - m.z);
      if (d <= REVIVE_RANGE - 0.6) {
        this.resetProgress(view);
        this.lookAt(view, downedMate.x, downedMate.y + 0.3, downedMate.z, 720);
        return (buttons & ~(BTN.plate | BTN.medkit)) | BTN.interact;
      }
      return (buttons & ~(BTN.plate | BTN.medkit)) | this.navigate(view, downedMate.x, downedMate.z, true);
    }

    // --- Rotation
    const distNext = Math.hypot(m.x - storm.nextX, m.z - storm.nextZ);
    const margin = Math.min(15, storm.nextRadius * 0.15);
    const outsideNext = distNext > storm.nextRadius - margin;
    const travel = Math.max(0, distNext - storm.nextRadius + margin) / 6;
    const closingSoon = storm.closing && storm.phaseRemaining < 15 && distNext > storm.nextRadius * 0.7;
    const urgent = closingSoon || (outsideNext && (storm.closing || storm.phaseRemaining < travel + 25));
    const rotate = outsideNext || closingSoon;

    // --- Loot (skipped when the rotation is urgent; only nearby while rotating)
    if (!urgent && !channelling) {
      const loot = this.pickLoot(view, rotate ? 20 : 45, storm);
      if (loot) {
        this.state = 'loot';
        return buttons | this.goLoot(view, loot);
      }
    } else if (urgent) {
      this.lootTarget = null;
    }

    if (rotate) {
      this.state = 'rotate';
      const g = this.pointToward(m.x, m.z, storm.nextX, storm.nextZ, storm.nextRadius * 0.5);
      return buttons | this.navigate(view, g.x, g.z, urgent && !channelling);
    }

    // --- Approach a visible enemy we can't reach yet
    if (target && weapon && hasAmmo && target.life === 'alive') {
      const d = Math.hypot(target.x - m.x, target.z - m.z);
      if (d < 140 && !channelling) {
        this.state = 'travel';
        return buttons | this.navigate(view, target.x, target.z, true);
      }
    }

    // --- Travel / wander
    return buttons | this.travel(view, !channelling);
  }

  // ---------------------------------------------------------------- combat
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

  private fight(view: BotView, target: BotSeenPlayer, weapon: WeaponDef, d: number, inStorm: boolean): number {
    const self = view.self, m = self.move;
    let buttons = 0;
    this.lootTarget = null;

    // Reaction: keep doing what we were doing (just stand alert) until it passes.
    if (this.t - this.seenSince < this.reaction) {
      this.resetProgress(view);
      return 0;
    }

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
    const jitter = 0.25 * DEG * scale;
    const wantYaw = idealYaw + this.err0Yaw * decay + gaussian(this.rng) * jitter;
    const wantPitch = idealPitch + this.err0Pitch * decay + gaussian(this.rng) * jitter * 0.6;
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
    if (inStorm) {
      moveYaw = yawTo(m.x, m.z, view.storm.nextX, view.storm.nextZ);
    } else if (hurt && target.life === 'alive') {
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
      if (blockedAt(view.island, m.x + sd.x * 1.5, m.z + sd.z * 1.5, m.y, this.edge)) { side = -side; this.strafeDir = side; }
    }
    if (fwd !== 0) {
      const fd = yawDir(this.yaw + (fwd < 0 ? Math.PI : 0));
      if (blockedAt(view.island, m.x + fd.x * 1.5, m.z + fd.z * 1.5, m.y, this.edge)) fwd = 0;
    }
    if (fwd > 0) buttons |= BTN.forward;
    if (fwd < 0) buttons |= BTN.back;
    if (side > 0) buttons |= BTN.right;
    if (side < 0) buttons |= BTN.left;
    this.watchProgress(view, false);
    return buttons;
  }

  // ---------------------------------------------------------------- slots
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
      if (still && this.t - lt.since < 15) return lt;
      if (still) this.blacklist.set(lt.key, this.t + 30);
      this.lootTarget = null;
    }
    let best: LootTarget | null = null, bestScore = 0;
    const consider = (kind: 'floor' | 'container', id: number, x: number, y: number, z: number, desire: number, slot: 0 | 1 | null) => {
      if (desire <= 0) return;
      const key = `${kind}:${id}`;
      if (this.blacklist.has(key)) return;
      const d = Math.hypot(x - m.x, z - m.z);
      if (d > maxDist || Math.abs(y - m.y) > 4) return;
      if (storm.radius > 0 && Math.hypot(x - storm.x, z - storm.z) > storm.radius) return;
      const score = desire / (1 + d / 12);
      if (score > bestScore) { bestScore = score; best = { key, kind, id, x, y, z, since: this.t, nearSince: null, slot }; }
    };
    for (const l of view.loot) {
      const slot = l.item.kind === 'weapon' ? upgradeSlot(view.self, l.item.weapon, l.item.rarity) : null;
      consider('floor', l.id, l.x, l.y, l.z, lootDesire(view.self, l.item), slot);
    }
    for (const c of view.containers) consider('container', c.id, c.x, c.y, c.z, c.kind === 'cache' ? 8 : 6, null);
    this.lootTarget = best;
    return best;
  }

  private goLoot(view: BotView, lt: LootTarget): number {
    const m = view.self.move;
    const d = Math.hypot(lt.x - m.x, lt.z - m.z);
    if (d > 2.0) {
      lt.nearSince = null;
      return this.navigate(view, lt.x, lt.z, d > 12);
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
    const weights = pois.map(p => {
      const d = Math.hypot(p.x - m.x, p.z - m.z);
      const inside = s.nextRadius <= 0 || Math.hypot(p.x - s.nextX, p.z - s.nextZ) < s.nextRadius - 10;
      return Math.exp(-d / 250) * (1 + 0.4 * p.lootTier) * (inside ? 1 : 0.1) * (p === this.poi ? 0.05 : 1);
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let r = this.rng() * total;
    for (let i = 0; i < pois.length; i++) {
      r -= weights[i];
      if (r <= 0) return pois[i];
    }
    return pois[pois.length - 1];
  }

  private travel(view: BotView, allowSprint: boolean): number {
    const m = view.self.move;
    if (!this.poi) {
      this.poi = this.choosePoi(view);
      this.visits = 0;
      this.visitsWanted = 3 + Math.floor(this.rng() * 4);
    }
    const poi = this.poi;
    if (!poi) { this.state = 'wander'; this.resetProgress(view); return 0; }
    const dPoi = Math.hypot(poi.x - m.x, poi.z - m.z);
    if (!this.wanderGoal && dPoi > poi.radius * 0.5) {
      this.state = 'travel';
      return this.navigate(view, poi.x, poi.z, allowSprint);
    }
    this.state = 'wander';
    if (!this.wanderGoal || this.t > this.wanderGoal.until || Math.hypot(this.wanderGoal.x - m.x, this.wanderGoal.z - m.z) < 2.5) {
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
    return this.navigate(view, this.wanderGoal.x, this.wanderGoal.z, false);
  }

  private pickWanderGoal(view: BotView, poi: Poi): { x: number; z: number; until: number } {
    const island = view.island;
    const near = island.buildings.filter(b => b.poi === poi.id);
    let x: number, z: number;
    if (near.length) {
      const b: Building = near[Math.floor(this.rng() * near.length)];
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
  private navigate(view: BotView, gx: number, gz: number, sprint: boolean): number {
    const m = view.self.move, island = view.island;
    const g = clampToIsland(island, gx, gz, this.edge);
    this.goal = g;
    let tx = g.x, tz = g.z;
    if (this.detour) {
      if (this.t > this.detour.until || Math.hypot(this.detour.x - m.x, this.detour.z - m.z) < 2) this.detour = null;
      else { tx = this.detour.x; tz = this.detour.z; }
    }
    const dist = Math.hypot(tx - m.x, tz - m.z);
    if (dist < 0.8) { this.resetProgress(view); this.levelPitch(); return 0; }
    const want = yawTo(m.x, m.z, tx, tz);
    const head = dist < 3 ? want : steer(island, m.x, m.z, m.y, want, this.edge, this.prefer);
    this.yaw = turnToward(this.yaw, head, 600 * DEG * this.dt);
    this.levelPitch();
    let buttons = moveButtons(this.yaw, head);
    if (sprint && (buttons & BTN.forward) && !(buttons & BTN.back) && view.self.vitals.life === 'alive') buttons |= BTN.sprint;
    if (this.watchProgress(view, true) || m.swimming) buttons |= BTN.jump;
    return buttons;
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
