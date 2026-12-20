import { beforeEach, describe, expect, it } from 'vitest';
import { HEALTH } from '../shared/src/rules';
import { WEAPONS, magazineSize } from '../shared/src/weapons';
import { makeSim, type Sim } from './weapon-sim';

let s: Sim;
const def = () => WEAPONS[s.inv.current!.weapon];
const fullMag = () => magazineSize(def(), s.inv.current!.rarity);

describe('heal/plate channel with an empty magazine and reserve ammo', () => {
  beforeEach(async () => {
    s = await makeSim();
    s.step(0.5); // let the swap lock expire
    s.inv.current!.ammoInMag = 0;
    s.inv.ammo[def().ammo] = 45;
    s.inv.hp = 40;
    s.inv.medkits = 1;
    s.inv.plates = 2;
  });

  it('medkit completes, then the auto-reload runs', () => {
    s.press('KeyH');
    expect(s.ws.channel?.kind).toBe('medkit');
    expect(s.ws.reloading).toBe(false);
    s.step(HEALTH.medkitSeconds + 0.1);
    expect(s.inv.hp).toBe(HEALTH.maxHp);
    expect(s.inv.medkits).toBe(0);
    expect(s.ws.channel).toBeNull();
    expect(s.ws.reloading).toBe(true);
    s.step(def().reloadSeconds + 0.1);
    expect(s.inv.current!.ammoInMag).toBe(fullMag());
    expect(s.inv.ammo[def().ammo]).toBe(45 - fullMag());
  });

  it('plate completes, then the auto-reload runs', () => {
    s.press('KeyX');
    expect(s.ws.channel?.kind).toBe('plate');
    s.step(HEALTH.plateSeconds + 0.1);
    expect(s.inv.armor).toBe(HEALTH.plateArmor);
    expect(s.inv.plates).toBe(1);
    expect(s.ws.reloading).toBe(true);
    s.step(def().reloadSeconds + 0.1);
    expect(s.inv.current!.ammoInMag).toBe(fullMag());
  });

  it('spamming H neither restarts the channel nor stalls the later reload', () => {
    s.press('KeyH');
    for (let i = 0; i < 10; i++) { s.step(0.2); s.press('KeyH'); }
    expect(s.ws.channel?.kind).toBe('medkit');
    expect(s.ws.channel!.time).toBeGreaterThan(2);
    expect(s.ws.reloading).toBe(false);
    s.step(HEALTH.medkitSeconds + def().reloadSeconds);
    expect(s.inv.hp).toBe(HEALTH.maxHp);
    expect(s.inv.current!.ammoInMag).toBe(fullMag());
  });

  it('a manual reload (R) still cancels the channel, per existing design', () => {
    s.press('KeyH');
    s.step(1);
    s.press('KeyR');
    expect(s.ws.channel).toBeNull();
    expect(s.ws.reloading).toBe(true);
    expect(s.inv.medkits).toBe(1);
    s.step(def().reloadSeconds + 0.1);
    expect(s.inv.current!.ammoInMag).toBe(fullMag());
    expect(s.inv.hp).toBe(40);
  });

  it('cancelling the channel lets the auto-reload start', () => {
    s.press('KeyH');
    s.step(0.5);
    s.ws.cancelChannel();
    s.step(1 / 60);
    expect(s.ws.reloading).toBe(true);
  });
});
