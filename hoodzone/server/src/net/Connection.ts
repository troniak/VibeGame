/**
 * One WebSocket client: identity after hello, a token-bucket rate limiter, heartbeat bookkeeping and a
 * JSON send helper. Routing lives in GameServer.
 */
import { WebSocket } from 'ws';
import type { ErrorCode, PlayerInput, ServerMessage } from '../../../shared/src/protocol';

/** Messages per second a client may send (bucket size and refill rate). */
export const RATE_LIMIT_PER_SECOND = 120;
/** Close the socket after this many dropped messages inside one second. */
export const RATE_LIMIT_CLOSE_AFTER = 120;
/** WebSocket close code for policy violations. */
export const CLOSE_POLICY = 1008;
/** A client that lets this much outgoing data pile up (it is not reading) is dropped instead of buffering forever. */
export const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
/** Largest dt (s) one input may cover; matches the simulation clamp (movement MAX_STEP_DT, Match sanitizeInput). */
export const MAX_INPUT_DT = 0.05;
/**
 * Simulated input time a client may bank (s). Inputs can only cover as much time as really elapsed between
 * their arrivals, plus this slack for jitter and short stalls; without it a client could send 10 inputs of
 * dt 0.05 every tick and move / reload / fire ~15x faster than real time.
 */
export const MAX_INPUT_BUDGET = 1;

export class Connection {
  /** Set by hello. */
  id: string | null = null;
  name = '';
  profileId: string | null = null;
  /** The match this player is currently in, if any. */
  matchId: string | null = null;
  /** ws-level pings sent without a pong back. */
  missedPings = 0;
  /** Replaced by a newer socket with the same id: its close must not touch lobby/match state. */
  replaced = false;
  /** Client IP (for per-IP limits); set by GameServer on connect. */
  ip = 'unknown';
  /** Closes the socket if hello has not completed in time; cleared by hello and on close. */
  helloTimer: NodeJS.Timeout | null = null;

  private tokens: number;
  private lastRefill: number;
  private windowStart: number;
  private windowDrops = 0;
  private inputBudget = MAX_INPUT_BUDGET;
  private lastInputAt: number | null = null;

  constructor(
    readonly ws: WebSocket,
    private readonly now: () => number = () => Date.now(),
    private readonly ratePerSecond = RATE_LIMIT_PER_SECOND,
  ) {
    this.tokens = ratePerSecond;
    this.lastRefill = now();
    this.windowStart = this.lastRefill;
  }

  get open(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  send(msg: ServerMessage): void {
    if (!this.open) return;
    if (this.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.ws.terminate();
      return;
    }
    this.ws.send(JSON.stringify(msg));
  }

  /** Refill the input-time budget (new match). */
  resetInputBudget(): void {
    this.inputBudget = MAX_INPUT_BUDGET;
    this.lastInputAt = null;
  }

  /**
   * Meter a batch of inputs against real elapsed time: each input's dt is clamped to MAX_INPUT_DT and to the
   * remaining budget, so the total simulated time can never outrun the wall clock by more than MAX_INPUT_BUDGET.
   * Returns new input objects (the originals are not mutated).
   */
  meterInputs(inputs: PlayerInput[]): PlayerInput[] {
    const t = this.now();
    if (this.lastInputAt !== null) {
      this.inputBudget = Math.min(MAX_INPUT_BUDGET, this.inputBudget + Math.max(0, t - this.lastInputAt) / 1000);
    }
    this.lastInputAt = t;
    return inputs.map((input) => {
      const dt = Math.max(0, Math.min(input.dt, MAX_INPUT_DT, this.inputBudget));
      this.inputBudget -= dt;
      return dt === input.dt ? input : { ...input, dt };
    });
  }

  error(code: ErrorCode, message: string): void {
    this.send({ t: 'error', code, message });
  }

  /**
   * Take one token for an incoming message. 'ok' = handle it; 'drop' = over the limit, ignore it (the first
   * drop in each second is reported to the client); 'close' = sustained abuse, disconnect.
   */
  admit(): 'ok' | 'drop' | 'close' {
    const t = this.now();
    const elapsed = Math.max(0, t - this.lastRefill) / 1000;
    this.tokens = Math.min(this.ratePerSecond, this.tokens + elapsed * this.ratePerSecond);
    this.lastRefill = t;
    if (t - this.windowStart >= 1000) {
      this.windowStart = t;
      this.windowDrops = 0;
    }
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 'ok';
    }
    this.windowDrops++;
    if (this.windowDrops >= RATE_LIMIT_CLOSE_AFTER) return 'close';
    if (this.windowDrops === 1) this.error('rate-limit', 'Too many messages; slow down.');
    return 'drop';
  }

  close(code = 1000, reason = ''): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) this.ws.close(code, reason);
  }
}
