import { HALL_ROOM_RE, type ClientMessage, type Mode } from '../../../shared/src/protocol';

/** Recognize the existing portal return link; unrelated return destinations never auto-queue. */
export function hallRoomFromReturn(returnUrl: string | null): string | null {
  if (!returnUrl) return null;
  try {
    const url = new URL(returnUrl);
    if (url.origin !== 'https://vibegame-skygarden-lobby.hzhou8.chatgpt.site' || url.pathname !== '/' ||
        url.searchParams.get('resume') !== '1') return null;
    const room = url.searchParams.get('room');
    return room !== null && HALL_ROOM_RE.test(room) ? room : null;
  } catch {
    return null;
  }
}

export function quickPlayForHall(mode: Mode, hallRoom: string | null): Extract<ClientMessage, { t: 'quickPlay' }> {
  return { t: 'quickPlay', mode, ...(hallRoom === null ? {} : { hallRoom }) };
}
