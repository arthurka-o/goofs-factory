/**
 * A Twitch viewer. Platform concept, not a goof concept — the pool is the platform's to
 * collect, store, and restore across restarts (Implementation Plan, "Data model").
 */
export interface Viewer {
  userId: string;
  userLogin: string;
  displayName: string;
}

/**
 * A handle to an opt-in viewer pool. Viewers join by typing the pool's command in chat;
 * being TTS'd and shown on stream is high-visibility, so consent-by-opt-in is the default
 * rather than the raw `chatters` API.
 *
 * The handle is a live view: `entries()` reflects joins that happened after `create()`.
 */
export interface Pool {
  /** The chat command viewers type to opt in, e.g. `!play`. */
  readonly command: string;
  entries(): Viewer[];
  size(): number;
  has(userId: string): boolean;
  remove(userId: string): void;
  clear(): void;
}
