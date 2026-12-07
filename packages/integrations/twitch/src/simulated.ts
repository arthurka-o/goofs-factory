import type {
  ChatSourceIdentity,
  StreamPhase,
  TwitchEvent,
  TwitchSource,
  Unsubscribe,
} from "@goofs/goof-sdk";

/** The fallback identity, right only when this source stands in for nothing in particular. */
export const REHEARSAL_TWITCH_SOURCE: ChatSourceIdentity = {
  id: "rehearsal",
  label: "Rehearsal",
};

export interface SimulatedTwitchSourceDeps {
  /** A simulated source must be indistinguishable from the real channel: it reports the identity of whatever it replaces. */
  source?: ChatSourceIdentity;
}

/** Stands in for the real Twitch source while an instance is in `test` / `dry`; `TwitchSourceRouter` points at it then. */
export class SimulatedTwitchSource implements TwitchSource {
  private viewers: number | null = null;
  private status: StreamPhase = "unknown";
  private viewerHandlers = new Set<(count: number | null) => void>();
  private eventHandlers = new Set<(event: TwitchEvent) => void>();

  constructor(private readonly deps: SimulatedTwitchSourceDeps = {}) {}

  /* --- TwitchSource --- */

  viewerCount(): number | null {
    return this.viewers;
  }

  onViewerCount(handler: (count: number | null) => void): Unsubscribe {
    this.viewerHandlers.add(handler);
    return () => this.viewerHandlers.delete(handler);
  }

  streamStatus(): StreamPhase {
    return this.status;
  }

  onEvent(handler: (event: TwitchEvent) => void): Unsubscribe {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  identity(): ChatSourceIdentity {
    return this.deps.source ?? REHEARSAL_TWITCH_SOURCE;
  }

  /* --- Rehearsal drivers --- */

  setViewers(count: number | null): void {
    this.viewers = count;
    for (const handler of this.viewerHandlers) handler(count);
  }

  setStreamStatus(status: StreamPhase): void {
    this.status = status;
  }

  streamOnline(): void {
    this.status = "online";
    this.emit({ type: "stream.online" });
  }

  streamOffline(): void {
    this.status = "offline";
    this.viewers = null;
    for (const handler of this.viewerHandlers) handler(null);
    this.emit({ type: "stream.offline" });
  }

  raid(opts: { from?: string; viewers: number }): void {
    const from = opts.from ?? "raider_channel";
    this.emit({
      type: "raid",
      from,
      fromDisplayName: from,
      viewers: opts.viewers,
    });
  }

  follow(from = "new_follower"): void {
    this.emit({ type: "follow", user: from, displayName: from });
  }

  subscribe(opts: { from?: string; tier?: 1 | 2 | 3; gifted?: boolean } = {}): void {
    const user = opts.from ?? "new_sub";
    this.emit({
      type: "subscribe",
      user,
      displayName: user,
      tier: opts.tier ?? 1,
      gifted: opts.gifted ?? false,
    });
  }

  resub(
    opts: {
      from?: string;
      tier?: 1 | 2 | 3;
      cumulativeMonths?: number;
      streakMonths?: number;
      message?: string;
    } = {}
  ): void {
    const user = opts.from ?? "loyal_sub";
    this.emit({
      type: "resub",
      user,
      displayName: user,
      tier: opts.tier ?? 1,
      cumulativeMonths: opts.cumulativeMonths ?? 2,
      ...(opts.streakMonths === undefined ? {} : { streakMonths: opts.streakMonths }),
      ...(opts.message === undefined ? {} : { message: opts.message }),
    });
  }

  gift(opts: { gifter?: string | null; tier?: 1 | 2 | 3; total?: number } = {}): void {
    const gifter = opts.gifter === undefined ? "generous_viewer" : opts.gifter;
    this.emit({
      type: "gift",
      gifter,
      gifterDisplayName: gifter,
      tier: opts.tier ?? 1,
      total: opts.total ?? 1,
      anonymous: gifter === null,
    });
  }

  cheer(opts: { user?: string | null; bits: number; message?: string }): void {
    const user = opts.user === undefined ? "cheering_viewer" : opts.user;
    this.emit({
      type: "cheer",
      user,
      displayName: user,
      bits: opts.bits,
      message: opts.message ?? `cheer${opts.bits}`,
      anonymous: user === null,
    });
  }

  private emit(event: TwitchEvent): void {
    for (const handler of this.eventHandlers) handler(event);
  }
}
