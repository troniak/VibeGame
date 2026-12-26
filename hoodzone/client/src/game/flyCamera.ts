/** The free spectator camera: WASD along the view, Space / C up and down, Shift faster. THREE-free. */
import { SEA_LEVEL, type Island } from '../../../shared/src/island';
import { lookDirection } from '../../../shared/src/combat';
import type { InputApi } from '../types';
import { clamp } from './math';

const FLY_SPEED = 22;
const FLY_FAST = 65;
/** How fast the camera reaches the wanted speed (1/s). */
const FLY_ACCEL = 9;
/** Closest to the ground or water, and highest above the sea (m). */
const MIN_CLEARANCE = 1;
const MAX_HEIGHT = 420;
/** Metres past the island edge (server/src/match/Match.ts SPECTATOR_MARGIN). */
const EDGE_MARGIN = 100;

export class FlyCamera {
  private vx = 0;
  private vy = 0;
  private vz = 0;

  constructor(private readonly island: Island, public x: number, public y: number, public z: number) {
    this.clampToIsland();
  }

  update(dt: number, input: Pick<InputApi, 'down'>, yaw: number, pitch: number): void {
    const held = (...codes: string[]) => (codes.some(c => input.down(c)) ? 1 : 0);
    const ahead = held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown');
    const side = held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft');
    const lift = held('Space') - held('KeyC');
    const d = lookDirection(yaw, pitch);
    // Right of the view (yaw 0 looks along -z, clockwise toward +x).
    let x = d.x * ahead + Math.cos(yaw) * side, y = d.y * ahead + lift, z = d.z * ahead + Math.sin(yaw) * side;
    const len = Math.hypot(x, y, z);
    if (len > 1) { x /= len; y /= len; z /= len; }
    const speed = held('ShiftLeft', 'ShiftRight') ? FLY_FAST : FLY_SPEED;
    const k = 1 - Math.exp(-FLY_ACCEL * dt);
    this.vx += (x * speed - this.vx) * k;
    this.vy += (y * speed - this.vy) * k;
    this.vz += (z * speed - this.vz) * k;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.z += this.vz * dt;
    this.clampToIsland();
  }

  private clampToIsland(): void {
    const lim = this.island.half + EDGE_MARGIN;
    this.x = clamp(this.x, -lim, lim);
    this.z = clamp(this.z, -lim, lim);
    this.y = clamp(this.y, Math.max(SEA_LEVEL, this.island.heightAt(this.x, this.z)) + MIN_CLEARANCE, MAX_HEIGHT);
  }
}
