/**
 * Online session (Phase 2 + 3). The server is authoritative; this client:
 *  - predicts its own movement with the shared stepMove and reconciles on every snapshot (net/prediction),
 *  - renders remote players INTERP_DELAY_MS in the past (net/interpolation) and tells the server which
 *    tick it was looking at (PlayerInput.viewTick) so hits are lag-compensated,
 *  - applies loot deltas, storm state and match events from snapshots,
 *  - shows local-only feedback (viewmodel kick, muzzle flash, predicted tracers) the moment you fire.
 * Phase 3:
 *  - the drop: riding inside the plane's cargo bay (server-driven position), then freefall and parachute in third
 *    person (predicted through stepMove → stepAir), the plane model for everyone while Snapshot.planeT is set;
 *  - the Gulag: when SelfSnap.zone is 'gulag' the arena replaces the island (rendering, prediction, tracers);
 *  - sound cues through GameEvents.onSound (hit confirmations stay on onHit);
 *  - the end: beginVictory() hands the camera to a final-kill replay and the winner's dance (victory.ts);
 *  - dispose() removes everything from the scene so the lobby can start another match without a reload.
 * The camera always uses rotation order 'YXZ' with rotation.y = -yaw (main.ts derives the audio listener from it).
 */
import * as THREE from 'three';
import { buildPropColliders, type PropColliders } from '../../../shared/src/colliders';
import { coverPrompt } from '../../../shared/src/cover';
import type { Island } from '../../../shared/src/island';
import { weaponButtons } from '../../../shared/src/movement';
import type { LootLayout } from '../../../shared/src/loot';
import {
  BTN, DOWNED_SPEED_SCALE, INTERP_DELAY_MS, REVIVE_RANGE, REVIVE_SECONDS, SELF_REVIVE_CHANCE,
  type AirPhase, type EntitySnap, type MatchEvent, type MatchResult, type MatchStart, type MoveOptions, type PlayerInput, type Snapshot,
  type Vitals, type Zone,
} from '../../../shared/src/protocol';
import { currentSpread, lookDirection, raycastWorld } from '../../../shared/src/combat';
import { heightAboveGround, planeAt } from '../../../shared/src/drop';
import { createGulagArena } from '../../../shared/src/gulag';
import { inStorm } from '../../../shared/src/storm';
import { WEAPONS, adsFovFor, fireIntervalSeconds, magazineSize, recoilFor, type WeaponId } from '../../../shared/src/weapons';
import type { NetClient } from '../net/NetClient';
import { Predictor } from '../net/prediction';
import { SnapshotBuffer } from '../net/interpolation';
import type { AssetManagerApi, GameEvents, GameSessionApi, HitKind, HudState, InputApi, Settings, WeaponSlotView } from '../types';
import { GulagView } from '../world/GulagView';
import { killFeedLine } from '../ui/Hud';
import { StormWall } from '../world/StormWall';
import {
  airHud, airPrompt, airTransition, airTransitionCue, gulagCues, planeTimeAt, selfCues, windStrength,
  type AirHud, type PlaneClock,
} from './airState';
import { ShotEffects } from './effects';
import { FlyCamera } from './flyCamera';
import { LootManager } from './loot';
import { clamp, damp, DEG, leanRoll } from './math';
import { PlaneView } from './PlaneView';
import { RemotePlayers } from './RemotePlayers';
import { SelfShadow } from './selfShadow';
import { floorAt, shotSurface } from './surface';
import { ReplayRecorder, VictoryScene } from './victory';
import { ViewModel } from './viewmodel';
import { weaponName } from './weapons';

const BASE_SENS = 0.0022;
const ADS_SPEED = 1 / 0.18;
const BLOOM_DECAY = 4;
const BLOOM_MAX = 8;
const MAX_PINGS = 3;
const PING_TOGGLE_RADIUS = 15;
const KILL_FEED_MAX = 5;
/** Third-person camera while airborne: distance behind the jumper, and how fast camera changes settle (1/s). */
const FREEFALL_CAM_DIST = 5.2;
const CHUTE_CAM_DIST = 8;
const CAM_SETTLE = 3.2;
/** Most jumpers drawn sitting and standing in the cargo bay. */
const BAY_PASSENGERS = 12;
/** Time taken to walk from mid-cabin to the ramp, ending just after the doors open. */
const BAY_WALK_SECONDS = 6;
/** Extra FOV (degrees) at full wind speed in freefall. */
const WIND_FOV = 14;
/** A Space press this recent (ms) counts as the reason the parachute opened. */
const DEPLOY_PRESS_MS = 1500;
/** Spectating: clicks this soon (ms) after elimination are still the fight's, not a change of view. */
const SPECTATE_CLICK_DELAY_MS = 900;
/** The free camera starts this far above where you fell, or above the ground after the Gulag (m). */
const FLY_RISE = 4;
const FLY_START_HEIGHT = 60;
/** The free camera reports its position at most this often (ms), after moving this far (m). */
const FLY_REPORT_MS = 250;
const FLY_REPORT_DISTANCE = 4;
/** A followed player at least this fast (m/s) holds their weapon as if sprinting. */
const FOLLOW_SPRINT_SPEED = 6.2;
/** Air buttons: steering + Space only. Nothing else works airborne. */
const AIR_BUTTONS = BTN.forward | BTN.back | BTN.left | BTN.right | BTN.jump;
/** Must match server/src/match/Match.ts CHANNEL_SPEED (movement while plating / healing / reviving). */
const CHANNEL_SPEED = 0.55;
/** Accumulated wheel delta (about pixels) for one weapon swap, so trackpads don't swap every frame. */
const WHEEL_SWAP_THRESHOLD = 50;
const WHEEL_IDLE_RESET = 0.2;

/**
 * Held keys → PlayerInput.buttons. Plate X / 4, medkit H / 5, cover V, interact + revive F / E; 1 / 2 / Q / wheel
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
  if (input.down('KeyV')) b |= BTN.cover;
  return b;
}

/** Mirrors the server's MoveOptions (Match.applyInput) exactly; any difference mispredicts every input. */
export function netMoveOptions(v: Pick<Vitals, 'life' | 'channel'>, buttons: number): MoveOptions {
  if (v.life === 'downed') return { ads: false, speedScale: DOWNED_SPEED_SCALE, canSprint: false };
  const channel = v.channel !== null;
  return { ads: (buttons & BTN.ads) !== 0, speedScale: channel ? CHANNEL_SPEED : 1, canSprint: !channel };
}

/** What a player who is bleeding out can still do. mateUp: a Duos teammate is standing. */
export function downedHint(v: Pick<Vitals, 'medkits' | 'channel' | 'selfReviveUsed' | 'revivedBy'>, mateUp: boolean): string {
  if (v.revivedBy) return 'Hold on, your teammate is with you';
  const chance = `${Math.round(SELF_REVIVE_CHANCE * 100)}% chance`;
  if (v.channel?.kind === 'self-revive') return `Applying a medkit to yourself: ${chance} it works`;
  const self = v.medkits > 0 && !v.selfReviveUsed ? `Press H to try a medkit on yourself (${chance}).` : 'Crawl to cover.';
  return mateUp ? `${self} Your teammate can revive you` : self;
}

/** Prompt next to a downed teammate. */
export function revivePrompt(name: string, medkits: number): string {
  return medkits > 0 ? `[Hold F] Revive ${name} · [H] Use medkit (full HP)` : `[Hold F] Revive ${name}`;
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
  /** The island's world view: hidden while the local player is in the Gulag arena. */
  world?: { root: THREE.Object3D };
}

export class NetGameSession implements GameSessionApi {
  private readonly predictor: Predictor;
  private readonly buffer = new SnapshotBuffer();
  private readonly remotes: RemotePlayers;
  private readonly storm = new StormWall();
  private readonly loot: LootManager;
  private readonly viewmodel: ViewModel;
  private readonly effects: ShotEffects;
  private readonly plane: PlaneView;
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
  private aiming = false;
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
  // Phase 3
  private zone: Zone = 'island';
  private arena: Island | null = null;
  private gulagView: GulagView | null = null;
  private planeClock: PlaneClock | null = null;
  private planePos: { x: number; y: number; z: number; yaw: number } | null = null;
  private readonly shadow: SelfShadow;
  private readonly recorder = new ReplayRecorder();
  private lastKill: { killer: string | null; victim: string } | null = null;
  private victory: VictoryScene | null = null;
  /** Camera view of the last frame; when it changes, camShift carries the old position over and fades out. */
  private view: 'bay' | 'third' | 'first' | 'spectate' | 'fly' | null = null;
  private readonly camShift = new THREE.Vector3();
  private readonly lastCam = new THREE.Vector3();
  private readonly jumped = new Set<string>();
  private lastJumpPress = -Infinity;
  private shakeT = 0;
  /** Free spectator camera, while flying it. */
  private fly: FlyCamera | null = null;
  private flySentAt = 0;
  private flySentX = 0;
  private flySentZ = 0;
  private spectatorSince = 0;
  /** Tick of the first snapshot with our team's placement (survival time on the results). */
  private outTick: number | null = null;
  /** The followed player last frame, for the speed that moves their weapon. */
  private followed: { id: string; x: number; z: number; speed: number } | null = null;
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
    this.islandProps = buildPropColliders(island, loot.containers);
    this.predictor = new Predictor(island, undefined, this.islandProps);
    this.loot = new LootManager(scene, assets, island, loot);
    this.remotes = new RemotePlayers(scene, assets, start.team);
    this.effects = new ShotEffects(scene, {
      floor: (x, y, z) => floorAt(this.island, this.props, x, y, z),
      onCasing: (p, surface, shell) => opts.events.onSound({ kind: 'casing', surface, shell, x: p.x, y: p.y, z: p.z }),
    });
    this.viewmodel = new ViewModel(camera, assets, this.effects);
    this.shadow = new SelfShadow(scene, assets);
    this.plane = new PlaneView(scene, assets);
    scene.add(this.storm.root);
    this.unsubscribe = opts.net.on('snapshot', m => this.onSnapshot(m.snap));
  }

  get selfId(): string { return this.opts.start.selfId; }

  /** The Island the local player currently moves and shoots in. */
  private get island(): Island {
    return this.zone === 'gulag' && this.arena ? this.arena : this.opts.island;
  }

  /** Props that collide and stop shots where we are (the arena has none). */
  private get props(): PropColliders | null {
    return this.zone === 'gulag' ? null : this.islandProps;
  }

  /** Predicted air phase ('plane' is server-driven; stepMove leaves it alone). */
  private get air(): AirPhase | null {
    return this.predictor.state.air ?? null;
  }

  // ---------- Snapshots ----------

  /** Been to the Gulag this match (it is once per match), so a later elimination is final. */
  private gulagUsed = false;
  /** Kestrel Isle's static props (trees, rocks, crates), as the server's Match builds them. */
  private readonly islandProps: PropColliders;

  private moveOptions(s: Snapshot, buttons: number): MoveOptions {
    return netMoveOptions(s.self.vitals, buttons);
  }

  private onSnapshot(snap: Snapshot): void {
    if (this.disposed) return;
    const prev = this.latest;
    const first = prev === null;
    this.latest = snap;
    if (snap.self.gulag) this.gulagUsed = true;
    const zone: Zone = snap.self.zone ?? 'island';
    const zoneChanged = zone !== this.zone;
    if (zoneChanged) this.enterZone(zone, snap);
    if (snap.self.spectator && !prev?.self.spectator) this.spectatorSince = performance.now();
    if (snap.self.placed !== null) this.outTick ??= snap.tick;
    this.buffer.push(snap);
    this.planeClock = snap.planeT !== null && snap.planeT !== undefined ? { t: snap.planeT, time: snap.time } : null;

    const prevAir = prev ? prev.self.move.air ?? null : null;
    const nextAir = snap.self.move.air ?? null;
    if (first) {
      this.predictor.reset(snap.self.move, snap.self.ack);
      this.yaw = snap.self.move.yaw;
      this.pitch = snap.self.move.pitch;
      // The match opens in the cargo bay, facing the open ramp.
      if (nextAir === 'plane' && this.opts.start.plane) { this.yaw = this.opts.start.plane.yaw + Math.PI; this.pitch = -4 * DEG; }
      this.slot = snap.self.active;
      this.serverActive = snap.self.active;
    } else if (!zoneChanged) {
      // Adopt a server-side switch (pickup into an empty slot) once the server has seen our latest slot request.
      if (snap.self.active !== this.serverActive && snap.self.ack >= this.slotRequestSeq) this.slot = snap.self.active;
      this.serverActive = snap.self.active;
      this.predictor.reconcile(snap.self, this.moveOptions(snap, this.opts.input.down('Mouse2') ? BTN.ads : 0));
      // Leaving the plane: the predicted state sat at the last plane position, so don't smooth from it.
      if (prevAir !== nextAir && prevAir === 'plane') this.predictor.clearOffset();
    } else {
      this.serverActive = snap.self.active;
    }

    // Loot lives on the island; ignore anything sent while we are in the arena.
    if (zone === 'island') {
      for (const id of snap.lootRemoved) this.loot.removeById(id);
      for (const c of snap.containersOpened) this.loot.openById(c, false);
      for (const f of snap.lootAdded) this.loot.spawn({ ...f.item }, f.x, f.y, f.z, undefined, f.id);
    }
    const shooters = new Set<string>();
    for (const ev of snap.events) this.onEvent(ev, snap, shooters);
    if (prev) this.emitCues(prev, snap, zoneChanged);
  }

  /** Swap the rendered world and the prediction Island between Kestrel Isle and the Gulag arena. */
  private enterZone(zone: Zone, snap: Snapshot): void {
    this.zone = zone;
    const gulag = zone === 'gulag';
    if (gulag && !this.arena) {
      this.arena = createGulagArena();
      this.gulagView = new GulagView(this.opts.scene, this.arena);
    }
    this.gulagView?.setActive(gulag);
    if (this.opts.world) this.opts.world.root.visible = !gulag;
    this.loot.setVisible(!gulag);
    this.storm.root.visible = !gulag;
    // The arena has no props; back on the island, collide with the same prop set as the server again.
    this.predictor.setIsland(this.island, snap.self.move, snap.self.ack, gulag ? null : this.islandProps);
    this.buffer.clear();
    this.remoteView = [];
    this.effects.clear();
    this.recorder.clear();
    this.view = null;
    this.yaw = snap.self.move.yaw;
    this.pitch = snap.self.move.pitch;
    this.slot = snap.self.active;
    this.recoilDebt = 0;
    this.bloom = 0;
    this.adsT = 0;
  }

  private emitCues(prev: Snapshot, snap: Snapshot, zoneChanged: boolean): void {
    const { events } = this.opts;
    const t = airTransition(prev.self.move.air ?? null, snap.self.move.air ?? null, performance.now() - this.lastJumpPress < DEPLOY_PRESS_MS);
    const airCue = airTransitionCue(t);
    if (airCue) events.onSound(airCue);
    if (t === 'auto-deploy') events.onToast('Parachute auto-deployed');
    else if (t === 'redeploy') events.onToast('Back in the fight! Steer your parachute with WASD');
    for (const cue of gulagCues(prev.self.gulag ?? null, snap.self.gulag ?? null)) events.onSound(cue);
    if (!zoneChanged && snap.self.vitals.life !== 'dead') for (const cue of selfCues(prev.self, snap.self)) events.onSound(cue);
  }

  private name(id: string | null): string {
    return id ? this.names.get(id) ?? 'Someone' : 'The storm';
  }

  private pushFeed(line: string): void {
    this.killFeed.unshift(line);
    if (this.killFeed.length > KILL_FEED_MAX) this.killFeed.length = KILL_FEED_MAX;
  }

  private onEvent(ev: MatchEvent, snap: Snapshot, shooters: Set<string>): void {
    const { events } = this.opts;
    switch (ev.type) {
      case 'kill': {
        this.lifeById.set(ev.victim, 'dead');
        this.lastKill = { killer: ev.killer, victim: ev.victim };
        const how = ev.weapon ? WEAPONS[ev.weapon].name : null;
        this.pushFeed(killFeedLine(ev.killer ? this.name(ev.killer) : null, this.name(ev.victim), how, ev.cause));
        if (ev.victim === this.selfId) {
          const toGulag = this.opts.start.config.gulag && snap.gulagOpen && !snap.self.gulag && this.zone === 'island';
          events.onToast(toGulag ? 'You were eliminated. Heading to the Gulag…' : 'You were eliminated');
        } else if (ev.killer === this.selfId) events.onToast(`Eliminated ${this.name(ev.victim)}`);
        break;
      }
      case 'down':
        this.lifeById.set(ev.victim, 'downed');
        this.pushFeed(`${this.name(ev.attacker)} downed ${this.name(ev.victim)}`);
        if (ev.victim === this.selfId) events.onToast('You are down and bleeding out!');
        break;
      case 'revive':
        this.lifeById.set(ev.target, 'alive');
        if (ev.reviver === ev.target) {
          this.pushFeed(`${this.name(ev.target)} got back up`);
          if (ev.target === this.selfId) events.onToast('The medkit worked! You are back up');
        } else if (ev.target === this.selfId) events.onToast(`${this.name(ev.reviver)} revived you`);
        else if (ev.reviver === this.selfId) events.onToast(`Revived ${this.name(ev.target)}`);
        break;
      case 'hit': {
        const kind: HitKind = ev.kind === 'down' ? 'kill' : ev.kind;
        events.onHit(kind);
        break;
      }
      case 'damaged':
        // Damage taken. The hitmarker is for hits we land, so it is not shown here.
        events.onSound({ kind: 'hurt' });
        break;
      case 'toast':
        events.onToast(ev.text);
        break;
      case 'shot': {
        if (ev.id === this.selfId) break; // our own tracers are drawn locally when we fire
        this.tmp.set(ev.from.x, ev.from.y, ev.from.z);
        this.tmp2.set(ev.to.x, ev.to.y, ev.to.z);
        this.effects.tracer(this.tmp, this.tmp2);
        this.recorder.shot(this.tmp, this.tmp2);
        this.fwd.subVectors(this.tmp2, this.tmp).normalize();
        this.effects.strike(this.tmp2, this.fwd, shotSurface(this.island, this.props, this.tmp2, this.fwd));
        // One gunshot per shooter per snapshot (shotguns send a shot event per pellet).
        if (!shooters.has(ev.id)) {
          shooters.add(ev.id);
          const weapon = snap.entities.find(e => e.id === ev.id)?.weapon;
          if (weapon && ev.id === snap.self.spectating && this.shownWeapon === weapon) this.viewmodel.fire(recoilFor(WEAPONS[weapon], 'worn'));
          if (weapon) events.onSound({ kind: 'fire', weapon, local: false, x: ev.from.x, y: ev.from.y, z: ev.from.z });
        }
        break;
      }
      case 'gulag': {
        if (ev.winner === this.selfId || ev.loser === this.selfId) break; // our own result comes through SelfSnap.gulag
        if (ev.winner && this.names.has(ev.winner)) this.pushFeed(`${this.name(ev.winner)} won the Gulag`);
        break;
      }
    }
  }

  // ---------- Input → server ----------

  update(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);
    const { input, camera, net } = this.opts;
    const snap = this.latest;
    if (!snap || this.disposed) { input.consumeMouse(); input.consumeWheel(); return; }
    if (snap.self.spectator) { this.updateSpectator(dt, snap); return; }
    const self = snap.self;
    const alive = self.vitals.life === 'alive';
    const downed = self.vitals.life === 'downed';
    const air = this.air;

    // Look (client-owned; the server takes yaw/pitch from the input). In the plane you look around the bay.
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
    if (air) b &= air === 'plane' ? BTN.jump : AIR_BUTTONS;
    if (!alive && !downed) b = 0;
    if (air && input.pressed('Space')) this.lastJumpPress = performance.now();

    const partial: Omit<PlayerInput, 'seq'> = { dt, buttons: b, yaw: this.yaw, pitch: this.pitch, slot: this.slot, viewTick: this.viewTick };
    const msg = this.predictor.createInput(partial, this.moveOptions(snap, b));
    if (this.slot !== this.sentSlot) { this.sentSlot = this.slot; this.slotRequestSeq = msg.seq; }
    net.send({ t: 'input', inputs: [msg] });

    // ADS blend and local fire feedback (none airborne, none while frozen in / done with a Gulag round).
    const g = self.gulag?.state;
    const canShoot = alive && !air && g !== 'countdown' && g !== 'won' && g !== 'lost' && g !== 'queued';
    const active = self.slots[this.slot];
    const wantAds = canShoot && !!active && (b & BTN.ads) !== 0 && self.reload === null && !this.predictor.state.sprinting;
    if (wantAds !== this.aiming) { this.aiming = wantAds; this.opts.events.onSound({ kind: 'ads', on: wantAds }); }
    this.adsT = clamp(this.adsT + (wantAds ? 1 : -1) * ADS_SPEED * dt, 0, 1);
    this.bloom = Math.max(0, this.bloom - BLOOM_DECAY * dt);
    // Same carry-over as the server's tickArsenal: while cycling, the overshoot below 0 counts toward the
    // next shot, so the local muzzle flash / recoil keeps the server's rpm at any frame rate.
    const wasCooling = this.fireCooldown > 0;
    this.fireCooldown = wasCooling ? this.fireCooldown - dt : 0;
    this.lastShot += dt;
    // Not while the weapon is still coming up from a sprint, exactly like the server.
    const firing = (weaponButtons(this.predictor.state, b) & BTN.fire) !== 0;
    // Mirrors the server: firing cancels a plate/medkit/revive channel, and nothing fires mid-vault.
    if (canShoot && active && firing && self.reload === null && !this.predictor.state.vault && this.fireCooldown <= 0 && active.ammoInMag > 0) {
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

    // Prompt: airborne hints, else revive a downed teammate, else loot (island only).
    this.prompt = null;
    const me = this.predictor.state;
    if (air) {
      this.prompt = airPrompt(this.airState());
    } else if (alive) {
      for (const e of this.remoteView) {
        if (e.team === this.opts.start.team && e.life === 'downed' && Math.hypot(e.x - me.x, e.z - me.z) < REVIVE_RANGE) {
          this.prompt = revivePrompt(e.name, self.vitals.medkits);
          break;
        }
      }
      if (!this.prompt && this.zone === 'island') {
        this.eye.set(me.x, me.y + me.eyeHeight, me.z);
        const d = lookDirection(this.yaw, this.pitch);
        this.fwd.set(d.x, d.y, d.z);
        this.tmp.set(me.x, me.y, me.z);
        const target = this.loot.findInteraction(this.eye, this.fwd, this.tmp);
        this.prompt = target ? this.loot.promptFor(target) : null;
      }
      if (!this.prompt && me.cover) this.prompt = coverPrompt(me.cover);
    }
  }

  /** Eliminated: change whose view we follow, or fly. The server decides who is followed (SelfSnap.spectating). */
  private updateSpectator(dt: number, snap: Snapshot): void {
    const { input, net } = this.opts;
    const { dx, dy } = input.consumeMouse();
    input.consumeWheel();
    this.prompt = null;
    this.adsT = 0;
    this.aiming = false;
    this.bloom = 0;
    this.fireCooldown = 0;

    const clicks = performance.now() - this.spectatorSince > SPECTATE_CLICK_DELAY_MS;
    if (input.pressed('KeyE') || (clicks && input.pressed('Mouse0'))) net.send({ t: 'spectate', view: 'next' });
    else if (input.pressed('KeyQ') || (clicks && input.pressed('Mouse2'))) net.send({ t: 'spectate', view: 'prev' });
    else if (snap.self.spectating && input.pressed('KeyF')) net.send({ t: 'spectate', view: 'free' });

    const fly = this.fly;
    if (!fly || snap.self.spectating) return;
    const sens = BASE_SENS * this.settings.sensitivity;
    this.yaw = (((this.yaw + dx * sens) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    this.pitch = clamp(this.pitch - dy * sens * (this.settings.invertY ? -1 : 1), -89 * DEG, 89 * DEG);
    fly.update(dt, input, this.yaw, this.pitch);
    const now = performance.now();
    if (now - this.flySentAt >= FLY_REPORT_MS && Math.hypot(fly.x - this.flySentX, fly.z - this.flySentZ) >= FLY_REPORT_DISTANCE) {
      this.flySentAt = now; this.flySentX = fly.x; this.flySentZ = fly.z;
      net.send({ t: 'spectateMove', x: fly.x, z: fly.z });
    }
  }

  /** Start flying from the current view, or over the safe zone when there is none on the island (after the Gulag). */
  private startFlying(snap: Snapshot): FlyCamera {
    const island = this.opts.island, cam = this.opts.camera;
    if (this.view === null) {
      const { x, z } = snap.storm;
      this.pitch = -25 * DEG;
      this.fly = new FlyCamera(island, x, Math.max(0, island.heightAt(x, z)) + FLY_START_HEIGHT, z);
    } else {
      if (this.view === 'spectate') { this.yaw = -cam.rotation.y; this.pitch = cam.rotation.x; }
      this.fly = new FlyCamera(island, this.lastCam.x, this.lastCam.y + (this.view === 'spectate' ? 0 : FLY_RISE), this.lastCam.z);
    }
    // Always report the first position.
    this.flySentAt = 0; this.flySentX = this.flySentZ = Infinity;
    return this.fly;
  }

  /** Horizontal speed (m/s) of the player we follow, smoothed. */
  private followSpeed(e: EntitySnap | undefined, dt: number): number {
    if (!e) { this.followed = null; return 0; }
    const f = this.followed;
    if (!f || f.id !== e.id) { this.followed = { id: e.id, x: e.x, z: e.z, speed: 0 }; return 0; }
    if (dt > 0) f.speed = damp(f.speed, Math.min(12, Math.hypot(e.x - f.x, e.z - f.z) / dt), 10, dt);
    f.x = e.x; f.z = e.z;
    return f.speed;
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
    this.opts.events.onSound({ kind: 'fire', weapon, local: true });
    const camera = this.opts.camera;
    camera.updateMatrixWorld(true);
    const muzzle = this.viewmodel.muzzleWorld(new THREE.Vector3(), camera);
    const d = lookDirection(this.yaw, this.pitch);
    const origin = camera.getWorldPosition(new THREE.Vector3());
    const range = Math.min(def.maxRange, 200);
    // Stop the tracer at the first wall, prop or terrain of the Island we are in (arena walls in the Gulag).
    const hit = raycastWorld(this.island, origin, d, range, this.props);
    const end = origin.clone().addScaledVector(this.tmp.set(d.x, d.y, d.z), hit ?? range);
    this.effects.tracer(muzzle, end);
    this.recorder.shot(muzzle, end);
    if (hit !== null) this.effects.strike(end, d, shotSurface(this.island, this.props, end, d));
  }

  // ---------- Rendering ----------

  /** Ourselves as other players see us, for third-person views. Team -1: no nameplate. */
  private selfEntity(): EntitySnap | null {
    const self = this.latest?.self;
    if (!self || self.vitals.life === 'dead' || this.air === 'plane') return null;
    const st = this.predictor.state, p = this.predictor.renderPosition();
    return {
      id: this.selfId, name: '', team: -1, x: p.x, y: p.y, z: p.z, yaw: this.yaw, pitch: this.pitch, crouching: st.crouching,
      life: self.vitals.life, weapon: self.slots[this.slot]?.weapon ?? null, rarity: null, fired: this.lastShot < 0.05,
      hp: null, armor: null, downedHp: null, air: this.air, leanX: st.leanX, leanZ: st.leanZ,
    };
  }

  /**
   * The match is over: play the final elimination in slow motion, then the winners' dance. Returns false when there
   * is nothing to show (aborted, or the winner was never in view). Poll victoryDone() and then dispose().
   */
  beginVictory(result: MatchResult, onPhase: (phase: 'replay' | 'dance') => void): boolean {
    if (this.disposed || this.victory || result.aborted || !result.winners.length) return false;
    const { scene, camera, assets, settings } = this.opts;
    const recorder = this.recorder;
    this.viewmodel.setWeapon(null);
    this.shownWeapon = undefined;
    this.shadow.update(null, 0);
    this.plane.leave();
    this.plane.update(null, 0);
    this.remotes.showDead = true;
    // Your own win leads; otherwise the first winner.
    const winners = [...result.winners].sort((a, b) => Number(b === this.selfId) - Number(a === this.selfId));
    this.victory = VictoryScene.create({
      scene, camera, assets, recorder, winners, kill: this.lastKill, fov: settings.fov,
      floor: (x, y, z) => floorAt(this.island, this.props, x, y, z).y,
      trace: (o, d, max) => raycastWorld(this.island, o, d, max, this.props),
      draw: (list, step) => this.remotes.update(list, step, camera),
      tracer: (from, to) => this.effects.tracer(from, to),
      onPhase,
    });
    return this.victory !== null;
  }

  /** True once the ending has played (or there is none). */
  get victoryDone(): boolean { return this.victory === null || this.victoryOver; }
  private victoryOver = false;

  render(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);
    if (this.disposed) return;
    if (this.victory) {
      if (this.victory.update(dt)) this.victoryOver = true;
      this.effects.update(dt * 0.5);
      return;
    }
    const { camera, net } = this.opts;
    this.predictor.update(dt);
    const sample = this.buffer.sample(net.serverNow() - INTERP_DELAY_MS);
    this.viewTick = sample.viewTick;
    this.remoteView = sample.entities.filter(e => e.id !== this.selfId);
    const snap = this.latest;
    const spectator = snap?.self.spectator ?? false;
    const spectating = snap?.self.spectating ?? null;
    const watched = spectating ? this.remoteView.find(e => e.id === spectating) : undefined;
    const st = this.predictor.state;
    const watchedSpeed = this.followSpeed(watched, dt);
    const air = spectator ? null : this.air;
    const me = this.selfEntity();
    this.remotes.showAllNames = spectator;
    if (!spectator || spectating) this.fly = null;
    // The spectate camera sits in the watched player's head: don't draw their body around it. Your own body is
    // only drawn while airborne, when the camera is behind it.
    const drawn = watched ? this.remoteView.filter(e => e !== watched) : this.remoteView;
    this.remotes.update(!watched && me && (air === 'freefall' || air === 'parachute') ? [...drawn, me] : drawn, dt, camera);
    this.recorder.record(dt, me ? [...this.remoteView, me] : this.remoteView);
    this.reviveT = snap?.self.vitals.life === 'downed' && snap.self.vitals.revivedBy ? this.reviveT + dt : 0;

    // The plane flies for everyone on the island while the server reports a route time.
    const route = this.opts.start.plane;
    const t = route ? planeTimeAt(this.planeClock, net.serverNow(), route.duration) : null;
    this.planePos = t !== null && route && this.zone === 'island' ? planeAt(route, t) : null;
    this.plane.update(this.planePos, dt);
    const riding = air === 'plane' && !watched;
    if (riding) {
      this.plane.board(Math.min(BAY_PASSENGERS, this.opts.start.players.length - 1));
      for (const e of this.remoteView) if (e.air && !this.jumped.has(e.id)) { this.jumped.add(e.id); this.plane.jumpOne(); }
      this.plane.updateBay(dt, !!route && t !== null && t >= route.doorsOpen);
    } else if (this.view === 'bay') this.plane.leave();

    camera.rotation.order = 'YXZ';
    let wind = 0;
    const view = spectating ? 'spectate' : spectator ? 'fly' : riding ? 'bay' : air ? 'third' : 'first';
    if (watched) {
      const lx = watched.leanX ?? 0, lz = watched.leanZ ?? 0;
      camera.position.set(watched.x + lx, watched.y + (watched.life === 'downed' ? 0.6 : watched.crouching ? 1.1 : 1.65), watched.z + lz);
      camera.rotation.set(watched.pitch, -watched.yaw, leanRoll(lx, lz, watched.yaw));
    } else if (spectating) {
      // Just switched to someone far away: hold the view for the moment it takes them to arrive.
      camera.position.copy(this.lastCam);
    } else if (spectator && snap) {
      const fly = this.fly ?? this.startFlying(snap);
      camera.position.set(fly.x, fly.y, fly.z);
      camera.rotation.set(this.pitch, -this.yaw, 0);
    } else if (riding) {
      // Standing in the cargo bay (or at our own position, if the plane is already gone).
      if (this.planePos) this.plane.bayEye(route && t !== null ? 1 - (route.doorsOpen + 1 - t) / BAY_WALK_SECONDS : 1, camera.position);
      else camera.position.set(st.x, st.y + 1.65, st.z);
      // Rumble underfoot.
      this.shakeT += dt;
      camera.position.y += Math.sin(this.shakeT * 31) * 0.004 + Math.sin(this.shakeT * 5.3) * 0.008;
      camera.rotation.set(this.pitch, -this.yaw, Math.sin(this.shakeT * 1.1) * 0.006);
    } else {
      const p = this.predictor.renderPosition();
      if (air) {
        // Third person: behind and a little above the jumper, never inside a wall or the ground.
        const d = lookDirection(this.yaw, this.pitch), dist = air === 'parachute' ? CHUTE_CAM_DIST : FREEFALL_CAM_DIST;
        this.eye.set(p.x, p.y + (air === 'parachute' ? 2.4 : 1.3), p.z);
        this.fwd.set(-d.x, -d.y, -d.z);
        const wall = raycastWorld(this.island, this.eye, this.fwd, dist + 0.4, this.props);
        camera.position.copy(this.eye).addScaledVector(this.fwd, wall === null ? dist : Math.max(0.5, wall - 0.4));
      } else camera.position.set(p.x + st.leanX, p.y + st.eyeHeight, p.z + st.leanZ);
      camera.rotation.set(this.pitch, -this.yaw, leanRoll(st.leanX, st.leanZ, this.yaw));
      if (air) {
        // Wind: a little shake and roll that grow with speed.
        wind = windStrength(Math.hypot(st.vx, st.vz), Math.max(0, -st.vy)) * (air === 'parachute' ? 0.35 : 1);
        this.shakeT += dt;
        const s = wind * 0.03;
        camera.position.x += Math.sin(this.shakeT * 37) * s;
        camera.position.y += Math.sin(this.shakeT * 43 + 1) * s;
        camera.rotation.z = Math.sin(this.shakeT * 2.3) * 0.02 * wind;
      }
    }
    // Glide between the bay, third person and first person instead of cutting.
    if (view !== this.view) {
      this.camShift.subVectors(this.lastCam, camera.position);
      if (this.view === null || view === 'spectate' || this.view === 'spectate' || this.camShift.length() > 40) this.camShift.set(0, 0, 0);
      this.view = view;
    }
    this.camShift.multiplyScalar(Math.exp(-CAM_SETTLE * dt));
    camera.position.add(this.camShift);
    this.lastCam.copy(camera.position);

    // Viewmodel: the active weapon while alive on foot, nothing while airborne, downed or dead.
    const self = snap?.self;
    const active = self && self.vitals.life === 'alive' && !watched && !air ? self.slots[this.slot] : null;
    // Following someone on foot: the gun they hold.
    const weapon = watched ? (watched.life === 'alive' && !watched.air ? watched.weapon : null) : active ? active.weapon : null;
    if (weapon !== this.shownWeapon) { this.viewmodel.setWeapon(weapon); this.shownWeapon = weapon; }

    const hip = this.settings.fov;
    const targetFov = active ? hip + (adsFovFor(WEAPONS[active.weapon], active.rarity) - hip) * this.adsT : hip + wind * WIND_FOV;
    const next = damp(camera.fov, targetFov, active ? 18 : 4, dt);
    if (Math.abs(next - camera.fov) > 0.001) { camera.fov = Math.abs(next - targetFov) < 0.01 ? targetFov : next; camera.updateProjectionMatrix(); }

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
      ...(watched
        ? { speed: watchedSpeed, grounded: true, sprinting: watchedSpeed > FOLLOW_SPRINT_SPEED, crouching: watched.crouching }
        : { speed: Math.hypot(st.vx, st.vz), grounded: st.grounded, sprinting: st.sprinting, crouching: st.crouching }),
      lookDx: this.lookDx, lookDy: this.lookDy,
    });
    this.lookDx = this.lookDy = 0;

    const onFoot = self && !watched && !air && self.vitals.life !== 'dead' && this.settings.quality !== 'low';
    const at = onFoot ? this.predictor.renderPosition() : null;
    this.shadow.update(at && self ? {
      x: at.x, y: at.y, z: at.z, yaw: this.yaw, speed: Math.hypot(st.vx, st.vz), crouching: st.crouching,
      grounded: st.grounded || !!st.vault, downed: self.vitals.life === 'downed', weapon,
    } : null, dt);

    if (snap && this.zone === 'island') this.storm.update(snap.storm, dt, camera.position);
    this.effects.update(dt);
    if (this.zone === 'island') this.loot.update(dt, camera.position);
  }

  // ---------- HUD ----------

  /** Altimeter / speed / plane timers while airborne, else null. */
  private airState(): AirHud | null {
    const st = this.predictor.state;
    const air = this.air;
    const route = this.opts.start.plane;
    if (!air || !route) return null;
    if (air === 'plane') {
      const p = this.planePos ?? st;
      const t = planeTimeAt(this.planeClock, this.opts.net.serverNow(), route.duration);
      const alt = heightAboveGround(this.island, { ...st, x: p.x, y: p.y, z: p.z });
      return airHud('plane', st, alt, route, t);
    }
    return airHud(air, st, heightAboveGround(this.island, st), route, null);
  }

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
    const fly = self.spectator && !self.spectating ? this.fly : null;
    const air = self.spectator ? null : this.airState();
    const plane = air?.phase === 'plane' ? this.planePos : null;
    const px = watched ? watched.x : fly ? fly.x : plane ? plane.x : st.x, pz = watched ? watched.z : fly ? fly.z : plane ? plane.z : st.z;
    const channelLabel = v.channel ? (v.channel.kind === 'plate' ? 'Applying plate' : v.channel.kind === 'medkit' ? 'Using medkit' : v.channel.kind === 'self-revive' ? 'Applying medkit' : `Reviving ${this.name(v.channel.targetId)}`) : '';
    const inGulag = this.zone === 'gulag';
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
      spread: def && !air ? currentSpread(def, this.adsT > 0.5, this.bloom, Math.hypot(st.vx, st.vz) > 5, !st.grounded) : 0,
      x: px, z: pz,
      yaw: watched ? watched.yaw : this.yaw,
      storm: inGulag ? undefined : { ...storm, inStorm: inStorm(storm, px, pz) && !air && !fly },
      downed: v.life === 'downed'
        ? { bleed: v.downedHp / 100, revive: v.revivedBy ? Math.min(1, this.reviveT / REVIVE_SECONDS) : null, hint: downedHint(v, mates.some(m => m.life === 'alive')) }
        : null,
      spectating: self.spectator ? {
        target: self.spectating ? {
          name: watched?.name ?? this.name(self.spectating),
          kind: this.teams.get(self.spectating) === myTeam ? 'teammate' : this.opts.start.players.find(p => p.id === self.spectating)?.bot ? 'bot' : 'player',
          hp: watched?.hp ?? null, armor: watched?.armor ?? null, downed: watched?.life === 'downed',
        } : null,
        results: self.placed !== null,
      } : null,
      killFeed: [...this.killFeed],
      squad: this.opts.start.config.mode === 'duos' ? squad : [],
      teammates: inGulag ? [] : mates.filter(m => m.life !== 'dead').map(m => ({ x: m.x, z: m.z, name: m.name })),
      teamsAlive: snap.teamsAlive,
      air,
      zone: this.zone,
      gulag: self.gulag ?? null,
      gulagOpen: this.opts.start.config.gulag ? snap.gulagOpen : undefined,
      surface: air || self.spectator ? undefined : floorAt(this.island, this.props, st.x, st.y, st.z).surface,
    };
  }

  togglePing(x: number, z: number): void {
    if (this.zone === 'gulag') return;
    const i = this.pings.findIndex(p => Math.hypot(p.x - x, p.z - z) < PING_TOGGLE_RADIUS);
    if (i >= 0) { this.pings.splice(i, 1); return; }
    this.pings.push({ x, z });
    while (this.pings.length > MAX_PINGS) this.pings.shift();
  }

  applySettings(s: Settings): void { this.settings = s; }

  /**
   * Out of the match with nobody left on our team, as a provisional result to look at while spectating: the
   * server only sends matchEnd when the match finishes, which can be many minutes later. Null while anyone on
   * the team is still up or in the Gulag.
   */
  eliminatedResult(): MatchResult | null {
    const snap = this.latest;
    if (!snap || !snap.self.spectator || snap.self.placed === null) return null;
    return {
      placement: snap.self.placed, kills: snap.self.kills, winners: [], winnerNames: [],
      damageDealt: snap.self.damageDealt ?? 0, survivalSeconds: (this.outTick ?? snap.tick) / this.opts.start.tickRate,
    };
  }

  /** Remove everything this session added to the scene and stop listening to the server. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe();
    this.remotes.dispose();
    this.storm.dispose();
    this.viewmodel.dispose();
    this.loot.dispose();
    this.effects.dispose();
    this.plane.dispose();
    this.shadow.dispose();
    this.victory?.dispose();
    this.victory = null;
    this.recorder.clear();
    this.gulagView?.dispose();
    this.gulagView = null;
    if (this.opts.world) this.opts.world.root.visible = true;
    const camera = this.opts.camera;
    camera.fov = this.settings.fov;
    camera.rotation.z = 0;
    camera.updateProjectionMatrix();
    this.buffer.clear();
    this.latest = null;
    this.remoteView = [];
  }
}
