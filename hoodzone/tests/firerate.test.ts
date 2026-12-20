import { describe, expect, it } from 'vitest';
import { WEAPONS, WEAPON_IDS, type WeaponId } from '../shared/src/weapons';
import { makeSim } from './weapon-sim';

const AUTO = WEAPON_IDS.filter(id => WEAPONS[id].mode === 'auto');

async function simWith(weapon: WeaponId) {
  const s = await makeSim();
  s.inv.slots[0] = { weapon, rarity: 'worn', ammoInMag: 100000 };
  s.inv.version++;
  s.step(0.5); // swap lock
  return s;
}

describe('fire rate is frame-rate independent', () => {
  it('has automatic weapons to test', () => expect(AUTO.length).toBeGreaterThan(0));

  for (const id of AUTO) {
    for (const fps of [30, 60, 144]) {
      it(`${id} at ${fps} fps fires within 2% of ${WEAPONS[id].rpm} rpm`, async () => {
        const s = await simWith(id);
        const start = s.inv.current!.ammoInMag;
        const seconds = 10;
        s.held.add('Mouse0');
        s.step(seconds, 1 / fps);
        const shots = start - s.inv.current!.ammoInMag;
        const rpm = (shots / seconds) * 60;
        expect(Math.abs(rpm - WEAPONS[id].rpm) / WEAPONS[id].rpm).toBeLessThan(0.02);
      });
    }
  }

  it('a long frame cannot dump the magazine', async () => {
    const s = await simWith(AUTO[0]);
    const start = s.inv.current!.ammoInMag;
    s.held.add('Mouse0');
    s.step(1, 1); // one 1-second hitch
    expect(start - s.inv.current!.ammoInMag).toBeLessThanOrEqual(3);
  });

  it('idle time is not banked into a burst', async () => {
    const s = await simWith(AUTO[0]);
    s.step(2);
    const start = s.inv.current!.ammoInMag;
    s.held.add('Mouse0');
    s.step(1 / 60);
    expect(start - s.inv.current!.ammoInMag).toBe(1);
  });

  it('semi-auto weapons fire once per click', async () => {
    const s = await simWith('pocket');
    const start = s.inv.current!.ammoInMag;
    s.press('Mouse0', 1 / 30);
    s.step(0.5, 1 / 30);
    expect(start - s.inv.current!.ammoInMag).toBe(1);
  });
});

describe('mouse-wheel weapon swap', () => {
  async function twoGuns() {
    const s = await makeSim();
    s.inv.slots[1] = { weapon: 'ranger', rarity: 'worn', ammoInMag: 30 };
    s.step(0.5);
    return s;
  }

  it('a stream of tiny trackpad deltas swaps once per threshold, not every frame', async () => {
    const s = await twoGuns();
    let swaps = 0;
    let last = s.inv.active;
    for (let i = 0; i < 60; i++) { // 1 s of 2 px/frame = 120 px
      s.wheel.value = 2;
      s.step(1 / 60);
      if (s.inv.active !== last) { swaps++; last = s.inv.active; }
    }
    expect(swaps).toBe(2);
  });

  it('one mouse notch (100 px) swaps once', async () => {
    const s = await twoGuns();
    s.wheel.value = 100;
    s.step(1 / 60);
    expect(s.inv.active).toBe(1);
    s.step(0.5);
    expect(s.inv.active).toBe(1);
  });

  it('small deltas separated by idle gaps never swap', async () => {
    const s = await twoGuns();
    for (let i = 0; i < 10; i++) { s.wheel.value = 30; s.step(0.3); }
    expect(s.inv.active).toBe(0);
  });
});
