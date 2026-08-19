/**
 * Bingo board — the contract test. A board of whatever the streamer writes on it; they mark
 * squares from the control panel as they happen.
 *
 * Every part of this state is a *collection*, which is the point. The first build's state
 * merge shallow-spread its way through flat scalars and would have quietly done the wrong
 * thing to an array — and with only the spotlight goof to test against, nothing would ever
 * have surfaced it.
 *
 * The board starts **empty**. Shipping 25 stock squares would be us writing the streamer's
 * board for them, and the joke on a bingo board is the entire goof — it is theirs to write.
 * What matters is that whatever they write survives: squares are instance state, so they
 * outlast a reload, a restart, and the gap between two streams.
 */
export interface State {
  size: number;
  cells: string[];
  /** Indices into `cells`. Replaced wholesale on every publish, never index-merged. */
  marked: number[];
  /** Winning lines, as index arrays. Empty until a row/column/diagonal completes. */
  lines: number[][];
}

export const DEFAULT_SIZE = 5;

/** An empty square. Named because "" appears in three places and means something specific. */
export const EMPTY_CELL = "";

export const initialState: State = {
  size: DEFAULT_SIZE,
  cells: Array.from({ length: DEFAULT_SIZE * DEFAULT_SIZE }, () => EMPTY_CELL),
  marked: [],
  lines: [],
};
