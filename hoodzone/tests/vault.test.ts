import { describe, expect, it } from 'vitest';
import type { Building, Island } from '../shared/src/island';
import type { InputApi, Settings } from '../client/src/types';
import { Player } from '../client/src/game/player';

const GROUND = 2;
const SETTINGS: Settings = { sensitivity: 1, adsSensitivity: 1, fov: 80, invertY: false, showFps: false, volume: 0, quality: 'low' };
const OPTS = { ads: false, speedScale: 1, canSprint: true, fovRatio: 1 };

/** Minimal island: terrain from `height`, boxes on top, surfaceAt with the same rules as shared/src/island.ts. */
function testIsland(boxes: Partial<Building>[] = [], height: (x: number, z: number) => number = () => GROUND): Island {
  const buildings: Building[] = boxes.map(b => ({ poi: 't', x: 0, z: 0, w: 10, d: 10, h: 1, y: GROUND, color: 0, ...b }));
  return {
    config: { seed: 1, size: 400 }, size: 400, half: 200, pois: [], river: [], riverHalfWidth: 0, roads: [], bridges: [], buildings,
    heightAt: height,
    surfaceAt(x, z, fromY = Infinity) {
      let y = height(x, z);
      for (const b of buildings) {
        if (Math.abs(x - b.x) <= b.w / 2 && Math.abs(z - b.z) <= b.d / 2 && b.y + b.h <= fromY + 0.6) y = Math.max(y, b.y + b.h);
      }
      return y;
    },
    riverDistance: () => 1e9, isLand: () => true, treeSpots: () => [],
  };
}

class FakeInput implements InputApi {
  held = new Set<string>();
  justPressed = new Set<string>();
  locked = true;
  down(c: string) { return this.held.has(c); }
  pressed(c: string) { return this.justPressed.has(c); }
  consumeMouse() { return { dx: 0, dy: 0 }; }
  consumeWheel() { return 0; }
  endFrame() { this.justPressed.clear(); }
  clear() { this.held.clear(); }
  requestLock() {}
  exitLock() {}
  press(c: string) { this.held.add(c); this.justPressed.add(c); }
}

/** Box with its near (south, +z side) face at z = 0, extending north (-z). Player starts south facing north (yaw 0). */
const ledge = (h: number): Partial<Building> => ({ x: 0, z: -5, w: 10, d: 10, h });

function run(p: Player, input: FakeInput, seconds: number, dt = 1 / 60, each?: (t: number) => void) {
  let maxDmg = 0;
  for (let t = 0; t < seconds; t += dt) {
    each?.(t);
    maxDmg = Math.max(maxDmg, p.update(dt, input, OPTS).fallDamage);
    input.endFrame();
  }
  return maxDmg;
}

/** Walk north (W) from z = 3, press Space when the feet reach `pressAtZ` and hold it (if `hold`) until a vault starts. */
function approach(boxH: number, pressAtZ: number, hold = true, seconds = 2.5) {
  const p = new Player(testIsland([ledge(boxH)]), SETTINGS);
  p.reset(0, 3, 0);
  const input = new FakeInput();
  input.held.add('KeyW');
  let pressed = false, vaulted = false;
  run(p, input, seconds, 1 / 60, () => {
    if (!pressed && p.pos.z <= pressAtZ) { input.press('Space'); pressed = true; }
    if (p.vaulting) vaulted = true;
    if (pressed && (!hold || vaulted)) input.held.delete('Space');
  });
  return { p, vaulted };
}

describe('vault', () => {
  it('vaults onto a 1.2 m ledge when pressing jump next to it', () => {
    const { p, vaulted } = approach(1.2, 0.7, false);
    expect(vaulted).toBe(true);
    expect(p.pos.y).toBeCloseTo(GROUND + 1.2, 3);
    expect(p.pos.z).toBeLessThan(-0.5);
    expect(p.grounded).toBe(true);
  });

  it('mantles a 1.5 m ledge mid-air when jump was pressed too early', () => {
    // Pressed ~2 m out: the grounded probe misses, the player jumps, then grabs the ledge in the air.
    const { p, vaulted } = approach(1.5, 2.2);
    expect(vaulted).toBe(true);
    expect(p.pos.y).toBeCloseTo(GROUND + 1.5, 3);
    expect(p.pos.z).toBeLessThan(-0.5);
  });

  it('a tap of jump just before the ledge (buffered) still mantles mid-air', () => {
    expect(approach(1.2, 1.5, false).vaulted).toBe(true);
  });

  it('a 0.4 m rise is vaulted with jump and stepped over without it', () => {
    expect(approach(0.4, 0.7, false).vaulted).toBe(true);
    const p = new Player(testIsland([ledge(0.4)]), SETTINGS);
    p.reset(0, 3, 0);
    const input = new FakeInput();
    input.held.add('KeyW');
    run(p, input, 1.5);
    expect(p.pos.y).toBeCloseTo(GROUND + 0.4, 3);
    expect(p.pos.z).toBeLessThan(-1);
  });

  it('does not vault a 3 m wall (grounded or mid-air)', () => {
    for (const at of [0.7, 1.5, 2.2]) {
      const { p, vaulted } = approach(3, at);
      expect(vaulted).toBe(false);
      expect(p.pos.y).toBeCloseTo(GROUND, 3);
      expect(p.pos.z).toBeGreaterThanOrEqual(0.3);  // held back by the wall
    }
  });

  it('does not vault 1.6 m+ above take-off even from the jump apex', () => {
    expect(approach(2.0, 2.2).vaulted).toBe(false);
  });

  it('needs headroom on the landing spot', () => {
    // 1.2 m ledge with a slab overhead (base 1 m above the ledge top) blocks the vault.
    const isl = testIsland([ledge(1.2), { x: 0, z: -5, w: 10, d: 10, y: GROUND + 2.2, h: 0.5 }]);
    const p = new Player(isl, SETTINGS);
    p.reset(0, 0.4, 0);
    const input = new FakeInput();
    input.held.add('KeyW');
    input.press('Space');
    run(p, input, 1 / 60);
    expect(p.vaulting).toBe(false);
  });

  it('normal walking and jumping on flat ground are unaffected', () => {
    const p = new Player(testIsland(), SETTINGS);
    p.reset(0, 0, 0);
    const input = new FakeInput();
    input.held.add('KeyW');
    run(p, input, 1);
    expect(p.pos.y).toBe(GROUND);
    expect(p.pos.z).toBeLessThan(-3.5);
    expect(p.grounded).toBe(true);
    input.press('Space');
    input.held.delete('Space');
    let peak = 0, sawVault = false;
    run(p, input, 1.2, 1 / 60, () => { peak = Math.max(peak, p.pos.y - GROUND); sawVault ||= p.vaulting; });
    expect(sawVault).toBe(false);
    expect(peak).toBeGreaterThan(0.9);
    expect(peak).toBeLessThan(1.1);
    expect(p.pos.y).toBe(GROUND);
  });
});

describe('crouch binding', () => {
  it('C crouches; Ctrl does not (Ctrl+W would close the tab)', () => {
    const p = new Player(testIsland(), SETTINGS);
    p.reset(0, 0, 0);
    const input = new FakeInput();
    input.held.add('ControlLeft');
    run(p, input, 0.1);
    expect(p.crouching).toBe(false);
    input.held.clear();
    input.held.add('KeyC');
    run(p, input, 0.1);
    expect(p.crouching).toBe(true);
  });
});

describe('ground sticking is frame-rate independent', () => {
  // Terrain falling away northward (-z) at the given angle, flat before z = 0.
  const ramp = (deg: number) => (_x: number, z: number) => GROUND + 50 + Math.min(z, 0) * Math.tan(deg * Math.PI / 180);

  function airborneFrames(deg: number, dt: number, sprint = false) {
    const p = new Player(testIsland([], ramp(deg)), SETTINGS);
    p.reset(0, 1, 0);
    const input = new FakeInput();
    input.held.add('KeyW');
    if (sprint) input.held.add('ShiftLeft');
    run(p, input, 0.6, dt);  // get up to speed on the flat
    let air = 0;
    run(p, input, 1.5, dt, () => { if (!p.grounded) air++; });
    return air;
  }

  it.each([1 / 144, 1 / 60, 1 / 30, 0.05])('stays glued to a 40 degree downhill at dt=%f', dt => {
    expect(airborneFrames(40, dt)).toBe(0);
    expect(airborneFrames(40, dt, true)).toBe(0);
  });

  it.each([1 / 144, 1 / 60, 1 / 30, 0.05])('leaves the ground on a 65 degree drop at dt=%f', dt => {
    expect(airborneFrames(65, dt)).toBeGreaterThan(0);
  });
});

import { CRATE_SIZE, PropColliders } from '../client/src/game/colliders';

describe('prop colliders (trees, crates)', () => {
  function walker(setup: (c: PropColliders) => void, x = 0) {
    const c = new PropColliders(200);
    setup(c);
    const p = new Player(testIsland(), SETTINGS, c);
    p.reset(x, 3, 0);
    const input = new FakeInput();
    input.held.add('KeyW');
    return { p, input, c };
  }

  it('walking into a tree trunk stops the player', () => {
    const { p, input } = walker(c => c.addCylinder('tree', 1, 0, -2, 0.25, GROUND - 0.5, GROUND + 3));
    run(p, input, 2);
    expect(p.pos.z).toBeGreaterThan(-2 + 0.25 + 0.35 - 0.01);
    expect(p.pos.y).toBe(GROUND);
  });

  it('walking into the side of a trunk slides around it', () => {
    const { p, input } = walker(c => c.addCylinder('tree', 1, 0, -2, 0.25, GROUND - 0.5, GROUND + 3), 0.2);
    run(p, input, 2);
    expect(p.pos.z).toBeLessThan(-4);
    expect(p.pos.x).toBeGreaterThan(0.2);
  });

  it('setColliders(null) turns prop collision off', () => {
    const { p, input } = walker(c => c.addCylinder('tree', 1, 0, -2, 0.25, GROUND - 0.5, GROUND + 3));
    p.setColliders(null);
    run(p, input, 2);
    expect(p.pos.z).toBeLessThan(-4);
  });

  it('a 1 m crate blocks walking but is vaulted onto with jump', () => {
    const crate = (c: PropColliders) => c.addBox('crate', 1, 0, -1, 1.2, 1.0, GROUND - 0.3, GROUND + 1);
    const w = walker(crate);
    run(w.p, w.input, 1.5);
    expect(w.p.pos.z).toBeGreaterThan(-0.5 + 0.35 - 0.01);
    expect(w.p.pos.y).toBe(GROUND);

    const v = walker(crate);
    let vaulted = false;
    run(v.p, v.input, 2, 1 / 60, t => {
      if (t > 0.6 && t < 0.62) v.input.press('Space');
      else v.input.held.delete('Space');
      vaulted ||= v.p.vaulting;
      if (vaulted) v.input.held.delete('KeyW');
    });
    expect(vaulted).toBe(true);
    expect(v.p.pos.y).toBeCloseTo(GROUND + 1, 3);
    expect(v.p.grounded).toBe(true);
    expect(v.p.pos.z).toBeLessThan(-0.5);
    expect(v.p.pos.z).toBeGreaterThan(-1.5);
  });

  it('vaults onto a real-size crate approached across its narrow side, and walks off it', () => {
    const v = walker(c => c.addBox('crate', 1, 0, -1, CRATE_SIZE.w, CRATE_SIZE.d, GROUND - 0.3, GROUND + CRATE_SIZE.h));
    let vaulted = false;
    run(v.p, v.input, 1.5, 1 / 60, t => {
      if (t > 0.6 && t < 0.62) v.input.press('Space');
      else v.input.held.delete('Space');
      vaulted ||= v.p.vaulting;
      if (vaulted) v.input.held.delete('KeyW');
    });
    expect(vaulted).toBe(true);
    expect(v.p.pos.y).toBeCloseTo(GROUND + CRATE_SIZE.h, 3);
    expect(Math.abs(v.p.pos.z + 1)).toBeLessThan(CRATE_SIZE.d / 2 + 1e-6);
    // Keep walking: drop off the far side back to the ground.
    v.input.held.add('KeyW');
    run(v.p, v.input, 1.5);
    expect(v.p.pos.z).toBeLessThan(-2);
    expect(v.p.pos.y).toBe(GROUND);
  });

  it('a low cache is stepped onto without jumping', () => {
    const { p, input } = walker(c => c.addBox('cache', 1, 0, -1.5, 2, 2, GROUND - 0.3, GROUND + 0.45));
    let maxY = 0;
    run(p, input, 0.9, 1 / 60, () => { maxY = Math.max(maxY, p.pos.y); });
    expect(maxY).toBeCloseTo(GROUND + 0.45, 3);
  });

  it('a tree trunk on the landing spot blocks the vault', () => {
    const { p, input } = walker(c => {
      c.addBox('crate', 1, 0, -1, 1.2, 1.0, GROUND - 0.3, GROUND + 1);
      c.addCylinder('tree', 2, 0, -1.3, 0.25, GROUND - 0.5, GROUND + 4);
    });
    let vaulted = false;
    run(p, input, 1.5, 1 / 60, t => {
      if (t > 0.6 && t < 0.62) input.press('Space');
      else input.held.delete('Space');
      vaulted ||= p.vaulting;
    });
    expect(vaulted).toBe(false);
  });
});
