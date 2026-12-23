import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputApi } from '../client/src/types';

// Records what the mocked simulation pieces were asked to do.
const rec = vi.hoisted(() => ({
  playerDt: [] as number[],
  weaponDt: [] as number[],
  targetDt: [] as number[],
  lootDt: [] as number[],
  jumpPresses: 0,
  firePresses: 0,
  mouse: [] as { dx: number; dy: number }[],
  lastLook: null as { dx: number; dy: number } | null,
}));

vi.mock('../client/src/game/player', () => ({
  Player: class {
    pos = new THREE.Vector3();
    yaw = 0;
    update(dt: number, input: InputApi) {
      rec.playerDt.push(dt);
      const m = input.consumeMouse();
      rec.mouse.push(m);
      if (input.pressed('Space')) rec.jumpPresses++;
      return { fallDamage: 0, lookDx: m.dx, lookDy: m.dy };
    }
    reset() {}
    applyToCamera() {}
    applySettings() {}
    eye(o: THREE.Vector3) { return o.set(0, 1.6, 0); }
    forward(o: THREE.Vector3) { return o.set(0, 0, -1); }
  },
}));

vi.mock('../client/src/game/weapons', () => ({
  Inventory: class {
    hp = 100; armor = 0; plates = 0; medkits = 0; active = 0;
    slots = [null, null]; current = null; ammo = {};
    reset() {}
  },
  WeaponSystem: class {
    channel = null; ads = false; reloading = false; adsT = 0; reloadProgress = null;
    update(dt: number, input: InputApi, _p: unknown, look: { dx: number; dy: number }) {
      rec.weaponDt.push(dt);
      if (input.pressed('Mouse0')) rec.firePresses++;
      rec.lastLook = look;
    }
    render() {}
    reset() {}
    spread() { return 0; }
    applySettings() {}
  },
  weaponName: () => 'Test',
}));

vi.mock('../client/src/game/targets', () => ({
  TargetManager: class {
    liveCount = 3;
    update(dt: number) { rec.targetDt.push(dt); }
  },
}));

vi.mock('../client/src/game/loot', async importActual => ({
  ...(await importActual<typeof import('../client/src/game/loot')>()),
  LootManager: class {
    update(dt: number) { rec.lootDt.push(dt); }
    findInteraction() { return null; }
    promptFor() { return ''; }
    scatter() {}
  },
}));

vi.mock('../client/src/game/selfShadow', () => ({ SelfShadow: class { update() {} } }));
vi.mock('../client/src/game/surface', () => ({ floorAt: () => ({ y: 0, surface: 'grass' }) }));
vi.mock('../client/src/game/colliders', () => ({
  PROP_TREE_COUNT: { low: 800, medium: 1800, high: 3000 },
  buildPropColliders: () => ({ setTreeLimit() {} }),
}));

const { GameSession, planSubSteps, MAX_FRAME_DT, MAX_STEP } = await import('../client/src/game/GameSession');

function fakeInput(pressed: string[], mouse = { dx: 0, dy: 0 }): InputApi {
  const just = new Set(pressed);
  let m = { ...mouse };
  return {
    down: () => false,
    pressed: c => just.has(c),
    consumeMouse: () => { const out = m; m = { dx: 0, dy: 0 }; return out; },
    consumeWheel: () => 0,
    endFrame: () => just.clear(),
    clear: () => just.clear(),
    locked: true,
    requestLock: () => {},
    exitLock: () => {},
  };
}

function makeSession(input: InputApi) {
  return new GameSession({
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    island: {} as never,
    loot: { floor: [], containers: [], targets: [] } as never,
    assets: {} as never,
    input,
    settings: { fov: 80 } as never,
    events: { onHit: () => {}, onToast: () => {}, onSound: () => {} },
    spawn: { x: 10, z: 10 },
  });
}

const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);

describe('planSubSteps', () => {
  it('splits 0.2 s into 4 steps of 0.05 s', () => {
    const p = planSubSteps(0.2);
    expect(p.n).toBe(4);
    expect(p.step).toBeCloseTo(0.05);
  });

  it('uses one step for a normal frame and never exceeds MAX_STEP', () => {
    expect(planSubSteps(1 / 60)).toEqual({ n: 1, step: 1 / 60 });
    for (const dt of [0.051, 0.07, 0.1, 0.149, 0.24, 0.25]) {
      const { n, step } = planSubSteps(dt);
      expect(step).toBeLessThanOrEqual(MAX_STEP + 1e-12);
      expect(n * step).toBeCloseTo(dt, 10);
    }
  });

  it('caps the total at MAX_FRAME_DT and ignores bad input', () => {
    const p = planSubSteps(3);
    expect(p.n * p.step).toBeCloseTo(MAX_FRAME_DT);
    expect(p.n).toBe(5);
    expect(planSubSteps(0).n).toBe(0);
    expect(planSubSteps(-1).n).toBe(0);
    expect(planSubSteps(NaN).n).toBe(0);
  });
});

describe('GameSession sub-stepping', () => {
  beforeEach(() => {
    rec.playerDt = []; rec.weaponDt = []; rec.targetDt = []; rec.lootDt = [];
    rec.jumpPresses = 0; rec.firePresses = 0; rec.mouse = []; rec.lastLook = null;
  });

  it('dt = 0.2 runs player/weapons/targets 4 times and loot once, simulating 0.2 s in total', () => {
    const s = makeSession(fakeInput([]));
    s.update(0.2);
    expect(rec.playerDt).toHaveLength(4);
    expect(rec.weaponDt).toHaveLength(4);
    expect(rec.targetDt).toHaveLength(4);
    expect(sum(rec.playerDt)).toBeCloseTo(0.2);
    expect(sum(rec.targetDt)).toBeCloseTo(0.2);
    expect(rec.lootDt).toHaveLength(1);
    expect(rec.lootDt[0]).toBeCloseTo(0.2);
  });

  it('caps simulated time per frame at MAX_FRAME_DT', () => {
    const s = makeSession(fakeInput([]));
    s.update(2);
    expect(sum(rec.playerDt)).toBeCloseTo(MAX_FRAME_DT);
    for (const dt of rec.playerDt) expect(dt).toBeLessThanOrEqual(MAX_STEP + 1e-12);
  });

  it('a normal frame is a single step', () => {
    const s = makeSession(fakeInput([]));
    s.update(1 / 144);
    expect(rec.playerDt).toEqual([1 / 144]);
  });

  it('delivers one-shot presses once per frame and accumulates the look delta', () => {
    const s = makeSession(fakeInput(['Space', 'Mouse0'], { dx: 12, dy: -4 }));
    s.update(0.2);
    expect(rec.jumpPresses).toBe(1);
    expect(rec.firePresses).toBe(1);
    expect(rec.mouse[0]).toEqual({ dx: 12, dy: -4 });
    for (const m of rec.mouse.slice(1)) expect(m).toEqual({ dx: 0, dy: 0 });
    expect(rec.lastLook).toEqual({ dx: 12, dy: -4 });
  });

  it('hudState reuses its object between frames', () => {
    const s = makeSession(fakeInput([]));
    const a = s.hudState();
    s.togglePing(5, 5);
    const b = s.hudState();
    expect(b).toBe(a);
    expect(b.pings).toEqual([{ x: 5, z: 5 }]);
    expect(b.alive).toBe(4);
  });
});

describe('LootManager despawn policy', async () => {
  const lootMod = await vi.importActual<typeof import('../client/src/game/loot')>('../client/src/game/loot');
  const { LootManager, MAX_DYNAMIC_ITEMS, DYNAMIC_LIFETIME } = lootMod;
  const assets = { create: () => new THREE.Group(), rarityColor: () => 0xffffff } as never;
  const island = { half: 2000, surfaceAt: () => 0 } as never;
  const plate = () => ({ kind: 'plate' as const, amount: 1 });

  function make() {
    const scene = new THREE.Scene();
    const layout = { floor: [{ id: 1, item: plate(), x: 500, y: 0, z: 500 }], containers: [], targets: [] } as never;
    const loot = new LootManager(scene, assets, island, layout);
    const root = scene.getObjectByName('loot')!;
    return { loot, root };
  }

  it('caps dynamic items, removing the oldest first and never world loot', () => {
    const { loot, root } = make();
    const spawned = [];
    for (let i = 0; i < MAX_DYNAMIC_ITEMS + 20; i++) spawned.push(loot.spawn(plate(), i, 0, 0, undefined, undefined, true));
    expect(loot.dynamicCount).toBe(MAX_DYNAMIC_ITEMS);
    expect(loot.itemCount).toBe(MAX_DYNAMIC_ITEMS + 1);
    expect(root.children).toHaveLength(MAX_DYNAMIC_ITEMS + 1);
    for (const it of spawned.slice(0, 20)) expect(it.obj.parent).toBeNull();
    for (const it of spawned.slice(20)) expect(it.obj.parent).toBe(root);
  });

  it('despawns dynamic items after DYNAMIC_LIFETIME unless the player is near', () => {
    const { loot } = make();
    const far = loot.spawn(plate(), 100, 0, 100, undefined, undefined, true);
    const near = loot.spawn(plate(), 2, 0, 0, undefined, undefined, true);
    const world = loot.spawn(plate(), 300, 0, 300);
    const player = new THREE.Vector3(0, 0, 0);
    for (let t = 0; t < DYNAMIC_LIFETIME - 1; t += 0.5) loot.update(0.5, player);
    expect(far.obj.parent).not.toBeNull();
    for (let t = 0; t < 2; t += 0.1) loot.update(0.1, player);
    expect(far.obj.parent).toBeNull();
    expect(near.obj.parent).not.toBeNull();
    expect(world.obj.parent).not.toBeNull();
    expect(loot.dynamicCount).toBe(1);
    // Walk away: the near one goes too; world loot stays forever.
    player.set(1000, 0, 1000);
    for (let t = 0; t < 1; t += 0.1) loot.update(0.1, player);
    expect(near.obj.parent).toBeNull();
    expect(world.obj.parent).not.toBeNull();
    expect(loot.itemCount).toBe(2);
  });

  it('only animates items near the player', () => {
    const { loot } = make();
    const close = loot.spawn(plate(), 5, 0, 0);
    const distant = loot.spawn(plate(), 400, 0, 0);
    const player = new THREE.Vector3();
    loot.update(0.5, player);
    loot.update(0.1, player);
    expect(close.spinner.rotation.y).not.toBe(0);
    expect(distant.spinner.rotation.y).toBe(0);
    expect(distant.obj.visible).toBe(false);
  });
});
