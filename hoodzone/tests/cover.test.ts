/** Taking cover: hugging and sidling along walls, and peeking around / over them to shoot. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Player } from '../client/src/game/player';
import { modelYaw, RemotePlayers } from '../client/src/game/RemotePlayers';
import { Predictor } from '../client/src/net/prediction';
import { Match } from '../server/src/match/Match';
import { buildPropColliders, PropColliders } from '../shared/src/colliders';
import { HITBOX, raycastHitboxes, raycastWorld } from '../shared/src/combat';
import { MAX_LEAN } from '../shared/src/cover';
import { createIsland, type Building, type Island } from '../shared/src/island';
import { generateLoot } from '../shared/src/loot';
import { CROUCH_EYE, createMoveState, eyePosition, PLAYER_RADIUS, stepMove, weaponButtons } from '../shared/src/movement';
import { BTN, DEFAULT_LOBBY_CONFIG, TICK_RATE, TICK_SECONDS, type MoveState, type PlayerInput } from '../shared/src/protocol';

const GROUND = 5;
/** Flat ground with one wall, 4 m wide (x -2..2), its near face at z = 0. */
function wallIsland(h: number, extra: Building[] = []): Island {
  const buildings = [{ x: 0, z: -0.25, w: 4, d: 0.5, h, y: GROUND } as Building, ...extra];
  const surfaceAt = (x: number, z: number, fromY = Infinity) => {
    let y = GROUND;
    for (const b of buildings) {
      const top = b.y + b.h;
      if (Math.abs(x - b.x) <= b.w / 2 && Math.abs(z - b.z) <= b.d / 2 && top <= fromY + 0.6) y = Math.max(y, top);
    }
    return y;
  };
  return { half: 100, buildings, heightAt: () => GROUND, surfaceAt } as unknown as Island;
}

/** Drives stepMove; look and movement are relative to facing the wall (yaw 0 = north, into it). */
function walker(island: Island, x: number, z: number, props: PropColliders | null = null, dt = 1 / 60) {
  const s = createMoveState(island, x, z);
  let seq = 0;
  return {
    s,
    run(seconds: number, buttons = 0, yaw = 0, each?: () => void) {
      for (let i = 0; i < Math.round(seconds / dt); i++) {
        const input: PlayerInput = { seq: ++seq, dt, buttons, yaw, pitch: 0, slot: 0, viewTick: 0 };
        stepMove(island, s, input, { ads: (buttons & BTN.ads) !== 0, speedScale: 1, canSprint: true }, props);
        each?.();
      }
    },
    /** One press of the cover key. */
    cover(yaw = 0) { this.run(dt, BTN.cover, yaw); this.run(0.4, 0, yaw); },
  };
}

const north = { x: 0, y: 0, z: -1 };

describe('hugging a wall', () => {
  it('pulls the player against it, whichever way they look, and toggles off', () => {
    for (const yaw of [0, 1.3, Math.PI, 4]) {
      const w = walker(wallIsland(3), 0, 0.8);
      w.cover(yaw);
      expect(w.s.cover).toMatchObject({ low: false, peek: 0 });
      expect(w.s.cover!.nz).toBeCloseTo(1, 6);
      expect(w.s.z).toBeCloseTo(PLAYER_RADIUS + 0.02, 1);
      w.cover(yaw);
      expect(w.s.cover).toBeNull();
    }
  });

  it('a held key acts once, and does nothing in the open', () => {
    const w = walker(wallIsland(3), 0, 0.6);
    w.run(1, BTN.cover);
    expect(w.s.cover).not.toBeNull();
    const open = walker(wallIsland(3), 0, 5);
    open.cover();
    expect(open.s.cover).toBeNull();
  });

  it('sidles along the wall and stops at both ends, even sprinting or at low frame rates', () => {
    for (const dt of [1 / 144, 1 / 60, 0.05]) {
      const w = walker(wallIsland(3), 0, 0.5, null, dt);
      w.cover();
      w.run(3, BTN.right | BTN.sprint);
      expect(w.s.cover).not.toBeNull();
      expect(w.s.x).toBeGreaterThan(1.7);
      expect(w.s.x).toBeLessThan(2);
      w.run(4, BTN.left);
      expect(w.s.x).toBeLessThan(-1.7);
      expect(w.s.x).toBeGreaterThan(-2);
      expect(w.s.z).toBeCloseTo(PLAYER_RADIUS + 0.02, 1);
    }
  });

  it('walking away or jumping leaves', () => {
    for (const b of [BTN.back, BTN.jump]) {
      const w = walker(wallIsland(3), 0, 0.5);
      w.cover();
      w.run(0.3, b);
      expect(w.s.cover).toBeNull();
    }
  });

  it('ducks behind low cover and stands behind a tall wall', () => {
    const low = walker(wallIsland(1.2), 0, 0.5), tall = walker(wallIsland(3), 0, 0.5);
    low.cover(); tall.cover();
    expect(low.s.crouching).toBe(true);
    expect(low.s.eyeHeight).toBeCloseTo(CROUCH_EYE, 1);
    expect(tall.s.crouching).toBe(false);
  });
});

describe('peeking', () => {
  it('leans around the end of a wall while aiming, with the feet still behind it, and tucks back in', () => {
    for (const side of [1, -1]) {
      const island = wallIsland(3), w = walker(island, side * 1.5, 0.5);
      w.cover();
      w.run(1, side > 0 ? BTN.right : BTN.left);
      expect(raycastWorld(island, eyePosition(w.s), north, 30)).not.toBeNull();
      const x = w.s.x;
      w.run(0.5, BTN.ads);
      expect(w.s.cover!.peek).toBe(side);
      expect(w.s.x).toBeCloseTo(x, 3);
      expect(Math.abs(w.s.leanX)).toBeLessThanOrEqual(MAX_LEAN + 1e-9);
      expect(raycastWorld(island, eyePosition(w.s), north, 30)).toBeNull();
      w.run(1);
      expect(w.s.leanX).toBe(0);
    }
  });

  it('rises over low cover to aim and ducks again', () => {
    const island = wallIsland(1.2), w = walker(island, 0, 0.5);
    w.cover();
    expect(raycastWorld(island, eyePosition(w.s), north, 30)).not.toBeNull();
    w.run(0.5, BTN.ads);
    expect(w.s.crouching).toBe(false);
    expect(raycastWorld(island, eyePosition(w.s), north, 30)).toBeNull();
    w.run(0.5);
    expect(w.s.crouching).toBe(true);
  });

  it('a quick tap peeks first, then fires past the wall', () => {
    for (const [h, x] of [[3, 1.8], [1.2, 0]]) {
      const island = wallIsland(h), w = walker(island, x, 0.5);
      w.cover();
      let fired = 0;
      const shot = (b: number) => () => {
        if (!(weaponButtons(w.s, b) & BTN.fire)) return;
        fired++;
        expect(raycastWorld(island, eyePosition(w.s), north, 30)).toBeNull();
      };
      w.run(1 / 60, BTN.fire, 0, shot(BTN.fire));
      expect(fired).toBe(0);
      w.run(1, 0, 0, shot(0));
      expect(fired).toBe(1);
      expect(w.s.cover!.peek).toBe(0);
    }
  });

  it('no peek mid-wall, looking away from it, or into a side wall', () => {
    const mid = walker(wallIsland(3), 0, 0.5);
    mid.cover(); mid.run(0.5, BTN.ads);
    expect(mid.s.leanX).toBe(0);
    const away = walker(wallIsland(3), 1.8, 0.5);
    away.cover(Math.PI); away.run(0.5, BTN.ads, Math.PI);
    expect(away.s.leanX).toBe(0);
    const boxed = walker(wallIsland(3, [{ x: 2.6, z: 0.5, w: 0.8, d: 4, h: 3, y: GROUND } as Building]), 1.8, 0.5);
    boxed.cover(); boxed.run(0.5, BTN.ads);
    expect(boxed.s.leanX).toBe(0);
  });

  it('works around a tree trunk', () => {
    const props = new PropColliders(100);
    props.addCylinder('tree', 0, 0, 20, 0.3, GROUND, GROUND + 6);
    const island = wallIsland(3), w = walker(island, 0, 20.8, props);
    w.cover();
    expect(w.s.cover).not.toBeNull();
    w.run(0.5, BTN.ads);
    expect(w.s.leanX).not.toBe(0);
    expect(props.raycast(eyePosition(w.s), north, 10)).toBeNull();
    w.run(0.5);
    // Keep looking at the trunk while circling it.
    let farSide = false;
    for (let i = 0; i < 60; i++) {
      w.run(1 / 60, BTN.right, Math.atan2(-w.s.x, w.s.z - 20));
      farSide ||= w.s.z < 20;
    }
    expect(farSide).toBe(true);
    expect(w.s.cover).not.toBeNull();
    expect(Math.hypot(w.s.x, w.s.z - 20)).toBeCloseTo(0.3 + PLAYER_RADIUS + 0.02, 1);
  });
});

describe('the leaning hitbox', () => {
  const box = { id: 'b', x: 0, y: 0, z: 0, crouching: false, downed: false };
  const shoot = (x: number, y: number, b: object) => raycastHitboxes({ x, y, z: 10 }, north, 50, [{ ...box, ...b }]);
  it('moves the head and torso, not the feet', () => {
    const lean = { leanX: 0.6, leanZ: 0 };
    expect(shoot(0.56, 1.5, lean)).toMatchObject({ headshot: true });
    expect(shoot(0.56, 1.5, {})).toBeNull();
    expect(shoot(0, 1.6, lean)).toBeNull();
    expect(shoot(0.05, 0.3, lean)).toMatchObject({ headshot: false });
  });
  it('matches the upright shape for a tiny lean', () => {
    for (const x of [-0.45, -0.3, 0, 0.15, 0.39]) for (const y of [0.05, 0.3, 0.8, 1.35, 1.7, 1.9]) {
      const a = shoot(x, y, {}), b = shoot(x, y, { leanX: 1e-7, leanZ: 0 });
      expect(b?.headshot).toBe(a?.headshot);
      if (a) expect(b!.distance).toBeCloseTo(a.distance, 4);
    }
  });
});

describe('what others see', () => {
  it('the drawn body tilts to where the hitbox is, whichever way the player faces', () => {
    for (const yaw of [0, 1, 2.5, 4]) for (const [x, z] of [[0.6, 0], [0, -0.5], [-0.3, 0.4]]) {
      const r = { holder: new THREE.Group(), pose: new THREE.Group() };
      r.holder.rotation.order = 'YXZ';
      r.holder.rotation.y = modelYaw(yaw);
      r.holder.add(r.pose);
      (RemotePlayers.prototype as any).lean.call({ tmpAxis: new THREE.Vector3() }, r, x, z, false);
      r.holder.updateMatrixWorld(true);
      const head = r.pose.localToWorld(new THREE.Vector3(0, HITBOX.standHeadY, 0));
      const hit = raycastHitboxes({ x: head.x, y: head.y + 5, z: head.z }, { x: 0, y: -1, z: 0 }, 10,
        [{ id: 'b', x: 0, y: 0, z: 0, crouching: false, downed: false, leanX: x, leanZ: z }]);
      expect(hit).toMatchObject({ headshot: true });
      expect(hit!.distance).toBeCloseTo(5 - HITBOX.headRadius, 5);
    }
  });
});

describe('cover on Kestrel Isle', () => {
  const island = createIsland();
  const props = buildPropColliders(island, generateLoot(island).containers);

  it('never puts the eye through a wall, along real buildings', () => {
    let covered = 0, peeked = 0;
    const walls = island.buildings.filter((_, i) => i % 5 === 0).slice(0, 40);
    for (const b of walls) for (const [dx, dz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
      const w = walker(island, b.x + dx * (b.w / 2 + 0.6), b.z + dz * (b.d / 2 + 0.6), props, 1 / 30);
      const yaw = Math.atan2(-dx, dz);
      w.cover(yaw);
      if (!w.s.cover) continue;
      covered++;
      const check = () => {
        const s = w.s, l = Math.hypot(s.leanX, s.leanZ);
        if (l < 1e-6) return;
        peeked++;
        const d = { x: s.leanX / l, y: 0, z: s.leanZ / l };
        const hit = raycastWorld(island, { x: s.x, y: s.y + s.eyeHeight, z: s.z }, d, l, props);
        expect(hit === null || hit >= l - 1e-6).toBe(true);
      };
      for (const side of [BTN.right, BTN.left]) for (let k = 0; k < 6; k++) { w.run(0.7, side, yaw, check); w.run(0.3, BTN.ads, yaw, check); }
    }
    expect(covered).toBeGreaterThan(20);
    expect(peeked).toBeGreaterThan(50);
  });

  it('the match and the client agree, and enemies see and can hit the lean', () => {
    let now = 0;
    const match = new Match({
      matchId: 'cover', config: DEFAULT_LOBBY_CONFIG, seed: 7, clock: { now: () => now }, createBot: () => { throw new Error('no bots'); },
      players: [{ id: 'a', name: 'A', team: 0, bot: false }, { id: 'b', name: 'B', team: 1, bot: false }],
    });
    const isle = match.island, matchProps = buildPropColliders(isle, generateLoot(isle).containers);
    // A free-standing prop wall whose end can be peeked around.
    const spot = findCorner(isle, matchProps);
    const p = match.inspect('a')!, q = match.inspect('b')!;
    p.move = createMoveState(isle, spot.x, spot.z, spot.yaw);
    q.move = createMoveState(isle, spot.x + 6, spot.z + 6);
    const client = new Predictor(isle, p.move, matchProps);
    let leaned = 0, seen = 0;
    for (let i = 0; i < 150; i++) {
      now += 1000 / TICK_RATE;
      const buttons = i === 3 ? BTN.cover : i > 10 && i < 70 ? spot.side : i >= 80 && i < 120 ? BTN.ads : 0;
      const input = client.createInput({ dt: TICK_SECONDS, buttons, yaw: spot.yaw, pitch: 0, slot: 0, viewTick: match.tick }, { ads: (buttons & BTN.ads) !== 0, speedScale: 1, canSprint: true });
      match.pushInputs('a', [input]);
      const out = match.step();
      for (const k of ['x', 'z', 'leanX', 'leanZ', 'eyeHeight', 'gunDelay'] as const) expect(client.state[k]).toBeCloseTo(p.move[k], 6);
      expect(client.state.cover).toEqual(p.move.cover);
      if (Math.hypot(p.move.leanX, p.move.leanZ) > 0.2) leaned++;
      const e = out.snapshots.find(o => o.playerId === 'b')?.snap.entities.find(x => x.id === 'a');
      if (e && Math.hypot(e.leanX ?? 0, e.leanZ ?? 0) > 0.2) seen++;
    }
    expect(leaned).toBeGreaterThan(20);
    expect(seen).toBeGreaterThan(20);
  });

  it('a gap in the inputs while the key is held does not leave cover again', () => {
    let now = 0;
    const match = new Match({
      matchId: 'gap', config: DEFAULT_LOBBY_CONFIG, seed: 7, clock: { now: () => now }, createBot: () => { throw new Error('no bots'); },
      players: [{ id: 'a', name: 'A', team: 0, bot: false }, { id: 'b', name: 'B', team: 1, bot: false }],
    });
    const spot = findCorner(match.island, buildPropColliders(match.island, generateLoot(match.island).containers));
    const p = match.inspect('a')!;
    p.move = createMoveState(match.island, spot.x, spot.z, spot.yaw);
    match.inspect('b')!.move = createMoveState(match.island, 200, 120);
    let seq = 0;
    for (let i = 0; i < 40; i++) {
      now += 1000 / TICK_RATE;
      if (i < 5 || i > 25) match.pushInputs('a', [{ seq: ++seq, dt: TICK_SECONDS, buttons: BTN.cover, yaw: spot.yaw, pitch: 0, slot: 0, viewTick: match.tick }]);
      match.step();
    }
    expect(p.move.cover).not.toBeNull();
  });

  it('offline practice follows the same rules', () => {
    const isle = wallIsland(3), w = walker(isle, 1, 0.6);
    const player = new Player(isle, { sensitivity: 1, adsSensitivity: 1, fov: 80, invertY: false } as any, null);
    player.reset(1, 0.6, 0);
    const keys = new Set<string>();
    const input = { down: (k: string) => keys.has(k), pressed: () => false, consumeMouse: () => ({ dx: 0, dy: 0 }) } as any;
    const plan: [number, number, string[]][] = [
      [0.1, BTN.cover, ['KeyV']], [1, BTN.right, ['KeyD']], [0.5, BTN.ads, ['Mouse2']], [0.6, 0, []], [0.4, BTN.back, ['KeyS']],
    ];
    for (const [t, b, codes] of plan) {
      keys.clear(); codes.forEach(c => keys.add(c));
      w.run(t, b, 0, () => {
        player.update(1 / 60, input, { ads: (b & BTN.ads) !== 0, speedScale: 1, canSprint: true, fovRatio: 1 });
        expect(player.pos.x).toBeCloseTo(w.s.x, 5);
        expect(player.pos.z).toBeCloseTo(w.s.z, 5);
        expect(player.leanX).toBeCloseTo(w.s.leanX, 5);
        expect(player.eye(new THREE.Vector3()).x).toBeCloseTo(eyePosition(w.s).x, 5);
      });
    }
    expect(player.cover).toBeNull();
  });
});

/** Somewhere on the island where sidling to one side ends in a peek. */
function findCorner(island: Island, props: PropColliders): { x: number; z: number; yaw: number; side: number } {
  for (const b of island.buildings) for (const [dx, dz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) for (const side of [BTN.right, BTN.left]) {
    const x = b.x + dx * (b.w / 2 + 0.5), z = b.z + dz * (b.d / 2 + 0.5), yaw = Math.atan2(-dx, dz);
    const w = walker(island, x, z, props, TICK_SECONDS);
    w.cover(yaw);
    w.run(2, side, yaw); w.run(0.5, BTN.ads, yaw);
    const s: MoveState = w.s;
    if (s.cover && Math.hypot(s.leanX, s.leanZ) > 0.25) return { x, z, yaw, side };
  }
  throw new Error('no corner');
}
