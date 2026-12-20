import { CALLSIGN_RE, PLAYER_ID_RE, PROTOCOL_VERSION } from '../../../shared/src/protocol';

const MAX_NAME = 16;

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
