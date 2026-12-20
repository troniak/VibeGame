import { describe, expect, it } from 'vitest';
import { LockFlow } from '../client/src/game/lockflow';

/** Drive a flow into a given screen through the real transitions. */
function flowAt(screen: 'start' | 'paused' | 'map'): LockFlow {
  const f = new LockFlow();
  if (screen === 'start') return f;
  f.resume();
  f.locked();
  if (screen === 'paused') f.unlocked();
  else f.openMap();
  return f;
}

describe('LockFlow', () => {
  it('starts on the start screen and plays once the pointer locks', () => {
    const f = new LockFlow();
    expect(f.state).toBe('start');
    expect(f.resume()).toEqual({ kind: 'request' });
    expect(f.state).toBe('start');
    expect(f.pending).toBe('start');
    expect(f.locked()).toEqual({ kind: 'play' });
    expect(f.state).toBe('playing');
    expect(f.pending).toBeNull();
  });

  for (const screen of ['start', 'paused', 'map'] as const) {
    it(`restores the ${screen} screen when the lock request fails (pointerlockerror)`, () => {
      const f = flowAt(screen);
      f.resume();
      expect(f.lockFailed()).toEqual({ kind: 'restore', screen });
      expect(f.state).toBe(screen);
      expect(f.pending).toBeNull();
    });

    it(`restores the ${screen} screen on a rejected promise or timeout for the current request`, () => {
      const f = flowAt(screen);
      f.resume();
      expect(f.lockFailed(f.currentRequest)).toEqual({ kind: 'restore', screen });
    });

    it(`can retry from the restored ${screen} screen and then play`, () => {
      const f = flowAt(screen);
      f.resume();
      f.lockFailed();
      expect(f.resume()).toEqual({ kind: 'request' });
      expect(f.locked()).toEqual({ kind: 'play' });
      expect(f.state).toBe('playing');
    });
  }

  it('does not restore twice when both the promise and pointerlockerror report one failure', () => {
    const f = flowAt('paused');
    f.resume();
    const id = f.currentRequest;
    expect(f.lockFailed()).toEqual({ kind: 'restore', screen: 'paused' });
    expect(f.lockFailed(id)).toEqual({ kind: 'none' });
    expect(f.lockFailed()).toEqual({ kind: 'none' });
  });

  it('ignores failures and timeouts of an older request once a newer one is pending', () => {
    const f = flowAt('paused');
    f.resume();
    const first = f.currentRequest;
    f.canvasClick();
    expect(f.lockFailed(first)).toEqual({ kind: 'none' });
    expect(f.pending).toBe('paused');
  });

  it('ignores a late timeout after the lock arrived', () => {
    const f = new LockFlow();
    f.resume();
    const id = f.currentRequest;
    f.locked();
    expect(f.lockFailed(id + 1)).toEqual({ kind: 'none' });
    expect(f.state).toBe('playing');
  });

  it('keeps the original screen when Resume is clicked twice', () => {
    const f = flowAt('map');
    f.resume();
    f.resume();
    expect(f.lockFailed()).toEqual({ kind: 'restore', screen: 'map' });
  });

  it('retries on a canvas click only while a request is pending', () => {
    const f = new LockFlow();
    expect(f.canvasClick()).toEqual({ kind: 'none' });
    f.resume();
    expect(f.canvasClick()).toEqual({ kind: 'request' });
    f.locked();
    expect(f.canvasClick()).toEqual({ kind: 'none' });
  });

  it('Esc while waiting gives up and restores the screen', () => {
    const f = flowAt('start');
    expect(f.cancelPending()).toEqual({ kind: 'none' });
    f.resume();
    expect(f.cancelPending()).toEqual({ kind: 'restore', screen: 'start' });
  });

  it('losing the lock while playing pauses exactly once', () => {
    const f = flowAt('start');
    f.resume();
    f.locked();
    expect(f.unlocked()).toEqual({ kind: 'pause' });
    expect(f.state).toBe('paused');
    expect(f.unlocked()).toEqual({ kind: 'none' });
  });

  it('pointerlockerror while playing pauses', () => {
    const f = new LockFlow();
    f.resume();
    f.locked();
    expect(f.lockFailed()).toEqual({ kind: 'pause' });
  });

  it('opening the map releases the pointer without opening the pause menu', () => {
    const f = flowAt('start');
    f.resume();
    f.locked();
    expect(f.openMap()).toBe(true);
    expect(f.unlocked()).toEqual({ kind: 'none' });
    expect(f.state).toBe('map');
    expect(f.pause()).toEqual({ kind: 'pause' });
    expect(f.state).toBe('paused');
  });

  it('the map cannot open outside play and the start screen cannot pause', () => {
    const f = new LockFlow();
    expect(f.openMap()).toBe(false);
    expect(f.pause()).toEqual({ kind: 'none' });
    expect(f.state).toBe('start');
  });

  it('reset (online match ended) returns to start and ignores the old request', () => {
    const f = new LockFlow();
    f.resume();
    f.locked();
    expect(f.unlocked()).toEqual({ kind: 'pause' });
    f.resume();
    const stale = f.currentRequest;
    f.reset();
    expect(f.state).toBe('start');
    expect(f.pending).toBeNull();
    expect(f.lockFailed(stale)).toEqual({ kind: 'none' });
    expect(f.unlocked()).toEqual({ kind: 'none' });
    // A later Play from the start screen works as usual.
    expect(f.resume()).toEqual({ kind: 'request' });
    expect(f.locked()).toEqual({ kind: 'play' });
  });
});
