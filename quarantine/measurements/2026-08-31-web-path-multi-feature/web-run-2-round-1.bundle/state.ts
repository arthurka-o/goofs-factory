export interface Fighter {
  userId: string;
  displayName: string;
  damage: number;
}

export interface State {
  bossHp: number;
  fighters: Fighter[];
  defeatedBy: string | null;
}

export const initialState: State = {
  bossHp: 150,
  fighters: [],
  defeatedBy: null,
};