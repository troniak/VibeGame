/**
 * The authoritative HoodZone server: WebSocket on /ws plus GET /health on one HTTP server.
 *
 * hello → welcome, then lobby messages go to the LobbyManager. When a lobby launches, a Match is created
 * and every match is stepped by one drift-correcting fixed-rate loop (TICK_RATE). Snapshots go to each
 * human's socket; results become 'matchEnd' and the match is dropped a few seconds later.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  DEFAULT_PORT, PROTOCOL_VERSION, TICK_RATE, type ClientMessage, type ErrorCode, type LobbyView,
} from '../../../shared/src/protocol';
import type { Clock, Guest, LaunchPlan, LobbyEvents, MatchApi, MatchOptions, MatchPlayerSpec } from '../contracts';
import { validateHello, uniqueName } from '../lobby/identity';
import { LobbyManager } from '../lobby/LobbyManager';
import { CLOSE_POLICY, Connection, RATE_LIMIT_PER_SECOND } from './Connection';
import { MAX_MESSAGE_BYTES, parseClientMessage } from './validate';

export interface GameServerOptions {
  /** Port to listen on (0 = ephemeral). Ignored when `server` is already listening. Default DEFAULT_PORT. */
  port?: number;
  /** Attach to an existing HTTP server instead of creating one. */
  server?: http.Server;
  clock?: Clock;
  matchFactory?: (opts: MatchOptions) => MatchApi;
  botFactory?: MatchOptions['createBot'];
  /** ws-level heartbeat interval (ms); sockets missing 2 pings are terminated. Default 10 000. */
  heartbeatMs?: number;
  /** Keep a finished match this long (ms) before dropping it. Default 5 000. */
  matchLingerMs?: number;
  /** Per-connection message budget per second. Default RATE_LIMIT_PER_SECOND. */
  rateLimit?: number;
}

interface LiveMatch {
  match: MatchApi;
  humans: Set<string>;
  /** Wall-clock ms when results were sent; dropped matchLingerMs later. */
  endedAt: number | null;
}

const TICK_MS = 1000 / TICK_RATE;
const MAX_CATCH_UP_TICKS = 5;

function errorCodeOf(e: unknown): ErrorCode | null {
  if (e && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string') {
    return (e as { code: ErrorCode }).code;
  }
  return null;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class GameServer {
  private readonly clock: Clock;
  private matchFactory: ((opts: MatchOptions) => MatchApi) | null;
  private botFactory: MatchOptions['createBot'] | null;
  private readonly heartbeatMs: number;
  private readonly matchLingerMs: number;
  private readonly rateLimit: number;
  private readonly ownsServer: boolean;
  private readonly http: http.Server;
  private wss: WebSocketServer | null = null;
  private readonly lobbies: LobbyManager;
  /** Players who completed hello, by id. */
  private readonly players = new Map<string, Connection>();
  private readonly sockets = new Set<Connection>();
  private readonly matches = new Map<string, LiveMatch>();
  private loopTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private nextTickAt = 0;
  private ticks = 0;
  private matchCounter = 0;
  private running = false;

  constructor(private readonly opts: GameServerOptions = {}) {
    this.clock = opts.clock ?? { now: () => Date.now() };
    this.matchFactory = opts.matchFactory ?? null;
    this.botFactory = opts.botFactory ?? null;
    this.heartbeatMs = opts.heartbeatMs ?? 10_000;
    this.matchLingerMs = opts.matchLingerMs ?? 5_000;
    this.rateLimit = opts.rateLimit ?? RATE_LIMIT_PER_SECOND;
    this.ownsServer = !opts.server;
    this.http = opts.server ?? http.createServer();
    const events: LobbyEvents = {
      lobbyChanged: (view) => this.onLobbyChanged(view),
      memberLeft: (playerId) => this.players.get(playerId)?.send({ t: 'lobbyLeft' }),
      launch: (plan) => this.launch(plan),
    };
    this.lobbies = new LobbyManager(events, this.clock);
  }

  /** Start listening; resolves to the bound port. */
  async start(): Promise<number> {
    if (this.running) return this.port();
    // Default factories load lazily so tests with injected fakes never pull in the real sim.
    if (!this.matchFactory) {
      const { Match } = await import('../match/Match');
      this.matchFactory = (o) => new Match(o);
    }
    if (!this.botFactory) {
      const { createBotBrain } = await import('../bots/BotBrain');
      this.botFactory = createBotBrain;
    }
    this.running = true;
    this.http.on('request', this.onHttpRequest);
    this.wss = new WebSocketServer({ server: this.http, path: '/ws', maxPayload: MAX_MESSAGE_BYTES });
    this.wss.on('connection', (ws) => this.onConnection(ws));
    if (!this.http.listening) {
      await new Promise<void>((resolve, reject) => {
        const onError = (e: Error) => reject(e);
        this.http.once('error', onError);
        this.http.listen(this.opts.port ?? DEFAULT_PORT, () => {
          this.http.off('error', onError);
          resolve();
        });
      });
    }
    this.nextTickAt = Date.now() + TICK_MS;
    this.scheduleLoop();
    this.heartbeatTimer = setInterval(() => this.heartbeat(), this.heartbeatMs);
    return this.port();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    if (this.loopTimer) clearTimeout(this.loopTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.loopTimer = null;
    this.heartbeatTimer = null;
    for (const c of this.sockets) c.ws.terminate();
    this.sockets.clear();
    this.players.clear();
    this.matches.clear();
    const wss = this.wss;
    this.wss = null;
    if (wss) await new Promise<void>((resolve) => wss.close(() => resolve()));
    this.http.off('request', this.onHttpRequest);
    if (this.ownsServer && this.http.listening) {
      this.http.closeAllConnections?.();
      await new Promise<void>((resolve) => this.http.close(() => resolve()));
    }
  }

  /** Current stats, also served by GET /health. */
  health(): { ok: boolean; players: number; lobbies: number; matches: number } {
    let lobbyCount = 0;
    try {
      lobbyCount = this.lobbies.listPublic().length;
    } catch {
      lobbyCount = 0;
    }
    return { ok: this.running, players: this.players.size, lobbies: lobbyCount, matches: this.matches.size };
  }

  private port(): number {
    const addr = this.http.address() as AddressInfo | null;
    return addr?.port ?? 0;
  }

  // ---------- HTTP ----------

  private readonly onHttpRequest = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify(this.health()));
      return;
    }
    // Only answer other paths when we own the server; a host app handles its own routes.
    if (this.ownsServer) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('HoodZone server: WebSocket on /ws, status on /health\n');
    }
  };

  // ---------- Connections ----------

  private onConnection(ws: WebSocket): void {
    const conn = new Connection(ws, () => Date.now(), this.rateLimit);
    this.sockets.add(conn);
    ws.on('pong', () => { conn.missedPings = 0; });
    ws.on('message', (data, isBinary) => this.onRaw(conn, data, isBinary));
    ws.on('close', () => this.onClose(conn));
    ws.on('error', () => conn.ws.terminate());
  }

  private onRaw(conn: Connection, data: RawData, isBinary: boolean): void {
    const verdict = conn.admit();
    if (verdict === 'close') {
      conn.close(CLOSE_POLICY, 'rate limit');
      return;
    }
    if (verdict === 'drop') return;
    try {
      const raw = isBinary ? '' : Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
      const msg = parseClientMessage(raw);
      if (!msg) {
        conn.error('bad-message', 'Malformed message.');
        return;
      }
      this.handle(conn, msg);
    } catch (e) {
      const code = errorCodeOf(e);
      conn.error(code ?? 'bad-message', code ? messageOf(e) : 'Server error handling message.');
      if (!code) console.error('[hoodzone] handler error:', e);
    }
  }

  private handle(conn: Connection, msg: ClientMessage): void {
    if (msg.t === 'ping') {
      conn.send({ t: 'pong', at: msg.at, time: this.clock.now() });
      return;
    }
    if (conn.id === null) {
      if (msg.t !== 'hello') {
        conn.error('bad-hello', 'Send hello first.');
        return;
      }
      this.onHello(conn, msg);
      return;
    }
    const id = conn.id;
    const guest: Guest = { id, name: conn.name };
    switch (msg.t) {
      case 'hello':
        conn.error('bad-hello', 'Already said hello.');
        return;
      case 'quickPlay':
        if (this.inMatch(conn)) return;
        this.lobbies.quickPlay(guest, msg.mode);
        return;
      case 'createLobby':
        if (this.inMatch(conn)) return;
        this.lobbies.createLobby(guest, msg.config);
        return;
      case 'joinLobby':
        if (this.inMatch(conn)) return;
        this.lobbies.joinByCode(guest, msg.code);
        return;
      case 'listLobbies':
        conn.send({ t: 'lobbyList', lobbies: this.lobbies.listPublic() });
        return;
      case 'updateLobby':
        if (!this.lobbies.lobbyOf(id)) return conn.error('not-in-lobby', 'You are not in a lobby.');
        this.lobbies.updateConfig(id, msg.config);
        return;
      case 'startLobby':
        if (!this.lobbies.lobbyOf(id)) return conn.error('not-in-lobby', 'You are not in a lobby.');
        this.lobbies.start(id);
        return;
      case 'leaveLobby':
        if (!this.lobbies.lobbyOf(id)) return conn.error('not-in-lobby', 'You are not in a lobby.');
        this.lobbies.leave(id);
        return;
      case 'input': {
        const live = conn.matchId ? this.matches.get(conn.matchId) : undefined;
        if (live && !live.match.finished && msg.inputs.length > 0) live.match.pushInputs(id, msg.inputs);
        return;
      }
      case 'leaveMatch':
        this.leaveMatch(conn);
        return;
    }
  }

  private onHello(conn: Connection, msg: Extract<ClientMessage, { t: 'hello' }>): void {
    if (msg.v !== PROTOCOL_VERSION) {
      conn.error('version', `Protocol version ${msg.v} is not supported; this server speaks ${PROTOCOL_VERSION}. Reload the page.`);
      return;
    }
    const checked = validateHello(msg);
    if (!checked) {
      conn.error('bad-hello', 'Invalid player id or callsign (3–16 letters, digits, space, _ or -).');
      return;
    }
    const id = checked.id;
    const previous = this.players.get(id);
    if (previous && previous !== conn) {
      // Same guest opened a new tab or reconnected: the newer socket wins.
      previous.replaced = true;
      this.leaveMatch(previous);
      previous.close(4000, 'replaced by a newer connection');
    }
    const taken = new Set<string>();
    for (const [otherId, other] of this.players) if (otherId !== id) taken.add(other.name);
    conn.id = id;
    conn.name = uniqueName(checked.name, taken);
    this.players.set(id, conn);
    conn.send({ t: 'welcome', id, name: conn.name, time: this.clock.now() });
    // A reconnecting guest still in a lobby sees it again.
    const lobby = this.lobbies.lobbyOf(id);
    if (lobby) conn.send({ t: 'lobby', lobby });
  }

  private onClose(conn: Connection): void {
    this.sockets.delete(conn);
    if (conn.id === null || conn.replaced) return;
    if (this.players.get(conn.id) !== conn) return;
    this.players.delete(conn.id);
    this.leaveMatch(conn);
    try {
      if (this.lobbies.lobbyOf(conn.id)) this.lobbies.leave(conn.id);
    } catch (e) {
      console.error('[hoodzone] lobby leave on close failed:', e);
    }
  }

  private inMatch(conn: Connection): boolean {
    const live = conn.matchId ? this.matches.get(conn.matchId) : undefined;
    if (live && !live.match.finished) {
      conn.error('in-match', 'Leave your current match first.');
      return true;
    }
    // A finished match (still lingering) doesn't block Play Again: detach from it.
    if (live && conn.id !== null) live.humans.delete(conn.id);
    conn.matchId = null;
    return false;
  }

  private leaveMatch(conn: Connection): void {
    const matchId = conn.matchId;
    conn.matchId = null;
    if (!matchId || conn.id === null) return;
    const live = this.matches.get(matchId);
    if (!live) return;
    live.humans.delete(conn.id);
    if (!live.match.finished) {
      try {
        live.match.disconnect(conn.id);
      } catch (e) {
        console.error('[hoodzone] match.disconnect failed:', e);
      }
    }
  }

  // ---------- Lobby events ----------

  private onLobbyChanged(view: LobbyView): void {
    for (const m of view.members) this.players.get(m.id)?.send({ t: 'lobby', lobby: view });
  }

  private launch(plan: LaunchPlan): void {
    const matchId = `m${Date.now().toString(36)}${(++this.matchCounter).toString(36)}`;
    const players: MatchPlayerSpec[] = [
      ...plan.humans.map((h) => ({ id: h.id, name: h.name, team: h.team, bot: false })),
      ...plan.bots.map((b) => ({ id: b.id, name: b.name, team: b.team, bot: true })),
    ];
    if (!this.matchFactory || !this.botFactory) throw new Error('GameServer not started');
    const match = this.matchFactory({
      matchId,
      config: plan.config,
      players,
      seed: (Math.random() * 0x7fffffff) >>> 0,
      clock: this.clock,
      createBot: this.botFactory,
    });
    const live: LiveMatch = { match, humans: new Set(), endedAt: null };
    this.matches.set(match.id, live);
    for (const h of plan.humans) {
      const conn = this.players.get(h.id);
      if (!conn) {
        match.disconnect(h.id);
        continue;
      }
      // A stale match reference (e.g. a finished match still lingering) is replaced.
      if (conn.matchId && conn.matchId !== match.id) this.leaveMatch(conn);
      conn.matchId = match.id;
      live.humans.add(h.id);
      conn.send({ t: 'matchStart', start: match.startFor(h.id) });
    }
  }

  // ---------- Match loop ----------

  private scheduleLoop(): void {
    if (!this.running) return;
    const delay = Math.max(0, this.nextTickAt - Date.now());
    this.loopTimer = setTimeout(() => this.runLoop(), delay);
  }

  private runLoop(): void {
    if (!this.running) return;
    const now = Date.now();
    let steps = 0;
    while (now >= this.nextTickAt && steps < MAX_CATCH_UP_TICKS) {
      this.tickOnce();
      this.nextTickAt += TICK_MS;
      steps++;
    }
    // Too far behind (stall, debugger, overloaded host): drop the backlog instead of spiralling.
    if (now >= this.nextTickAt) this.nextTickAt = now + TICK_MS;
    this.scheduleLoop();
  }

  private tickOnce(): void {
    this.ticks++;
    if (this.ticks % TICK_RATE === 0) {
      try {
        this.lobbies.tick();
      } catch (e) {
        console.error('[hoodzone] lobby tick failed:', e);
      }
    }
    const wallNow = Date.now();
    for (const [id, live] of this.matches) {
      if (live.endedAt !== null) {
        if (wallNow - live.endedAt >= this.matchLingerMs) this.dropMatch(id, live);
        continue;
      }
      try {
        this.stepMatch(live, wallNow);
      } catch (e) {
        console.error(`[hoodzone] match ${id} step failed; ending it:`, e);
        live.endedAt = wallNow;
      }
    }
  }

  private stepMatch(live: LiveMatch, wallNow: number): void {
    const out = live.match.step();
    for (const { playerId, snap } of out.snapshots) {
      const conn = this.players.get(playerId);
      if (conn && conn.matchId === live.match.id) conn.send({ t: 'snapshot', snap });
    }
    if (out.results) {
      for (const { playerId, result } of out.results) {
        const conn = this.players.get(playerId);
        if (conn && conn.matchId === live.match.id) conn.send({ t: 'matchEnd', result });
      }
      live.endedAt = wallNow;
    } else if (live.match.finished) {
      live.endedAt = wallNow;
    }
  }

  private dropMatch(id: string, live: LiveMatch): void {
    this.matches.delete(id);
    for (const pid of live.humans) {
      const conn = this.players.get(pid);
      if (conn && conn.matchId === id) conn.matchId = null;
    }
  }

  // ---------- Heartbeat ----------

  private heartbeat(): void {
    for (const conn of this.sockets) {
      if (conn.missedPings >= 2) {
        conn.ws.terminate();
        continue;
      }
      conn.missedPings++;
      try {
        conn.ws.ping();
      } catch {
        conn.ws.terminate();
      }
    }
  }
}
