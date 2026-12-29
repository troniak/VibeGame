/**
 * First-person controller: walk / sprint / crouch / jump / vault / swim on Kestrel Isle.
 * Position is the feet. Yaw follows the HUD convention: 0 = facing north (-z), increasing clockwise toward east (+x).
 */
import * as THREE from 'three';
import type { Island } from '../../../shared/src/island';
import { islandSolids, type SolidSet } from '../../../shared/src/solids';
import type { InputApi, Settings } from '../types';
import { clamp, damp, DEG, fallDamage, leanRoll, smoothstep01 } from './math';
import type { PropColliders } from './colliders';
import { coverVelocity, PEEK_TO_FIRE, stepCover, type CoverIntent, type CoverState } from '../../../shared/src/cover';
import { FIRE_TO_SPRINT, SPRINT_TO_FIRE } from '../../../shared/src/movement';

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
const VAULT_MIN = STEP * 0.5;  // smaller rises are just walked/stepped over
const VAULT_REACH = RADIUS + 0.5; // how far ahead of the feet a ledge edge can be grabbed
const JUMP_BUFFER = 0.25;      // seconds a Space press stays "live" for a mid-air vault
/** Steepest downhill the controller stays glued to while walking (frame-rate independent). */
const MAX_STICK_SLOPE = Math.tan(50 * DEG);
const STICK_EPS = 0.02;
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
  /** Seconds until sprinting may resume after firing, and until the weapon is up after a sprint (see shared movement.ts). */
  private sprintLock = 0;
  gunDelay = 0;
  /** Hugging a wall and leaning out of it (shared/src/cover.ts). */
  cover: CoverState | null = null;
  coverHeld = false;
  leanX = 0;
  leanZ = 0;
  /** Horizontal speed in m/s (for bob, spread and sound later). */
  speed = 0;
  /** Seconds since last on the ground (coyote time for jumps/vaults). */
  private airTime = 0;
  private peakY = 0;
  /** Feet height when last on the ground: mid-air vaults reach at most VAULT_MAX above it. */
  private takeoffY = 0;
  /** Seconds since Space was last pressed. */
  private sinceJump = Infinity;
  private vault: VaultState | null = null;
  private settings: Settings;
  private readonly solids: SolidSet;
  /** Static world props (trees, rocks, crates, caches); null = buildings and terrain only. */
  private props: PropColliders | null;

  constructor(private readonly island: Island, settings: Settings, colliders: PropColliders | null = null) {
    this.settings = settings;
    this.solids = islandSolids(island);
    this.props = colliders;
  }

  /** Collide with (and stand on) world props. Pass null to disable. */
  setColliders(c: PropColliders | null): void { this.props = c; }

  /** Walkable height at (x, z): island surface (terrain, decks, roofs) or a standable prop top, both <= fromY + STEP. */
  private surface(x: number, z: number, fromY: number): number {
    const y = this.island.surfaceAt(x, z, fromY);
    if (!this.props) return y;
    const t = this.props.topAt(x, z, fromY + STEP);
    return t > y ? t : y;
  }

  /** Lowest underside over the body at or above `fromY`: floors, roofs, container tops. */
  private ceiling(x: number, z: number, fromY: number): number {
    const r = RADIUS * 0.9, y = this.solids.ceilingAt(x, z, r, fromY);
    return this.props ? Math.min(y, this.props.ceilingAt(x, z, r, fromY)) : y;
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
    this.cover = null;
    this.leanX = this.leanZ = 0;
    this.grounded = true;
    this.peakY = this.pos.y;
    this.takeoffY = this.pos.y;
    this.airTime = 0;
    this.sinceJump = Infinity;
  }

  get vaulting(): boolean { return this.vault !== null; }
  get movingFast(): boolean { return this.speed > 5 || !this.grounded; }

  /** Unit look direction. */
  forward(out = new THREE.Vector3()): THREE.Vector3 {
    const cp = Math.cos(this.pitch);
    return out.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  eye(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(this.pos.x + this.leanX, this.pos.y + this.eyeHeight, this.pos.z + this.leanZ);
  }

  /** Weapon kick: positive pitch looks up. Degrees. */
  addLook(pitchDeg: number, yawDeg: number): void {
    this.pitch = clamp(this.pitch + pitchDeg * DEG, -89 * DEG, 89 * DEG);
    this.yaw += yawDeg * DEG;
  }

  applyToCamera(camera: THREE.PerspectiveCamera): void {
    this.eye(camera.position);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(this.pitch, -this.yaw, leanRoll(this.leanX, this.leanZ, this.yaw));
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

    // Cover: hug the wall, peek while aiming or firing (and for a moment after the last shot).
    const world = { solids: this.solids, props: this.props };
    const firing = input.down('Mouse0') || input.pressed('Mouse0');
    const intent: CoverIntent = {
      x: this.pos.x, y: this.pos.y, z: this.pos.z, yaw: this.yaw, eyeHeight: this.eyeHeight,
      key: input.down('KeyV'), allowed: this.grounded && !this.swimming && !this.vault, jump: input.pressed('Space'),
      aim: input.down('Mouse2') || firing || this.sprintLock > 0, crouch: input.down('KeyC'), wx, wz,
    };
    if (stepCover(world, this, intent, dt)) this.gunDelay = Math.max(this.gunDelay, PEEK_TO_FIRE);
    const ducked = this.cover?.low ? this.cover.peek !== 2 : input.down('KeyC');

    // C, not Ctrl: Ctrl+W closes the tab. Stay crouched while something overhead leaves no room to stand.
    const lowRoof = this.crouching && this.ceiling(this.pos.x, this.pos.z, this.pos.y + CROUCH_HEIGHT - 0.05) < this.pos.y + STAND_HEIGHT;
    this.crouching = !this.swimming && (ducked || lowRoof);
    const wantSprint = input.down('ShiftLeft') || input.down('ShiftRight');
    this.sprinting = wantSprint && fwd > 0 && !opts.ads && opts.canSprint && !this.crouching && !this.cover;
    this.sprintLock = firing ? FIRE_TO_SPRINT : Math.max(0, this.sprintLock - dt);
    if (this.sprintLock > 0) this.sprinting = false;
    this.gunDelay = this.sprinting ? SPRINT_TO_FIRE : Math.max(0, this.gunDelay - dt);

    let speed = this.swimming ? SWIM : this.crouching || this.cover ? CROUCH : this.sprinting ? SPRINT : WALK;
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
    if (dt > 0 && this.grounded && !this.swimming && wl === 0 && !input.down('Space')) this.vel.x = this.vel.z = 0;
    if (this.cover) {
      const v = coverVelocity(world, this.cover, intent, speed);
      this.vel.x = v.x; this.vel.z = v.z;
    }

    // --- Jump / vault ---
    const jump = input.pressed('Space');
    this.sinceJump = jump ? 0 : this.sinceJump + dt;
    if (jump && (this.grounded || this.airTime < 0.12 || this.swimming)) {
      const dir = wl > 0 ? { x: wx, z: wz } : null;
      if (!(dir && this.tryVault(dir.x, dir.z, false)) && !this.swimming) {
        this.vel.y = JUMP_SPEED;
        this.grounded = false;
        this.airTime = 1;
      }
      if (this.vault) return result;
    } else if (!this.grounded && !this.swimming && wl > 0 && (input.down('Space') || this.sinceJump < JUMP_BUFFER)) {
      // Mid-air mantle: holding (or just having pressed) jump while pushing into a ledge.
      if (this.tryVault(wx, wz, true)) return result;
    }

    // --- Integrate ---
    if (!this.grounded) this.vel.y -= GRAVITY * dt;
    let nx = this.pos.x + this.vel.x * dt;
    let nz = this.pos.z + this.vel.z * dt;
    let ny = this.pos.y + this.vel.y * dt;

    // Walls, door edges, furniture: building solids taller than a step that overlap our body vertically.
    const height = this.crouching ? CROUCH_HEIGHT : STAND_HEIGHT;
    for (let iter = 0; iter < 2; iter++) {
      const p = this.solids.push(nx, nz, RADIUS, this.pos.y + STEP, this.pos.y + height);
      nx += p.x; nz += p.z;
      // Props taller than a step: tree trunks, crates, rocks. Slides like the building walls.
      if (this.props) {
        const push = this.props.overlapCircle(nx, nz, RADIUS, this.pos.y + STEP, this.pos.y + height);
        nx += push.x; nz += push.z;
      }
    }

    // Island bounds.
    const lim = this.island.half - 1;
    nx = clamp(nx, -lim, lim);
    nz = clamp(nz, -lim, lim);

    // Ceilings: a jump stops where the head meets the floor above.
    if (ny > this.pos.y) {
      const top = this.ceiling(nx, nz, this.pos.y + height - 0.05) - height;
      if (ny > top) { ny = Math.max(this.pos.y, top); this.vel.y = Math.min(this.vel.y, 0); }
    }

    // Ground.
    const fromY = Math.max(this.pos.y, ny);
    let ground = this.surface(nx, nz, fromY);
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
    } else if (this.grounded && this.vel.y <= 0
      && this.pos.y - ground <= Math.hypot(nx - this.pos.x, nz - this.pos.z) * MAX_STICK_SLOPE + STICK_EPS) {
      // Stick to the ground when walking downhill: the allowed drop scales with the horizontal
      // distance covered this step, so it is a slope limit and independent of the frame rate.
      ny = ground;
      this.vel.y = 0;
    } else {
      if (this.grounded) this.peakY = this.pos.y;
      this.grounded = false;
    }
    if (this.swimming) { this.grounded = true; this.peakY = ny; }

    if (this.grounded) { this.airTime = 0; this.peakY = ny; this.takeoffY = ny; }
    else { this.airTime += dt; this.peakY = Math.max(this.peakY, ny); }

    const moved = Math.hypot(nx - this.pos.x, nz - this.pos.z);
    this.speed = dt > 0 ? moved / dt : 0;
    this.pos.set(nx, ny, nz);
    return result;
  }

  /**
   * Space while moving into a ledge climbs onto it. Probes ahead for any walkable surface (terrain,
   * bridge deck, roof) via island.surfaceAt whose top is VAULT_MIN..VAULT_MAX above the feet; in
   * the air the ledge may be at most VAULT_MAX above the take-off height, so a jump helps timing,
   * not reach. The landing spot needs a roughly level top and standing headroom.
   */
  private tryVault(dx: number, dz: number, airborne: boolean): boolean {
    const feet = this.pos.y;
    const maxTop = (airborne ? Math.min(feet, this.takeoffY) : feet) + VAULT_MAX;
    const minTop = feet + (airborne ? 0.05 : VAULT_MIN);
    const height = this.crouching ? CROUCH_HEIGHT : STAND_HEIGHT;
    // Highest walkable surface at (x, z) that is no higher than maxTop (terrain always counts).
    const surf = (x: number, z: number) => this.surface(x, z, maxTop - STEP);
    const props = this.props;
    // A building wall (or prop: tree trunk, big rock) too tall to vault, beside the head and shoulders.
    // Floors and roofs overhead do not count here: the headroom checks below handle them.
    const bandTop = Math.max(feet + height, maxTop + 0.1);
    const blocked = (x: number, z: number) => this.solids.blocks(x, z, RADIUS * 0.5, maxTop + 0.01, bandTop)
      || (props !== null && props.blocksCircle(x, z, RADIUS * 0.5, maxTop + 0.01, bandTop));

    // 1. Find the ledge edge.
    let edgeD = -1, top = 0;
    for (let d = 0.1; d <= VAULT_REACH + 1e-6; d += 0.05) {
      const x = this.pos.x + dx * d, z = this.pos.z + dz * d;
      if (blocked(x, z)) return false;
      const y = surf(x, z);
      if (y > maxTop) return false;  // terrain rising past reach
      if (y >= minTop) { edgeD = d; top = y; break; }
    }
    if (edgeD < 0) return false;
    // A small prop (crate, cache, rock) is the ledge: its top may be shorter than the usual landing distance,
    // so the vault lands on the far end of the top instead of failing as a "thin wall".
    const propLedge = props !== null && props.topAt(this.pos.x + dx * edgeD, this.pos.z + dz * edgeD, maxTop) >= top - 1e-6;

    // 2. Landing spot a body-width past the edge; everything in between must be clear and level-ish.
    let landD = Math.max(edgeD + RADIUS + 0.15, RADIUS + 0.9);
    let landY = top;
    let lastOnTop = -1;
    for (let d = edgeD; d <= landD + 1e-6; d += 0.1) {
      const x = this.pos.x + dx * d, z = this.pos.z + dz * d;
      if (blocked(x, z)) return false;
      const y = surf(x, z);
      if (y > maxTop || y < top - STEP) {  // too high, or a thin wall / gap
        if (!propLedge || y > maxTop || lastOnTop < edgeD + 0.1) return false;
        landD = lastOnTop;
        break;
      }
      if (this.solids.blocks(x, z, RADIUS * 0.5, y + STEP, y + height)) return false; // no headroom
      landY = y;
      lastOnTop = d;
    }
    const tx = this.pos.x + dx * landD, tz = this.pos.z + dz * landD;
    if (landY < minTop - 0.05) return false;

    // 3. Headroom above the landing spot: nothing walkable between the step and the head.
    const lim = this.island.half - 1;
    if (Math.abs(tx) > lim || Math.abs(tz) > lim) return false;
    if (this.surface(tx, tz, landY + height - STEP) > landY + STEP) return false;
    if (props && props.blocksCircle(tx, tz, RADIUS, landY + STEP, landY + height)) return false;
    if (this.solids.blocks(tx, tz, RADIUS, landY + STEP, landY + height)) return false;

    this.vault = { t: 0, from: this.pos.clone(), to: new THREE.Vector3(tx, landY, tz) };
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
      this.takeoffY = this.pos.y;
      this.airTime = 0;
      this.sinceJump = Infinity;
    }
  }
}
