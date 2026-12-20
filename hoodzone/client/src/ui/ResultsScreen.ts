/** End-of-match screen: placement, kills, the winning squad, and the way back. */
import type { MatchResult, Mode } from '../../../shared/src/protocol';
import { el } from './settings';

export interface ResultsOptions {
  onLobby(): void;
  onPractice(): void;
  /** Teams (squads in Duos, players in Solo) that started the match, for "#3 of 12 teams". */
  teams?: number;
  mode?: Mode;
  /** Names of the receiving player's own team, to say "You won" rather than list yourself. */
  selfName?: string;
}

/** "#3 of 12 teams", "#3 of 12 players" (Solo), or "#3" when the count is unknown. */
export function placementText(placement: number, teams?: number, mode?: Mode): string {
  const p = Math.max(1, Math.round(placement));
  if (!teams || teams < p) return `#${p}`;
  const unit = mode === 'solo' ? (teams === 1 ? 'player' : 'players') : (teams === 1 ? 'team' : 'teams');
  return `#${p} of ${teams} ${unit}`;
}

/** Headline for a placement. */
export function resultTitle(placement: number): string {
  if (placement <= 1) return 'You own the block';
  if (placement <= 3) return 'So close';
  if (placement <= 10) return 'Top ten finish';
  return 'Eliminated';
}

export class ResultsScreen {
  private readonly el: HTMLElement;
  private readonly card: HTMLElement;

  constructor(root: HTMLElement) {
    this.el = el('div', 'hz-start hz-results');
    this.el.id = 'hz-results';
    this.el.hidden = true;
    this.card = el('div', 'hz-panel hz-card hz-results-card');
    this.el.append(this.card);
    this.el.addEventListener('mousedown', e => e.stopPropagation());
    root.append(this.el);
  }

  get isVisible(): boolean {
    return !this.el.hidden;
  }

  show(result: MatchResult, opts: ResultsOptions): void {
    const win = result.placement <= 1;
    this.el.classList.toggle('is-win', win);
    const c = this.card;
    c.replaceChildren();
    c.append(el('span', 'hz-results-tag', win ? 'Winner · Kestrel Isle' : 'Match over · Kestrel Isle'));

    const place = el('div', 'hz-results-place', `#${Math.max(1, Math.round(result.placement))}`);
    const full = placementText(result.placement, opts.teams, opts.mode);
    const of = full.indexOf(' of ');
    if (of >= 0) place.append(el('small', '', full.slice(of + 1)));
    c.append(place, el('h2', 'hz-results-title', resultTitle(result.placement)));

    const stats = el('div', 'hz-results-stats');
    const stat = (v: string, label: string) => {
      const box = el('div', 'hz-stat');
      box.append(el('span', 'hz-stat-value', v), el('span', 'hz-stat-label', label));
      stats.append(box);
    };
    stat(String(result.kills), result.kills === 1 ? 'Kill' : 'Kills');
    stat(`#${Math.max(1, Math.round(result.placement))}`, 'Place');
    c.append(stats);

    const names = result.winnerNames.length ? result.winnerNames : [];
    const winners = el('div', 'hz-results-winners');
    if (names.length) {
      winners.append(win ? 'Winning squad: ' : `Winner${names.length > 1 ? 's' : ''}: `);
      names.forEach((n, i) => {
        if (i) winners.append(', ');
        winners.append(el('b', '', n === opts.selfName ? `${n} (you)` : n));
      });
    } else {
      winners.append('No one survived the storm.');
    }
    c.append(winners);

    const actions = el('div', 'hz-results-actions');
    const lobby = el('button', 'hz-btn hz-btn-primary', 'Back to lobby');
    lobby.type = 'button';
    lobby.addEventListener('click', () => { this.hide(); opts.onLobby(); });
    const practice = el('button', 'hz-btn', 'Practice');
    practice.type = 'button';
    practice.addEventListener('click', () => { this.hide(); opts.onPractice(); });
    actions.append(lobby, practice);
    c.append(actions);

    this.el.hidden = false;
    lobby.focus();
  }

  hide(): void {
    this.el.hidden = true;
  }

  dispose(): void {
    this.el.remove();
  }
}
