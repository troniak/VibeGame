/**
 * Phase 1 single-player session: player controller + weapons + loot + training dummies.
 * update() advances the simulation; render() keeps the camera, FOV and viewmodel coherent every frame.
 */
import * as THREE from 'three';
import type { LootItem } from '../../../shared/src/loot';
import { AMMO_BOX, WEAPONS, magazineSize } from '../../../shared/src/weapons';
import type { GameSessionApi, GameSessionOptions, HudState, Settings, WeaponSlotView } from '../types';
import { LootManager } from './loot';
import { Player } from './player';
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

export class GameSession implements GameSessionApi {
  private readonly player: Player;
  private readonly inventory = new Inventory();
  private readonly weapons: WeaponSystem;
  private readonly targets: TargetManager;
  private readonly loot: LootManager;
  private settings: Settings;
  private kills = 0;
  private prompt: string | null = null;
  private readonly pings: { x: number; z: number }[] = [];
  private readonly eye = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();

  constructor(private readonly opts: GameSessionOptions) {
    const { scene, camera, island, loot, assets, settings } = opts;
    this.settings = settings;
    // Camera children (the viewmodel) only render when the camera is part of the scene graph.
    if (!camera.parent) scene.add(camera);
    camera.fov = settings.fov;
    camera.updateProjectionMatrix();

    this.player = new Player(island, settings);
    this.loot = new LootManager(scene, assets, island, loot);
    this.targets = new TargetManager(scene, assets, island, loot.targets, d => this.onDummyKilled(d));
    this.weapons = new WeaponSystem({
      scene, camera, island, assets, events: opts.events, inventory: this.inventory, targets: this.targets, settings,
    });

    // Face the island centre at the start.
    this.player.reset(opts.spawn.x, opts.spawn.z, Math.atan2(-opts.spawn.x, opts.spawn.z));
    this.player.applyToCamera(camera);
  }

  update(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);
    const { input, camera, events } = this.opts;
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

    this.player.applyToCamera(camera);
    camera.updateMatrixWorld(true);

    // Interaction prompt + use.
    this.player.eye(this.eye);
    this.player.forward(this.fwd);
    const target = this.loot.findInteraction(this.eye, this.fwd, this.player.pos);
    this.prompt = target ? this.loot.promptFor(target) : null;
    if (target && (input.pressed('KeyF') || input.pressed('KeyE'))) {
      const before = inventorySignature(this.inventory);
      for (const msg of this.loot.interact(target, this.inventory, this.player.pos)) events.onToast(msg);
      if (inventorySignature(this.inventory) !== before) events.onSound({ kind: 'pickup' });
    }

    this.weapons.update(dt, input, this.player, { dx: frame.lookDx, dy: frame.lookDy });
    this.targets.update(dt);
    this.loot.update(dt, this.player.pos);

    if (this.inventory.hp <= 0) this.respawn();
  }

  render(dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);
    this.player.applyToCamera(this.opts.camera);
    this.weapons.render(dt, this.player);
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
    this.loot.scatter([reward], p.x, p.y, p.z);
  }

  hudState(): HudState {
    const inv = this.inventory;
    const view = (s: WeaponSlot | null): WeaponSlotView | null => s && {
      weapon: s.weapon,
      rarity: s.rarity,
      name: weaponName(s.weapon, s.rarity),
      ammoInMag: s.ammoInMag,
      magSize: magazineSize(WEAPONS[s.weapon], s.rarity),
    };
    const cur = inv.current;
    const ammoType = cur ? WEAPONS[cur.weapon].ammo : null;
    const ch = this.weapons.channel;
    return {
      hp: Math.round(inv.hp),
      armor: Math.round(inv.armor),
      plates: inv.plates,
      medkits: inv.medkits,
      slots: [view(inv.slots[0]), view(inv.slots[1])],
      activeSlot: inv.active,
      reserve: ammoType ? inv.ammo[ammoType] : 0,
      ammoType,
      reloadProgress: this.weapons.reloadProgress,
      channel: ch ? { label: ch.label, progress: Math.min(1, ch.time / ch.total) } : null,
      kills: this.kills,
      alive: 1 + this.targets.liveCount,
      pingMs: 0,
      spread: this.weapons.spread(this.player),
      ads: this.weapons.adsT > 0.5,
      prompt: this.prompt,
      x: this.player.pos.x,
      z: this.player.pos.z,
      yaw: this.player.yaw,
      pings: this.pings.map(p => ({ ...p })),
    };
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
  }
}
