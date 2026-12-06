import type {
  ChatSourceIdentity,
  StreamPhase,
  TwitchEvent,
  TwitchSource,
  Unsubscribe,
} from "@goofs/goof-sdk";

/**
 * The `TwitchSource` actually handed to a goof context. Forwards to whichever concrete source
 * — simulated or the real channel — its instance is currently wired to, so swapping never
 * restarts a goof or moves its handler registrations.
 *
 * **One per instance**, on the same `test`/`live` axis as `ChatSourceRouter`: a goof being
 * rehearsed reads the simulated source while a goof on air reads the channel, at the same time.
 * The concrete sources are shared; each instance's router picks which it is wired to.
 */
export class TwitchSourceRouter implements TwitchSource {
  private viewerHandlers = new Set<(count: number | null) => void>();
  private eventHandlers = new Set<(event: TwitchEvent) => void>();
  private active: TwitchSource;
  private unsubscribeActive: Unsubscribe[] = [];

  constructor(initial: TwitchSource) {
    this.active = initial;
    this.bind();
  }

  setActive(source: TwitchSource): void {
    this.unbind();
    this.active = source;
    this.bind();
    // A source switch can mean a different current count; push it so a view is not stale.
    for (const handler of this.viewerHandlers) handler(this.active.viewerCount());
  }

  dispose(): void {
    this.unbind();
    this.viewerHandlers.clear();
    this.eventHandlers.clear();
  }

  /* --- TwitchSource --- */

  viewerCount(): number | null {
    return this.active.viewerCount();
  }

  streamStatus(): StreamPhase {
    return this.active.streamStatus();
  }

  identity(): ChatSourceIdentity {
    return this.active.identity();
  }

  onViewerCount(handler: (count: number | null) => void): Unsubscribe {
    this.viewerHandlers.add(handler);
    return () => this.viewerHandlers.delete(handler);
  }

  onEvent(handler: (event: TwitchEvent) => void): Unsubscribe {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  private bind(): void {
    this.unsubscribeActive.push(
      this.active.onViewerCount((count) => {
        for (const handler of this.viewerHandlers) handler(count);
      }),
      this.active.onEvent((event) => {
        for (const handler of this.eventHandlers) handler(event);
      })
    );
  }

  private unbind(): void {
    for (const unsubscribe of this.unsubscribeActive) unsubscribe();
    this.unsubscribeActive = [];
  }
}
