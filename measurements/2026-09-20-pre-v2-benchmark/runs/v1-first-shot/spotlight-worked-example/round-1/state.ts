export interface State {
  selected: { userId: string; displayName: string } | null;
}

export const initialState: State = {
  selected: null,
};