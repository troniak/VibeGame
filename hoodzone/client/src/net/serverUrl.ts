/** Where the client's WebSocket connects. Pure: pass window.location (or a test object). */
import { DEFAULT_PORT } from '../../../shared/src/protocol';

export interface LocationLike { protocol: string; host: string; hostname: string; search: string }

/** Vite dev server port; it proxies /ws to the game server. */
export const DEV_PORT = 5180;

export function resolveServerUrl(loc: LocationLike): string {
  const override = new URLSearchParams(loc.search).get('server');
  if (override && /^wss?:\/\/[^\s/]+/i.test(override)) return override;
  const secure = loc.protocol === 'https:';
  if (loc.host.endsWith(`:${DEV_PORT}`)) return `${secure ? 'wss' : 'ws'}://${loc.host}/ws`;
  if (secure) return `wss://${loc.host}/ws`;
  const hostname = loc.hostname.includes(':') && !loc.hostname.startsWith('[') ? `[${loc.hostname}]` : loc.hostname;
  return `ws://${hostname || 'localhost'}:${DEFAULT_PORT}/ws`;
}
