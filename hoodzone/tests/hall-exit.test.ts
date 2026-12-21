import { describe, expect, it } from 'vitest';
import { canExitToHall, hallExitReason, type HallExitState } from '../client/src/game/hallExit';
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
