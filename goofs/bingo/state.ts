/** State fields must all be collections: the state merge shallow-spreads, so a scalar field would be merged wrongly. */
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
