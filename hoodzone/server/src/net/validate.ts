/**
 * Strict structural validation of client → server messages. Anything that does not match a ClientMessage
 * variant exactly (types, finite numbers, bounded sizes) is rejected with null. Valid messages are returned
 * as fresh objects holding only the known fields, so handlers never see extra keys.
 */
import { BTN, CALLSIGN_RE, HALL_ROOM_RE, LOBBY_SIZES, type ClientMessage, type LobbyConfig, type Mode, type PlayerInput, type SpectateView } from '../../../shared/src/protocol';
import type { StormSpeed } from '../../../shared/src/rules';

/** Largest accepted raw message (bytes of the UTF-16 string length; JSON from clients is ASCII in practice). */
export const MAX_MESSAGE_BYTES = 16 * 1024;
/** Most inputs accepted in one 'input' message. */
export const MAX_INPUT_BATCH = 30;
/** Every BTN bit set. */
export const BTN_MASK = Object.values(BTN).reduce((m, b) => m | b, 0);

const MAX_ID_LEN = 64;
const MAX_NAME_LEN = 32;
const MAX_CODE_LEN = 16;
/** Look angles are absolute radians; anything beyond this is garbage, not a real view. */
const MAX_ANGLE = 1000;
/** Spectator camera positions, world metres (the match clamps them to the island). */
const MAX_COORD = 100_000;
const MAX_SAFE_SEQ = Number.MAX_SAFE_INTEGER;

const MODES: readonly Mode[] = ['solo', 'duos'];
const STORM_SPEEDS: readonly StormSpeed[] = ['relaxed', 'normal', 'fast', 'blitz'];
const SPECTATE_VIEWS: readonly SpectateView[] = ['next', 'prev', 'free'];
const VISIBILITIES: readonly LobbyConfig['visibility'][] = ['public', 'private'];

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}
function isStr(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max;
}
function oneOf<T>(v: unknown, options: readonly T[]): v is T {
  return options.includes(v as T);
}

export function parseLobbyConfig(v: unknown): LobbyConfig | null {
  if (!isObj(v)) return null;
  const { mode, maxPlayers, bots, stormSpeed, gulag, visibility } = v;
  if (!oneOf(mode, MODES)) return null;
  if (!oneOf(maxPlayers, LOBBY_SIZES)) return null;
  if (typeof bots !== 'boolean' || typeof gulag !== 'boolean') return null;
  if (!oneOf(stormSpeed, STORM_SPEEDS)) return null;
  if (!oneOf(visibility, VISIBILITIES)) return null;
  return { mode, maxPlayers, bots, stormSpeed, gulag, visibility };
}

export function parseInput(v: unknown): PlayerInput | null {
  if (!isObj(v)) return null;
  const { seq, dt, buttons, yaw, pitch, slot, viewTick } = v;
  if (!isInt(seq, 0, MAX_SAFE_SEQ)) return null;
  if (!isFiniteNum(dt) || dt < 0 || dt > 1) return null;
  if (!isInt(buttons, 0, BTN_MASK) || (buttons & ~BTN_MASK) !== 0) return null;
  if (!isFiniteNum(yaw) || Math.abs(yaw) > MAX_ANGLE) return null;
  if (!isFiniteNum(pitch) || Math.abs(pitch) > MAX_ANGLE) return null;
  if (slot !== 0 && slot !== 1) return null;
  if (!isInt(viewTick, 0, MAX_SAFE_SEQ)) return null;
  return { seq, dt, buttons, yaw, pitch, slot, viewTick };
}

/** Parse and validate one raw client message. Returns null for anything malformed or oversized. */
export function parseClientMessage(raw: string): ClientMessage | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_MESSAGE_BYTES) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(data) || typeof data.t !== 'string') return null;
  switch (data.t) {
    case 'hello': {
      const { v, id, name } = data;
      if (!isInt(v, 0, 1_000_000)) return null;
      if (!isStr(id, MAX_ID_LEN) || !isStr(name, MAX_NAME_LEN)) return null;
      return { t: 'hello', v, id, name };
    }
    case 'ping':
      return isFiniteNum(data.at) ? { t: 'ping', at: data.at } : null;
    case 'setCallsign': {
      if (!isStr(data.name, MAX_NAME_LEN)) return null;
      const name = data.name.trim().replace(/\s+/g, ' ');
      return CALLSIGN_RE.test(name) ? { t: 'setCallsign', name } : null;
    }
    case 'setProfile':
      return typeof data.token==='string'&&/^[a-f0-9]{64}$/.test(data.token)?{t:'setProfile',token:data.token}:null;
    case 'quickPlay': {
      if (!oneOf(data.mode, MODES)) return null;
      if (data.hallRoom === undefined) return { t: 'quickPlay', mode: data.mode };
      if (!isStr(data.hallRoom, 6) || !HALL_ROOM_RE.test(data.hallRoom)) return null;
      return { t: 'quickPlay', mode: data.mode, hallRoom: data.hallRoom };
    }
    case 'createLobby':
    case 'updateLobby': {
      const config = parseLobbyConfig(data.config);
      if (!config) return null;
      return data.t === 'createLobby' ? { t: 'createLobby', config } : { t: 'updateLobby', config };
    }
    case 'joinLobby':
      return isStr(data.code, MAX_CODE_LEN) && data.code.length > 0 ? { t: 'joinLobby', code: data.code } : null;
    case 'listLobbies':
      return { t: 'listLobbies' };
    case 'startLobby':
      return { t: 'startLobby' };
    case 'leaveLobby':
      return { t: 'leaveLobby' };
    case 'spectate':
      return oneOf(data.view, SPECTATE_VIEWS) ? { t: 'spectate', view: data.view } : null;
    case 'spectateMove': {
      const { x, z } = data;
      if (!isFiniteNum(x) || !isFiniteNum(z) || Math.abs(x) > MAX_COORD || Math.abs(z) > MAX_COORD) return null;
      return { t: 'spectateMove', x, z };
    }
    case 'leaveMatch':
      return { t: 'leaveMatch' };
    case 'input': {
      const list = data.inputs;
      if (!Array.isArray(list) || list.length > MAX_INPUT_BATCH) return null;
      const inputs: PlayerInput[] = [];
      for (const item of list) {
        const input = parseInput(item);
        if (!input) return null;
        inputs.push(input);
      }
      return { t: 'input', inputs };
    }
    default:
      return null;
  }
}
