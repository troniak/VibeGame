/** Title screen shown before the first drop. */
import { controlsList, el } from './settings';

export interface StartScreenOptions {
  onPlay(): void;
  returnUrl: string | null;
}

const QUICK_CONTROLS: [string, string][] = [
  ['W A S D', 'Move'],
  ['Space', 'Jump · parachute'],
  ['LMB / RMB', 'Fire / aim'],
  ['Shift', 'Sprint'],
  ['F', 'Loot'],
  ['X / H', 'Plate / medkit'],
  ['M', 'Map'],
  ['Esc', 'Menu'],
];

export class StartScreen {
  private readonly el: HTMLElement;

  constructor(root: HTMLElement, private readonly opts: StartScreenOptions) {
    this.el = el('div', 'hz-start');
    this.el.id = 'hz-start';

    const inner = el('div', 'hz-start-inner');

    const word = el('h1', 'hz-wordmark');
    word.append(el('span', 'hz-wordmark-a', 'HOOD'), el('span', 'hz-wordmark-b', 'ZONE'));
    inner.append(word);
    inner.append(el('p', 'hz-tagline', 'Drop in. Gear up. Own the block.'));
    inner.append(el('p', 'hz-subtitle', 'Phase 1 · Practice Island · Kestrel Isle'));

    const play = el('button', 'hz-btn hz-btn-primary hz-btn-play', 'Play');
    play.type = 'button';
    play.id = 'hz-play';
    play.addEventListener('click', () => this.opts.onPlay());
    inner.append(play);

    const controls = el('div', 'hz-panel hz-start-controls');
    controls.append(controlsList(QUICK_CONTROLS));
    inner.append(controls);

    if (this.opts.returnUrl !== null) {
      const back = el('a', 'hz-link-back', '← Back to game hall');
      back.href = this.opts.returnUrl;
      inner.append(back);
    }

    this.el.append(inner);
    this.el.addEventListener('mousedown', e => e.stopPropagation());
    root.append(this.el);
  }

  show(): void {
    this.el.hidden = false;
  }

  hide(): void {
    this.el.hidden = true;
  }
}
