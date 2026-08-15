/** Returned by every subscription in this SDK. Calling it detaches the handler. */
export type Unsubscribe = () => void;

/**
 * One chat message, normalized. A goof cannot tell whether this came from real Twitch
 * chat or from dry-mode simulation — that is the platform's abstraction to provide, not
 * something generated code branches on (Architecture.md, "Data sources & dry-mode").
 */
export interface ChatMessage {
  id: string;
  userId: string;
  userLogin: string;
  displayName: string;
  text: string;
  /** ISO-8601. */
  timestamp: string;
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
