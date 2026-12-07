/**
 * A Twitch viewer. Platform concept, not a goof concept — the pool is the platform's to
 * collect, store, and restore across restarts.
 */
export interface Viewer {
  userId: string;
  userLogin: string;
  displayName: string;
}

/** entries() reflects joins that happened after create(); the pool is a live view, not a snapshot. */
export interface Pool {
  /** The chat command viewers type to opt in, e.g. `!play`. */
  readonly command: string;
  entries(): Viewer[];
  size(): number;
  has(userId: string): boolean;
  remove(userId: string): void;
  clear(): void;
}
