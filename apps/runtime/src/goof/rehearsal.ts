import type { GoofTestCase, PlatformId } from "@goofs/goof-sdk";
import type { ChatMode, InstanceSnapshot } from "@goofs/types";
import { countBeats } from "./beats";

/** Rehearsal code must stay inside `apps/runtime`: chat stays vendor-neutral and the simulated cast is runtime-owned, so none of it may move into `packages/twitch`. */
export interface RehearsalInstance {
  readonly instanceId: string;
  /** This goof's `logic.test.ts` cases, in bundle order — the takes the panel can play. */
  takeCases(): GoofTestCase<unknown, PlatformId>[];
}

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

/** Playing a take requires this instance's chat router to be on `dry`; otherwise the panel gets an error asking for the Simulated source. */
export function requireDryChat(mode: ChatMode | undefined): void {
  if (mode !== "dry") {
    throw new Error("Switch this goof's chat source to Simulated to play a take.");
  }
}
