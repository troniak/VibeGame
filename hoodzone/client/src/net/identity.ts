/**
 * Guest identity, persisted in localStorage 'hoodzone.identity' as { id, callsign }.
 * No DOM rendering; Storage is injectable for tests.
 */
import { CALLSIGN_RE, PLAYER_ID_RE } from '../../../shared/src/protocol';

export interface Identity { id: string; callsign: string }

export const IDENTITY_KEY = 'hoodzone.identity';
const ID_LENGTH = 24;
const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Original callsign words (6–8 letters so word + 2 digits always fits CALLSIGN_RE). */
const CALLSIGN_WORDS = [
  'Kestrel', 'Heron', 'Osprey', 'Plover', 'Curlew', 'Marten', 'Badger', 'Lynx', 'Otter', 'Bramble',
  'Thistle', 'Cinder', 'Flint', 'Ember', 'Granite', 'Harbor', 'Drift', 'Squall', 'Breaker', 'Tidewalk',
  'Juniper', 'Larch', 'Sorrel', 'Quarry', 'Rook', 'Wren', 'Sparrow', 'Gannet', 'Pike', 'Comet',
];

/**
 * In-memory fallback for when storage is missing or refuses reads/writes (privacy mode, quota, blocked
 * storage), kept per Storage so the same page keeps one id instead of minting a new one on every load.
 */
let memoryIdentity: Identity | null = null;
const memoryByStorage = new WeakMap<Storage, Identity>();
const unsavedStorage = new WeakSet<Storage>();

function remembered(storage: Storage | undefined): Identity | null {
  return storage ? memoryByStorage.get(storage) ?? null : memoryIdentity;
}

function defaultStorage(): Storage | undefined {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage;
  } catch {
    return undefined;
  }
}

function randomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function generateId(): string {
  // 64-char alphabet: a byte & 63 is uniform.
  let out = '';
  for (const b of randomBytes(ID_LENGTH)) out += ID_ALPHABET[b & 63];
  return out;
}

export function randomCallsign(): string {
  const [a, b, c] = randomBytes(3);
  const word = CALLSIGN_WORDS[((a << 8) | b) % CALLSIGN_WORDS.length];
  return `${word}${10 + (c % 90)}`;
}

export function isValidCallsign(name: string): boolean {
  return typeof name === 'string' && CALLSIGN_RE.test(name) && name.trim() === name;
}

/** Error text for a (trimmed) callsign, or null if it is fine. */
export function callsignError(name: string): string | null {
  if (name.length < 3) return 'Callsign must be at least 3 characters.';
  if (name.length > 16) return 'Callsign must be at most 16 characters.';
  if (!CALLSIGN_RE.test(name)) return 'Use letters, digits, spaces, _ or - only.';
  return null;
}

function parseStored(raw: string | null): Identity | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object') return null;
    const { id, callsign } = v as Record<string, unknown>;
    if (typeof id !== 'string' || !PLAYER_ID_RE.test(id)) return null;
    if (typeof callsign !== 'string' || !isValidCallsign(callsign)) return null;
    return { id, callsign };
  } catch {
    return null;
  }
}

function write(storage: Storage | undefined, identity: Identity): void {
  if (storage) memoryByStorage.set(storage, identity);
  else memoryIdentity = identity;
  try {
    storage?.setItem(IDENTITY_KEY, JSON.stringify(identity));
    if (storage) unsavedStorage.delete(storage);
  } catch {
    // Quota / privacy mode: the in-memory copy lasts for this page.
    if (storage) unsavedStorage.add(storage);
  }
}

/** Loads the stored guest identity, creating (and saving) a fresh one if missing or invalid. */
export function loadIdentity(storage: Storage | undefined = defaultStorage()): Identity {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(IDENTITY_KEY) ?? null;
  } catch {
    raw = null;
  }
  const pending = remembered(storage);
  if (storage && unsavedStorage.has(storage) && pending) return { ...pending };
  const stored = parseStored(raw);
  if (stored) return stored;
  // Storage unavailable or not holding what we wrote: reuse this page's identity.
  const memo = remembered(storage);
  if (memo && raw === null) return { ...memo };
  // Keep a valid id even if only the callsign was bad.
  let id: string | null = null;
  try {
    const v = raw ? (JSON.parse(raw) as { id?: unknown }) : null;
    if (v && typeof v.id === 'string' && PLAYER_ID_RE.test(v.id)) id = v.id;
  } catch {
    id = null;
  }
  const identity: Identity = { id: id ?? generateId(), callsign: randomCallsign() };
  write(storage, identity);
  return identity;
}

/** Trims and validates the callsign, saving it if valid. Returns the error text, or null on success. */
export function saveCallsign(name: string, storage: Storage | undefined = defaultStorage()): string | null {
  const trimmed = (typeof name === 'string' ? name : '').trim();
  const err = callsignError(trimmed);
  if (err) return err;
  const current = loadIdentity(storage);
  write(storage, { id: current.id, callsign: trimmed });
  return null;
}
