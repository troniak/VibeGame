/**
 * Pure state machine for the start / playing / paused / map screens and pointer lock.
 *
 * Leaving a screen requires a pointer-lock request that the browser may refuse (Chrome rejects
 * re-locking for ~1 s after the user pressed Esc, lock needs a user gesture, etc.). The screen
 * that was showing is remembered while a request is pending, so a failed or timed-out request
 * puts it back instead of leaving the player on a frozen, UI-less game.
 */
export type GameState = 'start' | 'playing' | 'paused' | 'map';
export type Screen = Exclude<GameState, 'playing'>;

/** What the caller should do to the UI after a transition. */
export type LockAction =
  | { kind: 'none' }
  /** Hide every screen and ask the browser for pointer lock. */
  | { kind: 'request' }
  /** Pointer lock arrived: hide every screen, show the HUD, start simulating. */
  | { kind: 'play' }
  /** Lock was lost while playing: open the pause menu. */
  | { kind: 'pause' }
  /** A lock request failed: show this screen again (with a retry hint). */
  | { kind: 'restore'; screen: Screen };

const NONE: LockAction = { kind: 'none' };

export class LockFlow {
  private state_: GameState = 'start';
  /** The screen hidden by the pending lock request, or null when none is pending. */
  private pending_: Screen | null = null;
  /** Increments per request so late results of an older request are ignored. */
  private requestId = 0;

  get state(): GameState { return this.state_; }
  get pending(): Screen | null { return this.pending_; }
  get currentRequest(): number { return this.requestId; }

  /** Player asked to (re)enter play from a screen: Play, Resume, closing the map. */
  resume(): LockAction {
    if (this.state_ === 'playing') return NONE;
    // Keep the original screen if a request is already pending (double click on Resume).
    this.pending_ ??= this.state_;
    this.requestId++;
    return { kind: 'request' };
  }

  /** A click on the bare game canvas while waiting for a lock: retry with this new user gesture. */
  canvasClick(): LockAction {
    if (this.pending_ === null) return NONE;
    this.requestId++;
    return { kind: 'request' };
  }

  /** document.pointerLockElement became the game canvas. */
  locked(): LockAction {
    this.pending_ = null;
    this.state_ = 'playing';
    return { kind: 'play' };
  }

  /** document.pointerLockElement is no longer the canvas. */
  unlocked(): LockAction {
    if (this.state_ !== 'playing') return NONE;
    this.state_ = 'paused';
    return { kind: 'pause' };
  }

  /**
   * A lock request failed: `pointerlockerror`, a rejected requestPointerLock() promise, or a
   * timeout. Pass the request id for promise/timeout results so stale ones are ignored.
   */
  lockFailed(requestId?: number): LockAction {
    if (requestId !== undefined && requestId !== this.requestId) return NONE;
    if (this.pending_ !== null) {
      const screen = this.pending_;
      this.pending_ = null;
      this.state_ = screen;
      return { kind: 'restore', screen };
    }
    if (this.state_ === 'playing') return this.unlocked();
    return NONE;
  }

  /** Esc while a request is pending: give up waiting and show the screen again. */
  cancelPending(): LockAction {
    return this.pending_ !== null ? this.lockFailed() : NONE;
  }

  /** Open the pause menu from the map (Esc on the map). */
  pause(): LockAction {
    if (this.state_ === 'start') return NONE;
    this.pending_ = null;
    this.state_ = 'paused';
    return { kind: 'pause' };
  }

  /**
   * The match ended or was left (online results, lobby): back to 'start' with no request pending.
   * Bumps the request id so a late timeout or rejection of an earlier request is ignored.
   */
  reset(): void {
    this.state_ = 'start';
    this.pending_ = null;
    this.requestId++;
  }

  /** M while playing: open the map (the caller releases the pointer). */
  openMap(): boolean {
    if (this.state_ !== 'playing') return false;
    this.state_ = 'map';
    return true;
  }
}
