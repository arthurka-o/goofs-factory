import type { GoofTestCase, PlatformId } from "@goofs/goof-sdk";
import type { ChatMode, InstanceSnapshot } from "@goofs/types";
import { countBeats } from "./beats";

/**
 * Rehearsal — the takes a streamer can play, and the ambient filler behind them.
 *
 * Its own module because it is a concern of its own: everything here is about *showing* a
 * goof what a situation looks like, not about the instance's lifecycle. The manager owns the
 * instance; this module reads the rehearsal state off it and says what the panel should see.
 *
 * **It stays inside `apps/runtime`.** Rehearsal is not a vendor thing — chat has to stay
 * vendor-neutral, and the simulated cast is the runtime's own — so none of this may move
 * into `packages/twitch`.
 */

/**
 * What a rehearsal reads off a running instance.
 *
 * Structural rather than `GoofInstanceRuntime`: the runtime belongs to the manager, and the
 * rehearsal needs exactly two things from it — which instance it is, and the list of takes.
 */
export interface RehearsalInstance {
  readonly instanceId: string;
  /** This goof's `logic.test.ts` cases, in bundle order — the takes the panel can play. */
  takeCases(): GoofTestCase<unknown, PlatformId>[];
}

/**
 * The rehearsal's own process-wide state: the take in flight, and whether the simulated
 * cast is trickling ambient filler.
 *
 * Two answers from two places — the take player owns the take, the simulated source owns
 * the filler — so the manager stitches them into one object rather than this module reaching
 * for either.
 */
export interface RehearsalSource {
  /** The take in flight, or null between takes. */
  playing(): { instanceId: string; index: number; name: string; mode: "auto" | "step" } | null;
  /** Whether the fabricated cast is currently trickling ambient filler. */
  isFilling(): boolean;
}

/**
 * The rehearsal half of the snapshot: this instance's takes, whether the filler is running,
 * and the take in flight — if it is *this* instance's.
 */
export function rehearsalState(
  runtime: RehearsalInstance,
  source: RehearsalSource
): InstanceSnapshot["rehearsal"] {
  const playing = source.playing();
  return {
    filler: source.isFilling(),
    takes: runtime.takeCases().map((testCase, index) => ({
      index,
      name: testCase.name,
      // How many `test.beat(...)` markers the case has — the panel uses it to tell a
      // watchable take (a headline the streamer plays) from a lean edge-case check. The
      // scan, and the pacing question it also answers, live in `beats.ts`.
      beats: countBeats(testCase.run),
      ...(typeof testCase.demonstrates === "number"
        ? { demonstrates: testCase.demonstrates }
        : {}),
    })),
    playing:
      playing && playing.instanceId === runtime.instanceId
        ? { index: playing.index, name: playing.name, mode: playing.mode }
        : null,
  };
}

/**
 * A take plays against the fabricated cast, so the instance's chat router has to be on `dry`.
 *
 * The rule lives here rather than at the call site because "a take needs the dry chat
 * source" is a rehearsal rule rather than a manager one — and the message the streamer sees
 * when it is not is part of that rule.
 */
export function requireDryChat(mode: ChatMode | undefined): void {
  if (mode !== "dry") {
    throw new Error("Switch this goof's chat source to Simulated to play a take.");
  }
}
