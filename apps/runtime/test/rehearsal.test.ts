import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { GoofTestCase, PlatformId } from "@goofs/goof-sdk";
import type { RuntimeEvent } from "@goofs/types";
import { TWITCH_SOURCE } from "../src/chatSource/twitch";
import { SimulatedChatSource } from "../src/chatSource/simulated";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { TakePlayer, type TakeRuntime } from "../src/goof/takePlayer";
import { createTestPlatform, seededGoof, waitFor, type TestPlatform } from "./harness";

/**
 * Rehearsal, reworked: a **take** is one of a goof's own `logic.test.ts`
 * cases replayed against its live instance so the streamer can watch it on the overlay. The
 * self-driving cast, the burst and the LLM chatter are gone.
 *
 * These drive the spotlight goof from an empty pool to a spotlighted viewer without a single
 * hand-written message, check bingo is untouched while it happens (the two-goof rule), and
 * exercise the pacing, stepping and abort paths.
 *
 * No credentials and no metered spend: the harness runs takes with the beat set to zero.
 */

const SPOTLIGHT = "def-spotlight";
const BINGO = "def-bingo";

interface SpotlightState {
  selected: { userId: string; displayName: string } | null;
  lastSpoken: string | null;
}

const takeEvents = (events: RuntimeEvent[], instanceId: string) =>
  events.filter(
    (e): e is Extract<RuntimeEvent, { type: "take" }> =>
      e.type === "take" && e.goofInstanceId === instanceId
  );

describe("playing a take", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-take-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * M5's actual "done when", hands-off: an empty pool → a join → a selection, every message
   * fabricated by the platform. It is the spotlight goof's own first test case — the headline
   * take — run live.
   */
  test("drives the goof from empty to a spotlighted viewer, no typing", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    const before = platform.events.length;

    // Case 0: "a viewer who typed the join command can be spotlighted".
    await platform.manager.playTake(instanceId, 0, "auto");

    await waitFor(
      () => takeEvents(platform.events.slice(before), instanceId).some((e) => e.phase === "done"),
      "the take never finished",
      10_000
    );

    const evs = takeEvents(platform.events.slice(before), instanceId);
    const asserts = evs.filter((e) => e.phase === "assert");
    assert.ok(asserts.length >= 2, "the case's assertions were reported");
    assert.ok(asserts.every((e) => e.passed), "every assertion in the take passed");

    const runtime = platform.manager.get(instanceId)!;
    const state = runtime.snapshot().data as SpotlightState;
    assert.equal(state.selected?.displayName, "pixel_pat", "the take left a viewer on screen");
    assert.ok(state.selected?.userId.startsWith("sim-"), "who was a fabricated viewer");
  });

  /**
   * A take is written against `initialState`, so it has to start there — whatever the streamer
   * had built up is cleared first, the same way the Reset control does it.
   */
  test("resets the instance before it starts", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    // Put someone in the pool by hand.
    platform.simulated.inject("leftover_larry", "!play");
    await waitFor(
      () => Object.values(runtime.snapshot().pool).flat().length > 0,
      "the manual join never landed"
    );

    const before = platform.events.length;
    await platform.manager.playTake(instanceId, 0, "auto");
    await waitFor(
      () => takeEvents(platform.events.slice(before), instanceId).some((e) => e.phase === "done"),
      "the take never finished",
      10_000
    );

    const logins = Object.values(runtime.snapshot().pool)
      .flat()
      .map((v) => v.userLogin);
    assert.ok(!logins.includes("leftover_larry"), "the pre-take pool was cleared by the reset");
    assert.deepEqual(logins, ["pixel_pat"], "only the take's own join remains");
  });

  /**
   * The snapshot reports a `beats` count per take, so the panel can lead with the watchable
   * situations (two or more beats) and fold the lean edge-case checks away. The spotlight
   * example is ordered headline-first, empty-pool check last.
   */
  test("reports a beat count per take, headline first", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    const { rehearsal } = await platform.manager.snapshot(instanceId);

    assert.equal(rehearsal.takes[0]?.name, "a viewer who typed the join command can be spotlighted");
    assert.ok(rehearsal.takes[0].beats >= 2, "the headline take has beats to pace it");

    const last = rehearsal.takes[rehearsal.takes.length - 1];
    assert.match(last.name, /before anyone has opted in/, "the empty-pool check is last");
    assert.ok(last.beats < 2, "and it is a lean check, not a show");

    assert.ok(
      rehearsal.takes.some((t) => t.beats >= 2),
      "at least one take clears the watchable bar"
    );
  });

  /**
   * Step mode: the runtime holds after each action until a `takeStep` arrives, so a human can
   * study one overlay moment before the next.
   */
  test("step mode advances one action at a time", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    const before = platform.events.length;

    await platform.manager.playTake(instanceId, 0, "step");

    // playTake returns once the take has started; it is now paused at the first step.
    await waitFor(
      () => takeEvents(platform.events.slice(before), instanceId).some((e) => e.phase === "step"),
      "the first step never announced"
    );
    assert.ok(
      !takeEvents(platform.events.slice(before), instanceId).some((e) => e.phase === "done"),
      "a step-mode take must not run to the end on its own"
    );

    for (let i = 0; i < 20; i++) {
      const done = takeEvents(platform.events.slice(before), instanceId).some(
        (e) => e.phase === "done"
      );
      if (done) break;
      platform.manager.takeStep();
      await new Promise((r) => setTimeout(r, 20));
    }

    const evs = takeEvents(platform.events.slice(before), instanceId);
    assert.ok(evs.some((e) => e.phase === "done"), "stepping to the end finished the take");
    assert.ok(evs.filter((e) => e.phase === "step").length >= 2, "more than one step was walked");
  });

  /**
   * The two-goof rule for this layer: bingo declares no chat capability, so a take running for
   * the spotlight goof — reset, injection and all — must be entirely invisible to it.
   */
  test("a goof that reads no chat is untouched by another goof's take", async () => {
    const spotlight = seededGoof(platform, SPOTLIGHT).instanceId;
    const { instanceId: bingoId } = seededGoof(platform, BINGO);
    await platform.manager.startInstance(bingoId);
    const bingo = platform.manager.get(bingoId)!;

    const stateBefore = JSON.stringify(bingo.snapshot().data);
    const versionBefore = bingo.snapshot().version;

    const before = platform.events.length;
    await platform.manager.playTake(spotlight, 0, "auto");
    await waitFor(
      () => takeEvents(platform.events.slice(before), spotlight).some((e) => e.phase === "done"),
      "the spotlight take never finished",
      10_000
    );

    assert.equal(JSON.stringify(bingo.snapshot().data), stateBefore, "bingo's state did not move");
    assert.equal(bingo.snapshot().version, versionBefore, "and it did not even republish");
  });
});

describe("filler and the chat feed", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-filler-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    platform.manager.setFiller(false);
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * Every message the goof sees — injected, filler, or (live) real — is pushed to the panel as
   * a `chat` event wearing the identity of whatever is being stood in for, so the feed is the
   * real thing and a goof still cannot tell it is being rehearsed.
   */
  test("injected messages reach the panel as chat events with the stand-in identity", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);

    const before = platform.events.length;
    platform.simulated.inject("pixel_pat", "hello chat");

    await waitFor(
      () =>
        platform.events
          .slice(before)
          .some((e) => e.type === "chat" && e.goofInstanceId === instanceId),
      "the injected message never reached the feed"
    );

    const chat = platform.events
      .slice(before)
      .find((e) => e.type === "chat" && e.goofInstanceId === instanceId);
    assert.equal(chat?.type === "chat" && chat.message.text, "hello chat");
    assert.deepEqual(chat?.type === "chat" && chat.message.source, TWITCH_SOURCE);
  });

  test("filler trickles ambient lines and stops on demand", async () => {
    const source = new SimulatedChatSource();
    const lines: string[] = [];
    source.onMessage((m) => lines.push(m.text));

    source.startFiller();
    await waitFor(() => lines.length >= 1, "filler produced nothing", 10_000);
    source.stopFiller();

    const afterStop = lines.length;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(lines.length, afterStop, "filler kept going after stop");
    assert.ok(
      lines.every((line) => !line.startsWith("!")),
      "filler never types a command — joining a pool is a take's job"
    );
  });
});

/**
 * The player's own paths, against a minimal fake instance, so an assertion failure and an
 * abort do not need a goof written to produce them.
 */
describe("TakePlayer", () => {
  /**
   * A stand-in for a running instance, shaped by `TakeRuntime` — the narrow interface the
   * player actually takes. No cast: the fake has to keep satisfying the same contract the
   * live instance does, so a member the player starts using cannot be forgotten here.
   */
  function fakeRuntime(cases: GoofTestCase<unknown, PlatformId>[]): TakeRuntime {
    const noop = () => {};
    return {
      instanceId: "fake",
      takeCases: () => cases,
      resetState: async () => {},
      beginTake: noop,
      endTake: noop,
      // Yields to the event loop, same as the real one always does at least once — a fake that
      // resolved as a pure microtask starved a `setTimeout` in the "stop() cuts a running take
      // short" test: a no-beat case pacing itself in a tight loop never gave the timer queue a
      // turn, so the test's own delay before calling `stop()` never fired.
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

  test("reports a failing assertion and ends the take", async () => {
    const events: RuntimeEvent[] = [];
    const player = new TakePlayer(new SimulatedChatSource(), new SimulatedTwitchSource(), { stepBeatMs: 0, spokenBeatMs: 0 });

    await player.play(
      fakeRuntime([{ name: "always fails", async run(t) { t.assert(false, "nope"); } }]),
      0,
      { mode: "auto", emit: (e) => events.push(e) }
    );

    const takes = events.filter((e) => e.type === "take") as Extract<RuntimeEvent, { type: "take" }>[];
    assert.ok(
      takes.some((e) => e.phase === "assert" && e.passed === false && e.label === "nope"),
      "the failure was reported"
    );
    assert.ok(takes.some((e) => e.phase === "done"), "and the take ended");
  });

  /**
   * Phase 2: a case written with `test.beat(...)` markers paces beat to
   * beat — the actions between two beats fire back to back and only a beat is a step.
   */
  test("a beat-paced case steps on beats, not on every action", async () => {
    const events: RuntimeEvent[] = [];
    const player = new TakePlayer(new SimulatedChatSource(), new SimulatedTwitchSource(), { stepBeatMs: 0, spokenBeatMs: 0 });

    await player.play(
      fakeRuntime([
        {
          name: "beat-paced",
          async run(t) {
            for (let i = 0; i < 5; i++) await t.say(`join ${i}`, `v${i}`);
            await t.beat("five viewers have joined");
            await t.press("reroll");
            await t.beat("a viewer is on screen");
          },
        },
      ]),
      0,
      { mode: "auto", emit: (e) => events.push(e) }
    );

    const steps = (events.filter((e) => e.type === "take") as Extract<
      RuntimeEvent,
      { type: "take" }
    >[]).filter((e) => e.phase === "step");
    assert.deepEqual(
      steps.map((e) => e.label),
      ["five viewers have joined", "a viewer is on screen"],
      "only the beats are steps"
    );
  });

  /**
   * A case with no beats still paces every action — but a run of identical consecutive ones
   * (a `say()` loop) collapses to a single step so a burst is not a hundred pauses.
   */
  test("a no-beat case collapses a run of identical actions", async () => {
    const events: RuntimeEvent[] = [];
    const player = new TakePlayer(new SimulatedChatSource(), new SimulatedTwitchSource(), { stepBeatMs: 0, spokenBeatMs: 0 });

    await player.play(
      fakeRuntime([
        {
          name: "burst",
          async run(t) {
            for (let i = 0; i < 20; i++) await t.say("spam", "flooder");
            await t.press("reroll");
          },
        },
      ]),
      0,
      { mode: "auto", emit: (e) => events.push(e) }
    );

    const steps = (events.filter((e) => e.type === "take") as Extract<
      RuntimeEvent,
      { type: "take" }
    >[]).filter((e) => e.phase === "step");
    assert.deepEqual(
      steps.map((e) => e.label),
      ["flooder: spam", "press reroll"],
      "the twenty identical says are one step"
    );
  });

  test("step mode on a beat-paced case waits at each beat", async () => {
    const events: RuntimeEvent[] = [];
    const player = new TakePlayer(new SimulatedChatSource(), new SimulatedTwitchSource(), { stepBeatMs: 0, spokenBeatMs: 0 });

    const run = player.play(
      fakeRuntime([
        {
          name: "two beats",
          async run(t) {
            await t.say("hi", "v");
            await t.beat("first");
            await t.say("again", "v");
            await t.beat("second");
          },
        },
      ]),
      0,
      { mode: "step", emit: (e) => events.push(e) }
    );

    const stepLabels = () =>
      (events.filter((e) => e.type === "take") as Extract<RuntimeEvent, { type: "take" }>[])
        .filter((e) => e.phase === "step")
        .map((e) => e.label);

    await waitFor(() => stepLabels().includes("first"), "the first beat never announced");
    assert.deepEqual(stepLabels(), ["first"], "paused at the first beat, not before it");

    player.next();
    await waitFor(() => stepLabels().includes("second"), "the second beat never announced");
    player.next();
    await run;
  });

  test("stop() cuts a running take short", async () => {
    const events: RuntimeEvent[] = [];
    const player = new TakePlayer(new SimulatedChatSource(), new SimulatedTwitchSource(), { stepBeatMs: 1, spokenBeatMs: 0 });

    const run = player.play(
      fakeRuntime([
        {
          name: "runs until stopped",
          async run(t) {
            for (;;) await t.say("hi", "x");
          },
        },
      ]),
      0,
      { mode: "auto", emit: (e) => events.push(e) }
    );

    await new Promise((r) => setTimeout(r, 30));
    await player.stop();
    await run;

    const takes = events.filter((e) => e.type === "take") as Extract<RuntimeEvent, { type: "take" }>[];
    assert.ok(takes.some((e) => e.phase === "done" && e.stopped === true), "ended as stopped");
    assert.equal(player.isPlaying(), false, "and the player is free again");
  });
});
