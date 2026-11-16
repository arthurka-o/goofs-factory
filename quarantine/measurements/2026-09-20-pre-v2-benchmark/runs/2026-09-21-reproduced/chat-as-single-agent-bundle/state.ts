/**
 * Chat shoutout lottery — every tenth chat message is read aloud on stream, picked at random
 * from that batch of ten. The counter and the full history of picks are what survive a
 * restart; the in-progress batch of ten is closure state and starts fresh on boot.
 *
 * Nothing about the audio lives here. The platform speaks the picked line on the named
 * channel, drives the audio-reactive motion, and times the TTS lifecycle — this state is
 * just what the overlay renders and what the panel needs to come back to.
 */
export interface State {
  /** Live count of chat messages in the current batch. Resets to 0 on each pick. */
  count: number;
  /** The pick currently being spoken, or the most recent one if speech is still in flight. */
  currentPick: { displayName: string; text: string } | null;
  /** Every pick so far, newest last. Survives restart so the streamer can review the show. */
  picks: Array<{ displayName: string; text: string; at: number }>;
}

export const initialState: State = {
  count: 0,
  currentPick: null,
  picks: [],
};