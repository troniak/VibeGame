/**
 * HoodZone weapon and rarity tables. All names and numbers are original to HoodZone.
 * Damage values are per bullet (per pellet for shotguns) before rarity and range falloff.
 */

export type WeaponClass = 'rifle' | 'smg' | 'marksman' | 'shotgun' | 'sniper' | 'pistol' | 'revolver';
export type AmmoType = 'light' | 'medium' | 'heavy' | 'shells' | 'longshot';
export type FireMode = 'auto' | 'semi' | 'pump' | 'bolt';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  class: WeaponClass;
  ammo: AmmoType;
  mode: FireMode;
  damage: number;
  pellets: number;
  rpm: number;
  mag: number;
  reloadSeconds: number;
  /** Full damage out to this distance (m), then linear falloff to minDamageScale at maxRange. */
  falloffStart: number;
  maxRange: number;
  minDamageScale: number;
  headshotMultiplier: number;
  /** Hip-fire cone half-angle in degrees, and the extra cone each shot adds. */
  hipSpread: number;
  adsSpread: number;
  bloomPerShot: number;
  /** Camera kick per shot, degrees. */
  recoil: number;
  adsFov: number;
  /** Relative loot weight (higher = more common). */
  lootWeight: number;
}

export type WeaponId = 'ranger' | 'ferret' | 'mule' | 'thumper' | 'heron' | 'pocket' | 'bulldog';

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  ranger: {
    id: 'ranger', name: 'Ranger R4', class: 'rifle', ammo: 'medium', mode: 'auto',
    damage: 27, pellets: 1, rpm: 720, mag: 30, reloadSeconds: 2.1,
    falloffStart: 60, maxRange: 300, minDamageScale: 0.7, headshotMultiplier: 1.6,
    hipSpread: 2.4, adsSpread: 0.35, bloomPerShot: 0.35, recoil: 0.55, adsFov: 55, lootWeight: 10,
  },
  ferret: {
    id: 'ferret', name: 'Ferret SMG', class: 'smg', ammo: 'light', mode: 'auto',
    damage: 19, pellets: 1, rpm: 900, mag: 35, reloadSeconds: 1.7,
    falloffStart: 25, maxRange: 140, minDamageScale: 0.55, headshotMultiplier: 1.4,
    hipSpread: 2.0, adsSpread: 0.7, bloomPerShot: 0.25, recoil: 0.4, adsFov: 62, lootWeight: 12,
  },
  mule: {
    id: 'mule', name: 'Mule DMR', class: 'marksman', ammo: 'heavy', mode: 'semi',
    damage: 48, pellets: 1, rpm: 260, mag: 12, reloadSeconds: 2.4,
    falloffStart: 120, maxRange: 450, minDamageScale: 0.8, headshotMultiplier: 1.8,
    hipSpread: 3.0, adsSpread: 0.12, bloomPerShot: 0.9, recoil: 1.6, adsFov: 40, lootWeight: 7,
  },
  thumper: {
    id: 'thumper', name: 'Thumper 10ga', class: 'shotgun', ammo: 'shells', mode: 'pump',
    damage: 12, pellets: 9, rpm: 65, mag: 5, reloadSeconds: 3.0,
    falloffStart: 8, maxRange: 45, minDamageScale: 0.2, headshotMultiplier: 1.25,
    hipSpread: 5.5, adsSpread: 4.2, bloomPerShot: 0, recoil: 3.2, adsFov: 65, lootWeight: 8,
  },
  heron: {
    id: 'heron', name: 'Heron Bolt', class: 'sniper', ammo: 'longshot', mode: 'bolt',
    damage: 105, pellets: 1, rpm: 40, mag: 4, reloadSeconds: 3.2,
    falloffStart: 250, maxRange: 800, minDamageScale: 0.85, headshotMultiplier: 2.2,
    hipSpread: 6.0, adsSpread: 0.03, bloomPerShot: 0, recoil: 4.5, adsFov: 18, lootWeight: 3,
  },
  pocket: {
    id: 'pocket', name: 'Pocket P9', class: 'pistol', ammo: 'light', mode: 'semi',
    damage: 20, pellets: 1, rpm: 450, mag: 15, reloadSeconds: 1.4,
    falloffStart: 20, maxRange: 90, minDamageScale: 0.6, headshotMultiplier: 1.5,
    hipSpread: 1.6, adsSpread: 0.5, bloomPerShot: 0.45, recoil: 0.9, adsFov: 66, lootWeight: 12,
  },
  bulldog: {
    id: 'bulldog', name: 'Bulldog Revolver', class: 'revolver', ammo: 'heavy', mode: 'semi',
    damage: 55, pellets: 1, rpm: 150, mag: 6, reloadSeconds: 2.6,
    falloffStart: 30, maxRange: 120, minDamageScale: 0.6, headshotMultiplier: 1.7,
    hipSpread: 2.2, adsSpread: 0.4, bloomPerShot: 1.2, recoil: 2.6, adsFov: 60, lootWeight: 5,
  },
};

export const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];
/** Every player lands with this weapon. */
export const STARTING_WEAPON: WeaponId = 'pocket';

export type RarityId = 'worn' | 'solid' | 'tuned' | 'elite' | 'mythic';

export interface RarityDef {
  id: RarityId;
  name: string;
  tier: number;
  color: string;
  damageBonus: number;
  /** Multiplier applied to recoil (lower is better). */
  recoilScale: number;
  /** Extra rounds as a fraction of base magazine. */
  magBonus: number;
  /** ADS zooms slightly further with a better optic. */
  adsZoomBonus: number;
}

export const RARITIES: Record<RarityId, RarityDef> = {
  worn: { id: 'worn', name: 'Worn', tier: 0, color: '#a4a9ad', damageBonus: 0, recoilScale: 1, magBonus: 0, adsZoomBonus: 0 },
  solid: { id: 'solid', name: 'Solid', tier: 1, color: '#5ccf6a', damageBonus: 0.05, recoilScale: 0.95, magBonus: 0, adsZoomBonus: 0 },
  tuned: { id: 'tuned', name: 'Tuned', tier: 2, color: '#3e9bff', damageBonus: 0.1, recoilScale: 0.88, magBonus: 0.1, adsZoomBonus: 0.04 },
  elite: { id: 'elite', name: 'Elite', tier: 3, color: '#b45cff', damageBonus: 0.16, recoilScale: 0.8, magBonus: 0.2, adsZoomBonus: 0.08 },
  mythic: { id: 'mythic', name: 'Mythic', tier: 4, color: '#ffb22e', damageBonus: 0.22, recoilScale: 0.7, magBonus: 0.34, adsZoomBonus: 0.12 },
};

export const RARITY_IDS: RarityId[] = ['worn', 'solid', 'tuned', 'elite', 'mythic'];

export function magazineSize(weapon: WeaponDef, rarity: RarityId): number {
  return Math.round(weapon.mag * (1 + RARITIES[rarity].magBonus));
}

export function recoilFor(weapon: WeaponDef, rarity: RarityId): number {
  return weapon.recoil * RARITIES[rarity].recoilScale;
}

export function adsFovFor(weapon: WeaponDef, rarity: RarityId): number {
  return weapon.adsFov * (1 - RARITIES[rarity].adsZoomBonus);
}

export function fireIntervalSeconds(weapon: WeaponDef): number {
  return 60 / weapon.rpm;
}

/**
 * Damage for one bullet/pellet at a distance, including rarity bonus, falloff and headshots.
 * Damage scales linearly from 100% at falloffStart to minDamageScale at exactly maxRange, then drops
 * to 0 beyond maxRange (a hard cutoff, e.g. Ranger: 70% at 300 m, 0 at 300.01 m).
 * A non-finite distance (NaN/Infinity) deals 0. Negative distances are treated as point-blank.
 */
export function damageAt(weapon: WeaponDef, rarity: RarityId, distance: number, headshot = false): number {
  if (!Number.isFinite(distance) || distance > weapon.maxRange) return 0;
  let scale = 1;
  if (distance > weapon.falloffStart) {
    const t = (distance - weapon.falloffStart) / Math.max(1, weapon.maxRange - weapon.falloffStart);
    scale = 1 - (1 - weapon.minDamageScale) * Math.min(1, t);
  }
  const base = weapon.damage * (1 + RARITIES[rarity].damageBonus) * scale;
  return Math.round(base * (headshot ? weapon.headshotMultiplier : 1) * 10) / 10;
}

export const AMMO_NAMES: Record<AmmoType, string> = {
  light: 'Light rounds',
  medium: 'Medium rounds',
  heavy: 'Heavy rounds',
  shells: 'Shells',
  longshot: 'Longshot rounds',
};

/** Amount granted by one ammo box on the floor. */
export const AMMO_BOX: Record<AmmoType, number> = { light: 45, medium: 40, heavy: 18, shells: 10, longshot: 6 };
export const AMMO_CAP: Record<AmmoType, number> = { light: 240, medium: 240, heavy: 90, shells: 40, longshot: 30 };
