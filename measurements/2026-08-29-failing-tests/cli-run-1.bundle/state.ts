export interface State {
  votes: {
    a: number;
    b: number;
  };
  /** viewerId -> most recent vote, so a switch moves the vote after a restart. */
  voters: Partial<Record<string, "a" | "b">>;
}

export const initialState: State = {
  votes: { a: 0, b: 0 },
  voters: {},
};