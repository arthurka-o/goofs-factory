export interface Entry {
  original: string;
  rewrite: string;
  displayName: string;
}

export interface State {
  entries: Entry[];
}

export const initialState: State = {
  entries: [],
};