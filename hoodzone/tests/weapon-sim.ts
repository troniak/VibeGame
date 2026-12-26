// Shared harness for tests that drive the real WeaponSystem (not a test file itself).
import * as THREE from 'three';
import type { Inventory as InventoryT, WeaponSystem as WeaponSystemT } from '../client/src/game/weapons';

// ShotEffects draws a glow sprite on a 2D canvas at construction; give it a minimal fake DOM.
(globalThis as any).document ??= {
  createElement: () => ({
    getContext: () => ({
      createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }),
      fillRect() {}, translate() {}, rotate() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, fill() {},
    }),
  }),
};

export interface Sim {
  ws: WeaponSystemT;
  inv: InventoryT;
  held: Set<string>;
  pressed: Set<string>;
  wheel: { value: number };
  /** Advance `seconds` in frames of `dt`. */
  step(seconds: number, dt?: number): void;
  /** Press a key/button for one frame. */
  press(code: string, dt?: number): void;
}

const player = {
  sprinting: false, vaulting: false, movingFast: false, crouching: false, grounded: true,
  addLook() {},
  forward(v: THREE.Vector3) { return v.set(0, 0, -1); },
} as any;

export interface SimOptions {
  /** Overrides fields of the stand-in player (live: change it while the sim runs). */
  player?: object;
  /** Replaces the default "never hit" target manager. */
  targets?: unknown;
  /** Prop colliders passed through WeaponSystemOptions.colliders. */
  colliders?: unknown;
  /** Camera (shot origin) height; default 0. Raise it above the sim's sea level (y = 0) to shoot along it. */
  cameraY?: number;
}

export async function makeSim(opts: SimOptions = {}): Promise<Sim> {
  const { WeaponSystem, Inventory } = await import('../client/src/game/weapons');
  const inv = new Inventory();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  scene.add(camera);
  camera.position.y = opts.cameraY ?? 0;
  const assets = { load: async () => {}, create: () => new THREE.Group(), hasModel: () => false, socket: () => null, rarityColor: () => 0xffffff };
  const ws = new WeaponSystem({
    scene, camera, island: { heightAt: () => -50, buildings: [] } as any, assets, inventory: inv,
    events: { onHit() {}, onToast() {}, onSound() {} },
    targets: (opts.targets ?? { raycast: () => null }) as any,
    colliders: (opts.colliders ?? null) as any,
    settings: { sensitivity: 1, adsSensitivity: 1, fov: 80, invertY: false, showFps: false, volume: 1, quality: 'low' },
  } as any);
  const held = new Set<string>();
  const pressed = new Set<string>();
  const wheel = { value: 0 };
  const input = {
    down: (c: string) => held.has(c),
    pressed: (c: string) => pressed.has(c),
    consumeMouse: () => ({ dx: 0, dy: 0 }),
    consumeWheel: () => { const w = wheel.value; wheel.value = 0; return w; },
    endFrame() { pressed.clear(); },
    clear() { held.clear(); pressed.clear(); },
    locked: true,
    requestLock() {},
    exitLock() {},
  } as any;
  const who = opts.player ? Object.setPrototypeOf(opts.player, player) : player;
  const frame = (dt: number) => { ws.update(dt, input, who, { dx: 0, dy: 0 }); input.endFrame(); };
  const sim: Sim = {
    ws, inv, held, pressed, wheel,
    step(seconds, dt = 1 / 60) { const n = Math.round(seconds / dt); for (let i = 0; i < n; i++) frame(dt); },
    press(code, dt = 1 / 60) { pressed.add(code); frame(dt); },
  };
  return sim;
}
