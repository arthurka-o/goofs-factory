import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AssertionFailed, runGoofTests } from "@goofs/platform-primitives";
import type { GoofTestCase, PlatformId } from "@goofs/goof-sdk";
import type { RuntimeEvent } from "@goofs/types";
import { SimulatedChatSource } from "../src/chat/simulated";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { TakePlayer, type TakeRuntime } from "../src/goof/take-player";

type Case = GoofTestCase<unknown, PlatformId>;

/** A stand-in for a running instance, shaped by `TakeRuntime`. */
function fakeRuntime(cases: Case[]): TakeRuntime {
  const noop = () => {};
  return {
    instanceId: "fake",
    takeCases: () => cases,
    resetState: async () => {},
    beginTake: noop,
    endTake: noop,
    settleTake: () => new Promise<void>((resolve) => setImmediate(resolve)),
    currentState: () => ({}),
    currentControls: () => [],
    currentPool: () => ({}),
    takeSpokenLines: () => [],
    takePlayedClips: () => [],
    takeAudioStops: () => [],
    recentLogs: () => [],
    dispatchControl: () => true,
    advanceClock: noop,
    pinRandom: noop,
    pinLlm: noop,
  };
}

/** Run the cases the way CI runs them: against the fake context, through the real engine. */
function inCi(cases: Case[]) {
  return runGoofTests({ start: () => () => {}, initialState: {}, cases });
}

/** Run the cases the way a take runs them: against a live instance, through the real engine. */
async function inTake(cases: Case[]): Promise<RuntimeEvent[]> {
  const events: RuntimeEvent[] = [];
  const player = new TakePlayer(new SimulatedChatSource(), new SimulatedTwitchSource(), {
    stepBeatMs: 0,
    spokenBeatMs: 0,
  });
  await player.play(fakeRuntime(cases), 0, { mode: "auto", emit: (e) => events.push(e) });
  return events;
}

/** The take's own verdict on a case, as the panel was told it. */
function takeVerdict(events: RuntimeEvent[]) {
  return events.filter(
    (e): e is Extract<RuntimeEvent, { type: "take" }> =>
      e.type === "take" && e.phase === "assert"
  );
}

/** Rethrow after capturing: the case must fail on both paths so the two failures can be compared. */
function failingCase(caught: { error?: unknown }, message = "the pick differs"): Case {
  return {
    name: "a case whose assertion fails",
    async run(t) {
      try {
        // A long value on purpose: `show` truncates at 200 characters, and a copy of `show`
        // that truncated somewhere else would change the message without changing the verdict.
        t.assertEqual({ picked: "a", note: "x".repeat(300) }, { picked: "b", note: "y" }, message);
      } catch (err) {
        caught.error = err;
        throw err;
      }
    },
  };
}

describe("a take and CI judge the same case the same way", () => {
  test("a failing case fails on both sides, with the same words", async () => {
    const ciCaught: { error?: unknown } = {};
    const takeCaught: { error?: unknown } = {};

    const ci = await inCi([failingCase(ciCaught)]);
    const events = await inTake([failingCase(takeCaught)]);

    assert.equal(ci[0].passed, false, "CI failed the case");
    assert.ok(
      ci[0].error?.startsWith("the pick differs\n  actual:   "),
      "CI's failure says what differed"
    );
    assert.ok(ci[0].error?.includes("expected:"), "and what it expected");
    assert.ok(ci[0].error?.includes("…"), "and the value really was truncated");

    const asserts = takeVerdict(events);
    assert.equal(asserts.length, 1, "the take reported the assertion once");
    assert.equal(asserts[0].passed, false, "the take failed it too");

    const takeError = takeCaught.error;
    assert.ok(takeError instanceof AssertionFailed, "the take raised the CI harness's own failure");
    assert.equal(
      (takeError as Error).message,
      ci[0].error,
      "the same failure, word for word — the panel and the CI log say the same thing"
    );
  });

  test("a passing case passes on both sides", async () => {
    const passing: Case = {
      name: "a case whose assertion holds",
      run: (t) => {
        t.assertEqual({ picked: "a" }, { picked: "a" }, "the pick is the same");
      },
    };

    const ci = await inCi([passing]);
    const events = await inTake([passing]);

    assert.equal(ci[0].passed, true, ci[0].error);
    assert.equal(ci[0].error, undefined, "and it failed for no reason");

    const asserts = takeVerdict(events);
    assert.equal(asserts.length, 1, "the take reported the assertion once");
    assert.equal(asserts[0].passed, true, "the take passed it too");
  });
});
