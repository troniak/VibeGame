/**
 * Client-side prediction + server reconciliation for the local player. THREE-free.
 * Inputs are applied locally with the shared stepMove as they are created; when a SelfSnap arrives
 * the state resets to the server's and the un-acked inputs are replayed. The visible jump is kept
 * in renderOffset and decays over ~100 ms (or snaps past HARD_SNAP_DISTANCE).
 */
import type { PropColliders } from '../../../shared/src/colliders';
import type { Island } from '../../../shared/src/island';
import { createMoveState, stepMove, PLAYER_RADIUS, STEP_HEIGHT, STAND_HEIGHT, CROUCH_HEIGHT } from '../../../shared/src/movement';
import { BTN, type MoveOptions, type MoveState, type PlayerInput, type SelfSnap, type Vec3 } from '../../../shared/src/protocol';
import { islandSolids } from '../../../shared/src/solids';

/** Preserve several seconds of high-refresh prediction instead of losing history at 500 ms / 240 Hz. */
export const MAX_PENDING_INPUTS = 1024;
export const HARD_SNAP_DISTANCE = 3;
/** Time constant (s) of the visual correction decay. */
export const CORRECTION_DECAY_SECONDS = 0.1;
export const DEFAULT_MOVE_OPTIONS: MoveOptions = { ads: false, speedScale: 1, canSprint: true };

interface Pending { input: PlayerInput; opts: MoveOptions }

export function copyMoveState(dst: MoveState, src: MoveState): MoveState {
  Object.assign(dst, src);
  dst.vault = src.vault ? { ...src.vault } : null;
  return dst;
}

export class Predictor {
  readonly state: MoveState;
  /** Added to state's position when rendering; decays to zero. */
  readonly renderOffset: Vec3 = { x: 0, y: 0, z: 0 };
  /** Last input seq acknowledged by the server. */
  lastAck = 0;
  /** Distance of the last reconciliation correction (m), for debugging overlays. */
  lastCorrection = 0;
  private seq = 0;
  private lastButtons = 0;
  private pending: Pending[] = [];
  private opts: MoveOptions = { ...DEFAULT_MOVE_OPTIONS };

  /** `props` must be the same collider set the server uses (buildPropColliders(island, loot.containers)); null in the Gulag. */
  constructor(private island: Island, initial?: MoveState, private props: PropColliders | null = null) {
    this.state = initial ? copyMoveState({} as MoveState, initial) : createMoveState(island, 0, 0);
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /** Next seq to be assigned minus one. */
  get lastSeq(): number {
    return this.seq;
  }

  /**
   * Builds the next input, predicts it locally and queues it until acked. Send the result to the server.
   * opts defaults to the options from the last reconcile.
   */
  createInput(partial: Omit<PlayerInput, 'seq'>, opts: MoveOptions = this.opts): PlayerInput {
    const input: PlayerInput = { ...partial, seq: ++this.seq };
    this.lastButtons = input.buttons;
    const o = { ...opts };
    stepMove(this.island, this.state, input, o, this.props);
    if (this.stoppedOnFoot()) this.renderOffset.x = this.renderOffset.z = 0;
    this.pending.push({ input, opts: o });
    if (this.pending.length > MAX_PENDING_INPUTS) this.pending.splice(0, this.pending.length - MAX_PENDING_INPUTS);
    return input;
  }

  /** Applies an authoritative SelfSnap. opts are the current server-side options (ads, channel speed, downed...). */
  reconcile(self: SelfSnap, opts: MoveOptions): void {
    this.opts = { ...opts };
    if (self.ack < this.lastAck) return; // stale / out of order
    this.lastAck = self.ack;
    // If the server acked inputs we never sent (e.g. after a reconnect), continue numbering above it.
    if (self.ack > this.seq) this.seq = self.ack;
    let drop = 0;
    while (drop < this.pending.length && this.pending[drop].input.seq <= self.ack) drop++;
    if (drop) this.pending.splice(0, drop);

    const vx = this.state.x + this.renderOffset.x;
    const vy = this.state.y + this.renderOffset.y;
    const vz = this.state.z + this.renderOffset.z;

    copyMoveState(this.state, self.move);
    for (const p of this.pending) stepMove(this.island, this.state, p.input, p.opts, this.props);

    const ox = vx - this.state.x, oy = vy - this.state.y, oz = vz - this.state.z;
    const dist = Math.hypot(ox, oy, oz);
    this.lastCorrection = Math.hypot(
      ox - this.renderOffset.x, oy - this.renderOffset.y, oz - this.renderOffset.z,
    );
    if (dist > HARD_SNAP_DISTANCE) this.clearOffset();
    else { this.renderOffset.x = ox; this.renderOffset.y = oy; this.renderOffset.z = oz; }
    // Still adopt server truth and replay inputs; only the sideways visual glide
    // is removed at rest. Never keep feeding old camera motion into the next reply.
    if (this.stoppedOnFoot()) this.renderOffset.x = this.renderOffset.z = 0;
  }

  /** Decays the visual correction; call once per rendered frame. */
  update(dt: number): void {
    const k = Math.exp(-Math.max(0, dt) / CORRECTION_DECAY_SECONDS);
    this.renderOffset.x *= k;
    this.renderOffset.y *= k;
    this.renderOffset.z *= k;
    if (Math.hypot(this.renderOffset.x, this.renderOffset.y, this.renderOffset.z) < 1e-4) this.clearOffset();
  }

  /** Where to draw the player (feet): predicted state plus the decaying correction. */
  renderPosition(): Vec3 {
    const s = this.state, o = this.renderOffset;
    const p = { x: s.x + o.x, y: s.y + o.y, z: s.z + o.z };
    if (s.grounded && !s.swimming && !s.air && !s.vault && Math.hypot(o.x, o.z) > 1e-4) {
      const solids = islandSolids(this.island), height = s.crouching ? CROUCH_HEIGHT : STAND_HEIGHT;
      const steps = Math.max(1, Math.ceil(Math.hypot(o.x, o.z) / .1));
      for (let i = 1; i <= steps; i++) {
        const x = s.x + o.x * i / steps, z = s.z + o.z * i / steps;
        const ground = Math.max(this.island.surfaceAt(x, z, s.y), this.props?.topAt(x, z, s.y + STEP_HEIGHT) ?? -Infinity);
        if (ground < s.y - .2 || solids.blocks(x, z, PLAYER_RADIUS, s.y + STEP_HEIGHT, s.y + height)
          || this.props?.blocksCircle(x, z, PLAYER_RADIUS, s.y + STEP_HEIGHT, s.y + height)) {
          // The authoritative body is clear; drawing it through a wall or beyond
          // the deck would manufacture another apparent slide or fall.
          o.x = o.z = 0;
          return { x: s.x, y: p.y, z: s.z };
        }
      }
    }
    return p;
  }

  /** Hard reset (new match / respawn / spectate): adopt a state and forget pending inputs. */
  reset(move: MoveState, ack = this.lastAck): void {
    copyMoveState(this.state, move);
    this.pending = [];
    this.lastButtons = 0;
    this.lastAck = ack;
    if (ack > this.seq) this.seq = ack;
    this.clearOffset();
  }

  /**
   * Phase 3: move to another Island (the Gulag arena and back) and adopt the server state there.
   * Pending inputs were predicted against the old Island, so they are dropped.
   */
  setIsland(island: Island, move: MoveState, ack = this.lastAck, props: PropColliders | null = null): void {
    this.island = island;
    this.props = props;
    this.reset(move, ack);
  }

  get currentIsland(): Island {
    return this.island;
  }

  private stoppedOnFoot(): boolean {
    const b = this.lastButtons, s = this.state;
    const forward = ((b & BTN.forward) ? 1 : 0) - ((b & BTN.back) ? 1 : 0);
    const side = ((b & BTN.right) ? 1 : 0) - ((b & BTN.left) ? 1 : 0);
    return !forward && !side && !(b & BTN.jump) && s.grounded && !s.swimming && !s.air && !s.vault;
  }

  /** Drop the visual correction (e.g. when the air phase changes and smoothing would look wrong). */
  clearOffset(): void {
    this.renderOffset.x = this.renderOffset.y = this.renderOffset.z = 0;
  }
}
