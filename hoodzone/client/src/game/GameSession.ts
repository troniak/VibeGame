/**
 * Phase 1 single-player session: player controller + weapons + loot + training dummies.
 * update() advances the simulation; render() keeps the camera, FOV and viewmodel coherent every frame.
 */
import * as THREE from 'three';
import type { LootItem } from '../../../shared/src/loot';
import { AMMO_BOX, WEAPONS, magazineSize } from '../../../shared/src/weapons';
import type { GameSessionApi, GameSessionOptions, HudState, InputApi, Settings, WeaponSlotView } from '../types';
import { coverPrompt } from '../../../shared/src/cover';
import { buildPropColliders, PROP_TREE_COUNT, type PropColliders } from './colliders';
import { LootManager } from './loot';
import { Player } from './player';
import { SelfShadow } from './selfShadow';
import { floorAt } from './surface';
import { type Dummy, TargetManager } from './targets';
import { Inventory, WeaponSystem, weaponName, type WeaponSlot } from './weapons';

const PING_TOGGLE_RADIUS = 15;
const MAX_PINGS = 3;
/** Landings from higher than this (metres) thud even without fall damage. */
const LAND_SOUND_DROP = 4;

/** Cheap fingerprint of what the player carries, to tell whether an interaction picked something up. */
function inventorySignature(inv: Inventory): string {
  const w = inv.slots.map((s) => (s ? `${s.weapon}:${s.rarity}` : '-')).join(',');
  return `${w}|${Object.values(inv.ammo).join(',')}|${inv.plates}|${inv.medkits}`;
}
/** Longest simulation sub-step (s). */
export const MAX_STEP = 0.05;
/** Most simulated time per frame (s); longer hitches are dropped rather than simulated. */
export const MAX_FRAME_DT = 0.25;

/** Split a frame's dt into n equal sub-steps of at most MAX_STEP, after capping it at MAX_FRAME_DT. */
export function planSubSteps(dt: number): { n: number; step: number } {
  const total = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), MAX_FRAME_DT) : 0;
  if (total <= 0) return { n: 0, step: 0 };
  // The small epsilon keeps e.g. 0.2 / 0.05 = 4.000000000000001 from becoming 5 steps.
  const n = Math.max(1, Math.ceil(total / MAX_STEP - 1e-9));
  return { n, step: total / n };
}

/**
 * Input view for one sub-step: held keys pass through; one-shot presses are only reported on the first
 * sub-step (mouse and wheel deltas are consumed by the first reader anyway).
 */
class SubStepInput {
  inner!: InputApi;
  first = true;
  down(code: string): boolean { return this.inner.down(code); }
  pressed(code: string): boolean { return this.first && this.inner.pressed(code); }
  consumeMouse(): { dx: number; dy: number } { return this.first ? this.inner.consumeMouse() : ZERO_LOOK; }
  consumeWheel(): number { return this.first ? this.inner.consumeWheel() : 0; }
  endFrame(): void { this.inner.endFrame(); }
  clear(): void { this.inner.clear(); }
  get locked(): boolean { return this.inner.locked; }
  requestLock(): void { this.inner.requestLock(); }
  exitLock(): void { this.inner.exitLock(); }
}
const ZERO_LOOK: { readonly dx: number; readonly dy: number } = { dx: 0, dy: 0 };

export class GameSession implements GameSessionApi {
  private readonly player: Player;
  private readonly inventory = new Inventory();
  private readonly weapons: WeaponSystem;
  private readonly targets: TargetManager;
  private readonly loot: LootManager;
  private readonly colliders: PropColliders;
  private readonly shadow: SelfShadow;
  private settings: Settings;
  private kills = 0;
  private prompt: string | null = null;
  private readonly pings: { x: number; z: number }[] = [];
  private readonly eye = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();
  private readonly stepInput = new SubStepInput();
  private readonly slotViews: [WeaponSlotView | null, WeaponSlotView | null] = [null, null];
  private readonly channelView = { label: '', progress: 0 };
  private readonly hud: HudState = {
    hp: 0, armor: 0, plates: 0, medkits: 0, slots: [null, null], activeSlot: 0, reserve: 0, ammoType: null,
    reloadProgress: null, channel: null, kills: 0, alive: 0, pingMs: 0, spread: 0, ads: false, prompt: null,
    x: 0, z: 0, yaw: 0, pings: [],
  };
  /** Look delta accumulated over the frame's sub-steps. */
  private readonly look = { dx: 0, dy: 0 };

  constructor(private readonly opts: GameSessionOptions) {
    const { scene, camera, island, loot, assets, settings } = opts;
    this.settings = settings;
    // Camera children (the viewmodel) only render when the camera is part of the scene graph.
    if (!camera.parent) scene.add(camera);
    camera.fov = settings.fov;
    camera.updateProjectionMatrix();

    this.colliders = buildPropColliders(island, loot.containers, { treeLimit: PROP_TREE_COUNT[settings.quality] });
    this.player = new Player(island, settings, this.colliders);
    this.loot = new LootManager(scene, assets, island, loot);
    this.targets = new TargetManager(scene, assets, island, loot.targets, d => this.onDummyKilled(d));
    this.weapons = new WeaponSystem({
      scene, camera, island, assets, events: opts.events, inventory: this.inventory, targets: this.targets, settings,
      colliders: this.colliders,
    });

    this.shadow = new SelfShadow(scene, assets);

    // Face the island centre at the start.
    this.player.reset(opts.spawn.x, opts.spawn.z, Math.atan2(-opts.spawn.x, opts.spawn.z));
    this.player.applyToCamera(camera);
  }

  /**
   * Advance one frame. The frame's dt (capped at MAX_FRAME_DT) is split into equal fixed sub-steps of at most
   * MAX_STEP so low frame rates don't run the simulation in slow motion or tunnel through walls. One-shot
   * input (pressed keys, mouse delta, wheel) is delivered to the first sub-step only; loot animation runs
   * once per frame with the whole dt.
   */
  update(dt: number): void {
    const { n, step } = planSubSteps(dt);
    if (n === 0) return;
    const { input } = this.opts;
    this.stepInput.inner = input;
    this.look.dx = 0;
    this.look.dy = 0;
    for (let i = 0; i < n; i++) {
      this.stepInput.first = i === 0;
      this.step(step, this.stepInput, i === 0, i === n - 1);
    }
    this.stepInput.first = true;
    this.loot.update(step * n, this.player.pos);
  }

  /** One fixed simulation step. */
  private step(dt: number, input: InputApi, first: boolean, last: boolean): void {
    const { camera, events } = this.opts;
    const healing = this.weapons.channel !== null;

    const frame = this.player.update(dt, input, {
      ads: this.weapons.ads,
      speedScale: healing ? 0.55 : 1,
      canSprint: !this.weapons.reloading && !healing,
      fovRatio: camera.fov / this.settings.fov,
    });
    if (frame.fallDamage > 0) {
      this.inventory.hp = Math.max(0, this.inventory.hp - frame.fallDamage);
      events.onHit('body');
      events.onSound({ kind: 'hurt' });
      if (this.inventory.hp > 0) events.onToast(`Hard landing: -${frame.fallDamage} HP`);
    }
    if (frame.fallDamage > 0 || frame.landDrop > LAND_SOUND_DROP) events.onSound({ kind: 'land' });
    // Accumulate the frame's look delta: weapons keeps the object for the viewmodel sway in render().
    this.look.dx += frame.lookDx;
    this.look.dy += frame.lookDy;

    this.player.applyToCamera(camera);
    camera.updateMatrixWorld(true);

    // Interaction prompt + use (pressed keys only exist on the first sub-step; the prompt reflects the last).
    if (first || last) {
      this.player.eye(this.eye);
      this.player.forward(this.fwd);
      const target = this.loot.findInteraction(this.eye, this.fwd, this.player.pos);
      this.prompt = target ? this.loot.promptFor(target) : this.player.cover ? coverPrompt(this.player.cover) : null;
      if (first && target && (input.pressed('KeyF') || input.pressed('KeyE'))) {
        const before = inventorySignature(this.inventory);
        for (const msg of this.loot.interact(target, this.inventory, this.player.pos)) events.onToast(msg);
        if (inventorySignature(this.inventory) !== before) events.onSound({ kind: 'pickup' });
      }
    }

    this.weapons.update(dt, input, this.player, this.look);
    this.targets.update(dt);

    if (this.inventory.hp <= 0) this.respawn();
  }

  render(dt: number): void {
    dt = Math.min(Math.max(dt, 0), MAX_FRAME_DT);
    this.player.applyToCamera(this.opts.camera);
    this.weapons.render(dt, this.player);
    const p = this.player;
    this.shadow.update(this.settings.quality === 'low' ? null : {
      x: p.pos.x, y: p.pos.y, z: p.pos.z, yaw: p.yaw, speed: p.speed, crouching: p.crouching, grounded: p.grounded || p.vaulting,
      downed: false, weapon: this.inventory.current?.weapon ?? null,
    }, dt);
  }

  private respawn(): void {
    this.inventory.reset();
    this.weapons.reset();
    this.player.reset(this.opts.spawn.x, this.opts.spawn.z);
    this.opts.events.onToast('You were knocked out. Respawned with the starting loadout.');
  }

  private onDummyKilled(d: Dummy): void {
    this.kills++;
    // Reward: ammo for whatever the player is holding, or an armor plate.
    const slot = this.inventory.current;
    let reward: LootItem;
    if (slot && Math.random() < 0.6) {
      const ammo = WEAPONS[slot.weapon].ammo;
      reward = { kind: 'ammo', ammo, amount: AMMO_BOX[ammo] };
    } else {
      reward = { kind: 'plate', amount: 1 };
    }
    const p = d.root.position;
    this.loot.scatter([reward], p.x, p.y, p.z, undefined, true);
  }

  /**
   * HUD snapshot. The returned object (and its slot views / pings / channel) is reused and overwritten on
   * every call to avoid per-frame garbage; consumers read it within the frame (MapOverlay keeps the
   * reference, which then simply stays current).
   */
  hudState(): HudState {
    const inv = this.inventory;
    const h = this.hud;
    const cur = inv.current;
    const ammoType = cur ? WEAPONS[cur.weapon].ammo : null;
    const ch = this.weapons.channel;
    h.hp = Math.round(inv.hp);
    h.armor = Math.round(inv.armor);
    h.plates = inv.plates;
    h.medkits = inv.medkits;
    h.slots[0] = this.slotView(0, inv.slots[0]);
    h.slots[1] = this.slotView(1, inv.slots[1]);
    h.activeSlot = inv.active;
    h.reserve = ammoType ? inv.ammo[ammoType] : 0;
    h.ammoType = ammoType;
    h.reloadProgress = this.weapons.reloadProgress;
    if (ch) {
      this.channelView.label = ch.label;
      this.channelView.progress = Math.min(1, ch.time / ch.total);
      h.channel = this.channelView;
    } else {
      h.channel = null;
    }
    h.kills = this.kills;
    h.alive = 1 + this.targets.liveCount;
    h.pingMs = 0;
    h.spread = this.weapons.spread(this.player);
    h.ads = this.weapons.adsT > 0.5;
    h.prompt = this.prompt;
    h.x = this.player.pos.x;
    h.z = this.player.pos.z;
    h.yaw = this.player.yaw;
    h.surface = floorAt(this.opts.island, this.colliders, this.player.pos.x, this.player.pos.y, this.player.pos.z).surface;
    const pings = h.pings;
    pings.length = this.pings.length;
    for (let i = 0; i < this.pings.length; i++) {
      const src = this.pings[i];
      const dst = pings[i] ?? (pings[i] = { x: 0, z: 0 });
      dst.x = src.x;
      dst.z = src.z;
    }
    return h;
  }

  private slotView(i: 0 | 1, s: WeaponSlot | null): WeaponSlotView | null {
    if (!s) return null;
    let v = this.slotViews[i];
    if (!v || v.weapon !== s.weapon || v.rarity !== s.rarity) {
      v = this.slotViews[i] = {
        weapon: s.weapon,
        rarity: s.rarity,
        name: weaponName(s.weapon, s.rarity),
        ammoInMag: s.ammoInMag,
        magSize: magazineSize(WEAPONS[s.weapon], s.rarity),
      };
    }
    v.ammoInMag = s.ammoInMag;
    return v;
  }

  togglePing(x: number, z: number): void {
    const i = this.pings.findIndex(p => Math.hypot(p.x - x, p.z - z) < PING_TOGGLE_RADIUS);
    if (i >= 0) { this.pings.splice(i, 1); return; }
    this.pings.push({ x, z });
    while (this.pings.length > MAX_PINGS) this.pings.shift();
  }

  applySettings(s: Settings): void {
    this.settings = s;
    this.player.applySettings(s);
    this.weapons.applySettings(s);
    this.colliders.setTreeLimit(PROP_TREE_COUNT[s.quality]);
  }
}
