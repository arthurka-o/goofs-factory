export interface Pick {
  displayName: string;
  text: string;
  speaker: string;
}

export interface State {
  /** How many of the current batch of ten have arrived. Resets to 0 each pick. */
  count: number;
  /** The most recent pick, so the overlay can render it while it is being spoken. */
  lastSpoken: Pick | null;
  /** Full history of every pick so far — survives a restart, like the rest of state. */
  picks: Pick[];
  /** The current batch of messages. Cleared each pick; survives a restart mid-batch. */
  batch: { displayName: string; text: string }[];
}

export const initialState: State = {
  count: 0,
  lastSpoken: null,
  picks: [],
  batch: [],
};