import { describe, expect, it } from 'vitest';
import { BLOOM_DECAY, BLOOM_MAX, MAX_SHOTS_PER_STEP, SWAP_LOCK, createArsenal, deathDrops, pickUp, reloadProgress, tickArsenal } from '../shared/src/arsenal';
import { BTN, TICK_SECONDS, type Arsenal, type PlayerInput, type Vitals } from '../shared/src/protocol';
import { HEALTH } from '../shared/src/rules';
import { AMMO_CAP, WEAPONS, fireIntervalSeconds, magazineSize, type RarityId, type WeaponId } from '../shared/src/weapons';

const vitals = (over: Partial<Vitals> = {}): Vitals => ({
  hp: 100, armor: 0, plates: 0, medkits: 0, life: 'alive', downedHp: 0, channel: null, revivedBy: null, selfReviveUsed: false, ...over,
});

let seq = 0;
const input = (buttons = 0, slot: 0 | 1 = 0): PlayerInput => ({ seq: ++seq, dt: TICK_SECONDS, buttons, yaw: 0, pitch: 0, slot, viewTick: 0 });

function armed(weapon: WeaponId, rarity: RarityId = 'worn'): Arsenal {
  const a = createArsenal();
  a.slots[0] = { weapon, rarity, ammoInMag: magazineSize(WEAPONS[weapon], rarity) };
  a.ammo[WEAPONS[weapon].ammo] = 100;
  return a;
}

/** Run `seconds` of ticks with the given buttons each tick; returns shots fired. */
function run(a: Arsenal, seconds: number, buttons: number | ((i: number) => number), slot: 0 | 1 = 0): number {
  let shots = 0;
  const n = Math.round(seconds / TICK_SECONDS);
  for (let i = 0; i < n; i++) {
    const b = typeof buttons === 'number' ? buttons : buttons(i);
    if (tickArsenal(a, TICK_SECONDS, input(b, slot), true).fired) shots++;
  }
  return shots;
}

describe('createArsenal', () => {
  it('matches the Phase 1 starting loadout', () => {
    const a = createArsenal();
    expect(a.slots).toEqual([{ weapon: 'pocket', rarity: 'worn', ammoInMag: 15 }, null]);
    expect(a.active).toBe(0);
    expect(a.ammo).toEqual({ light: 45, medium: 0, heavy: 0, shells: 0, longshot: 0 });
    expect(a.cooldown).toBe(0);
    expect(a.reloading).toBe(0);
    expect(a.bloom).toBe(0);
    expect(a.triggerHeld).toBe(false);
  });
});

describe('fire rate and modes', () => {
  it('auto weapons fire at their rpm while held', () => {
    const a = armed('ranger');
    a.slots[0]!.ammoInMag = 999;
    const shots = run(a, 2, BTN.fire);
    expect(shots).toBeGreaterThanOrEqual(Math.floor(2 / fireIntervalSeconds(WEAPONS.ranger)) - 1);
    expect(shots).toBeLessThanOrEqual(Math.ceil(2 / fireIntervalSeconds(WEAPONS.ranger)) + 1);
    expect(shots).toBe(24);
  });

  it('semi weapons need a fresh press', () => {
    const a = armed('pocket');
    expect(run(a, 1, BTN.fire)).toBe(1);
    expect(a.triggerHeld).toBe(true);
    // Press / release every other tick (15 presses per second) is capped by the 450 rpm interval.
    const a2 = armed('pocket');
    const shots = run(a2, 1, i => (i % 4 < 2 ? BTN.fire : 0));
    expect(shots).toBe(8);
  });

  it('a press held through the cooldown fires once when ready', () => {
    const a = armed('heron');
    expect(run(a, TICK_SECONDS, BTN.fire)).toBe(1);
    run(a, TICK_SECONDS, 0); // release
    expect(run(a, fireIntervalSeconds(WEAPONS.heron) + 0.1, BTN.fire)).toBe(1);
  });

  it('canFire false blocks shooting', () => {
    const a = armed('ranger');
    expect(tickArsenal(a, TICK_SECONDS, input(BTN.fire), false).fired).toBe(false);
    expect(a.slots[0]!.ammoInMag).toBe(30);
  });

  it('bloom grows per shot, caps, and decays', () => {
    const a = armed('mule');
    tickArsenal(a, TICK_SECONDS, input(BTN.fire), true);
    expect(a.bloom).toBeCloseTo(WEAPONS.mule.bloomPerShot);
    a.bloom = 100;
    tickArsenal(a, TICK_SECONDS, input(0), true);
    expect(a.bloom).toBeLessThan(100);
    a.bloom = BLOOM_MAX - 0.1;
    a.cooldown = 0;
    tickArsenal(a, 0, input(BTN.fire), true);
    expect(a.bloom).toBe(BLOOM_MAX);
    a.bloom = 1;
    tickArsenal(a, 0.1, input(0), true);
    expect(a.bloom).toBeCloseTo(1 - BLOOM_DECAY * 0.1);
  });
});

describe('reload', () => {
  it('reloads from reserve with the R key after reloadSeconds', () => {
    const a = armed('ranger');
    a.slots[0]!.ammoInMag = 10;
    a.ammo.medium = 15;
    tickArsenal(a, TICK_SECONDS, input(BTN.reload), true);
    expect(a.reloading).toBeGreaterThan(0);
    expect(reloadProgress(a)).not.toBeNull();
    // No firing while reloading; the reload completes after reloadSeconds.
    let reloaded = false;
    let ticks = 1;
    for (; ticks < 200 && !reloaded; ticks++) {
      const r = tickArsenal(a, TICK_SECONDS, input(0), true);
      expect(r.fired).toBe(false);
      reloaded = r.reloaded;
    }
    expect(reloaded).toBe(true);
    expect(a.slots[0]!.ammoInMag).toBe(25);
    expect(a.ammo.medium).toBe(0);
    expect(reloadProgress(a)).toBeNull();
    expect(ticks * TICK_SECONDS).toBeGreaterThanOrEqual(WEAPONS.ranger.reloadSeconds);
    expect(ticks * TICK_SECONDS).toBeLessThan(WEAPONS.ranger.reloadSeconds + 0.1);
  });

  it('cannot fire mid-reload', () => {
    const a = armed('ranger');
    a.slots[0]!.ammoInMag = 10;
    tickArsenal(a, TICK_SECONDS, input(BTN.reload), true);
    expect(run(a, 1, BTN.fire)).toBe(0);
    expect(a.slots[0]!.ammoInMag).toBe(10);
  });

  it('auto-reloads when the magazine runs dry, and not without reserve', () => {
    const a = armed('pocket');
    a.slots[0]!.ammoInMag = 1;
    tickArsenal(a, TICK_SECONDS, input(BTN.fire), true);
    run(a, 0.5, 0);
    expect(a.reloading).toBeGreaterThan(0);

    const b = armed('pocket');
    b.slots[0]!.ammoInMag = 0;
    b.ammo.light = 0;
    run(b, 0.5, BTN.fire);
    expect(b.reloading).toBe(0);
  });

  it('does not reload a full magazine', () => {
    const a = armed('ranger');
    tickArsenal(a, TICK_SECONDS, input(BTN.reload), true);
    expect(a.reloading).toBe(0);
  });
});

describe('slot switching', () => {
  it('switches to a filled slot, cancels reload and applies the swap lock', () => {
    const a = armed('ranger');
    a.slots[1] = { weapon: 'pocket', rarity: 'worn', ammoInMag: 15 };
    a.slots[0]!.ammoInMag = 5;
    tickArsenal(a, TICK_SECONDS, input(BTN.reload, 0), true);
    expect(a.reloading).toBeGreaterThan(0);
    tickArsenal(a, TICK_SECONDS, input(0, 1), true);
    expect(a.active).toBe(1);
    expect(a.reloading).toBe(0);
    expect(a.cooldown).toBeCloseTo(SWAP_LOCK);
    expect(tickArsenal(a, TICK_SECONDS, input(BTN.fire, 1), true).fired).toBe(false);
    expect(run(a, SWAP_LOCK, BTN.fire, 1)).toBe(1);
  });

  it('ignores switching to an empty slot', () => {
    const a = createArsenal();
    tickArsenal(a, TICK_SECONDS, input(0, 1), true);
    expect(a.active).toBe(0);
  });
});

describe('pickUp', () => {
  it('puts a weapon into the empty slot and makes it active', () => {
    const a = createArsenal();
    const r = pickUp(a, vitals(), { kind: 'weapon', weapon: 'ranger', rarity: 'elite' });
    expect(r.taken).toBe(true);
    expect(r.dropped).toBeNull();
    expect(a.active).toBe(1);
    expect(a.slots[1]).toEqual({ weapon: 'ranger', rarity: 'elite', ammoInMag: magazineSize(WEAPONS.ranger, 'elite') });
    expect(r.message).toBe('Picked up Elite Ranger R4');
  });

  it('replaces the active weapon and drops it, keeping its rounds in reserve', () => {
    const a = createArsenal();
    pickUp(a, vitals(), { kind: 'weapon', weapon: 'ranger', rarity: 'worn' });
    a.active = 0;
    a.slots[0]!.ammoInMag = 9;
    const r = pickUp(a, vitals(), { kind: 'weapon', weapon: 'mule', rarity: 'tuned' });
    expect(r.taken).toBe(true);
    expect(r.dropped).toEqual({ kind: 'weapon', weapon: 'pocket', rarity: 'worn' });
    expect(a.slots[0]!.weapon).toBe('mule');
    expect(a.slots[1]!.weapon).toBe('ranger');
    expect(a.ammo.light).toBe(45 + 9);
  });

  it('takes ammo up to the cap and returns the leftover', () => {
    const a = createArsenal();
    a.ammo.shells = AMMO_CAP.shells - 4;
    const r = pickUp(a, vitals(), { kind: 'ammo', ammo: 'shells', amount: 10 });
    expect(r.taken).toBe(true);
    expect(a.ammo.shells).toBe(AMMO_CAP.shells);
    expect(r.leftover).toEqual({ kind: 'ammo', ammo: 'shells', amount: 6 });
    const full = pickUp(a, vitals(), { kind: 'ammo', ammo: 'shells', amount: 10 });
    expect(full.taken).toBe(false);
    expect(full.leftover).toEqual({ kind: 'ammo', ammo: 'shells', amount: 10 });
    const ok = pickUp(a, vitals(), { kind: 'ammo', ammo: 'heavy', amount: 18 });
    expect(ok.leftover).toBeNull();
    expect(a.ammo.heavy).toBe(18);
  });

  it('caps plates and medkits', () => {
    const a = createArsenal();
    const v = vitals({ plates: HEALTH.carryPlates - 1, medkits: HEALTH.carryMedkits });
    const r = pickUp(a, v, { kind: 'plate', amount: 2 });
    expect(r.taken).toBe(true);
    expect(v.plates).toBe(HEALTH.carryPlates);
    expect(r.leftover).toEqual({ kind: 'plate', amount: 1 });
    expect(pickUp(a, v, { kind: 'plate', amount: 1 }).taken).toBe(false);
    const m = pickUp(a, v, { kind: 'medkit', amount: 1 });
    expect(m.taken).toBe(false);
    expect(m.message).toBe('Inventory full: medkits');
    expect(v.medkits).toBe(HEALTH.carryMedkits);
  });
});

describe('deathDrops', () => {
  it('drops weapons, all ammo (including loaded rounds), plates and medkits', () => {
    const a = createArsenal();
    pickUp(a, vitals(), { kind: 'weapon', weapon: 'thumper', rarity: 'solid' });
    a.slots[1]!.ammoInMag = 3;
    a.ammo.shells = 7;
    const drops = deathDrops(a, vitals({ plates: 2, medkits: 1 }));
    expect(drops).toEqual([
      { kind: 'weapon', weapon: 'pocket', rarity: 'worn' },
      { kind: 'weapon', weapon: 'thumper', rarity: 'solid' },
      { kind: 'ammo', ammo: 'light', amount: 45 + 15 },
      { kind: 'ammo', ammo: 'shells', amount: 10 },
      { kind: 'plate', amount: 2 },
      { kind: 'medkit', amount: 1 },
    ]);
  });

  it('drops nothing when empty-handed', () => {
    const a = createArsenal();
    a.slots = [null, null];
    a.ammo.light = 0;
    expect(deathDrops(a, vitals())).toEqual([]);
  });
});

describe('slot requests are edge-triggered', () => {
  it('a pickup into an empty slot is not undone by inputs still asking for the old slot', () => {
    const a = createArsenal();
    tickArsenal(a, TICK_SECONDS, input(0, 0), true);
    pickUp(a, vitals(), { kind: 'weapon', weapon: 'ranger', rarity: 'worn' });
    expect(a.active).toBe(1);
    for (let i = 0; i < 5; i++) tickArsenal(a, TICK_SECONDS, input(0, 0), true);
    expect(a.active).toBe(1);
    // A fresh request still switches, both ways.
    tickArsenal(a, TICK_SECONDS, input(0, 1), true);
    tickArsenal(a, TICK_SECONDS, input(0, 0), true);
    expect(a.active).toBe(0);
  });
});

describe('tickArsenal: main 030522a fire-rate and channel fixes', () => {
  const autos = (Object.keys(WEAPONS) as WeaponId[]).filter(id => WEAPONS[id].mode === 'auto');

  for (const id of autos) {
    for (const dt of [1 / 144, 1 / 60, TICK_SECONDS, 0.05]) {
      it(`${id} fires within 2% of its rpm at dt=${dt.toFixed(4)} (cooldown carry-over)`, () => {
        const a = armed(id);
        a.slots[0]!.ammoInMag = 100000;
        const steps = Math.round(10 / dt);
        let shots = 0;
        for (let i = 0; i < steps; i++) shots += tickArsenal(a, dt, { ...input(BTN.fire), dt }, true).shots;
        const rpm = (shots / (steps * dt)) * 60;
        expect(Math.abs(rpm - WEAPONS[id].rpm) / WEAPONS[id].rpm).toBeLessThan(0.02);
      });
    }
  }

  it('a step longer than the fire interval fires several shots (rate holds), capped per step', () => {
    const a = armed('ferret');
    a.slots[0]!.ammoInMag = 1000;
    const interval = fireIntervalSeconds(WEAPONS.ferret);
    // 2.5 intervals per step: 2 or 3 shots each step once cycling (the first step of a ready gun fires one).
    let shots = 0;
    for (let i = 0; i < 20; i++) shots += tickArsenal(a, interval * 2.5, input(BTN.fire), true).shots;
    expect(shots).toBeGreaterThanOrEqual(47);
    expect(shots).toBeLessThanOrEqual(50);
    // A 1 s hitch while cycling fires at most MAX_SHOTS_PER_STEP and banks nothing.
    const b = armed('ferret');
    tickArsenal(b, TICK_SECONDS, input(BTN.fire), true);
    const r = tickArsenal(b, 1, input(BTN.fire), true);
    expect(r.shots).toBe(MAX_SHOTS_PER_STEP);
    expect(r.fired).toBe(true);
    expect(b.cooldown).toBeGreaterThanOrEqual(0);
  });

  it('idle time is not banked into a burst', () => {
    const a = armed('ferret');
    for (let i = 0; i < 60; i++) tickArsenal(a, TICK_SECONDS, input(0), true);
    expect(tickArsenal(a, 0.05, input(BTN.fire), true).shots).toBe(1);
  });

  it('semi-auto weapons fire once per step even when the step is long', () => {
    const a = armed('pocket');
    expect(tickArsenal(a, 1, input(BTN.fire), true).shots).toBe(1);
  });

  it('no automatic reload while channelling; it starts once the channel ends', () => {
    const a = armed('ferret');
    a.slots[0]!.ammoInMag = 0;
    for (let i = 0; i < 10; i++) tickArsenal(a, TICK_SECONDS, input(0), true, true);
    expect(a.reloading).toBe(0);
    tickArsenal(a, TICK_SECONDS, input(0), true, false);
    expect(a.reloading).toBeGreaterThan(0);
    // R still starts a reload during a channel (the caller decides which one wins).
    const b = armed('ferret');
    b.slots[0]!.ammoInMag = 0;
    tickArsenal(b, TICK_SECONDS, input(BTN.reload), true, true);
    expect(b.reloading).toBeGreaterThan(0);
  });
});
