/** Keyboard + mouse input with pointer lock. Keys use KeyboardEvent.code; mouse buttons are 'Mouse0'..'Mouse2'. */
import type { InputApi } from '../types';

/** Keys whose browser default (scrolling, find-as-you-type, tab focus) we suppress while playing. */
const SUPPRESS = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Quote', 'Slash', 'Backspace']);

/** Largest believable mouse movement in a single event, in pixels. */
const MAX_MOUSE_EVENT_DELTA = 250;

export class Input implements InputApi {
  private held = new Set<string>();
  /** Keyboard keys physically down, independent of clear(); only a window blur forgets them. */
  private readonly physical = new Set<string>();
  private justPressed = new Set<string>();
  private mouseX = 0;
  private mouseY = 0;
  private wheel = 0;
  private isLocked = false;
  private readonly cleanup: (() => void)[] = [];

  constructor(private readonly element: HTMLElement) {
    const on = (target: Window | Document | HTMLElement, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };

    on(window, 'keydown', (e: KeyboardEvent) => {
      if (this.isLocked && (SUPPRESS.has(e.code) || e.ctrlKey)) e.preventDefault();
      this.physical.add(e.code);
      // A repeat of a key dropped by clear() (menu/map toggle) counts as held again, but is not
      // a fresh press.
      if (e.repeat) { this.held.add(e.code); return; }
      if (!this.held.has(e.code)) this.justPressed.add(e.code);
      this.held.add(e.code);
    });
    on(window, 'keyup', (e: KeyboardEvent) => { this.held.delete(e.code); this.physical.delete(e.code); });

    on(element, 'mousedown', (e: MouseEvent) => {
      // The click that requests pointer lock must not fire a weapon.
      if (!this.isLocked) return;
      e.preventDefault();
      const code = `Mouse${e.button}`;
      if (!this.held.has(code)) this.justPressed.add(code);
      this.held.add(code);
    });
    on(window, 'mouseup', (e: MouseEvent) => { this.held.delete(`Mouse${e.button}`); });
    on(element, 'contextmenu', (e: MouseEvent) => e.preventDefault());
    on(document, 'mousemove', (e: MouseEvent) => {
      if (!this.isLocked) return;
      const mx = e.movementX || 0, my = e.movementY || 0;
      // Browsers occasionally report bogus pointer-lock jumps of hundreds of pixels in one event
      // (often as +N/-N pairs). Real hand movement never gets that large in a single event.
      if (Math.abs(mx) > MAX_MOUSE_EVENT_DELTA || Math.abs(my) > MAX_MOUSE_EVENT_DELTA) return;
      this.mouseX += mx;
      this.mouseY += my;
    });
    on(element, 'wheel', (e: WheelEvent) => {
      if (!this.isLocked) return;
      e.preventDefault();
      // Normalise line/page modes to roughly pixel units.
      const scale = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      this.wheel += e.deltaY * scale;
    }, { passive: false });
    on(document, 'pointerlockchange', () => {
      this.isLocked = document.pointerLockElement === this.element;
      if (!this.isLocked) this.clear();
      // Keys still physically held when play resumes are held again (no fresh press).
      else for (const code of this.physical) this.held.add(code);
    });
    on(window, 'blur', () => { this.physical.clear(); this.clear(); });
  }

  get locked(): boolean { return this.isLocked; }

  down(code: string): boolean { return this.held.has(code); }
  pressed(code: string): boolean { return this.justPressed.has(code); }

  consumeMouse(): { dx: number; dy: number } {
    const out = { dx: this.mouseX, dy: this.mouseY };
    this.mouseX = 0;
    this.mouseY = 0;
    return out;
  }

  consumeWheel(): number {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  endFrame(): void {
    this.justPressed.clear();
    this.mouseX = 0;
    this.mouseY = 0;
    this.wheel = 0;
  }

  clear(): void {
    this.held.clear();
    this.justPressed.clear();
    this.mouseX = 0;
    this.mouseY = 0;
    this.wheel = 0;
  }

  /**
   * Ask for pointer lock. `onError` runs if the browser refuses through a rejected promise
   * (modern browsers) or a synchronous throw; older browsers that return undefined report
   * failure only through the document's `pointerlockerror` event.
   */
  requestLock(onError?: () => void): void {
    try {
      const result = this.element.requestPointerLock() as unknown;
      if (result && typeof (result as Promise<void>).catch === 'function') {
        (result as Promise<void>).catch(() => onError?.());
      }
    } catch {
      onError?.();
    }
  }

  exitLock(): void {
    if (document.pointerLockElement === this.element) document.exitPointerLock();
  }

  /** Remove all listeners (for hot reload / teardown). */
  dispose(): void {
    for (const c of this.cleanup) c();
    this.cleanup.length = 0;
  }
}
