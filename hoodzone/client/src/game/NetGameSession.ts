/**
 * Phase 2 online session. The server is authoritative; this client:
 *  - predicts its own movement with the shared stepMove and reconciles on every snapshot (net/prediction),
 *  - renders remote players INTERP_DELAY_MS in the past (net/interpolation) and tells the server which
 *    tick it was looking at (PlayerInput.viewTick) so hits are lag-compensated,
 *  - applies loot deltas, storm state and match events from snapshots,
 *  - shows local-only feedback (viewmodel kick, muzzle flash, predicted tracers) the moment you fire.
 */
import * as THREE from 'three';
import { buildPropColliders } from '../../../shared/src/colliders';
import type { Island } from '../../../shared/src/island';
import type { LootLayout } from '../../../shared/src/loot';
import {
  BTN, DOWNED_SPEED_SCALE, INTERP_DELAY_MS, REVIVE_RANGE, REVIVE_SECONDS,
  type EntitySnap, type MatchEvent, type MatchResult, type MatchStart, type MoveOptions, type PlayerInput, type Snapshot, type Vitals,
} from '../../../shared/src/protocol';
import { currentSpread, lookDirection } from '../../../shared/src/combat';
import { inStorm } from '../../../shared/src/storm';
import { WEAPONS, adsFovFor, fireIntervalSeconds, magazineSize, recoilFor, type WeaponId } from '../../../shared/src/weapons';
import type { NetClient } from '../net/NetClient';
import { Predictor } from '../net/prediction';
import { SnapshotBuffer } from '../net/interpolation';
import type { AssetManagerApi, GameEvents, GameSessionApi, HitKind, HudState, InputApi, Settings, WeaponSlotView } from '../types';
import { killFeedLine } from '../ui/Hud';
import { StormWall } from '../world/StormWall';
import { ShotEffects } from './effects';
import { LootManager } from './loot';
import { clamp, damp, DEG } from './math';
import { RemotePlayers } from './RemotePlayers';
import { ViewModel } from './viewmodel';
import { weaponName } from './weapons';

const BASE_SENS = 0.0022;
const ADS_SPEED = 1 / 0.18;
const BLOOM_DECAY = 4;
const BLOOM_MAX = 8;
const MAX_PINGS = 3;
const PING_TOGGLE_RADIUS = 15;
const KILL_FEED_MAX = 5;
/** Must match server/src/match/Match.ts CHANNEL_SPEED (movement while plating / healing / reviving). */
const CHANNEL_SPEED = 0.55;
/** Accumulated wheel delta (about pixels) for one weapon swap, so trackpads don't swap every frame. */
const WHEEL_SWAP_THRESHOLD = 50;
const WHEEL_IDLE_RESET = 0.2;

/**
 * Held keys → PlayerInput.buttons. Plate X / 4, medkit H / 5, interact + revive F / E; 1 / 2 / Q / wheel
 * switch slots elsewhere. Crouch is C only: Ctrl would turn Ctrl+W (crouch + forward) into closing the tab.
 */
export function buttonsFromInput(input: Pick<InputApi, 'down'>): number {
  let b = 0;
  if (input.down('KeyW') || input.down('ArrowUp')) b |= BTN.forward;
  if (input.down('KeyS') || input.down('ArrowDown')) b |= BTN.back;
  if (input.down('KeyA') || input.down('ArrowLeft')) b |= BTN.left;
  if (input.down('KeyD') || input.down('ArrowRight')) b |= BTN.right;
  if (input.down('Space')) b |= BTN.jump;
  if (input.down('ShiftLeft') || input.down('ShiftRight')) b |= BTN.sprint;
  if (input.down('KeyC')) b |= BTN.crouch;
  if (input.down('Mouse0')) b |= BTN.fire;
  if (input.down('Mouse2')) b |= BTN.ads;
  if (input.down('KeyR')) b |= BTN.reload;
  if (input.down('KeyF') || input.down('KeyE')) b |= BTN.interact;
  if (input.down('KeyX') || input.down('Digit4')) b |= BTN.plate;
  if (input.down('KeyH') || input.down('Digit5')) b |= BTN.medkit;
  return b;
}

/** Mirrors the server's MoveOptions (Match.applyInput) exactly; any difference mispredicts every input. */
export function netMoveOptions(v: Pick<Vitals, 'life' | 'channel'>, buttons: number): MoveOptions {
  if (v.life === 'downed') return { ads: false, speedScale: DOWNED_SPEED_SCALE, canSprint: false };
  const channel = v.channel !== null;
  return { ads: (buttons & BTN.ads) !== 0, speedScale: channel ? CHANNEL_SPEED : 1, canSprint: !channel };
}

export interface NetGameSessionOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  island: Island;
  loot: LootLayout;
  assets: AssetManagerApi;
  input: InputApi;
  settings: Settings;
  events: GameEvents;
  net: NetClient;
  start: MatchStart;
}

export class NetGameSession implements GameSessionApi {
  private readonly predictor: Predictor;
  private readonly buffer = new SnapshotBuffer();
  private readonly remotes: RemotePlayers;
  private readonly storm = new StormWall();
  private readonly loot: LootManager;
  private readonly viewmodel: ViewModel;
  private readonly effects: ShotEffects;
  private readonly names = new Map<string, string>();
  private readonly teams = new Map<string, number>();
  private readonly lifeById = new Map<string, 'alive' | 'downed' | 'dead'>();
  private settings: Settings;
  private latest: Snapshot | null = null;
  private yaw = 0;
  private pitch = 0;
  private slot: 0 | 1 = 0;
  /** Slot last sent to the server, the input seq that first carried it, and the server's last reported active slot. */
  private sentSlot: 0 | 1 = 0;
  private slotRequestSeq = 0;
  private serverActive: 0 | 1 = 0;
  private adsT = 0;
  private bloom = 0;
  private fireCooldown = 0;
  private triggerHeld = false;
  private recoilDebt = 0;
  private lastShot = 9;
  private lookDx = 0;
  private lookDy = 0;
  private viewTick = 0;
  private shownWeapon: WeaponId | null | undefined = undefined;
  private prompt: string | null = null;
  private readonly killFeed: string[] = [];
  private readonly pings: { x: number; z: number }[] = [];
  private remoteView: EntitySnap[] = [];
  /** Seconds since a teammate started reviving us (the server only says who; progress is timed locally). */
  private reviveT = 0;
  private wheelAccum = 0;
  private wheelIdle = 0;
  private disposed = false;
  private unsubscribe: () => void;
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();

  constructor(private readonly opts: NetGameSessionOptions) {
    const { scene, camera, island, loot, assets, settings, start } = opts;
    this.settings = settings;
    if (!camera.parent) scene.add(camera);
    camera.fov = settings.fov;
    camera.updateProjectionMatrix();
    for (const p of start.players) { this.names.set(p.id, p.name); this.teams.set(p.id, p.team); this.lifeById.set(p.id, 'alive'); }

    // Same prop set as the server's Match (all trees, every crate/cache), so prediction agrees with it.
    this.predictor = new Predictor(island, undefined, buildPropColliders(island, loot.containers));
    this.loot = new LootManager(scene, assets, island, loot);
    this.remotes = new RemotePlayers(scene, assets, start.team);
    this.viewmodel = new ViewModel(camera, assets);
    this.effects = new ShotEffects(scene);
    scene.add(this.storm.root);
    this.unsubscribe = opts.net.on('snapshot', m => this.onSnapshot(m.snap));
  }

  get selfId(): string { return this.opts.start.selfId; }

  // ---------- Snapshots ----------

  private moveOptions(s: Snapshot, buttons: number): MoveOptions {
    return netMoveOptions(s.self.vitals, buttons);
  }

  private onSnapshot(snap: Snapshot): void {
    const first = this.latest === null;
    this.latest = snap;
    this.buffer.push(snap);
    if (first) {
      this.predictor.reset(snap.self.move, snap.self.ack);
      this.yaw = snap.self.move.yaw;
      this.pitch = snap.self.move.pitch;
      this.slot = snap.self.active;
      this.serverActive = snap.self.active;
    } else {
      // Adopt a server-side switch (pickup into an empty slot) once the server has seen our latest slot request.
      if (snap.self.active !== this.serverActive && snap.self.ack >= this.slotRequestSeq) this.slot = snap.self.active;
      this.serverActive = snap.self.active;
      this.predictor.reconcile(snap.self, this.moveOptions(snap, this.opts.input.down('Mouse2') ? BTN.ads : 0));
    }
    for (const id of snap.lootRemoved) this.loot.removeById(id);
    for (const c of snap.containersOpened) this.loot.openById(c, false);
    for (const f of snap.lootAdded) this.loot.spawn({ ...f.item }, f.x, f.y, f.z, undefined, f.id);
    for (const ev of snap.events) this.onEvent(ev);
  }

  private name(id: string | null): string {
    return id ? this.names.get(id) ?? 'Someone' : 'The storm';
  }

  private pushFeed(line: string): void {
    this.killFeed.unshift(line);
    if (this.killFeed.length > KILL_FEED_MAX) this.killFeed.length = KILL_FEED_MAX;
  }

  private onEvent(ev: MatchEvent): void {
    const { events } = this.opts;
    switch (ev.type) {
      case 'kill': {
        this.lifeById.set(ev.victim, 'dead');
        const how = ev.weapon ? WEAPONS[ev.weapon].name : null;
        this.pushFeed(killFeedLine(ev.killer ? this.name(ev.killer) : null, this.name(ev.victim), how, ev.cause));
        if (ev.victim === this.selfId) events.onToast('You were eliminated');
        else if (ev.killer === this.selfId) events.onToast(`Eliminated ${this.name(ev.victim)}`);
        break;
      }
      case 'down':
        this.lifeById.set(ev.victim, 'downed');
        this.pushFeed(`${this.name(ev.attacker)} downed ${this.name(ev.victim)}`);
        if (ev.victim === this.selfId) events.onToast('You are down! Your teammate can revive you');
        break;
      case 'revive':
        this.lifeById.set(ev.target, 'alive');
        if (ev.target === this.selfId) events.onToast(`${this.name(ev.reviver)} revived you`);
        else if (ev.reviver === this.selfId) events.onToast(`Revived ${this.name(ev.target)}`);
        break;
      case 'hit': {
        const kind: HitKind = ev.kind === 'down' ? 'kill' : ev.kind;
        events.onHit(kind);
        break;
      }
      case 'damaged':
        // Damage taken. The hitmarker is for hits we land, so it is not shown here.
        break;
      case 'toast':
        events.onToast(ev.text);
        break;
      case 'shot': {
        if (ev.id === this.selfId) break; // our own tracers are drawn locally when we fire
        this.tmp.set(ev.from.x, ev.from.y, ev.from.z);
        this.tmp2.set(ev.to.x, ev.to.y, ev.to.z);
        this.effects.tracer(this.tmp, this.tmp2);
        this.effects.impact(this.tmp2, 0xcfc6b5, 0.3);
        break;
      }
    }
  }

  // ---------- Input → server ----------

  update(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);
    const { input, camera, net } = this.opts;
    const snap = this.latest;
    if (!snap) { input.consumeMouse(); input.consumeWheel(); return; }
    const self = snap.self;
    const alive = self.vitals.life === 'alive';
    const downed = self.vitals.life === 'downed';

    // Look (client-owned; the server takes yaw/pitch from the input).
    const { dx, dy } = input.consumeMouse();
    const ads = this.adsT > 0.5;
    const sens = BASE_SENS * this.settings.sensitivity * (ads ? this.settings.adsSensitivity * (camera.fov / this.settings.fov) : 1);
    this.yaw = (((this.yaw + dx * sens) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    this.pitch = clamp(this.pitch - dy * sens * (this.settings.invertY ? -1 : 1), -89 * DEG, 89 * DEG);
    this.lookDx = dx; this.lookDy = dy;

    // Slots.
    if (input.pressed('Digit1')) this.slot = 0;
    if (input.pressed('Digit2')) this.slot = 1;
    const wheel = input.consumeWheel();
    if (wheel !== 0) { this.wheelIdle = 0; this.wheelAccum += wheel; }
    else if ((this.wheelIdle += dt) >= WHEEL_IDLE_RESET) this.wheelAccum = 0;
    let swap = input.pressed('KeyQ');
    if (Math.abs(this.wheelAccum) >= WHEEL_SWAP_THRESHOLD) { this.wheelAccum = 0; swap = true; }
    if (swap) this.slot = this.slot === 0 ? 1 : 0;
    if (!self.slots[this.slot]) this.slot = self.slots[0] ? 0 : 1;

    let b = buttonsFromInput(input);
    if (!alive && !downed) b = 0;

    const partial: Omit<PlayerInput, 'seq'> = { dt, buttons: b, yaw: this.yaw, pitch: this.pitch, slot: this.slot, viewTick: this.viewTick };
    const msg = this.predictor.createInput(partial, this.moveOptions(snap, b));
    if (this.slot !== this.sentSlot) { this.sentSlot = this.slot; this.slotRequestSeq = msg.seq; }
    net.send({ t: 'input', inputs: [msg] });

    // ADS blend and local fire feedback.
    const active = self.slots[this.slot];
    const wantAds = alive && !!active && (b & BTN.ads) !== 0 && self.reload === null && !this.predictor.state.sprinting;
    this.adsT = clamp(this.adsT + (wantAds ? 1 : -1) * ADS_SPEED * dt, 0, 1);
    this.bloom = Math.max(0, this.bloom - BLOOM_DECAY * dt);
    // Same carry-over as the server's tickArsenal: while cycling, the overshoot below 0 counts toward the
    // next shot, so the local muzzle flash / recoil keeps the server's rpm at any frame rate.
    const wasCooling = this.fireCooldown > 0;
    this.fireCooldown = wasCooling ? this.fireCooldown - dt : 0;
    this.lastShot += dt;
    const firing = (b & BTN.fire) !== 0;
    // Mirrors the server: firing cancels a plate/medkit/revive channel, and nothing fires mid-vault.
    if (alive && active && firing && self.reload === null && !this.predictor.state.vault && this.fireCooldown <= 0 && active.ammoInMag > 0) {
      const def = WEAPONS[active.weapon];
      if (def.mode === 'auto' || !this.triggerHeld) this.localFire(active.weapon, active.rarity);
    }
    this.fireCooldown = Math.max(0, this.fireCooldown);
    this.triggerHeld = firing;
    if (this.recoilDebt > 0 && this.lastShot > 0.08) {
      const step = Math.min(this.recoilDebt, Math.max(3, this.recoilDebt * 8) * dt);
      this.recoilDebt -= step;
      this.pitch = clamp(this.pitch - step * DEG, -89 * DEG, 89 * DEG);
    }

    // Prompt: revive a downed teammate, else loot.
    this.prompt = null;
    const me = this.predictor.state;
    if (alive) {
      for (const e of this.remoteView) {
        if (e.team === this.opts.start.team && e.life === 'downed' && Math.hypot(e.x - me.x, e.z - me.z) < REVIVE_RANGE) {
          this.prompt = `[Hold F] Revive ${e.name}`;
          break;
        }
      }
      if (!this.prompt) {
        this.eye.set(me.x, me.y + me.eyeHeight, me.z);
        const d = lookDirection(this.yaw, this.pitch);
        this.fwd.set(d.x, d.y, d.z);
        this.tmp.set(me.x, me.y, me.z);
        const target = this.loot.findInteraction(this.eye, this.fwd, this.tmp);
        this.prompt = target ? this.loot.promptFor(target) : null;
      }
    }
  }

  /** Immediate, cosmetic feedback; the server decides hits. */
  private localFire(weapon: WeaponId, rarity: Parameters<typeof recoilFor>[1]): void {
    const def = WEAPONS[weapon];
    this.fireCooldown += fireIntervalSeconds(def);
    this.lastShot = 0;
    this.bloom = Math.min(BLOOM_MAX, this.bloom + def.bloomPerShot);
    const kick = recoilFor(def, rarity) * (1 - 0.25 * this.adsT);
    this.pitch = clamp(this.pitch + kick * DEG, -89 * DEG, 89 * DEG);
    this.yaw += (Math.random() - 0.5) * kick * 0.5 * DEG;
    this.recoilDebt += kick * 0.6;
    this.viewmodel.fire(kick);
    const camera = this.opts.camera;
    camera.updateMatrixWorld(true);
    const muzzle = this.viewmodel.muzzleWorld(new THREE.Vector3(), camera);
    const d = lookDirection(this.yaw, this.pitch);
    const end = camera.getWorldPosition(new THREE.Vector3()).addScaledVector(this.tmp.set(d.x, d.y, d.z), Math.min(def.maxRange, 200));
    this.effects.tracer(muzzle, end);
  }

  // ---------- Rendering ----------

  render(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);
    const { camera, net } = this.opts;
    this.predictor.update(dt);
    const sample = this.buffer.sample(net.serverNow() - INTERP_DELAY_MS);
    this.viewTick = sample.viewTick;
    this.remoteView = sample.entities.filter(e => e.id !== this.selfId);
    const snap = this.latest;
    const spectating = snap?.self.spectating ?? null;
    const watched = spectating ? this.remoteView.find(e => e.id === spectating) : undefined;
    // The spectate camera sits in the watched teammate's head: don't draw their body around it.
    this.remotes.update(watched ? this.remoteView.filter(e => e !== watched) : this.remoteView, dt, camera);
    this.reviveT = snap?.self.vitals.life === 'downed' && snap.self.vitals.revivedBy ? this.reviveT + dt : 0;
    camera.rotation.order = 'YXZ';
    if (watched) {
      camera.position.set(watched.x, watched.y + (watched.crouching ? 1.1 : 1.65), watched.z);
      camera.rotation.set(watched.pitch, -watched.yaw, 0);
    } else {
      const p = this.predictor.renderPosition();
      camera.position.set(p.x, p.y + this.predictor.state.eyeHeight, p.z);
      camera.rotation.set(this.pitch, -this.yaw, 0);
    }

    // Viewmodel: the active weapon while alive, nothing while downed, dead or spectating.
    const self = snap?.self;
    const active = self && self.vitals.life === 'alive' && !watched ? self.slots[this.slot] : null;
    const weapon = active ? active.weapon : null;
    if (weapon !== this.shownWeapon) { this.viewmodel.setWeapon(weapon); this.shownWeapon = weapon; }

    const hip = this.settings.fov;
    const targetFov = active ? hip + (adsFovFor(WEAPONS[active.weapon], active.rarity) - hip) * this.adsT : hip;
    const next = damp(camera.fov, targetFov, 18, dt);
    if (Math.abs(next - camera.fov) > 0.001) { camera.fov = Math.abs(next - targetFov) < 0.01 ? targetFov : next; camera.updateProjectionMatrix(); }

    const st = this.predictor.state;
    let cycle: number | null = null;
    if (active) {
      const def = WEAPONS[active.weapon];
      if ((def.mode === 'pump' || def.mode === 'bolt') && this.fireCooldown > 0) {
        cycle = 1 - this.fireCooldown / fireIntervalSeconds(def);
        if (cycle < 0.15) cycle = null;
      }
    }
    this.viewmodel.update(dt, {
      adsT: this.adsT, reload: self?.reload ?? null, cycle,
      speed: Math.hypot(st.vx, st.vz), grounded: st.grounded, sprinting: st.sprinting, crouching: st.crouching,
      lookDx: this.lookDx, lookDy: this.lookDy,
    });
    this.lookDx = this.lookDy = 0;

    if (snap) this.storm.update(snap.storm, dt, camera.position);
    this.effects.update(dt);
    this.loot.update(dt, camera.position);
  }

  // ---------- HUD ----------

  hudState(): HudState {
    const snap = this.latest;
    const st = this.predictor.state;
    const base: HudState = {
      hp: 100, armor: 0, plates: 0, medkits: 0, slots: [null, null], activeSlot: this.slot, reserve: 0, ammoType: null,
      reloadProgress: null, channel: null, kills: 0, alive: 0, pingMs: Math.round(this.opts.net.rttMs),
      spread: 0, ads: this.adsT > 0.5, prompt: this.prompt, x: st.x, z: st.z, yaw: this.yaw, pings: this.pings.map(p => ({ ...p })),
    };
    if (!snap) return base;
    const self = snap.self, v = self.vitals;
    const view = (s: typeof self.slots[number]): WeaponSlotView | null => s && {
      weapon: s.weapon, rarity: s.rarity, name: weaponName(s.weapon, s.rarity), ammoInMag: s.ammoInMag, magSize: magazineSize(WEAPONS[s.weapon], s.rarity),
    };
    const active = self.slots[this.slot];
    const def = active ? WEAPONS[active.weapon] : null;
    const myTeam = this.opts.start.team;
    const mates = this.remoteView.filter(e => e.team === myTeam);
    const squad = this.opts.start.players
      .filter(p => p.team === myTeam && p.id !== this.selfId)
      .map(p => {
        const e = mates.find(m => m.id === p.id);
        return { name: p.name, hp: e?.hp ?? 0, armor: e?.armor ?? 0, life: e ? e.life : this.lifeById.get(p.id) ?? 'dead' };
      });
    const storm = snap.storm;
    const watched = self.spectating ? this.remoteView.find(e => e.id === self.spectating) : undefined;
    const px = watched ? watched.x : st.x, pz = watched ? watched.z : st.z;
    const channelLabel = v.channel ? (v.channel.kind === 'plate' ? 'Applying plate' : v.channel.kind === 'medkit' ? 'Using medkit' : `Reviving ${this.name(v.channel.targetId)}`) : '';
    return {
      ...base,
      hp: Math.round(v.hp),
      armor: Math.round(v.armor),
      plates: v.plates,
      medkits: v.medkits,
      slots: [view(self.slots[0]), view(self.slots[1])],
      reserve: def ? self.ammo[def.ammo] : 0,
      ammoType: def ? def.ammo : null,
      reloadProgress: self.reload,
      channel: v.channel ? { label: channelLabel, progress: Math.min(1, v.channel.t / v.channel.total) } : null,
      kills: self.kills,
      alive: snap.alive,
      spread: def ? currentSpread(def, this.adsT > 0.5, this.bloom, Math.hypot(st.vx, st.vz) > 5, !st.grounded) : 0,
      x: px, z: pz,
      yaw: watched ? watched.yaw : this.yaw,
      storm: { ...storm, inStorm: inStorm(storm, px, pz) },
      downed: v.life === 'downed'
        ? { bleed: v.downedHp / 100, revive: v.revivedBy ? Math.min(1, this.reviveT / REVIVE_SECONDS) : null }
        : null,
      spectating: watched ? watched.name : null,
      killFeed: [...this.killFeed],
      squad: this.opts.start.config.mode === 'duos' ? squad : [],
      teammates: mates.filter(m => m.life !== 'dead').map(m => ({ x: m.x, z: m.z, name: m.name })),
      teamsAlive: snap.teamsAlive,
    };
  }

  togglePing(x: number, z: number): void {
    const i = this.pings.findIndex(p => Math.hypot(p.x - x, p.z - z) < PING_TOGGLE_RADIUS);
    if (i >= 0) { this.pings.splice(i, 1); return; }
    this.pings.push({ x, z });
    while (this.pings.length > MAX_PINGS) this.pings.shift();
  }

  applySettings(s: Settings): void { this.settings = s; }

  /**
   * Out of the match with nobody left to spectate (Solo, or the whole squad is gone), as a provisional
   * result: the server only sends matchEnd when the match finishes, which can be many minutes later.
   * Placement = teams still alive + 1. Null while alive, downed or spectating a teammate.
   */
  eliminatedResult(): MatchResult | null {
    const snap = this.latest;
    if (!snap || snap.self.vitals.life !== 'dead' || snap.self.spectating) return null;
    return { placement: snap.teamsAlive + 1, kills: snap.self.kills, winners: [], winnerNames: [] };
  }

  /** Remove everything this session added to the scene and stop listening to the server. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    this.remotes.dispose();
    this.storm.dispose();
    this.loot.dispose();
    this.effects.dispose();
    this.viewmodel.setWeapon(null);
    // ViewModel has no dispose(): take its holder (muzzle light) off the camera so the next session's
    // viewmodel isn't drawn next to a stale one. Arm/weapon materials are shared with AssetManager templates.
    this.opts.camera.getObjectByName('viewmodel')?.removeFromParent();
    this.latest = null;
    this.remoteView = [];
  }
}
