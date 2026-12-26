/**
 * Every AssetKey the client knows, without importing three.js, so tools and tests can share it.
 * Each key has a procedural fallback in ./procedural.ts.
 */
import { AMMO_NAMES, WEAPON_IDS, type AmmoType } from '../../../shared/src/weapons';
import type { AssetKey, SocketName } from '../types';

export const ASSET_KEYS: readonly AssetKey[] = [
  ...WEAPON_IDS.map(id => `weapon:${id}` as const),
  ...(Object.keys(AMMO_NAMES) as AmmoType[]).map(a => `ammo:${a}` as const),
  'crate', 'crate-open', 'cache', 'cache-open', 'plate', 'medkit', 'target', 'tree', 'rock',
  'arms', 'character:operator', 'plane', 'parachute',
];

const KEY_SET: ReadonlySet<string> = new Set(ASSET_KEYS);

export function isAssetKey(k: string): k is AssetKey {
  return KEY_SET.has(k);
}

/** Sockets every weapon model ends up with (authored, from the manifest, or guessed). */
export const WEAPON_SOCKETS: readonly SocketName[] = ['muzzle', 'grip', 'support', 'optic', 'ads'];

/** Clip names a character model should provide (see tools/assets/hz/rig.py). */
export const CHARACTER_CLIPS = ['idle', 'run', 'sprint', 'crouch', 'jump', 'fall', 'parachute', 'downed', 'crawl', 'death'] as const;
export type CharacterClip = typeof CHARACTER_CLIPS[number];

/** Node names the arms model must contain (each with its hand at the node origin). */
export const ARM_NODES = ['arm_right', 'arm_left'] as const;
