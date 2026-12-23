import { describe, expect, it } from 'vitest';
import { canExitToHall, hallExitReason, type HallExitState } from '../client/src/game/hallExit';
import { hallRoomFromReturn, quickPlayForHall } from '../client/src/net/hallQueue';
const state = (patch: Partial<HallExitState>): HallExitState => ({ online: true, mode: 'solo', eliminated: false, inGulag: false, ...patch });
describe('return to VibeGame hall', () => {
  it('allows practice and independent Solo play', () => {
    expect(canExitToHall(state({ online: false }))).toBe(true);
    expect(canExitToHall(state({}))).toBe(true);
  });
  it('blocks live Duos and unknown online modes', () => {
    expect(canExitToHall(state({ mode: 'duos' }))).toBe(false);
    expect(canExitToHall(state({ mode: null }))).toBe(false);
  });
  it('allows a fully eliminated squad to leave without changing the ongoing match', () => {
    expect(canExitToHall(state({ mode: 'duos', eliminated: true }))).toBe(true);
  });
  it('protects queued, active and result-stage Gulag rounds even in Solo', () => {
    expect(canExitToHall(state({ inGulag: true }))).toBe(false);
    expect(canExitToHall(state({ inGulag: true, eliminated: true }))).toBe(false);
    expect(hallExitReason(state({ inGulag: true }))).toContain('Gulag');
  });
  it('explains a blocked team exit and clears the note when leaving becomes safe', () => {
    expect(hallExitReason(state({ mode: 'duos' }))).toContain('teammate');
    expect(hallExitReason(state({}))).toBe('');
  });
});

describe('automatic matchmaking from the existing hall portal link', () => {
  const hall = 'https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/';
  it('recognizes public and private hall return links', () => {
    expect(hallRoomFromReturn(hall + '?room=PUBLIC&resume=1')).toBe('PUBLIC');
    expect(hallRoomFromReturn(hall + '?room=ABC234&resume=1')).toBe('ABC234');
    expect(quickPlayForHall('solo', 'ABC234')).toEqual({ t: 'quickPlay', mode: 'solo', hallRoom: 'ABC234' });
    expect(quickPlayForHall('duos', 'PUBLIC')).toEqual({ t: 'quickPlay', mode: 'duos', hallRoom: 'PUBLIC' });
  });
  it('leaves direct game visits and unrelated/malformed return links on the normal menu', () => {
    for (const url of [null, '', 'broken', hall, hall + '?room=ABC234', hall + '?room=bad&resume=1',
      hall + '?room=abc234&resume=1', hall + 'other?room=ABC234&resume=1',
      'https://example.com/?room=ABC234&resume=1', 'https://vibegame-skygarden-lobby.hzhou8.chatgpt.site.example.com/?room=ABC234&resume=1',
      'http://vibegame-skygarden-lobby.hzhou8.chatgpt.site/?room=ABC234&resume=1']) {
      expect(hallRoomFromReturn(url)).toBeNull();
    }
    expect(quickPlayForHall('solo', null)).toEqual({ t: 'quickPlay', mode: 'solo' });
  });
});
