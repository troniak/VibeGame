import { createHash } from 'node:crypto';
import { CALLSIGN_RE, PLAYER_ID_RE, PROTOCOL_VERSION } from '../../../shared/src/protocol';

const MAX_NAME = 16;
/** Server-made bot ids start with this (see LobbyManager); a guest may not claim one. */
export const BOT_ID_PREFIX = 'bot-';

/**
 * Public id for a guest's secret (persistent) id: 32 hex chars, so it fits PLAYER_ID_RE and can never
 * look like a bot id. Lobby views and snapshots should carry this, never the secret, so seeing someone
 * in a lobby or match does not let you send their `hello` and take over their session.
 */
export function publicPlayerId(secretId: string): string {
  return createHash('sha256').update(`hoodzone-guest:${secretId}`).digest('hex').slice(0, 32);
}

/** Trims and collapses runs of whitespace to a single space. */
export function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/** Checks a `hello` message: protocol version, player id and callsign. Returns the cleaned identity or null. */
export function validateHello(msg: unknown): { id: string; name: string } | null {
  if (typeof msg !== 'object' || msg === null) return null;
  const m = msg as Record<string, unknown>;
  if (m.t !== 'hello' || m.v !== PROTOCOL_VERSION) return null;
  if (typeof m.id !== 'string' || !PLAYER_ID_RE.test(m.id)) return null;
  // Bot ids are predictable (bot-<lobbyId>-…); a guest claiming one would collide with a bot in the match.
  if (m.id.toLowerCase().startsWith(BOT_ID_PREFIX)) return null;
  if (typeof m.name !== 'string') return null;
  const name = cleanName(m.name);
  if (!CALLSIGN_RE.test(name)) return null;
  return { id: m.id, name };
}

/** Returns `name`, or `name#2`, `name#3`, … (base trimmed so the result stays within 16 chars) if taken. */
export function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) {
    const suffix = `#${n}`;
    const base = name.slice(0, Math.max(0, MAX_NAME - suffix.length)).trimEnd();
    const candidate = base + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}
