/** Whether leaving now can affect a teammate or an active paired round. */
export interface HallExitState {
  online: boolean;
  mode: 'solo' | 'duos' | null;
  eliminated: boolean;
  inGulag: boolean;
}
export function canExitToHall(state: HallExitState): boolean {
  if (!state.online) return true;
  if (state.inGulag) return false;
  return state.eliminated || state.mode === 'solo';
}
export function hallExitReason(state: HallExitState): string {
  if (canExitToHall(state)) return '';
  return state.inGulag ? 'Finish the Gulag round before returning to the hall.' : 'Return after your squad is eliminated or the match ends. Your teammate still needs you.';
}
