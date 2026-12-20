/** End-of-match screen: placement, kills, the winning squad, and the way back. */
import type { MatchResult, Mode } from '../../../shared/src/protocol';
import { el } from './settings';

export interface ResultsOptions {
  onLobby(): void;
  onPractice(): void;
  /** Teams (squads in Duos, players in Solo) that started the match, for "#3 of 12 teams". */
  teams?: number;
  mode?: Mode;
  /** The receiving player's name, to mark "(you)" in the winners list (fallback when selfId is unknown). */
  selfName?: string;
  /** The receiving player's id; matched against MatchResult.winners (names need not be unique). */
  selfId?: string;
  /** Eliminated while the match goes on: the placement is provisional and there are no winners yet. */
  provisional?: boolean;
}

/** "#3 of 12 teams", "#3 of 12 players" (Solo), or "#3" when the count is unknown. */
export function placementText(placement: number, teams?: number, mode?: Mode): string {
  const p = Math.max(1, Math.round(placement));
  if (!teams || teams < p) return `#${p}`;
  const unit = mode === 'solo' ? (teams === 1 ? 'player' : 'players') : (teams === 1 ? 'team' : 'teams');
  return `#${p} of ${teams} ${unit}`;
}

/** Lead-in for the winners list: "Winning squad: " in Duos, "Winner: " otherwise. */
export function winnersLabel(count: number, win: boolean, mode?: Mode): string {
  if (mode === 'duos' || (mode === undefined && win && count > 1)) return 'Winning squad: ';
  return count > 1 ? 'Winners: ' : 'Winner: ';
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
    const aborted = result.aborted === true;
    const win = !aborted && result.placement <= 1;
    this.el.classList.toggle('is-win', win);
    const c = this.card;
    c.replaceChildren();
    c.append(el('span', 'hz-results-tag', win ? 'Winner · Kestrel Isle' : aborted ? 'Match ended · Kestrel Isle' : opts.provisional ? 'Eliminated · Kestrel Isle' : 'Match over · Kestrel Isle'));

    const place = el('div', 'hz-results-place', `#${Math.max(1, Math.round(result.placement))}`);
    const full = placementText(result.placement, opts.teams, opts.mode);
    const of = full.indexOf(' of ');
    if (of >= 0) place.append(el('small', '', full.slice(of + 1)));
    if (aborted) c.append(el('h2', 'hz-results-title', 'Match ended by a server error'));
    else c.append(place, el('h2', 'hz-results-title', resultTitle(result.placement)));

    const stats = el('div', 'hz-results-stats');
    const stat = (v: string, label: string) => {
      const box = el('div', 'hz-stat');
      box.append(el('span', 'hz-stat-value', v), el('span', 'hz-stat-label', label));
      stats.append(box);
    };
    stat(String(result.kills), result.kills === 1 ? 'Kill' : 'Kills');
    if (!aborted) stat(`#${Math.max(1, Math.round(result.placement))}`, 'Place');
    c.append(stats);

    const names = result.winnerNames;
    const winners = el('div', 'hz-results-winners');
    if (aborted) {
      winners.append('The server hit a problem and stopped this match. Sorry about that.');
    } else if (opts.provisional) {
      winners.append('You are out, but the match goes on. Winners are announced when it ends.');
    } else if (names.length) {
      winners.append(winnersLabel(names.length, win, opts.mode));
      names.forEach((n, i) => {
        if (i) winners.append(', ');
        const you = opts.selfId !== undefined ? result.winners[i] === opts.selfId : n === opts.selfName;
        winners.append(el('b', '', you ? `${n} (you)` : n));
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
