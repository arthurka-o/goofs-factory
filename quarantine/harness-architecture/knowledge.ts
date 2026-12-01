/**
 * What the model is told about what we can do.
 *
 * Two different things, built differently:
 *
 * - **Capabilities** — what exists and how to call it. Pulled from the code, because a
 *   hand-written copy of the platform's reach is wrong the week after a capability
 *   lands.
 * - **Policies** — how we are allowed to use it. A choice rather than a fact, so it
 *   lives in a global prompt.
 */
export interface Capability {
  /** The name the model asks for it by. */
  id: string;
  /** What it does, in one line. */
  summary: string;
  /** How to call it — the types, with their doc comments. */
  surface?: string;
}

export interface Knowledge {
  /**
   * The whole catalogue.
   *
   * The brainstorm carries this and nothing else does. It is where "can we do that at
   * all?" is decided, so it is where the model has to see everything we can do —
   * everywhere else the list is narrowed to the goof's own needs. So as the
   * integrations grow, exactly one prompt grows, and it is the one where the streamer
   * is in the room.
   */
  all(): Promise<Capability[]>;

  /**
   * The catalogue, narrowed to what this goof needs.
   *
   * The design document says what it needs — "Twitch chat, AI, text to speech with more
   * than one voice" — and that is the set. Narrowing keeps every later prompt small
   * and gives the model a list that is about this goof instead of a catalogue.
   */
  for(needs: string[]): Promise<Capability[]>;

  /** The policies — how we are allowed to use what we have. */
  policies(): Promise<string>;
}
