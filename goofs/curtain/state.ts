/**
 * Threshold and direction are the streamer's, set from the panel; this bundle holds no constant.
 * `viewers` is the raw polled count; the comparison happens in `logic.ts`.
 */
export interface State {
  /** True when the curtain is down — the count is on the wrong side of the threshold. */
  covered: boolean;
  /** The last count the goof saw, for the view's caption. `null` before the first poll / offline. */
  viewers: number | null;
}

export const initialState: State = {
  covered: false,
  viewers: null,
};
