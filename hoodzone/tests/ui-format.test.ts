import { describe, it, expect } from 'vitest';
import { CRAWL_SPEED, crawlRate } from '../client/src/game/character';
import { formatClock, killFeedLine, newFeedLines, stormStatus } from '../client/src/ui/Hud';
import { formatDamage, formatSurvival, placementText, playAgainMessage, quickPlayFallback, resultTitle, winnersLabel } from '../client/src/ui/ResultsScreen';
import { callsignError, cleanInviteCode, countdownText, describeConfig } from '../client/src/ui/LobbyScreen';
import { chooseClip, modelYaw } from '../client/src/game/RemotePlayers';
import { buttonsFromInput, netMoveOptions } from '../client/src/game/NetGameSession';
import { BTN, DEFAULT_LOBBY_CONFIG, DOWNED_SPEED_SCALE } from '../shared/src/protocol';

describe('formatClock', () => {
  it('formats minutes and seconds', () => {
    expect(formatClock(42)).toBe('0:42');
    expect(formatClock(90)).toBe('1:30');
    expect(formatClock(3725)).toBe('62:05');
  });
  it('rounds up and clamps', () => {
    expect(formatClock(0.2)).toBe('0:01');
    expect(formatClock(-3)).toBe('0:00');
    expect(formatClock(NaN)).toBe('0:00');
  });
});

describe('stormStatus', () => {
  it('shows circle n/8 and the phase timer', () => {
    expect(stormStatus({ circle: 0, closing: false, phaseRemaining: 90 })).toEqual({ circle: 'Circle 1/8', timer: 'Next circle 1:30' });
    expect(stormStatus({ circle: 2, closing: true, phaseRemaining: 42 })).toEqual({ circle: 'Circle 3/8', timer: 'Storm closing 0:42' });
  });
  it('reports the end of the storm', () => {
    expect(stormStatus({ circle: 7, closing: false, phaseRemaining: 0 }).timer).toBe('Final circle');
    expect(stormStatus({ circle: 99, closing: false, phaseRemaining: 0 }).circle).toBe('Circle 8/8');
  });
});

describe('kill feed', () => {
  it('builds lines', () => {
    expect(killFeedLine('Hawk', 'Moss', 'Ranger')).toBe('Hawk ⟶ Moss (Ranger)');
    expect(killFeedLine('Hawk', 'Moss', null)).toBe('Hawk ⟶ Moss');
    expect(killFeedLine(null, 'Moss', null, 'storm')).toBe('Moss lost to the storm');
    expect(killFeedLine(null, 'Moss', null, 'bleed')).toBe('Moss bled out');
  });
  it('finds new lines, honouring duplicates', () => {
    expect(newFeedLines([], ['a', 'b'])).toEqual([0, 1]);
    expect(newFeedLines(['a', 'b'], ['c', 'a', 'b'])).toEqual([0]);
    expect(newFeedLines(['a'], ['a', 'a'])).toEqual([1]);
    expect(newFeedLines(['a', 'b'], ['b'])).toEqual([]);
  });
});

describe('results', () => {
  it('formats placement', () => {
    expect(placementText(3, 12)).toBe('#3 of 12 teams');
    expect(placementText(3, 12, 'solo')).toBe('#3 of 12 players');
    expect(placementText(3)).toBe('#3');
    expect(placementText(5, 2)).toBe('#5');
  });
  it('titles', () => {
    expect(resultTitle(1)).toBe('You own the block');
    expect(resultTitle(20)).toBe('Eliminated');
  });
  it('labels the winners by mode', () => {
    expect(winnersLabel(2, true, 'duos')).toBe('Winning squad: ');
    expect(winnersLabel(2, false, 'duos')).toBe('Winning squad: ');
    expect(winnersLabel(1, true, 'solo')).toBe('Winner: ');
    expect(winnersLabel(1, false, 'solo')).toBe('Winner: ');
  });
});

describe('online key bindings', () => {
  const held = (...codes: string[]) => buttonsFromInput({ down: c => codes.includes(c) });
  it('maps plate X/4, medkit H/5, interact/revive F/E', () => {
    expect(held('KeyX')).toBe(BTN.plate);
    expect(held('Digit4')).toBe(BTN.plate);
    expect(held('KeyH')).toBe(BTN.medkit);
    expect(held('Digit5')).toBe(BTN.medkit);
    expect(held('KeyF')).toBe(BTN.interact);
    expect(held('KeyE')).toBe(BTN.interact);
  });
  it('keeps the new binds off the existing ones', () => {
    // Slots 1/2, Q, reload R, crouch C, movement and jump don't produce item/interact bits.
    const other = held('Digit1', 'Digit2', 'KeyQ', 'KeyR', 'KeyC', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'KeyM');
    expect(other & (BTN.plate | BTN.medkit | BTN.interact)).toBe(0);
    expect(other & BTN.reload).toBe(BTN.reload);
    expect(other & BTN.crouch).toBe(BTN.crouch);
  });
  it('does not crouch on Ctrl (Ctrl+W closes the tab)', () => {
    expect(held('ControlLeft')).toBe(0);
  });
});

describe('prediction move options', () => {
  it('match the server: ADS from the button, sprint allowed while reloading, slowed while channelling', () => {
    expect(netMoveOptions({ life: 'alive', channel: null }, BTN.ads)).toEqual({ ads: true, speedScale: 1, canSprint: true });
    expect(netMoveOptions({ life: 'alive', channel: null }, 0)).toEqual({ ads: false, speedScale: 1, canSprint: true });
    const ch = { kind: 'plate' as const, t: 0, total: 2, targetId: null };
    expect(netMoveOptions({ life: 'alive', channel: ch }, 0)).toEqual({ ads: false, speedScale: 0.55, canSprint: false });
    expect(netMoveOptions({ life: 'downed', channel: null }, BTN.ads)).toEqual({ ads: false, speedScale: DOWNED_SPEED_SCALE, canSprint: false });
  });
});

describe('results stats and Play Again', () => {
  it('formats survival time as m:ss, rounding down', () => {
    expect(formatSurvival(0)).toBe('0:00');
    expect(formatSurvival(75.9)).toBe('1:15');
    expect(formatSurvival(3725)).toBe('62:05');
    expect(formatSurvival(-5)).toBe('0:00');
    expect(formatSurvival(NaN)).toBe('0:00');
  });
  it('formats damage', () => {
    expect(formatDamage(0)).toBe('0');
    expect(formatDamage(87.4)).toBe('87');
    expect(formatDamage(1234.6)).toBe('1,235');
    expect(formatDamage(1234567)).toBe('1,234,567');
    expect(formatDamage(-3)).toBe('0');
  });
  it('re-queues the same way', () => {
    expect(playAgainMessage(null)).toEqual({ t: 'quickPlay', mode: 'solo' });
    expect(playAgainMessage(null, 'duos')).toEqual({ t: 'quickPlay', mode: 'duos' });
    expect(playAgainMessage({ kind: 'quickplay', code: 'ABCDEF', mode: 'duos' })).toEqual({ t: 'quickPlay', mode: 'duos' });
    expect(playAgainMessage({ kind: 'custom', code: 'K7PQ2M', mode: 'duos' })).toEqual({ t: 'joinLobby', code: 'K7PQ2M' });
    expect(quickPlayFallback({ kind: 'custom', code: 'K7PQ2M', mode: 'duos' })).toEqual({ t: 'quickPlay', mode: 'duos' });
    expect(quickPlayFallback(null, 'solo')).toEqual({ t: 'quickPlay', mode: 'solo' });
  });
});

describe('lobby helpers', () => {
  it('validates callsigns', () => {
    expect(callsignError('Hawk')).toBeNull();
    expect(callsignError('ab')).not.toBeNull();
    expect(callsignError('bad*name')).not.toBeNull();
    expect(callsignError('x'.repeat(17))).not.toBeNull();
  });
  it('cleans invite codes', () => {
    expect(cleanInviteCode('ab-c2 34xyz')).toBe('ABC234');
    expect(cleanInviteCode('o0i1')).toBe('');
  });
  it('formats the countdown and config', () => {
    expect(countdownText(22.3, true)).toBe('Launching in 23s · bots fill empty seats');
    expect(countdownText(5, false)).toBe('Launching in 5s');
    expect(describeConfig(DEFAULT_LOBBY_CONFIG)).toBe('Solo · 25 players · Normal storm · Bots on');
    expect(describeConfig({ ...DEFAULT_LOBBY_CONFIG, gulag: true })).toBe('Solo · 25 players · Normal storm · Bots on · Gulag');
  });
});

describe('remote players', () => {
  it('chooses clips from state and speed', () => {
    expect(chooseClip({ life: 'alive', crouching: false }, 0, 0)).toBe('idle');
    expect(chooseClip({ life: 'alive', crouching: false }, 4, 0)).toBe('run');
    expect(chooseClip({ life: 'alive', crouching: false }, 7, 0)).toBe('sprint');
    expect(chooseClip({ life: 'alive', crouching: true }, 2, 0)).toBe('crouch');
    expect(chooseClip({ life: 'downed', crouching: true }, 0, 0)).toBe('downed');
    expect(chooseClip({ life: 'downed', crouching: true }, 0.6, 0)).toBe('crawl');
    expect(chooseClip({ life: 'alive', crouching: false }, 0, -10)).toBe('fall');
  });
  it('crawls at the rate of the ground speed, backwards when backing up', () => {
    expect(CRAWL_SPEED).toBeCloseTo(0.6); // what the clip is authored for
    expect(crawlRate(0, -CRAWL_SPEED, 0)).toBeCloseTo(1); // yaw 0 looks along -z
    expect(crawlRate(0, CRAWL_SPEED, 0)).toBeCloseTo(-1);
    expect(crawlRate(CRAWL_SPEED / 2, 0, Math.PI / 2)).toBeCloseTo(0.5);
    expect(crawlRate(CRAWL_SPEED, 0, 0)).toBeCloseTo(1); // sideways
  });
  it('maps yaw to a +z-facing model', () => {
    // yaw 0 faces -z: rotating +z by PI gives -z.
    expect(modelYaw(0)).toBeCloseTo(Math.PI);
    // yaw PI/2 faces +x: rotation PI/2 maps +z to +x.
    expect(modelYaw(Math.PI / 2)).toBeCloseTo(Math.PI / 2);
  });
});
