/**
 * One WebSocket client: identity after hello, a token-bucket rate limiter, heartbeat bookkeeping and a
 * JSON send helper. Routing lives in GameServer.
 */
import { WebSocket } from 'ws';
import type { ErrorCode, ServerMessage } from '../../../shared/src/protocol';

/** Messages per second a client may send (bucket size and refill rate). */
export const RATE_LIMIT_PER_SECOND = 120;
/** Close the socket after this many dropped messages inside one second. */
export const RATE_LIMIT_CLOSE_AFTER = 120;
/** WebSocket close code for policy violations. */
export const CLOSE_POLICY = 1008;

export class Connection {
  /** Set by hello. */
  id: string | null = null;
  name = '';
  /** The match this player is currently in, if any. */
  matchId: string | null = null;
  /** ws-level pings sent without a pong back. */
  missedPings = 0;
  /** Replaced by a newer socket with the same id: its close must not touch lobby/match state. */
  replaced = false;

  private tokens: number;
  private lastRefill: number;
  private windowStart: number;
  private windowDrops = 0;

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
    if (this.open) this.ws.send(JSON.stringify(msg));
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
