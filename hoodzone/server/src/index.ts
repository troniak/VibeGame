/**
 * HoodZone server entry: `npm run server` (or `npm run server:dev` to restart on changes).
 * PORT sets the listen port (default DEFAULT_PORT).
 * Optional limits: HELLO_TIMEOUT_MS, MAX_CONNECTIONS, MAX_CONNECTIONS_PER_IP, JOIN_BURST_PER_IP,
 * JOIN_RATE_PER_IP (attempts/s) and TRUST_PROXY=1 (take the client IP from X-Forwarded-For; only behind
 * your own reverse proxy).
 */
import { DEFAULT_PORT } from '../../shared/src/protocol';
import { GameServer } from './net/GameServer';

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

const server = new GameServer({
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
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
