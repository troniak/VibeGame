/** Text shown to a bleeding-out player and to the teammate next to them. */
import { describe, expect, it } from 'vitest';
import { downedHint, revivePrompt } from '../client/src/game/NetGameSession';

const v = { medkits: 1, channel: null, selfReviveUsed: false, revivedBy: null };

describe('downed HUD text', () => {
  it('offers the self-medkit only while it can be tried', () => {
    expect(downedHint(v, false)).toMatch(/Press H.*10% chance/);
    expect(downedHint({ ...v, medkits: 0 }, false)).not.toMatch(/Press H/);
    expect(downedHint({ ...v, selfReviveUsed: true }, false)).not.toMatch(/Press H/);
  });
  it('mentions a teammate only when one is up', () => {
    expect(downedHint(v, true)).toMatch(/teammate/);
    expect(downedHint(v, false)).not.toMatch(/teammate/);
    expect(downedHint({ ...v, revivedBy: 'm' }, true)).toMatch(/with you/);
  });
  it('the partner is offered the medkit when carrying one', () => {
    expect(revivePrompt('Hawk', 0)).toBe('[Hold F] Revive Hawk');
    expect(revivePrompt('Hawk', 1)).toMatch(/\[H\] Use medkit/);
  });
});
