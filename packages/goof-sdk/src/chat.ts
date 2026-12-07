/** Returned by every subscription in this SDK. Calling it detaches the handler. */
export type Unsubscribe = () => void;

/** Treat `source.id` as an opaque key: group by it or compare for equality, never branch on it against a literal like "twitch". */
export interface ChatSourceIdentity {
  /** Stable within a runtime. An opaque key to group by, never a name to branch on. */
  id: string;
  /** Display name, for a goof that shows the viewer which side someone is on. */
  label: string;
}

/** A message shows which source delivered it, never whether that source is real or simulated; dry mode reports the identity it stands in for. */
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

/** Goofs never touch this interface; they read chat through `GoofContext.chat`. */
export interface ChatSource {
  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe;
  sendMessage(text: string): Promise<void>;
}
