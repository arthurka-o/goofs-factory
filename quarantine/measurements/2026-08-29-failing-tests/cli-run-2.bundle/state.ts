/**
 * A/B chat voting. Counts drive the overlay bars; votes keyed by viewer id keep the
 * most recent choice so switching moves a vote instead of adding a second.
 */
export interface State {
  counts: {
    a: number;
    b: number;
  };
  votes: Record<string, "a" | "b">;
}

export const initialState: State = {
  counts: { a: 0, b: 0 },
  votes: {},
};