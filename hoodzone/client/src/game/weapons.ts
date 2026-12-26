/**
 * Inventory (2 weapon slots, ammo, plates, medkits, HP/armor) and the weapon system:
 * hitscan firing with spread + bloom, ADS, reload, swap, heal channels, recoil and the viewmodel.
 */
import * as THREE from 'three';
import type { Island } from '../../../shared/src/island';
import { islandSolids } from '../../../shared/src/solids';
import type { LootItem } from '../../../shared/src/loot';
import { HEALTH } from '../../../shared/src/rules';
import {
  AMMO_CAP, AMMO_NAMES, RARITIES, STARTING_WEAPON, WEAPONS,
  adsFovFor, damageAt, fireIntervalSeconds, magazineSize, recoilFor,
  type AmmoType, type RarityId, type WeaponId,
} from '../../../shared/src/weapons';
import type { AssetManagerApi, GameEvents, HitKind, InputApi, Settings } from '../types';
import { ShotEffects } from './effects';
import { clamp, damp, DEG, rayHeightfield, sampleCone, strongerHit } from './math';
import type { PropColliders } from './colliders';
import type { Player } from './player';
import { floorAt, shotSurface } from './surface';
import type { TargetManager } from './targets';
import { ViewModel } from './viewmodel';

export interface WeaponSlot { weapon: WeaponId; rarity: RarityId; ammoInMag: number }

export const MAX_ARMOR = HEALTH.plateArmor * HEALTH.plateSlots;

export function weaponName(weapon: WeaponId, rarity: RarityId): string {
  return `${RARITIES[rarity].name} ${WEAPONS[weapon].name}`;
}

export interface GiveResult {
  /** How much of the item was taken (1 for weapons, units for stackables). 0 = nothing taken. */
  taken: number;
  /** A weapon that was swapped out and should be dropped on the floor. */
  dropped?: WeaponSlot;
  message: string;
}

/** Everything the player carries, plus their HP and armor. */
export class Inventory {
  slots: [WeaponSlot | null, WeaponSlot | null] = [null, null];
  active: 0 | 1 = 0;
  ammo: Record<AmmoType, number> = { light: 0, medium: 0, heavy: 0, shells: 0, longshot: 0 };
  plates = 0;
  medkits = 0;
  hp: number = HEALTH.maxHp;
  armor = 0;
  /** Bumped whenever the active weapon changes, so the weapon system can react. */
  version = 0;

  constructor() { this.reset(); }

  /** Starting loadout: a Worn Pocket P9 and 45 light rounds. */
  reset(): void {
    const def = WEAPONS[STARTING_WEAPON];
    this.slots = [{ weapon: STARTING_WEAPON, rarity: 'worn', ammoInMag: magazineSize(def, 'worn') }, null];
    this.active = 0;
    this.ammo = { light: 0, medium: 0, heavy: 0, shells: 0, longshot: 0 };
    this.ammo[def.ammo] = 45;
    this.plates = 0;
    this.medkits = 0;
    this.hp = HEALTH.maxHp;
    this.armor = 0;
    this.version++;
  }

  get current(): WeaponSlot | null { return this.slots[this.active]; }

  select(slot: 0 | 1): boolean {
    if (slot === this.active || !this.slots[slot]) return false;
    this.active = slot;
    this.version++;
    return true;
  }

  /** Try to take a loot item. `magAmmo` carries a dropped weapon's loaded rounds. */
  give(item: LootItem, magAmmo?: number): GiveResult {
    switch (item.kind) {
      case 'weapon': {
        const def = WEAPONS[item.weapon];
        const slot: WeaponSlot = { weapon: item.weapon, rarity: item.rarity, ammoInMag: magAmmo ?? magazineSize(def, item.rarity) };
        const name = weaponName(item.weapon, item.rarity);
        const empty: 0 | 1 | null = this.slots[0] === null ? 0 : this.slots[1] === null ? 1 : null;
        if (empty !== null) {
          this.slots[empty] = slot;
          this.active = empty;
          this.version++;
          return { taken: 1, message: `Picked up ${name}` };
        }
        const dropped = this.slots[this.active]!;
        this.slots[this.active] = slot;
        this.version++;
        return { taken: 1, dropped, message: `Swapped to ${name}` };
      }
      case 'ammo': {
        const room = AMMO_CAP[item.ammo] - this.ammo[item.ammo];
        const label = AMMO_NAMES[item.ammo].toLowerCase();
        if (room <= 0) return { taken: 0, message: `Ammo full: ${label}` };
        const taken = Math.min(room, item.amount);
        this.ammo[item.ammo] += taken;
        return { taken, message: `Picked up ${taken} ${label}${taken < item.amount ? ' (now full)' : ''}` };
      }
      case 'plate': {
        const room = HEALTH.carryPlates - this.plates;
        if (room <= 0) return { taken: 0, message: 'Inventory full: plates' };
        const taken = Math.min(room, item.amount);
        this.plates += taken;
        return { taken, message: taken > 1 ? `Picked up ${taken} armor plates` : 'Picked up armor plate' };
      }
      case 'medkit': {
        const room = HEALTH.carryMedkits - this.medkits;
        if (room <= 0) return { taken: 0, message: 'Inventory full: medkits' };
        const taken = Math.min(room, item.amount);
        this.medkits += taken;
        return { taken, message: taken > 1 ? `Picked up ${taken} medkits` : 'Picked up medkit' };
      }
    }
  }
}

// ---------- World hit tests ----------

export type WorldHitKind = 'terrain' | 'water' | 'building' | 'prop';

/** Closest terrain / water / building / prop (trees, rocks, crates) hit along a ray (dir unit length), or null. */
export function traceWorld(
  island: Island, o: THREE.Vector3, d: THREE.Vector3, maxT: number, props: PropColliders | null = null,
): { t: number; kind: WorldHitKind } | null {
  let best: { t: number; kind: WorldHitKind } | null = null;
  const terrainT = rayHeightfield(island.heightAt, o, d, maxT, { step: 1, waterLevel: 0, ceiling: 80 });
  if (terrainT !== null) {
    const y = o.y + d.y * terrainT;
    const ground = island.heightAt(o.x + d.x * terrainT, o.z + d.z * terrainT);
    best = { t: terrainT, kind: ground < 0 && y <= 0.05 ? 'water' : 'terrain' };
  }
  const s = islandSolids(island).raycast(o, d, best ? best.t : maxT);
  if (s !== null && (!best || s < best.t)) best = { t: s, kind: 'building' };
  if (props) {
    const t = props.raycast(o, d, best ? best.t : maxT);
    if (t !== null && (!best || t < best.t)) best = { t, kind: 'prop' };
  }
  return best;
}

// ---------- Weapon system ----------

export interface ChannelState { kind: 'plate' | 'medkit'; label: string; time: number; total: number }

export interface WeaponSystemOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  island: Island;
  assets: AssetManagerApi;
  events: GameEvents;
  inventory: Inventory;
  targets: TargetManager;
  settings: Settings;
  /** World props that block shots (trees, rocks, crates). Optional; see WeaponSystem.setColliders. */
  colliders?: PropColliders | null;
}

const BLOOM_DECAY = 4;      // degrees per second
const BLOOM_MAX = 8;
const ADS_SPEED = 1 / 0.18; // full ADS transition in ~0.18 s
const SWAP_LOCK = 0.28;
/** Most shots an automatic weapon may fire in one (long) frame, so a hitch can't dump the mag. */
const MAX_SHOTS_PER_FRAME = 3;
/** Accumulated wheel delta (≈ pixels, see Input) needed for one weapon swap. */
const WHEEL_SWAP_THRESHOLD = 50;
/** Wheel accumulator resets after this long without wheel input. */
const WHEEL_IDLE_RESET = 0.2;

export class WeaponSystem {
  readonly viewmodel: ViewModel;
  private readonly effects: ShotEffects;
  private settings: Settings;

  /** Whether the aim button is held and ADS is allowed. */
  ads = false;
  /** 0..1 eased ADS blend (drives FOV and pose). */
  adsT = 0;
  bloom = 0;
  /** Seconds until the next shot is allowed. */
  private cooldown = 0;
  /** Time left in the current reload, or null. */
  private reloadLeft: number | null = null;
  private reloadTotal = 1;
  channel: ChannelState | null = null;
  private swapLock = 0;
  private lastShot = 99;
  private recoilDebt = 0;
  private wheelCooldown = 0;
  private wheelAccum = 0;
  private wheelIdle = 0;
  private dryToastCooldown = 0;
  /** Semi/pump/bolt: a click slightly before the weapon is ready still fires when it is. */
  private triggerBuffer = 0;
  /** The trigger was pulled while the weapon was coming up from a sprint. */
  private queuedShot = false;
  private seenVersion = -1;
  /** Latest look delta for the viewmodel sway: copied in update(), zeroed after render(). Reused, never reallocated. */
  private readonly lastLook = { dx: 0, dy: 0 };

  private readonly origin = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly end = new THREE.Vector3();
  private readonly muzzle = new THREE.Vector3();

  private props: PropColliders | null;

  constructor(private readonly o: WeaponSystemOptions) {
    this.settings = o.settings;
    this.props = o.colliders ?? null;
    this.effects = new ShotEffects(o.scene, {
      floor: (x, y, z) => floorAt(o.island, this.props, x, y, z),
      onCasing: (p, surface, shell) => o.events.onSound({ kind: 'casing', surface, shell, x: p.x, y: p.y, z: p.z }),
    });
    this.viewmodel = new ViewModel(o.camera, o.assets, this.effects);
    this.syncWeapon();
  }

  applySettings(s: Settings): void { this.settings = s; }

  /** Props that block shots and stop tracers. Pass null to disable. */
  setColliders(c: PropColliders | null): void { this.props = c; }

  private get inv(): Inventory { return this.o.inventory; }

  get reloading(): boolean { return this.reloadLeft !== null; }
  get reloadProgress(): number | null { return this.reloadLeft === null ? null : clamp(1 - this.reloadLeft / this.reloadTotal, 0, 1); }

  /** Current cone half-angle in degrees (for the crosshair and for firing). */
  spread(player: Player): number {
    const slot = this.inv.current;
    if (!slot) return 0;
    const def = WEAPONS[slot.weapon];
    const base = def.hipSpread + (def.adsSpread - def.hipSpread) * this.adsT;
    let cone = base + this.bloom * (1 - 0.4 * this.adsT);
    if (player.movingFast) cone *= 1.3;
    if (player.crouching && player.grounded) cone *= 0.85;
    return cone;
  }

  /** Target camera FOV for this frame. */
  targetFov(): number {
    const slot = this.inv.current;
    const hip = this.settings.fov;
    if (!slot) return hip;
    const ads = adsFovFor(WEAPONS[slot.weapon], slot.rarity);
    return hip + (ads - hip) * this.adsT;
  }

  /** Full reset (respawn). */
  reset(): void {
    this.reloadLeft = null;
    this.channel = null;
    this.cooldown = 0;
    this.bloom = 0;
    this.ads = false;
    this.adsT = 0;
    this.recoilDebt = 0;
    this.seenVersion = -1;
    this.syncWeapon();
  }

  cancelChannel(): void { this.channel = null; }

  /** Pick up inventory changes (pickups, swaps) and rebuild the viewmodel when the active weapon changed. */
  private syncWeapon(): void {
    if (this.seenVersion === this.inv.version) return;
    this.seenVersion = this.inv.version;
    const slot = this.inv.current;
    this.reloadLeft = null;
    this.swapLock = SWAP_LOCK;
    this.cooldown = Math.max(this.cooldown, 0);
    this.viewmodel.setWeapon(slot ? slot.weapon : null);
  }

  /** Simulation step: input → firing, reload, swap, channels. */
  update(dt: number, input: InputApi, player: Player, look: { dx: number; dy: number }): void {
    this.lastLook.dx = look.dx;
    this.lastLook.dy = look.dy;
    this.syncWeapon();
    // While the gun is cycling the cooldown may dip below 0 this frame: the overshoot carries into the
    // next shot so fire rate is frame-rate independent. A gun that was already ready starts at 0, and
    // the cooldown is clamped back to >= 0 after the fire step, so idle time is never banked.
    this.cooldown = this.cooldown > 0 ? this.cooldown - dt : 0;
    this.swapLock = Math.max(0, this.swapLock - dt);
    this.wheelCooldown = Math.max(0, this.wheelCooldown - dt);
    this.dryToastCooldown = Math.max(0, this.dryToastCooldown - dt);
    this.lastShot += dt;
    this.triggerBuffer = input.pressed('Mouse0') ? 0.2 : Math.max(0, this.triggerBuffer - dt);
    this.bloom = Math.max(0, this.bloom - BLOOM_DECAY * dt);

    // --- Slot selection ---
    let wantSlot: 0 | 1 | null = null;
    if (input.pressed('Digit1')) wantSlot = 0;
    if (input.pressed('Digit2')) wantSlot = 1;
    if (input.pressed('KeyQ')) wantSlot = this.inv.active === 0 ? 1 : 0;
    // Accumulate wheel delta so trackpads (many tiny deltas) don't swap repeatedly.
    const wheel = input.consumeWheel();
    if (wheel !== 0) {
      this.wheelIdle = 0;
      this.wheelAccum += wheel;
    } else if ((this.wheelIdle += dt) >= WHEEL_IDLE_RESET) {
      this.wheelAccum = 0;
    }
    if (Math.abs(this.wheelAccum) >= WHEEL_SWAP_THRESHOLD && this.wheelCooldown <= 0) {
      wantSlot = this.inv.active === 0 ? 1 : 0;
      this.wheelCooldown = 0.15;
      this.wheelAccum = 0;
    }
    if (wantSlot !== null && this.inv.select(wantSlot)) {
      this.channel = null;
      this.syncWeapon();
    }

    const slot = this.inv.current;
    const def = slot ? WEAPONS[slot.weapon] : null;

    // --- Reload progress ---
    if (this.reloadLeft !== null && slot && def) {
      this.reloadLeft -= dt;
      if (this.reloadLeft <= 0) {
        const need = magazineSize(def, slot.rarity) - slot.ammoInMag;
        const take = Math.min(need, this.inv.ammo[def.ammo]);
        slot.ammoInMag += take;
        this.inv.ammo[def.ammo] -= take;
        this.reloadLeft = null;
      }
    }

    // --- Heal channels ---
    this.updateChannel(dt, input);

    // --- ADS ---
    const wasAds = this.ads;
    this.ads = !!slot && input.down('Mouse2') && !this.reloading && !player.sprinting && !player.vaulting;
    if (this.ads !== wasAds) this.o.events.onSound({ kind: 'ads', on: this.ads });
    this.adsT = clamp(this.adsT + (this.ads ? 1 : -1) * ADS_SPEED * dt, 0, 1);

    // --- Reload key ---
    if (input.pressed('KeyR')) this.startReload();

    // --- Fire ---
    if (slot && def && !player.vaulting) {
      // Coming up from a sprint: hold the shot, and remember a quick tap until the weapon is ready.
      const raising = player.gunDelay > 0;
      if (raising) {
        if (input.down('Mouse0') || input.pressed('Mouse0')) this.queuedShot = true;
        if (this.queuedShot) this.triggerBuffer = Math.max(this.triggerBuffer, dt * 2);
      }
      const trigger = def.mode === 'auto' ? input.down('Mouse0') || this.queuedShot : this.triggerBuffer > 0;
      if (!raising) this.queuedShot = false;
      if (trigger && !raising && this.cooldown <= 0 && this.swapLock <= 0 && !this.reloading) {
        this.triggerBuffer = 0;
        if (slot.ammoInMag > 0) {
          // Automatic weapons may fire several shots in one frame to keep the nominal rpm at low fps.
          let shots = 0;
          do {
            this.fire(player);
            shots++;
          } while (def.mode === 'auto' && this.cooldown <= 0 && slot.ammoInMag > 0 && shots < MAX_SHOTS_PER_FRAME);
        } else if (input.pressed('Mouse0')) {
          if (!this.startReload() && this.dryToastCooldown <= 0) {
            this.o.events.onToast(`Out of ${AMMO_NAMES[def.ammo].toLowerCase()}`);
            this.dryToastCooldown = 1.5;
          }
        }
      }
      // Auto-reload when the magazine runs dry — but never over a heal/plate channel; it kicks in
      // once the channel finishes or is cancelled. (A manual R or a trigger pull still cancels it.)
      if (slot.ammoInMag === 0 && !this.reloading && !this.channel && this.cooldown <= 0 && this.inv.ammo[def.ammo] > 0) this.startReload();
    }
    this.cooldown = Math.max(0, this.cooldown);

    // --- Recoil recovery: pull the view back down part of the way once the trigger is released ---
    if (this.recoilDebt > 0 && this.lastShot > 0.08) {
      const step = Math.min(this.recoilDebt, Math.max(3, this.recoilDebt * 8) * dt);
      this.recoilDebt -= step;
      player.addLook(-step, 0);
    }
  }

  /** Start a reload if possible. Returns true if a reload started (or is running). */
  private startReload(): boolean {
    const slot = this.inv.current;
    if (!slot) return false;
    if (this.reloading) return true;
    const def = WEAPONS[slot.weapon];
    if (slot.ammoInMag >= magazineSize(def, slot.rarity) || this.inv.ammo[def.ammo] <= 0) return false;
    this.channel = null;
    this.reloadTotal = def.reloadSeconds;
    this.reloadLeft = def.reloadSeconds;
    this.o.events.onSound({ kind: 'reload', weapon: slot.weapon });
    return true;
  }

  private updateChannel(dt: number, input: InputApi): void {
    const inv = this.inv;
    const wantPlate = input.pressed('KeyX') || input.pressed('Digit4');
    const wantMed = input.pressed('KeyH') || input.pressed('Digit5');
    if (wantPlate && this.channel?.kind !== 'plate') {
      if (inv.plates <= 0) this.o.events.onToast('No armor plates');
      else if (inv.armor >= MAX_ARMOR) this.o.events.onToast('Armor is full');
      else this.beginChannel('plate');
    } else if (wantMed && this.channel?.kind !== 'medkit') {
      if (inv.medkits <= 0) this.o.events.onToast('No medkits');
      else if (inv.hp >= HEALTH.maxHp) this.o.events.onToast('Health is full');
      else this.beginChannel('medkit');
    }

    const ch = this.channel;
    if (!ch) return;
    ch.time += dt;
    if (ch.time < ch.total) return;
    if (ch.kind === 'plate') {
      inv.plates--;
      inv.armor = Math.min(MAX_ARMOR, inv.armor + HEALTH.plateArmor);
      // Keep plating while the key is held and there is room and stock.
      const held = input.down('KeyX') || input.down('Digit4');
      this.channel = null;
      this.o.events.onSound({ kind: 'plate' });
      if (held && inv.plates > 0 && inv.armor < MAX_ARMOR) this.beginChannel('plate');
    } else {
      inv.medkits--;
      inv.hp = HEALTH.maxHp;
      this.channel = null;
      this.o.events.onSound({ kind: 'medkit' });
    }
  }

  private beginChannel(kind: 'plate' | 'medkit'): void {
    this.reloadLeft = null;
    this.channel = kind === 'plate'
      ? { kind, label: 'Applying plate', time: 0, total: HEALTH.plateSeconds }
      : { kind, label: 'Using medkit', time: 0, total: HEALTH.medkitSeconds };
  }

  private fire(player: Player): void {
    const slot = this.inv.current!;
    const def = WEAPONS[slot.weapon];
    const { camera, island, targets, events } = this.o;
    this.channel = null;
    slot.ammoInMag--;
    this.cooldown += fireIntervalSeconds(def);
    this.lastShot = 0;
    events.onSound({ kind: 'fire', weapon: slot.weapon, local: true });

    const cone = this.spread(player) * DEG;
    camera.updateMatrixWorld(true);
    camera.getWorldPosition(this.origin);
    player.forward(this.fwd);
    this.viewmodel.muzzleWorld(this.muzzle, camera);

    let best: HitKind | null = null;
    let tracers = def.pellets > 1 ? 3 : 1;
    for (let i = 0; i < def.pellets; i++) {
      const s = sampleCone(this.fwd, cone, Math.random(), Math.random());
      this.dir.set(s.x, s.y, s.z).normalize();
      const world = traceWorld(island, this.origin, this.dir, def.maxRange, this.props);
      const reach = world ? world.t : def.maxRange;
      const hit = targets.raycast(this.origin, this.dir, reach);
      if (hit) {
        const dmg = damageAt(def, slot.rarity, hit.distance, hit.head);
        if (dmg > 0) {
          const kind = targets.damage(hit.dummy, dmg, hit.head);
          best = strongerHit(best, kind);
          this.effects.impact(hit.point, kind === 'armor' || kind === 'armor-break' ? 0x7fc8ff : 0xffd37a, 0.3);
        }
        this.end.copy(hit.point);
      } else if (world) {
        this.end.copy(this.origin).addScaledVector(this.dir, world.t);
        this.effects.strike(this.end, this.dir, world.kind === 'water' ? 'water' : shotSurface(island, this.props, this.end, this.dir));
      } else {
        this.end.copy(this.origin).addScaledVector(this.dir, def.maxRange);
      }
      if (tracers-- > 0) this.effects.tracer(this.muzzle, this.end);
    }
    if (best) events.onHit(best);

    // Bloom and recoil.
    this.bloom = Math.min(BLOOM_MAX, this.bloom + def.bloomPerShot);
    const kick = recoilFor(def, slot.rarity) * (1 - 0.25 * this.adsT);
    const yawKick = (Math.random() - 0.5) * kick * 0.5;
    player.addLook(kick, yawKick);
    this.recoilDebt += kick * 0.6;
    this.viewmodel.fire(kick);
  }

  /** Visual step (also runs while paused): FOV, viewmodel pose, effects. */
  render(dt: number, player: Player): void {
    const camera = this.o.camera;
    const fov = this.targetFov();
    const next = damp(camera.fov, fov, 18, dt);
    if (Math.abs(next - camera.fov) > 0.001) {
      camera.fov = Math.abs(next - fov) < 0.01 ? fov : next;
      camera.updateProjectionMatrix();
    }

    const slot = this.inv.current;
    const def = slot ? WEAPONS[slot.weapon] : null;
    let cycle: number | null = null;
    if (def && (def.mode === 'pump' || def.mode === 'bolt') && this.cooldown > 0) {
      cycle = 1 - this.cooldown / fireIntervalSeconds(def);
      if (cycle < 0.15) cycle = null; // let the kick read first
    }
    this.viewmodel.update(dt, {
      adsT: this.adsT,
      reload: this.reloadProgress,
      cycle,
      speed: player.speed,
      grounded: player.grounded,
      sprinting: player.sprinting,
      crouching: player.crouching,
      lookDx: this.lastLook.dx,
      lookDy: this.lastLook.dy,
    });
    this.lastLook.dx = 0;
    this.lastLook.dy = 0;
    this.effects.update(dt);
  }
}
