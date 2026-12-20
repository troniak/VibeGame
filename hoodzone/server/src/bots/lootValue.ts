/** How much a bot wants a piece of loot, given what it carries. Pure functions. */
import type { LootItem } from '../../../shared/src/loot';
import { HEALTH } from '../../../shared/src/rules';
import { AMMO_CAP, RARITIES, WEAPONS, type RarityId, type WeaponClass, type WeaponId } from '../../../shared/src/weapons';
import type { BotSelf } from '../contracts';

const CLASS_SCORE: Record<WeaponClass, number> = {
  rifle: 5, smg: 4.5, shotgun: 4.2, marksman: 4, sniper: 3.4, revolver: 2.6, pistol: 1.5,
};

/** Rough weapon quality: class first, then rarity. */
export function weaponValue(weapon: WeaponId, rarity: RarityId): number {
  return CLASS_SCORE[WEAPONS[weapon].class] + RARITIES[rarity].tier * 0.7;
}

/**
 * Which slot a weapon pickup should go to, or null if it is not an upgrade.
 * An empty slot wins; otherwise the weaker slot, if the new weapon beats it clearly.
 */
export function upgradeSlot(self: BotSelf, weapon: WeaponId, rarity: RarityId): 0 | 1 | null {
  const v = weaponValue(weapon, rarity);
  const [a, b] = self.slots;
  // Never take a second copy of the same gun unless it is a better rarity than the one we hold.
  for (const s of [a, b]) {
    if (s && s.weapon === weapon && RARITIES[s.rarity].tier >= RARITIES[rarity].tier) return null;
  }
  if (!a) return 0;
  if (!b) return 1;
  const va = weaponValue(a.weapon, a.rarity), vb = weaponValue(b.weapon, b.rarity);
  const weak: 0 | 1 = va <= vb ? 0 : 1;
  // Same gun, better rarity: replace that one.
  if (a.weapon === weapon) return v > va ? 0 : null;
  if (b.weapon === weapon) return v > vb ? 1 : null;
  return v > Math.min(va, vb) + 0.4 ? weak : null;
}

/** Desire for an item, 0 = ignore. Higher is better (roughly 0–10). */
export function lootDesire(self: BotSelf, item: LootItem): number {
  switch (item.kind) {
    case 'weapon': {
      if (upgradeSlot(self, item.weapon, item.rarity) === null) return 0;
      return 3 + weaponValue(item.weapon, item.rarity);
    }
    case 'ammo': {
      const held = self.slots.filter(s => s && WEAPONS[s.weapon].ammo === item.ammo);
      if (held.length === 0) return 0;
      const activeUses = self.weapon !== null && WEAPONS[self.weapon].ammo === item.ammo;
      if (activeUses) {
        const frac = self.reserve / AMMO_CAP[item.ammo];
        if (frac >= 0.8) return 0;
        return 2 + 5 * (1 - frac);
      }
      // Reserve for the other slot isn't in BotSelf; want it moderately (a failed pickup gets blacklisted).
      return 2.5;
    }
    case 'plate':
      return self.vitals.plates < HEALTH.carryPlates ? 3 + (HEALTH.carryPlates - self.vitals.plates) * 0.4 : 0;
    case 'medkit':
      return self.vitals.medkits < HEALTH.carryMedkits ? 2.5 + (self.vitals.hp < 70 ? 3 : 0) : 0;
  }
}
