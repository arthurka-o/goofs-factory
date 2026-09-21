/**
 * The brawl roster and last round's result — everything the overlay needs to show.
 *
 * `roster` is the source of truth for who is in this brawl. It lives in state because a
 * stream restart has to bring the viewers back — that is the whole sentence the streamer
 * approved. A chat filter alone cannot preserve them: it knows who has typed `!fight`
 * across the current process, and not across the next one.
 *
 * `winner` is the person the AI picked on the last round, kept so the overlay can
 * highlight them. Resetting it is the streamer's call (the platform derives a per-key
 * reset from the shape), not something `start` does on boot.
 */
export interface Fighter {
  userId: string;
  displayName: string;
}

export interface State {
  roster: Fighter[];
  winner: Fighter | null;
}

export const initialState: State = {
  roster: [],
  winner: null,
};