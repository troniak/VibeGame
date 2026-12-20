/**
 * Server-side inventory and weapon timing: the authoritative twin of Inventory and WeaponSystem in
 * client/src/game/weapons.ts (same loadout, fire intervals, fire modes, reload, ammo caps, bloom, swaps).
 * Plates and medkits are counted on Vitals (survival.ts); HP/armor changes happen there and in combat.ts.
 */
import type { LootItem } from './loot';
import { BTN, type Arsenal, type PlayerInput, type Vitals, type WeaponSlotSnap } from './protocol';
import { HEALTH } from './rules';
import {
  AMMO_CAP, AMMO_NAMES, RARITIES, STARTING_WEAPON, WEAPONS,
  fireIntervalSeconds, magazineSize, type AmmoType, type RarityId, type WeaponId,
} from './weapons';

/** Bloom decays this many degrees per second (client BLOOM_DECAY). */
export const BLOOM_DECAY = 4;
/** Bloom never exceeds this (client BLOOM_MAX). */
export const BLOOM_MAX = 8;
/** After the active weapon changes, firing is blocked this long (client SWAP_LOCK). */
export const SWAP_LOCK = 0.28;
/**
 * Most shots an automatic weapon may fire in one step (client MAX_SHOTS_PER_FRAME), so a long step keeps the
 * nominal rpm without dumping the magazine. (With inputs clamped to 0.05 s and the fastest gun at 900 rpm,
 * one shot per step is the norm today; this keeps faster guns or longer steps correct.)
 */
export const MAX_SHOTS_PER_STEP = 3;
/** Starting reserve of the starting weapon's ammo. */
export const STARTING_AMMO = 45;

const AMMO_TYPES: AmmoType[] = ['light', 'medium', 'heavy', 'shells', 'longshot'];

export function weaponLabel(weapon: WeaponId, rarity: RarityId): string {
  return `${RARITIES[rarity].name} ${WEAPONS[weapon].name}`;
}

function emptyAmmo(): Record<AmmoType, number> {
  return { light: 0, medium: 0, heavy: 0, shells: 0, longshot: 0 };
}

/** Starting loadout: a Worn Pocket P9 with a full magazine and 45 light rounds (Phase 1 Inventory.reset). */
export function createArsenal(): Arsenal {
  const def = WEAPONS[STARTING_WEAPON];
  const ammo = emptyAmmo();
  ammo[def.ammo] = STARTING_AMMO;
  return {
    slots: [{ weapon: STARTING_WEAPON, rarity: 'worn', ammoInMag: magazineSize(def, 'worn') }, null],
    active: 0,
    ammo,
    cooldown: 0,
    reloading: 0,
    bloom: 0,
    triggerHeld: false,
    requestedSlot: 0,
  };
}

/** The active weapon slot, or null. */
export function activeSlot(a: Arsenal): WeaponSlotSnap | null {
  return a.slots[a.active];
}

/** Reload progress 0–1 for SelfSnap.reload, or null when not reloading. */
export function reloadProgress(a: Arsenal): number | null {
  const slot = a.slots[a.active];
  if (a.reloading <= 0 || !slot) return null;
  const total = WEAPONS[slot.weapon].reloadSeconds;
  return Math.min(1, Math.max(0, 1 - a.reloading / total));
}

/** The active weapon changed (swap or pickup): cancel the reload and apply the swap lock. */
function onWeaponChanged(a: Arsenal): void {
  a.reloading = 0;
  a.cooldown = Math.max(a.cooldown, SWAP_LOCK);
}

/** Start a reload if possible. True if one started or is already running. */
function startReload(a: Arsenal): boolean {
  const slot = a.slots[a.active];
  if (!slot) return false;
  if (a.reloading > 0) return true;
  const def = WEAPONS[slot.weapon];
  if (slot.ammoInMag >= magazineSize(def, slot.rarity) || a.ammo[def.ammo] <= 0) return false;
  a.reloading = def.reloadSeconds;
  return true;
}

/**
 * One simulation step. `canFire` = false blocks shooting (vaulting, downed, eliminated...).
 * `channelling` (plate / medkit under way): the automatic reload of an empty magazine waits until the channel
 * ends (client WeaponSystem); R or a dry trigger pull still start one, and the caller decides who wins.
 * Fire timing carries sub-tick remainders so rates match rpm on average; an automatic weapon may fire up to
 * MAX_SHOTS_PER_STEP shots in one step (`shots`), so the rate holds even when a step outlasts the interval.
 */
export function tickArsenal(
  a: Arsenal, dt: number, input: PlayerInput, canFire: boolean, channelling = false,
): { fired: boolean; shots: number; reloaded: boolean } {
  let fired = false;
  let shots = 0;
  let reloaded = false;
  // Carry the sub-tick remainder only if the weapon became ready during this tick (no banking idle time).
  const wasCooling = a.cooldown > 0;
  a.cooldown -= dt;
  a.bloom = Math.max(0, a.bloom - BLOOM_DECAY * dt);

  // --- Slot selection ---
  const want = input.slot;
  if ((want === 0 || want === 1) && want !== a.requestedSlot) {
    a.requestedSlot = want;
    if (want !== a.active && a.slots[want]) {
      a.active = want;
      onWeaponChanged(a);
    }
  }

  const slot = a.slots[a.active];
  const def = slot ? WEAPONS[slot.weapon] : null;

  // --- Reload progress ---
  if (a.reloading > 0) {
    if (!slot || !def) {
      a.reloading = 0;
    } else {
      a.reloading -= dt;
      if (a.reloading <= 1e-9) {
        const need = magazineSize(def, slot.rarity) - slot.ammoInMag;
        const take = Math.max(0, Math.min(need, a.ammo[def.ammo]));
        slot.ammoInMag += take;
        a.ammo[def.ammo] -= take;
        a.reloading = 0;
        reloaded = true;
      }
    }
  }

  // --- Reload key ---
  if (input.buttons & BTN.reload) startReload(a);

  // --- Fire ---
  const fireDown = (input.buttons & BTN.fire) !== 0;
  if (slot && def) {
    const trigger = def.mode === 'auto' ? fireDown : fireDown && !a.triggerHeld;
    if (canFire && trigger && a.cooldown <= 1e-9 && a.reloading <= 0) {
      if (slot.ammoInMag > 0) {
        if (!wasCooling) a.cooldown = 0;
        do {
          slot.ammoInMag--;
          a.cooldown += fireIntervalSeconds(def);
          a.bloom = Math.min(BLOOM_MAX, a.bloom + def.bloomPerShot);
          shots++;
        } while (def.mode === 'auto' && a.cooldown <= 1e-9 && slot.ammoInMag > 0 && shots < MAX_SHOTS_PER_STEP);
        fired = true;
        a.triggerHeld = true;
      } else {
        // Dry trigger: reload (if there is reserve); the press is consumed either way.
        startReload(a);
        a.triggerHeld = true;
      }
    }
    // Auto-reload when the magazine runs dry, but never over a heal / plate channel.
    if (slot.ammoInMag === 0 && !channelling && a.reloading <= 0 && a.cooldown <= 0 && a.ammo[def.ammo] > 0) startReload(a);
  }
  // Semi/pump/bolt: a press held through the cooldown still fires once when ready; releasing re-arms.
  if (!fireDown) a.triggerHeld = false;
  else if (def?.mode === 'auto') a.triggerHeld = true;

  // Never bank idle time (also covers a burst capped by MAX_SHOTS_PER_STEP).
  if (a.cooldown < 0) a.cooldown = 0;
  return { fired, shots, reloaded };
}

function addAmmo(a: Arsenal, type: AmmoType, amount: number): number {
  const taken = Math.max(0, Math.min(AMMO_CAP[type] - a.ammo[type], amount));
  a.ammo[type] += taken;
  return taken;
}

/**
 * Take a loot item. Weapons fill an empty slot (and become active) or replace the active weapon; the replaced
 * weapon is returned as `dropped` and its loaded rounds go into reserve (up to AMMO_CAP). Stackables are taken
 * up to their cap; `leftover` is the part that didn't fit (null when everything fit).
 */
export function pickUp(a: Arsenal, v: Vitals, item: LootItem): { taken: boolean; dropped: LootItem | null; leftover: LootItem | null; message: string } {
  switch (item.kind) {
    case 'weapon': {
      const def = WEAPONS[item.weapon];
      const slot: WeaponSlotSnap = { weapon: item.weapon, rarity: item.rarity, ammoInMag: magazineSize(def, item.rarity) };
      const name = weaponLabel(item.weapon, item.rarity);
      const empty: 0 | 1 | null = a.slots[0] === null ? 0 : a.slots[1] === null ? 1 : null;
      if (empty !== null) {
        a.slots[empty] = slot;
        a.active = empty;
        onWeaponChanged(a);
        return { taken: true, dropped: null, leftover: null, message: `Picked up ${name}` };
      }
      const old = a.slots[a.active]!;
      addAmmo(a, WEAPONS[old.weapon].ammo, old.ammoInMag);
      a.slots[a.active] = slot;
      onWeaponChanged(a);
      return { taken: true, dropped: { kind: 'weapon', weapon: old.weapon, rarity: old.rarity }, leftover: null, message: `Swapped to ${name}` };
    }
    case 'ammo': {
      const label = AMMO_NAMES[item.ammo].toLowerCase();
      const taken = addAmmo(a, item.ammo, item.amount);
      const rest = item.amount - taken;
      const leftover: LootItem | null = rest > 0 ? { kind: 'ammo', ammo: item.ammo, amount: rest } : null;
      if (taken <= 0) return { taken: false, dropped: null, leftover, message: `Ammo full: ${label}` };
      return { taken: true, dropped: null, leftover, message: `Picked up ${taken} ${label}${rest > 0 ? ' (now full)' : ''}` };
    }
    case 'plate': {
      const taken = Math.max(0, Math.min(HEALTH.carryPlates - v.plates, item.amount));
      const rest = item.amount - taken;
      const leftover: LootItem | null = rest > 0 ? { kind: 'plate', amount: rest } : null;
      if (taken <= 0) return { taken: false, dropped: null, leftover, message: 'Inventory full: plates' };
      v.plates += taken;
      return { taken: true, dropped: null, leftover, message: taken > 1 ? `Picked up ${taken} armor plates` : 'Picked up armor plate' };
    }
    case 'medkit': {
      const taken = Math.max(0, Math.min(HEALTH.carryMedkits - v.medkits, item.amount));
      const rest = item.amount - taken;
      const leftover: LootItem | null = rest > 0 ? { kind: 'medkit', amount: rest } : null;
      if (taken <= 0) return { taken: false, dropped: null, leftover, message: 'Inventory full: medkits' };
      v.medkits += taken;
      return { taken: true, dropped: null, leftover, message: taken > 1 ? `Picked up ${taken} medkits` : 'Picked up medkit' };
    }
  }
}

/** Everything carried, for the loot pile on elimination. Loaded rounds are folded into the ammo stacks. */
export function deathDrops(a: Arsenal, v: Vitals): LootItem[] {
  const out: LootItem[] = [];
  const ammo = { ...a.ammo };
  for (const slot of a.slots) {
    if (!slot) continue;
    out.push({ kind: 'weapon', weapon: slot.weapon, rarity: slot.rarity });
    ammo[WEAPONS[slot.weapon].ammo] += slot.ammoInMag;
  }
  for (const type of AMMO_TYPES) if (ammo[type] > 0) out.push({ kind: 'ammo', ammo: type, amount: ammo[type] });
  if (v.plates > 0) out.push({ kind: 'plate', amount: v.plates });
  if (v.medkits > 0) out.push({ kind: 'medkit', amount: v.medkits });
  return out;
}
