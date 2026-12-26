/**
 * Survival: HP / armor, plate / medkit / revive channels, Duos DBNO (downed state) and storm damage.
 * Pure functions over the Vitals record from protocol.ts; the match owns when to call them.
 *
 * Choices made here (the contract leaves them open):
 * - Hitting or storm-ticking a dead player has no effect: hit() returns 'body', stormTick() returns null.
 * - Bleed-out pauses completely while revivedBy is set (a teammate is channelling a revive).
 * - Going down zeroes armor, cancels any channel and ignores overkill damage (downedHp starts at 100).
 * - Taking damage never cancels a channel; the match cancels on movement or firing.
 * - tickChannel on a player who is no longer alive cancels the channel and returns null (except a downed
 *   player's self-revive, which runs while the bleed-out continues).
 */
import {
  BLEED_OUT_SECONDS,
  REVIVE_HP,
  REVIVE_SECONDS,
  SELF_REVIVE_CHANCE,
  type ChannelKind,
  type DamageKind,
  type Vitals,
} from './protocol';
import { HEALTH } from './rules';

export const MAX_ARMOR = HEALTH.plateArmor * HEALTH.plateSlots;
export const DOWNED_HP = 100;
/** downedHp lost per second while bleeding out. */
export const BLEED_RATE = DOWNED_HP / BLEED_OUT_SECONDS;

/** Starting vitals, same as Phase 1 Inventory.reset: full HP, 0 armor, 0 plates, 0 medkits. */
export function createVitals(): Vitals {
  return {
    hp: HEALTH.maxHp,
    armor: 0,
    plates: 0,
    medkits: 0,
    life: 'alive',
    downedHp: 0,
    channel: null,
    revivedBy: null,
    selfReviveUsed: false,
  };
}

/** Starts a channel. Returns null when started, else a human-readable reason. */
export function startChannel(v: Vitals, kind: ChannelKind, targetId?: string): string | null {
  if (v.life === 'dead') return 'You are eliminated';
  if (v.life === 'downed' && kind !== 'self-revive') return 'You are downed';
  if (v.channel) return 'Already busy';
  switch (kind) {
    case 'plate':
      if (v.plates <= 0) return 'No armor plates';
      if (v.armor >= MAX_ARMOR) return 'Armor is full';
      v.channel = { kind, t: 0, total: HEALTH.plateSeconds, targetId: null };
      return null;
    case 'medkit':
      if (v.medkits <= 0) return 'No medkits';
      if (v.hp >= HEALTH.maxHp) return 'Health is full';
      v.channel = { kind, t: 0, total: HEALTH.medkitSeconds, targetId: null };
      return null;
    case 'revive':
      if (!targetId) return 'No one to revive';
      v.channel = { kind, t: 0, total: REVIVE_SECONDS, targetId };
      return null;
    case 'medkit-revive':
      if (!targetId) return 'No one to revive';
      if (v.medkits <= 0) return 'No medkits';
      v.channel = { kind, t: 0, total: REVIVE_SECONDS, targetId };
      return null;
    case 'self-revive':
      if (v.life !== 'downed') return 'You are not downed';
      if (v.medkits <= 0) return 'No medkits';
      if (v.selfReviveUsed) return 'You already tried a medkit';
      if (v.revivedBy) return 'You are being revived';
      v.channel = { kind, t: 0, total: HEALTH.medkitSeconds, targetId: null };
      return null;
  }
}

/**
 * Advances the channel. On completion clears it, applies plate/medkit and returns its kind.
 * A finished revive returns its kind without touching the target: the match calls revive() on the target
 * ('medkit-revive' does use up the medkit). A finished 'self-revive' spends the attempt; the match then rolls
 * it with resolveSelfRevive().
 */
export function tickChannel(v: Vitals, dt: number): ChannelKind | null {
  const ch = v.channel;
  if (!ch) return null;
  if (v.life !== (ch.kind === 'self-revive' ? 'downed' : 'alive')) {
    v.channel = null;
    return null;
  }
  ch.t += Math.max(0, dt);
  if (ch.t < ch.total) return null;
  v.channel = null;
  if (ch.kind === 'plate') {
    if (v.plates > 0) {
      v.plates--;
      v.armor = Math.min(MAX_ARMOR, v.armor + HEALTH.plateArmor);
    }
  } else if (ch.kind === 'medkit') {
    if (v.medkits > 0) {
      v.medkits--;
      v.hp = HEALTH.maxHp;
    }
  } else if (ch.kind === 'medkit-revive') {
    v.medkits = Math.max(0, v.medkits - 1);
  } else if (ch.kind === 'self-revive') {
    v.selfReviveUsed = true;
  }
  return ch.kind;
}

export function cancelChannel(v: Vitals): void {
  v.channel = null;
}

function goDown(v: Vitals): void {
  v.hp = 0;
  v.armor = 0;
  v.life = 'downed';
  v.downedHp = DOWNED_HP;
  v.channel = null;
  v.revivedBy = null;
  v.selfReviveUsed = false;
}

/** Drains downedHp; returns true (and eliminates) at 0. */
function drainDowned(v: Vitals, amount: number): boolean {
  v.downedHp = Math.max(0, v.downedHp - amount);
  if (v.downedHp <= 0) {
    eliminate(v);
    return true;
  }
  return false;
}

/** HP hit off; at 0 HP downs (if allowed) or eliminates. */
function hpDamage(v: Vitals, amount: number, canBeDowned: boolean): DamageKind | null {
  v.hp = Math.max(0, v.hp - amount);
  if (v.hp > 0) return null;
  if (canBeDowned) {
    goDown(v);
    return 'down';
  }
  eliminate(v);
  return 'kill';
}

/**
 * Weapon damage. Armor absorbs first. Returns 'armor' / 'armor-break' / 'body' (the caller upgrades to 'head'),
 * 'down' or 'kill'. On a downed player it drains downedHp ('body', or 'kill' at 0). Dead: no effect, 'body'.
 */
export function hit(v: Vitals, amount: number, canBeDowned: boolean): DamageKind {
  const dmg = Math.max(0, amount);
  if (v.life === 'dead') return 'body';
  if (v.life === 'downed') return drainDowned(v, dmg) ? 'kill' : 'body';
  let rest = dmg;
  let kind: DamageKind = 'body';
  if (v.armor > 0 && rest > 0) {
    const absorbed = Math.min(v.armor, rest);
    v.armor -= absorbed;
    rest -= absorbed;
    kind = v.armor <= 0 ? 'armor-break' : 'armor';
  }
  return hpDamage(v, rest, canBeDowned) ?? kind;
}

/**
 * Storm damage for dt seconds: HP only (armor ignored). Downed players lose downedHp instead.
 * Returns null when nothing happened (no damage or dead), else 'body' / 'down' / 'kill'.
 */
export function stormTick(v: Vitals, dps: number, dt: number, canBeDowned: boolean): DamageKind | null {
  const dmg = Math.max(0, dps) * Math.max(0, dt);
  if (v.life === 'dead' || dmg <= 0) return null;
  if (v.life === 'downed') return drainDowned(v, dmg) ? 'kill' : 'body';
  return hpDamage(v, dmg, canBeDowned) ?? 'body';
}

/** Bleed-out for a downed player; paused while revivedBy is set. True when the player bleeds out (now dead). */
export function tickDowned(v: Vitals, dt: number): boolean {
  if (v.life !== 'downed') return false;
  if (v.revivedBy) return false;
  return drainDowned(v, BLEED_RATE * Math.max(0, dt));
}

/** Downed → alive at hp with 0 armor. No effect unless downed. */
export function revive(v: Vitals, hp: number = REVIVE_HP): void {
  if (v.life !== 'downed') return;
  v.life = 'alive';
  v.hp = hp;
  v.armor = 0;
  v.downedHp = 0;
  v.revivedBy = null;
  v.channel = null;
}

/**
 * Rolls a finished self-revive (roll in 0..1). Success: uses the medkit, back up at full HP. Failure: still
 * downed and the medkit is kept (it was never applied). True when the player is up again.
 */
export function resolveSelfRevive(v: Vitals, roll: number): boolean {
  if (v.life !== 'downed' || v.medkits <= 0 || roll >= SELF_REVIVE_CHANCE) return false;
  v.medkits--;
  revive(v, HEALTH.maxHp);
  return true;
}

/** Eliminated: dead with nothing left. Plates/medkits are kept so deathDrops() can drop them. */
export function eliminate(v: Vitals): void {
  v.life = 'dead';
  v.hp = 0;
  v.armor = 0;
  v.downedHp = 0;
  v.channel = null;
  v.revivedBy = null;
}
