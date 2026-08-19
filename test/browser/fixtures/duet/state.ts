/**
 * A two-speaker goof, and the only thing in the repo that voices two people at once.
 *
 * It is a *test fixture*, not a third contract goof: it is seeded only by the browser
 * harness, and it exists because M4's "two speakers voiced simultaneously animate
 * independently" has nothing in `goofs/` that could produce the condition — spotlight speaks
 * as one speaker and bingo speaks at all. The per-speaker analyser demux is real code with no
 * caller, which is exactly the shape of thing that is wrong without anyone noticing.
 */
export interface State {
  /** What each speaker last said, purely so the overlay can caption it. */
  alpha: string | null;
  bravo: string | null;
}

export const initialState: State = {
  alpha: null,
  bravo: null,
};
