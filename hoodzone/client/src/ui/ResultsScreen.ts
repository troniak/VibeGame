/** End-of-match screen: placement, kills, damage, survival time, the winning squad, Play Again / Return to Lobby. */
import type { ClientMessage, LobbyView, MatchResult, Mode } from '../../../shared/src/protocol';
import { el } from './settings';

export interface ResultsOptions {
  /** Queue again the same way (Quick Play of the same mode, or the same custom lobby when it still exists). */
  onPlayAgain(): void;
  /** Back to the lobby screen. */
  onLobby(): void;
  /** Provisional results: close them and go back to spectating. */
  onSpectate?(): void;
  lobbyLabel?: string;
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

/** Survival time as m:ss (whole seconds, rounded down): 0 → "0:00", 75.9 → "1:15", 3725 → "62:05". */
export function formatSurvival(seconds: number): string {
  const t = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const m = Math.floor(t / 60), sec = t % 60;
  return `${m}:${sec < 10 ? '0' : ''}${sec}`;
}

/** Damage dealt, rounded, with thousands separators: 1234.6 → "1,235". */
export function formatDamage(amount: number): string {
  const n = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** What the last lobby looked like before the match launched (for Play Again). */
export interface LastLobby { kind: LobbyView['kind']; code: string; mode: Mode }

/**
 * The message Play Again sends: Quick Play again in the same mode, or rejoin a custom lobby by its code
 * (the caller falls back to quickPlayFallback() if the code no longer works).
 */
export function playAgainMessage(last: LastLobby | null, fallbackMode: Mode = 'solo'): Extract<ClientMessage, { t: 'quickPlay' | 'joinLobby' }> {
  if (last && last.kind === 'custom' && last.code) return { t: 'joinLobby', code: last.code };
  return { t: 'quickPlay', mode: last?.mode ?? fallbackMode };
}

/** Quick Play in the mode of the lobby that could not be rejoined. */
export function quickPlayFallback(last: LastLobby | null, fallbackMode: Mode = 'solo'): Extract<ClientMessage, { t: 'quickPlay' }> {
  return { t: 'quickPlay', mode: last?.mode ?? fallbackMode };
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
    if (!aborted) stat(`#${Math.max(1, Math.round(result.placement))}`, 'Place');
    stat(String(result.kills), result.kills === 1 ? 'Kill' : 'Kills');
    stat(formatDamage(result.damageDealt ?? 0), 'Damage');
    stat(formatSurvival(result.survivalSeconds ?? 0), 'Survived');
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
    const again = el('button', 'hz-btn hz-btn-primary', 'Play again');
    again.type = 'button';
    again.id = 'hz-play-again';
    again.addEventListener('click', () => { this.hide(); opts.onPlayAgain(); });
    const lobby = el('button', 'hz-btn', opts.lobbyLabel ?? 'Return to lobby');
    lobby.type = 'button';
    lobby.id = 'hz-return-lobby';
    lobby.addEventListener('click', () => { this.hide(); opts.onLobby(); });
    actions.append(again, lobby);
    if (opts.provisional && opts.onSpectate) {
      const watch = el('button', 'hz-btn', 'Keep spectating');
      watch.type = 'button';
      watch.id = 'hz-keep-spectating';
      watch.addEventListener('click', () => { this.hide(); opts.onSpectate?.(); });
      actions.append(watch);
    }
    c.append(actions);

    this.el.hidden = false;
    again.focus();
  }

  hide(): void {
    this.el.hidden = true;
  }

  dispose(): void {
    this.el.remove();
  }
}
