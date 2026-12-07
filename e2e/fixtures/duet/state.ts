/** Not a contract goof: seeded only by the browser harness, never by `goofs/`. */
export interface State {
  /** What each speaker last said, purely so the overlay can caption it. */
  alpha: string | null;
  bravo: string | null;
}

export const initialState: State = {
  alpha: null,
  bravo: null,
};
