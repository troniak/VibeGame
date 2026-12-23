import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Input } from '../client/src/game/input';
import { antialiasNote, DEFAULT_SETTINGS, loadSettings, saveSettings } from '../client/src/ui/settings';

/** Minimal DOM stand-ins: Input only needs event targets and document.pointerLockElement. */
type FakeDoc = EventTarget & { pointerLockElement: unknown; exitPointerLock(): void };
const g = globalThis as unknown as { window?: EventTarget; document?: FakeDoc };

function keyEvent(type: string, code: string, repeat = false): Event {
  return Object.assign(new Event(type), { code, repeat, ctrlKey: false });
}

describe('Input held keys across menu/map toggles', () => {
  let element: EventTarget & { requestPointerLock(): Promise<void> };
  let input: Input;
  const savedWindow = g.window, savedDocument = g.document;

  const setLocked = (locked: boolean) => {
    g.document!.pointerLockElement = locked ? element : null;
    g.document!.dispatchEvent(new Event('pointerlockchange'));
  };

  beforeEach(() => {
    g.window = new EventTarget();
    g.document = Object.assign(new EventTarget(), { pointerLockElement: null, exitPointerLock() {} });
    element = Object.assign(new EventTarget(), { requestPointerLock: () => Promise.reject(new Error('denied')) });
    input = new Input(element as unknown as HTMLElement);
  });

  afterEach(() => {
    input.dispose();
    g.window = savedWindow;
    g.document = savedDocument;
  });

  it('a key held through clear() is held again when the pointer re-locks, without a fresh press', () => {
    setLocked(true);
    g.window!.dispatchEvent(keyEvent('keydown', 'KeyW'));
    expect(input.down('KeyW')).toBe(true);
    input.endFrame();
    setLocked(false); // opening the menu / map clears input
    input.clear();
    expect(input.down('KeyW')).toBe(false);
    setLocked(true);
    expect(input.down('KeyW')).toBe(true);
    expect(input.pressed('KeyW')).toBe(false);
  });

  it('a repeat keydown re-adds a key dropped by clear()', () => {
    g.window!.dispatchEvent(keyEvent('keydown', 'ShiftLeft'));
    input.clear();
    g.window!.dispatchEvent(keyEvent('keydown', 'ShiftLeft', true));
    expect(input.down('ShiftLeft')).toBe(true);
    expect(input.pressed('ShiftLeft')).toBe(false);
  });

  it('keys released during the menu, or lost to a window blur, are not held again', () => {
    g.window!.dispatchEvent(keyEvent('keydown', 'KeyA'));
    g.window!.dispatchEvent(keyEvent('keydown', 'KeyD'));
    input.clear();
    g.window!.dispatchEvent(keyEvent('keyup', 'KeyA'));
    setLocked(true);
    expect(input.down('KeyA')).toBe(false);
    expect(input.down('KeyD')).toBe(true);
    g.window!.dispatchEvent(new Event('blur'));
    setLocked(false);
    setLocked(true);
    expect(input.down('KeyD')).toBe(false);
  });

  it('requestLock reports a rejected promise through onError', async () => {
    let failed = false;
    input.requestLock(() => { failed = true; });
    await new Promise(r => setTimeout(r, 0));
    expect(failed).toBe(true);
  });

  it('requestLock reports a synchronous throw through onError', () => {
    element.requestPointerLock = () => { throw new Error('old browser'); };
    let failed = false;
    input.requestLock(() => { failed = true; });
    expect(failed).toBe(true);
  });
});

describe('antialiasNote', () => {
  it('appears only when the chosen quality wants different MSAA than the running context', () => {
    expect(antialiasNote('medium', true)).toBeNull();
    expect(antialiasNote('high', true)).toBeNull();
    expect(antialiasNote('low', true)).toBe('Antialiasing applies after reload');
    expect(antialiasNote('low', false)).toBeNull();
    expect(antialiasNote('high', false)).toBe('Antialiasing applies after reload');
    expect(antialiasNote('low', undefined)).toBeNull();
  });
});

describe('saved settings', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('persists every control and reloads the selected values', () => {
    const entries = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => entries.set(key, value) });
    const changed = { ...DEFAULT_SETTINGS, sensitivity: 1.7, adsSensitivity: .6, fov: 93, volume: .23, invertY: true, showFps: true, quality: 'low' as const };
    expect(saveSettings(changed)).toBe(true);
    expect(loadSettings()).toEqual(changed);
  });

  it('reports blocked storage rather than claiming changes survived a reload', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('Storage blocked'); } });
    expect(saveSettings({ ...DEFAULT_SETTINGS, volume: .2 })).toBe(false);
  });
});
