export interface State {
  selected: { userId: string; displayName: string } | null;
  imageUrl: string | null;
  /** Purely so the overlay can caption what is currently being said. */
  lastSpoken: string | null;
}

export const initialState: State = {
  selected: null,
  imageUrl: null,
  lastSpoken: null,
};
