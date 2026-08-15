/**
 * Bingo board — the contract test. A 5x5 board of things that might happen on stream; the
 * streamer marks squares as they happen.
 *
 * Every part of this state is a *collection*, which is the point. The first build's state
 * merge shallow-spread its way through flat scalars and would have quietly done the wrong
 * thing to an array — and with only the spotlight goof to test against, nothing would ever
 * have surfaced it.
 */
export interface State {
  size: number;
  cells: string[];
  /** Indices into `cells`. Replaced wholesale on every publish, never index-merged. */
  marked: number[];
  /** Winning lines, as index arrays. Empty until a row/column/diagonal completes. */
  lines: number[][];
}

export const DEFAULT_CELLS = [
  "Stream starts late",
  "Mic not plugged in",
  "Chat spams an emote",
  "Dog barks",
  "Rage quit",
  "Wrong game launched",
  "Backseat gaming",
  "Doorbell rings",
  "Blames lag",
  "Drinks cold coffee",
  "Reads chat wrong",
  "Alt-tab disaster",
  "FREE SPACE",
  "Forgets to save",
  "Sponsor read",
  "Falls off a ledge",
  "Says 'one more game'",
  "Notification sound",
  "Loses to a boss",
  "Chair squeak",
  "New follower alert",
  "Technical difficulties",
  "Promises a schedule",
  "Snack break",
  "Stream ends abruptly",
];

export const initialState: State = {
  size: 5,
  cells: DEFAULT_CELLS,
  marked: [],
  lines: [],
};
