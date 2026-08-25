export interface Square {
  label: string;
  marked: boolean;
}

export interface LastShout {
  from: string;
  text: string;
  squareIndex: number;
}

export interface State {
  squares: Square[];
  lastShout: LastShout | null;
}

export const initialState: State = {
  squares: [],
  lastShout: null,
};