export interface Fighter {
  displayName: string;
  damage: number;
}

export interface State {
  bossHp: number;
  bossMaxHp: number;
  defeatedBy: string | null;
  fighters: Fighter[];
}

export const initialState: State = {
  bossHp: 150,
  bossMaxHp: 150,
  defeatedBy: null,
  fighters: [],
};