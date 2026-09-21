/**
 * The death count for the streamer's run, shown live on the overlay.
 *
 * It survives stream restarts — the total from the last session is still here when they boot
 * back up — and starts at zero on a fresh instance.
 */
export interface State {
  deaths: number;
}

export const initialState: State = {
  deaths: 0,
};