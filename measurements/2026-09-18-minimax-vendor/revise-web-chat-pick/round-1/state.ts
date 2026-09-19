/**
 * The current pick shown on the overlay, plus how many chat messages have been counted
 * toward the next pick. The widget stays hidden until the first batch of 10 messages
 * completes; once it has, both the pick and the counter are visible.
 */
export interface State {
  selected: { text: string; chatter: string } | null;
  messagesCounted: number;
}

export const initialState: State = {
  selected: null,
  messagesCounted: 0,
};