import { describe, expect, it } from 'vitest';
import { BLEED_OUT_SECONDS, REVIVE_HP, REVIVE_SECONDS, SELF_REVIVE_CHANCE, type Vitals } from '../shared/src/protocol';
import { HEALTH } from '../shared/src/rules';
import {
  BLEED_RATE,
  MAX_ARMOR,
  cancelChannel,
  createVitals,
  eliminate,
  hit,
  resolveSelfRevive,
  revive,
  startChannel,
  stormTick,
  tickChannel,
  tickDowned,
} from '../shared/src/survival';

function vitals(over: Partial<Vitals> = {}): Vitals {
  return { ...createVitals(), ...over };
}
function downed(over: Partial<Vitals> = {}): Vitals {
  const v = vitals();
  hit(v, 1000, true);
  return Object.assign(v, over);
}

describe('createVitals', () => {
  it('matches Phase 1 starting values', () => {
    expect(createVitals()).toEqual({
      hp: HEALTH.maxHp, armor: 0, plates: 0, medkits: 0, life: 'alive', downedHp: 0, channel: null, revivedBy: null, selfReviveUsed: false,
    });
  });
  it('returns a fresh object each call', () => {
    expect(createVitals()).not.toBe(createVitals());
  });
});

describe('plate channel', () => {
  it('needs plates', () => {
    expect(startChannel(vitals(), 'plate')).toBe('No armor plates');
  });
  it('refuses at full armor', () => {
    expect(startChannel(vitals({ plates: 2, armor: MAX_ARMOR }), 'plate')).toBe('Armor is full');
  });
  it('adds one plate of armor after plateSeconds and uses a plate', () => {
    const v = vitals({ plates: 2, armor: 0 });
    expect(startChannel(v, 'plate')).toBeNull();
    expect(v.channel).toEqual({ kind: 'plate', t: 0, total: HEALTH.plateSeconds, targetId: null });
    expect(tickChannel(v, HEALTH.plateSeconds - 0.01)).toBeNull();
    expect(v.armor).toBe(0);
    expect(tickChannel(v, 0.02)).toBe('plate');
    expect(v.armor).toBe(HEALTH.plateArmor);
    expect(v.plates).toBe(1);
    expect(v.channel).toBeNull();
  });
  it('caps armor at plateSlots * plateArmor', () => {
    const v = vitals({ plates: 1, armor: MAX_ARMOR - 10 });
    startChannel(v, 'plate');
    expect(tickChannel(v, 10)).toBe('plate');
    expect(v.armor).toBe(MAX_ARMOR);
    expect(v.plates).toBe(0);
  });
});

describe('medkit channel', () => {
  it('needs medkits and missing hp', () => {
    expect(startChannel(vitals({ hp: 50 }), 'medkit')).toBe('No medkits');
    expect(startChannel(vitals({ medkits: 1 }), 'medkit')).toBe('Health is full');
  });
  it('restores full hp after medkitSeconds and uses a medkit', () => {
    const v = vitals({ hp: 12, medkits: 2 });
    expect(startChannel(v, 'medkit')).toBeNull();
    expect(v.channel?.total).toBe(HEALTH.medkitSeconds);
    tickChannel(v, HEALTH.medkitSeconds / 2);
    expect(v.hp).toBe(12);
    expect(tickChannel(v, HEALTH.medkitSeconds)).toBe('medkit');
    expect(v.hp).toBe(HEALTH.maxHp);
    expect(v.medkits).toBe(1);
  });
});

describe('revive channel', () => {
  it('needs a target', () => {
    expect(startChannel(vitals(), 'revive')).toBe('No one to revive');
  });
  it('takes REVIVE_SECONDS and returns revive without changing anything else', () => {
    const v = vitals({ hp: 40 });
    expect(startChannel(v, 'revive', 'mate')).toBeNull();
    expect(v.channel).toEqual({ kind: 'revive', t: 0, total: REVIVE_SECONDS, targetId: 'mate' });
    expect(tickChannel(v, REVIVE_SECONDS - 0.1)).toBeNull();
    expect(tickChannel(v, 0.1)).toBe('revive');
    expect(v.channel).toBeNull();
    expect(v.hp).toBe(40);
  });
});

describe('channel rules', () => {
  it('cannot start while another runs', () => {
    const v = vitals({ plates: 3, medkits: 1, hp: 50 });
    expect(startChannel(v, 'plate')).toBeNull();
    expect(startChannel(v, 'medkit')).toEqual(expect.any(String));
    expect(startChannel(v, 'plate')).toEqual(expect.any(String));
    expect(v.channel?.kind).toBe('plate');
  });
  it('downed or dead players cannot channel', () => {
    expect(startChannel(downed({ plates: 3 }), 'plate')).toEqual(expect.any(String));
    const d = vitals({ medkits: 1, hp: 50 });
    eliminate(d);
    expect(startChannel(d, 'medkit')).toEqual(expect.any(String));
  });
  it('cancelChannel stops it without using items', () => {
    const v = vitals({ plates: 1 });
    startChannel(v, 'plate');
    tickChannel(v, 1);
    cancelChannel(v);
    expect(v.channel).toBeNull();
    expect(tickChannel(v, 10)).toBeNull();
    expect(v.plates).toBe(1);
    expect(v.armor).toBe(0);
  });
  it('damage does not cancel a channel', () => {
    const v = vitals({ medkits: 1, hp: 90 });
    startChannel(v, 'medkit');
    hit(v, 20, true);
    expect(v.channel?.kind).toBe('medkit');
    stormTick(v, 5, 1, true);
    expect(v.channel?.kind).toBe('medkit');
  });
  it('tickChannel without a channel returns null', () => {
    expect(tickChannel(vitals(), 1)).toBeNull();
  });
});

describe('hit', () => {
  it('body damage with no armor', () => {
    const v = vitals();
    expect(hit(v, 30, true)).toBe('body');
    expect(v.hp).toBe(70);
  });
  it('armor absorbs first', () => {
    const v = vitals({ armor: 50 });
    expect(hit(v, 30, true)).toBe('armor');
    expect(v).toMatchObject({ armor: 20, hp: 100 });
  });
  it('armor-break spills the rest into hp', () => {
    const v = vitals({ armor: 20 });
    expect(hit(v, 50, true)).toBe('armor-break');
    expect(v).toMatchObject({ armor: 0, hp: 70 });
  });
  it('exactly breaking armor is armor-break with no hp loss', () => {
    const v = vitals({ armor: 50 });
    expect(hit(v, 50, true)).toBe('armor-break');
    expect(v).toMatchObject({ armor: 0, hp: 100 });
  });
  it('full armor soaks a big hit', () => {
    const v = vitals({ armor: MAX_ARMOR });
    expect(hit(v, 120, true)).toBe('armor');
    expect(v).toMatchObject({ armor: MAX_ARMOR - 120, hp: 100 });
  });
  it('downs at 0 hp when allowed, ignoring overkill and cancelling the channel', () => {
    const v = vitals({ armor: 10, medkits: 1, hp: 50 });
    startChannel(v, 'medkit');
    expect(hit(v, 9999, true)).toBe('down');
    expect(v).toMatchObject({ life: 'downed', hp: 0, armor: 0, downedHp: 100, channel: null, revivedBy: null });
  });
  it('kills at 0 hp when downing is not allowed', () => {
    const v = vitals({ armor: 50 });
    expect(hit(v, 200, false)).toBe('kill');
    expect(v).toMatchObject({ life: 'dead', hp: 0, armor: 0 });
  });
  it('downed players lose downedHp and die at 0', () => {
    const v = downed();
    expect(hit(v, 40, true)).toBe('body');
    expect(v.downedHp).toBe(60);
    expect(v.life).toBe('downed');
    expect(hit(v, 500, true)).toBe('kill');
    expect(v).toMatchObject({ life: 'dead', downedHp: 0 });
  });
  it('a downed player being revived can still be finished', () => {
    const v = downed({ revivedBy: 'mate' });
    expect(hit(v, 100, true)).toBe('kill');
    expect(v).toMatchObject({ life: 'dead', revivedBy: null });
  });
  it('dead players are unaffected and report body', () => {
    const v = vitals();
    eliminate(v);
    const before = { ...v };
    expect(hit(v, 50, true)).toBe('body');
    expect(v).toEqual(before);
  });
  it('zero or negative damage changes nothing', () => {
    const v = vitals({ armor: 50 });
    expect(hit(v, 0, true)).toBe('body');
    expect(hit(v, -10, true)).toBe('body');
    expect(v).toMatchObject({ armor: 50, hp: 100 });
  });
});

describe('stormTick', () => {
  it('ignores armor', () => {
    const v = vitals({ armor: MAX_ARMOR });
    expect(stormTick(v, 10, 0.5, true)).toBe('body');
    expect(v).toMatchObject({ hp: 95, armor: MAX_ARMOR });
  });
  it('can down or kill', () => {
    const a = vitals({ armor: 100, hp: 5 });
    expect(stormTick(a, 10, 1, true)).toBe('down');
    expect(a.life).toBe('downed');
    const b = vitals({ hp: 5 });
    expect(stormTick(b, 10, 1, false)).toBe('kill');
    expect(b.life).toBe('dead');
  });
  it('drains downedHp on a downed player', () => {
    const v = downed();
    expect(stormTick(v, 10, 2, true)).toBe('body');
    expect(v.downedHp).toBe(80);
    expect(stormTick(v, 100, 1, true)).toBe('kill');
    expect(v.life).toBe('dead');
  });
  it('returns null with no damage or on the dead', () => {
    expect(stormTick(vitals(), 0, 1, true)).toBeNull();
    expect(stormTick(vitals(), 5, 0, true)).toBeNull();
    const d = vitals();
    eliminate(d);
    expect(stormTick(d, 10, 1, true)).toBeNull();
  });
});

describe('tickDowned', () => {
  it('drains at 100 / BLEED_OUT_SECONDS per second', () => {
    const v = downed();
    expect(BLEED_RATE).toBeCloseTo(100 / BLEED_OUT_SECONDS);
    expect(tickDowned(v, 3)).toBe(false);
    expect(v.downedHp).toBeCloseTo(100 - 3 * BLEED_RATE);
  });
  it('bleeds out after BLEED_OUT_SECONDS', () => {
    const v = downed();
    let t = 0;
    let out = false;
    while (!out && t < BLEED_OUT_SECONDS * 2) { out = tickDowned(v, 0.05); t += 0.05; }
    expect(out).toBe(true);
    expect(t).toBeCloseTo(BLEED_OUT_SECONDS, 0);
    expect(v).toMatchObject({ life: 'dead', downedHp: 0 });
  });
  it('pauses while a revive is in progress', () => {
    const v = downed({ revivedBy: 'mate' });
    expect(tickDowned(v, BLEED_OUT_SECONDS * 2)).toBe(false);
    expect(v.downedHp).toBe(100);
    v.revivedBy = null;
    expect(tickDowned(v, BLEED_OUT_SECONDS)).toBe(true);
  });
  it('does nothing to alive or dead players', () => {
    const a = vitals();
    expect(tickDowned(a, 100)).toBe(false);
    expect(a.life).toBe('alive');
    const d = vitals();
    eliminate(d);
    expect(tickDowned(d, 100)).toBe(false);
  });
});

describe('medkit revives', () => {
  it('a medkit on a teammate needs a medkit, takes REVIVE_SECONDS and uses it up', () => {
    expect(startChannel(vitals(), 'medkit-revive', 'mate')).toBe('No medkits');
    const v = vitals({ medkits: 2 });
    expect(startChannel(v, 'medkit-revive', 'mate')).toBeNull();
    expect(v.channel).toEqual({ kind: 'medkit-revive', t: 0, total: REVIVE_SECONDS, targetId: 'mate' });
    expect(tickChannel(v, REVIVE_SECONDS)).toBe('medkit-revive');
    expect(v.medkits).toBe(1);
    const mate = downed();
    revive(mate, HEALTH.maxHp);
    expect(mate).toMatchObject({ life: 'alive', hp: HEALTH.maxHp });
  });
  it('a self-revive is for downed players with a medkit and nobody helping', () => {
    expect(startChannel(vitals({ medkits: 1 }), 'self-revive')).toEqual(expect.any(String));
    expect(startChannel(downed(), 'self-revive')).toBe('No medkits');
    expect(startChannel(downed({ medkits: 1, revivedBy: 'mate' }), 'self-revive')).toEqual(expect.any(String));
    expect(startChannel(downed({ medkits: 1 }), 'self-revive')).toBeNull();
  });
  it('one attempt per down; a new down gives a new one', () => {
    const v = downed({ medkits: 1 });
    startChannel(v, 'self-revive');
    expect(tickChannel(v, HEALTH.medkitSeconds)).toBe('self-revive');
    expect(v).toMatchObject({ life: 'downed', medkits: 1, selfReviveUsed: true });
    expect(startChannel(v, 'self-revive')).toEqual(expect.any(String));
    revive(v);
    hit(v, 999, true);
    expect(startChannel(v, 'self-revive')).toBeNull();
  });
  it('succeeds below SELF_REVIVE_CHANCE (10%); a failure keeps the medkit', () => {
    expect(SELF_REVIVE_CHANCE).toBe(0.1);
    const lost = downed({ medkits: 1 });
    expect(resolveSelfRevive(lost, SELF_REVIVE_CHANCE)).toBe(false);
    expect(lost).toMatchObject({ life: 'downed', medkits: 1 });
    const won = downed({ medkits: 1 });
    expect(resolveSelfRevive(won, SELF_REVIVE_CHANCE - 0.001)).toBe(true);
    expect(won).toMatchObject({ life: 'alive', hp: HEALTH.maxHp, medkits: 0 });
  });
});

describe('revive and eliminate', () => {
  it('revive brings a downed player back at REVIVE_HP with 0 armor', () => {
    const v = downed({ revivedBy: 'mate', downedHp: 37 });
    revive(v);
    expect(v).toMatchObject({ life: 'alive', hp: REVIVE_HP, armor: 0, downedHp: 0, revivedBy: null, channel: null });
  });
  it('full revive flow: reviver channel completes, match revives the target', () => {
    const target = downed();
    const reviver = vitals();
    expect(startChannel(reviver, 'revive', 'target')).toBeNull();
    target.revivedBy = 'reviver';
    let done = null;
    for (let i = 0; i < 200 && !done; i++) {
      done = tickChannel(reviver, 0.05);
      expect(tickDowned(target, 0.05)).toBe(false);
    }
    expect(done).toBe('revive');
    expect(target.life).toBe('downed');
    revive(target);
    expect(target.life).toBe('alive');
  });
  it('revive does nothing to alive or dead players', () => {
    const a = vitals({ hp: 80 });
    revive(a);
    expect(a.hp).toBe(80);
    const d = vitals();
    eliminate(d);
    revive(d);
    expect(d.life).toBe('dead');
  });
  it('eliminate clears state but keeps plates and medkits for death drops', () => {
    const v = vitals({ armor: 50, plates: 3, medkits: 2 });
    startChannel(v, 'plate');
    eliminate(v);
    expect(v).toMatchObject({ life: 'dead', hp: 0, armor: 0, downedHp: 0, channel: null, revivedBy: null, plates: 3, medkits: 2 });
  });
  it('a channel in progress is dropped if the player dies mid-channel', () => {
    const v = vitals({ plates: 1 });
    startChannel(v, 'plate');
    hit(v, 500, false);
    expect(tickChannel(v, 10)).toBeNull();
    expect(v.plates).toBe(1);
  });
});
