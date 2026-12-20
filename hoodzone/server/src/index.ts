/**
 * HoodZone server entry: `npm run server` (or `npm run server:dev` to restart on changes).
 * PORT sets the listen port (default DEFAULT_PORT).
 */
import { DEFAULT_PORT } from '../../shared/src/protocol';
import { GameServer } from './net/GameServer';

const raw = process.env.PORT;
const port = raw !== undefined && raw !== '' ? Number(raw) : DEFAULT_PORT;
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`[hoodzone] invalid PORT "${raw}"`);
  process.exit(1);
}

const server = new GameServer({ port });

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
