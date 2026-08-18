/** Returned by every subscription in this SDK. Calling it detaches the handler. */
export type Unsubscribe = () => void;

/**
 * Where a message came from, when a streamer is broadcasting to more than one place at once.
 *
 * This exists so "YouTube chat versus Twitch chat" is buildable — a goof that partitions
 * chatters by origin, scores them against each other, and shows which side is which. Origin is
 * the *content* of that bit, so hiding it would make the goof impossible rather than portable.
 *
 * The two fields are separate on purpose, and the split is the whole design:
 *
 * - `id` is an opaque handle. Compare it for equality, group by it, use it as a key. Generated
 *   code must never test it against a literal — `if (msg.source.id === "twitch")` is the vendor
 *   vocabulary this contract exists to keep out, and a goof written that way silently does
 *   nothing on a channel connected to anything else.
 * - `label` is what to render, supplied by the platform.
 *
 * Written against the pair, a versus goof is "whichever sources are connected, in competition",
 * which works for Twitch vs YouTube, Kick vs Twitch, or two channels on one platform, with the
 * streamer's connections as the only configuration. That is strictly more goof than one that
 * names two platforms in its own source.
 */
export interface ChatSourceIdentity {
  /** Stable within a runtime. An opaque key to group by, never a name to branch on. */
  id: string;
  /** Display name, for a goof that shows the viewer which side someone is on. */
  label: string;
}

/**
 * One chat message, normalized.
 *
 * A goof can see *which* source a message arrived from, and cannot see what kind of thing that
 * source is: real or simulated, one vendor or another. Dry-mode reports the identity of
 * whatever it stands in for, so a goof still cannot tell it is being rehearsed
 * (Architecture.md, "Data sources & dry-mode").
 *
 * The shape stays normalized — no badges, no raw IRC tags, nothing that only one platform has.
 */
export interface ChatMessage {
  id: string;
  userId: string;
  userLogin: string;
  displayName: string;
  text: string;
  /** ISO-8601. */
  timestamp: string;
  /** Which connected source delivered this. See `ChatSourceIdentity`. */
  source: ChatSourceIdentity;
}

/**
 * The platform-side data source behind `GoofContext.chat`. Implemented by the real Twitch
 * EventSub source, the simulated source, and the router that swaps between them mid-session.
 * Goofs never see this interface — they only ever get `GoofContext`.
 */
export interface ChatSource {
  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe;
  sendMessage(text: string): Promise<void>;
}
