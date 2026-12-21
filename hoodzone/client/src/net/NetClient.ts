/**
 * Browser WebSocket client for the HoodZone server: hello/welcome handshake, typed message events,
 * ping/pong RTT + server clock estimate, reconnect with backoff (lobby phase only).
 * DOM-free; WebSocket and the clock are injectable for tests.
 */
import { PROTOCOL_VERSION, type ClientMessage, type PlayerInput, type ServerMessage } from '../../../shared/src/protocol';
import type { Identity } from './identity';

export type NetStatus = 'connecting' | 'online' | 'offline';
export type ServerMessageType = ServerMessage['t'];
export type ServerMessageOf<T extends ServerMessageType> = Extract<ServerMessage, { t: T }>;

/** The subset of the browser WebSocket the client uses. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type WebSocketCtor = new (url: string) => WebSocketLike;

export interface NetClientOptions {
  WebSocketImpl?: WebSocketCtor;
  /** Local clock in ms (default performance.now / Date.now). */
  now?: () => number;
  pingIntervalMs?: number;
  /** First reconnect delay; doubles per failed attempt up to reconnectMaxMs. */
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

const OPEN = 1;
const PING_SAMPLES = 9;
/** Errors after which reconnecting cannot help. */
const FATAL_ERRORS = new Set(['bad-hello', 'version']);
/**
 * Input messages go out at most this often (ms); inputs made in between are batched into one message.
 * The game makes one input per rendered frame, and at 144-240 Hz one message each would exceed the
 * server's per-connection rate limit (120 msg/s), which drops inputs and then closes the socket.
 * 80 Hz lets a 60 Hz display send every frame immediately while staying well under the limit.
 */
export const INPUT_SEND_INTERVAL_MS = 1000 / 80;
/** Most inputs per message (server: validate.ts MAX_INPUT_BATCH). */
export const MAX_INPUTS_PER_MESSAGE = 30;

type AnyHandler = (msg: ServerMessage) => void;

export class NetClient {
  status: NetStatus = 'offline';
  /** Smoothed round-trip time (ms); 0 until the first measurement. */
  rttMs = 0;
  /** Id and callsign confirmed by the server's welcome. */
  welcome: ServerMessageOf<'welcome'> | null = null;

  private readonly WS: WebSocketCtor;
  private readonly now: () => number;
  private readonly pingIntervalMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private ws: WebSocketLike | null = null;
  private handlers = new Map<ServerMessageType, Set<AnyHandler>>();
  private statusHandlers = new Set<(s: NetStatus) => void>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private closed = false;
  private fatal = false;
  private inMatch = false;
  private helloAt = 0;
  private offset = 0;
  private hasOffset = false;
  private samples: { rtt: number; offset: number }[] = [];
  private connectPromise: Promise<void> | null = null;
  private inputQueue: PlayerInput[] = [];
  private lastInputSendAt = -Infinity;
  private inputTimer: ReturnType<typeof setTimeout> | null = null;
  private resolveConnect: (() => void) | null = null;
  private rejectConnect: ((e: Error) => void) | null = null;

  constructor(readonly url: string, readonly identity: Identity, opts: NetClientOptions = {}) {
    const WS = opts.WebSocketImpl ?? (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
    if (!WS) throw new Error('No WebSocket implementation available');
    this.WS = WS;
    this.now = opts.now ?? (() => (globalThis.performance ? globalThis.performance.now() : Date.now()));
    this.pingIntervalMs = opts.pingIntervalMs ?? 2000;
    this.reconnectBaseMs = opts.reconnectBaseMs ?? 500;
    this.reconnectMaxMs = opts.reconnectMaxMs ?? 10000;
  }

  /** Opens the connection; resolves on the server's welcome. Rejects if closed or refused first. */
  connect(): Promise<void> {
    if (this.connectPromise) return this.connectPromise;
    this.closed = false;
    this.fatal = false;
    this.connectPromise = new Promise<void>((resolve, reject) => {
      this.resolveConnect = resolve;
      this.rejectConnect = reject;
    });
    this.open();
    return this.connectPromise;
  }

  /**
   * Sends a message if the socket is open; returns whether it was sent (or, for 'input', queued).
   * Input messages are coalesced: at most one goes out per INPUT_SEND_INTERVAL_MS, carrying every input
   * made since the last one, in order.
   */
  send(msg: ClientMessage): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) return false;
    if (msg.t !== 'hello' && msg.t !== 'ping' && this.status !== 'online') return false;
    if (msg.t === 'input') return this.queueInputs(msg.inputs);
    if (msg.t === 'leaveMatch') {
      this.inMatch = false;
      this.dropInputs();
    }
    ws.send(JSON.stringify(msg));
    return true;
  }

  /** Sends any batched inputs now. */
  flushInputs(): void {
    if (this.inputTimer !== null) clearTimeout(this.inputTimer);
    this.inputTimer = null;
    const ws = this.ws;
    if (!this.inputQueue.length || !ws || ws.readyState !== OPEN || this.status !== 'online') {
      this.inputQueue = [];
      return;
    }
    while (this.inputQueue.length) {
      const inputs = this.inputQueue.splice(0, MAX_INPUTS_PER_MESSAGE);
      ws.send(JSON.stringify({ t: 'input', inputs } satisfies ClientMessage));
    }
    this.lastInputSendAt = this.now();
  }

  private queueInputs(inputs: PlayerInput[]): boolean {
    this.inputQueue.push(...inputs);
    const wait = this.lastInputSendAt + INPUT_SEND_INTERVAL_MS - this.now();
    if (wait <= 0 || this.inputQueue.length >= MAX_INPUTS_PER_MESSAGE) this.flushInputs();
    else if (this.inputTimer === null) this.inputTimer = setTimeout(() => this.flushInputs(), wait);
    return true;
  }

  private dropInputs(): void {
    if (this.inputTimer !== null) clearTimeout(this.inputTimer);
    this.inputTimer = null;
    this.inputQueue = [];
  }

  /** Subscribes to one server message type; returns an unsubscribe function. */
  on<T extends ServerMessageType>(type: T, handler: (msg: ServerMessageOf<T>) => void): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    const h = handler as AnyHandler;
    set.add(h);
    return () => { set!.delete(h); };
  }

  onStatus(handler: (s: NetStatus) => void): () => void {
    this.statusHandlers.add(handler);
    return () => { this.statusHandlers.delete(handler); };
  }

  /** Estimated current server time (ms), i.e. the server clock that stamps Snapshot.time. */
  serverNow(): number {
    return this.now() + this.offset;
  }

  /** Current estimate of server clock minus local clock (ms). */
  get clockOffsetMs(): number {
    return this.offset;
  }

  /** Closes for good: no reconnects. */
  close(): void {
    this.closed = true;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      this.detach(ws);
      try { ws.close(1000, 'client closed'); } catch { /* ignore */ }
    }
    this.failConnect(new Error('closed'));
    this.setStatus('offline');
  }

  // ---------- internals ----------

  private open(): void {
    this.reconnectTimer = null;
    this.setStatus('connecting');
    let ws: WebSocketLike;
    try {
      ws = new this.WS(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.helloAt = this.now();
      this.send({ t: 'hello', v: PROTOCOL_VERSION, id: this.identity.id, name: this.identity.callsign });
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.receive(ev.data);
    };
    ws.onerror = () => { /* a close event follows */ };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.detach(ws);
      this.ws = null;
      this.onLost();
    };
  }

  private detach(ws: WebSocketLike): void {
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
  }

  private onLost(): void {
    this.stopPing();
    this.dropInputs();
    const wasInMatch = this.inMatch;
    this.inMatch = false;
    if (this.closed || this.fatal || wasInMatch) {
      // A match cannot be resumed on a new connection; let the app go back to the menu.
      if (wasInMatch) this.connectPromise = null;
      this.failConnect(new Error(this.fatal ? 'refused by server' : 'connection lost'));
      this.setStatus('offline');
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    const delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** this.attempts);
    this.attempts++;
    this.setStatus('connecting');
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  private receive(data: unknown): void {
    if (typeof data !== 'string') return;
    let msg: ServerMessage;
    try {
      msg = JSON.parse(data) as ServerMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof (msg as { t?: unknown }).t !== 'string') return;
    switch (msg.t) {
      case 'welcome': this.onWelcome(msg); break;
      case 'pong': this.onPong(msg); break;
      case 'matchStart': this.inMatch = true; break;
      case 'matchEnd': this.inMatch = false; break;
      case 'error':
        if (this.status !== 'online' && FATAL_ERRORS.has(msg.code)) {
          this.fatal = true;
          this.failConnect(new Error(msg.message || msg.code));
          // The server keeps the socket open after refusing a hello; close it ourselves rather than
          // leaving an idle, never-welcomed connection behind.
          const ws = this.ws;
          if (ws) {
            this.ws = null;
            this.detach(ws);
            try { ws.close(1000, 'refused'); } catch { /* ignore */ }
            this.onLost();
          }
        }
        break;
      default: break;
    }
    const set = this.handlers.get(msg.t);
    if (set) for (const h of [...set]) h(msg);
  }

  private onWelcome(msg: ServerMessageOf<'welcome'>): void {
    this.welcome = msg;
    this.attempts = 0;
    const t = this.now();
    const rtt = Math.max(0, t - this.helloAt);
    if (!this.hasOffset) {
      this.offset = msg.time + rtt / 2 - t;
      this.hasOffset = true;
    }
    this.setStatus('online');
    this.startPing();
    const resolve = this.resolveConnect;
    this.resolveConnect = this.rejectConnect = null;
    resolve?.();
  }

  /** Applies one pong measurement (public for tests and manual pings). */
  onPong(msg: { at: number; time: number }): void {
    const t = this.now();
    const rtt = t - msg.at;
    if (!(rtt >= 0) || !Number.isFinite(msg.time)) return;
    // RTT: EWMA, with spikes clamped so one stall doesn't wreck the estimate.
    if (this.samples.length === 0) this.rttMs = rtt;
    else this.rttMs += (Math.min(rtt, this.rttMs * 3 + 50) - this.rttMs) * 0.2;
    const offset = msg.time + rtt / 2 - t;
    this.samples.push({ rtt, offset });
    if (this.samples.length > PING_SAMPLES) this.samples.shift();
    // Offset target: median of the lower-RTT half of recent samples (most symmetric paths), robust to outliers.
    const byRtt = [...this.samples].sort((a, b) => a.rtt - b.rtt);
    const best = byRtt.slice(0, Math.max(1, Math.ceil(byRtt.length / 2))).map((s) => s.offset).sort((a, b) => a - b);
    const target = best[Math.floor((best.length - 1) / 2)];
    if (!this.hasOffset || Math.abs(target - this.offset) > 1000) this.offset = target;
    else this.offset += (target - this.offset) * 0.25;
    this.hasOffset = true;
  }

  private startPing(): void {
    this.stopPing();
    const ping = () => { this.send({ t: 'ping', at: this.now() }); };
    ping();
    this.pingTimer = setInterval(ping, this.pingIntervalMs);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private clearTimers(): void {
    this.stopPing();
    this.dropInputs();
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private failConnect(err: Error): void {
    const reject = this.rejectConnect;
    this.resolveConnect = this.rejectConnect = null;
    if (reject) {
      this.connectPromise?.catch(() => { /* handled by the caller if awaited */ });
      reject(err);
    }
    if (this.closed || this.fatal) this.connectPromise = null;
  }

  private setStatus(s: NetStatus): void {
    if (this.status === s) return;
    this.status = s;
    for (const h of [...this.statusHandlers]) h(s);
  }
}
