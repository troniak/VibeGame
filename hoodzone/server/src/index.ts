/**
 * HoodZone server entry: `npm run server` (or `npm run server:dev` to restart on changes).
 * PORT sets the listen port (default DEFAULT_PORT).
 * Optional limits: HELLO_TIMEOUT_MS, MAX_CONNECTIONS, MAX_CONNECTIONS_PER_IP, JOIN_BURST_PER_IP,
 * JOIN_RATE_PER_IP (attempts/s) and TRUST_PROXY=1 (take the client IP from X-Forwarded-For; only behind
 * your own reverse proxy).
 */
import { DEFAULT_PORT } from '../../shared/src/protocol';
import { GameServer } from './net/GameServer';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { staticGame, verifyGameBuild } from './web';
import {ProfileBridge} from './net/ProfileBridge';

const raw = process.env.PORT;
const port = raw !== undefined && raw !== '' ? Number(raw) : DEFAULT_PORT;
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`[hoodzone] invalid PORT "${raw}"`);
  process.exit(1);
}

/** A positive number from the environment, or undefined (use the server default) when unset. */
function envNumber(name: string, integer = true): number | undefined {
  const v = process.env[name];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || (integer && !Number.isInteger(n))) {
    console.error(`[hoodzone] invalid ${name} "${v}"`);
    process.exit(1);
  }
  return n;
}

// npm start serves the Vite build and /ws together behind the host's HTTPS proxy.
// Development keeps the existing Vite + game-server setup.
const clientRoot = fileURLToPath(new URL('../../dist/', import.meta.url));
if (process.env.SERVE_CLIENT === '1') {
  try {
    await verifyGameBuild(clientRoot);
  } catch (error) {
    console.error('[hoodzone] game build is not ready:', error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
const web = process.env.SERVE_CLIENT === '1' ? http.createServer(staticGame(clientRoot)) : undefined;
const server = new GameServer({
  profileBridge:new ProfileBridge({secret:process.env.PROFILE_REPORT_HOODZONE}),
  revision: process.env.RENDER_GIT_COMMIT,
  server: web,
  port,
  helloTimeoutMs: envNumber('HELLO_TIMEOUT_MS'),
  maxConnections: envNumber('MAX_CONNECTIONS'),
  maxConnectionsPerIp: envNumber('MAX_CONNECTIONS_PER_IP'),
  joinBurstPerIp: envNumber('JOIN_BURST_PER_IP'),
  joinRatePerIp: envNumber('JOIN_RATE_PER_IP', false),
  trustProxy: /^(1|true|yes)$/i.test(process.env.TRUST_PROXY ?? ''),
});

server.start().then(
  (bound) => {
    console.log(`[hoodzone] Kestrel Isle server listening on ws://localhost:${bound}/ws (health: http://localhost:${bound}/health)`);
  },
  (e: unknown) => {
    console.error('[hoodzone] failed to start:', e);
    process.exit(1);
  },
);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) process.exit(1); // second signal: force quit
  stopping = true;
  console.log(`[hoodzone] ${signal}: shutting down`);
  const force = setTimeout(() => process.exit(1), 5000);
  force.unref();
  try {
    await server.stop();
    if (web?.listening) {
      web.closeAllConnections();
      await new Promise<void>(resolve => web.close(() => resolve()));
    }
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
