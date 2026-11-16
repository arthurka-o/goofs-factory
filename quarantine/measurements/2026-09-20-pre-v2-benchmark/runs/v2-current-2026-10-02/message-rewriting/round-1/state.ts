/**
 * Pirate chat reader — every viewer message is rewritten by a model into a pirate line, read
 * aloud on a `pirate` speaker, and pinned on the overlay alongside the original.
 *
 * The overlay only renders what is here. No audio URLs (the platform owns audio), no
 * `speaking` flag (the platform drives that animation), no `inFlight`/queue pointer (the queue
 * is internal state, not what the view shows).
 */
export interface Entry {
  /** What the viewer actually typed. */
  original: string;
  /** The model's pirate rewrite of `original`. */
  pirate: string;
  /** Who said it — the overlay uses it for the name tag. */
  displayName: string;
}

export interface State {
  entries: Entry[];
}

export const initialState: State = {
  entries: [],
};