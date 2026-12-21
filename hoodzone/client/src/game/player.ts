/**
 * First-person controller: walk / sprint / crouch / jump / vault / swim on Kestrel Isle.
 * Position is the feet. Yaw follows the HUD convention: 0 = facing north (-z), increasing clockwise toward east (+x).
 */
import * as THREE from 'three';
import type { Island, Building } from '../../../shared/src/island';
import type { InputApi, Settings } from '../types';
import { clamp, damp, DEG, fallDamage, pushCircleOutOfRect, smoothstep01 } from './math';

const RADIUS = 0.35;
const STEP = 0.6;              // matches island.surfaceAt's step allowance
const STAND_EYE = 1.65;
const CROUCH_EYE = 1.1;
const STAND_HEIGHT = 1.8;
const CROUCH_HEIGHT = 1.25;
const WALK = 4.6;
const SPRINT = 7.2;
const CROUCH = 2.4;
const SWIM = 2.6;
const GRAVITY = 22;
const JUMP_SPEED = 6.6;
const VAULT_MAX = 1.6;
const VAULT_TIME = 0.42;
const SWIM_FEET = -1;          // swimming feet height (eye sits ~0.65 m above the water)
const BASE_SENS = 0.0022;      // radians per pixel at sensitivity 1

export interface PlayerFrameOptions {
  ads: boolean;
  /** Extra speed multiplier (e.g. 0.6 while channelling a heal). */
  speedScale: number;
  /** False while reloading / channelling to forbid sprint. */
  canSprint: boolean;
  /** Current camera FOV divided by hip FOV, so ADS look speed feels consistent. */
  fovRatio: number;
}

export interface PlayerFrameResult {
  /** HP lost to a hard landing this frame (0 if none). */
  fallDamage: number;
  /** Metres dropped if the player landed this frame (0 otherwise), for the landing sound. */
  landDrop: number;
  /** Mouse delta applied this frame (for viewmodel sway). */
  lookDx: number;
  lookDy: number;
}

interface VaultState { t: number; from: THREE.Vector3; to: THREE.Vector3 }

export class Player {
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  eyeHeight = STAND_EYE;
  grounded = false;
  swimming = false;
  crouching = false;
  sprinting = false;
  /** Horizontal speed in m/s (for bob, spread and sound later). */
  speed = 0;
  /** Seconds since last on the ground (coyote time for jumps/vaults). */
  private airTime = 0;
  private peakY = 0;
  private vault: VaultState | null = null;
  private settings: Settings;
  private readonly walls: Building[];

  constructor(private readonly island: Island, settings: Settings) {
    this.settings = settings;
    this.walls = island.buildings;
  }

  applySettings(s: Settings): void { this.settings = s; }

  /** Place the player on the ground at (x, z), standing still. */
  reset(x: number, z: number, yaw = this.yaw): void {
    const ground = this.island.surfaceAt(x, z, this.island.heightAt(x, z) + 1);
    this.pos.set(x, Math.max(ground, SWIM_FEET), z);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.vault = null;
    this.grounded = true;
    this.peakY = this.pos.y;
    this.airTime = 0;
  }

  get vaulting(): boolean { return this.vault !== null; }
  get movingFast(): boolean { return this.speed > 5 || !this.grounded; }

  /** Unit look direction. */
  forward(out = new THREE.Vector3()): THREE.Vector3 {
    const cp = Math.cos(this.pitch);
    return out.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  eye(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(this.pos.x, this.pos.y + this.eyeHeight, this.pos.z);
  }

  /** Weapon kick: positive pitch looks up. Degrees. */
  addLook(pitchDeg: number, yawDeg: number): void {
    this.pitch = clamp(this.pitch + pitchDeg * DEG, -89 * DEG, 89 * DEG);
    this.yaw += yawDeg * DEG;
  }

  applyToCamera(camera: THREE.PerspectiveCamera): void {
    camera.position.set(this.pos.x, this.pos.y + this.eyeHeight, this.pos.z);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(this.pitch, -this.yaw, 0);
  }

  update(dt: number, input: InputApi, opts: PlayerFrameOptions): PlayerFrameResult {
    // --- Look ---
    const { dx, dy } = input.consumeMouse();
    const sens = BASE_SENS * this.settings.sensitivity * (opts.ads ? this.settings.adsSensitivity * opts.fovRatio : 1);
    this.yaw += dx * sens;
    this.pitch = clamp(this.pitch - dy * sens * (this.settings.invertY ? -1 : 1), -89 * DEG, 89 * DEG);
    this.yaw = ((this.yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);

    // --- Wish direction from WASD (camera-relative, horizontal) ---
    let fwd = 0, side = 0;
    if (input.down('KeyW') || input.down('ArrowUp')) fwd += 1;
    if (input.down('KeyS') || input.down('ArrowDown')) fwd -= 1;
    if (input.down('KeyD') || input.down('ArrowRight')) side += 1;
    if (input.down('KeyA') || input.down('ArrowLeft')) side -= 1;
    const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
    let wx = sinY * fwd + cosY * side;
    let wz = -cosY * fwd + sinY * side;
    const wl = Math.hypot(wx, wz);
    if (wl > 0) { wx /= wl; wz /= wl; }

    this.crouching = !this.swimming && (input.down('KeyC') || input.down('ControlLeft'));
    const wantSprint = input.down('ShiftLeft') || input.down('ShiftRight');
    this.sprinting = wantSprint && fwd > 0 && !opts.ads && opts.canSprint && !this.crouching;

    let speed = this.swimming ? SWIM : this.crouching ? CROUCH : this.sprinting ? SPRINT : WALK;
    if (opts.ads && !this.swimming) speed *= 0.7;
    speed *= opts.speedScale;

    // Eye height eases between standing and crouched.
    this.eyeHeight = damp(this.eyeHeight, this.crouching ? CROUCH_EYE : STAND_EYE, 14, dt);

    const result: PlayerFrameResult = { fallDamage: 0, landDrop: 0, lookDx: dx, lookDy: dy };

    // --- Vault animation in progress: it owns the position ---
    if (this.vault) {
      this.stepVault(dt);
      this.speed = 0;
      return result;
    }

    // --- Horizontal velocity: snappy on the ground, limited air control ---
    const control = this.grounded || this.swimming ? 14 : 2.5;
    this.vel.x = damp(this.vel.x, wx * speed, control, dt);
    this.vel.z = damp(this.vel.z, wz * speed, control, dt);

    // --- Jump / vault ---
    const jump = input.pressed('Space');
    if (jump && (this.grounded || this.airTime < 0.12 || this.swimming)) {
      const dir = wl > 0 ? { x: wx, z: wz } : null;
      if (!(dir && this.tryVault(dir.x, dir.z)) && !this.swimming) {
        this.vel.y = JUMP_SPEED;
        this.grounded = false;
        this.airTime = 1;
      }
      if (this.vault) return result;
    }

    // --- Integrate ---
    if (!this.grounded) this.vel.y -= GRAVITY * dt;
    let nx = this.pos.x + this.vel.x * dt;
    let nz = this.pos.z + this.vel.z * dt;
    let ny = this.pos.y + this.vel.y * dt;

    // Walls: buildings whose roof is out of step reach and that overlap our body vertically.
    const height = this.crouching ? CROUCH_HEIGHT : STAND_HEIGHT;
    for (let iter = 0; iter < 2; iter++) {
      for (const b of this.walls) {
        const top = b.y + b.h;
        if (top <= this.pos.y + STEP || b.y >= this.pos.y + height) continue;
        if (Math.abs(nx - b.x) > b.w / 2 + RADIUS + 1 || Math.abs(nz - b.z) > b.d / 2 + RADIUS + 1) continue;
        const p = pushCircleOutOfRect(nx, nz, RADIUS, b.x - b.w / 2, b.z - b.d / 2, b.x + b.w / 2, b.z + b.d / 2);
        if (p) { nx = p.x; nz = p.z; }
      }
    }

    // Island bounds.
    const lim = this.island.half - 1;
    nx = clamp(nx, -lim, lim);
    nz = clamp(nz, -lim, lim);

    // Ground.
    const fromY = Math.max(this.pos.y, ny);
    let ground = this.island.surfaceAt(nx, nz, fromY);
    this.swimming = ground < SWIM_FEET + 0.4;
    if (this.swimming) ground = Math.max(ground, SWIM_FEET);

    if (ny <= ground) {
      // Landing (or walking: snap down/up gentle slopes).
      if (!this.grounded && !this.swimming) {
        result.fallDamage = fallDamage(this.peakY - ground);
        result.landDrop = Math.max(0, this.peakY - ground);
      }
      ny = ground;
      this.vel.y = 0;
      this.grounded = true;
    } else if (this.grounded && ny - ground < 0.45 && this.vel.y <= 0) {
      // Stick to the ground when walking downhill or off small ledges.
      ny = ground;
      this.vel.y = 0;
    } else {
      if (this.grounded) this.peakY = this.pos.y;
      this.grounded = false;
    }
    if (this.swimming) { this.grounded = true; this.peakY = ny; }

    if (this.grounded) { this.airTime = 0; this.peakY = ny; }
    else { this.airTime += dt; this.peakY = Math.max(this.peakY, ny); }

    const moved = Math.hypot(nx - this.pos.x, nz - this.pos.z);
    this.speed = dt > 0 ? moved / dt : 0;
    this.pos.set(nx, ny, nz);
    return result;
  }

  /** Space while moving into a building whose roof is ≤ 1.6 m above the feet climbs onto it. */
  private tryVault(dx: number, dz: number): boolean {
    const probeX = this.pos.x + dx * (RADIUS + 0.45);
    const probeZ = this.pos.z + dz * (RADIUS + 0.45);
    let best: Building | null = null;
    for (const b of this.walls) {
      const top = b.y + b.h;
      const rise = top - this.pos.y;
      if (rise <= STEP * 0.5 || rise > VAULT_MAX) continue;
      if (Math.abs(probeX - b.x) <= b.w / 2 + RADIUS && Math.abs(probeZ - b.z) <= b.d / 2 + RADIUS) {
        if (!best || top > best.y + best.h) best = b;
      }
    }
    if (!best) return false;
    const top = best.y + best.h;
    // Land a little past the edge, clamped inside the roof.
    const tx = clamp(this.pos.x + dx * (RADIUS + 0.9), best.x - best.w / 2 + RADIUS, best.x + best.w / 2 - RADIUS);
    const tz = clamp(this.pos.z + dz * (RADIUS + 0.9), best.z - best.d / 2 + RADIUS, best.z + best.d / 2 - RADIUS);
    // Something even taller on the landing spot (a wall above the ledge) blocks the vault.
    for (const b of this.walls) {
      if (b === best) continue;
      if (b.y + b.h > top + STEP && Math.abs(tx - b.x) < b.w / 2 + RADIUS && Math.abs(tz - b.z) < b.d / 2 + RADIUS) return false;
    }
    this.vault = { t: 0, from: this.pos.clone(), to: new THREE.Vector3(tx, top, tz) };
    this.vel.set(0, 0, 0);
    return true;
  }

  private stepVault(dt: number): void {
    const v = this.vault!;
    v.t += dt / VAULT_TIME;
    const up = smoothstep01(v.t / 0.6);
    const across = smoothstep01((v.t - 0.3) / 0.7);
    this.pos.set(
      v.from.x + (v.to.x - v.from.x) * across,
      v.from.y + (v.to.y + 0.02 - v.from.y) * up,
      v.from.z + (v.to.z - v.from.z) * across,
    );
    if (v.t >= 1) {
      this.pos.copy(v.to);
      this.vault = null;
      this.grounded = true;
      this.peakY = this.pos.y;
    }
  }
}
