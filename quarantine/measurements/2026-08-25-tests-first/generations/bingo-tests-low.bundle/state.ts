export interface CellState {
  label: string;
  marked: boolean;
}

export interface State {
  cells: CellState[];
}

export const initialState: State = {
  cells: Array.from({ length: 25 }, () => ({ label: "", marked: false })),
};