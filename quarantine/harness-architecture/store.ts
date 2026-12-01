import type { Goof, Session } from "./artifacts";

/**
 * Persistence.
 *
 * The harness does not care how a goof is kept. The app does.
 */
export interface Store {
  getGoof(goofId: string): Promise<Goof | undefined>;
  saveGoof(goof: Goof): Promise<void>;
  getSession(sessionId: string): Promise<Session | undefined>;
  saveSession(session: Session): Promise<void>;
}
