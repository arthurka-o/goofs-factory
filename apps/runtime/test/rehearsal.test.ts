import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { ChatMessage } from "@goofs/goof-sdk";
import { TWITCH_SOURCE } from "../src/chatSource/twitch";
import { REHEARSAL_SOURCE, SimulatedChatSource } from "../src/chatSource/simulated";
import { createFixtureProvider } from "@goofs/llm";
import { createTestPlatform, seededGoof, waitFor, type TestPlatform } from "./harness";

/**
 * M5's harness: dry-mode as a *fabricated audience*, not a fake message box.
 *
 * The milestone's "done when" is that the full M4 flow works with zero real viewers, so these
 * tests drive the spotlight goof from an empty pool all the way to spoken audio without a
 * single hand-written message — and check bingo is unaffected while it happens, because the
 * two-goof rule applies to every milestone and a chat-shaped leak in the rehearsal layer is
 * exactly the kind of thing one goof cannot reveal.
 *
 * No credentials and no metered spend: the LLM resolves to its fixture and TTS is faked at the
 * seam, so this runs on a fresh checkout like the rest of the contract suite.
 */

const SPOTLIGHT = "def-spotlight";
const BINGO = "def-bingo";

interface SpotlightState {
  selected: { userId: string; displayName: string } | null;
  lastSpoken: string | null;
}

describe("the rehearsal cast", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-rehearsal-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    platform.simulated.stopAutoChatter();
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * The gap that made rehearsal unusable: the spotlight goof does nothing at all until its
   * pool has people in it, and the only way to get them was typing `!play` under twelve
   * different names by hand. The cast reads the command off the running goof and opts in.
   */
  test("fills a goof's pool without anyone typing a join command", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);

    assert.deepEqual(
      platform.manager.poolCommands(),
      ["!play"],
      "the platform can see the command before anyone has joined — otherwise this deadlocks"
    );

    const runtime = platform.manager.get(instanceId)!;
    assert.equal(runtime.snapshot().pool["!play"]?.length ?? 0, 0, "starts empty");

    platform.simulated.startAutoChatter({
      description: "A viewer is picked from the pool and their chat is read aloud",
      messagesPerMinute: 1200,
    });

    await waitFor(
      () => (runtime.snapshot().pool["!play"]?.length ?? 0) >= 5,
      "the cast never joined the pool",
      10_000
    );

    const joined = runtime.snapshot().pool["!play"]!;
    const ids = new Set(joined.map((v) => v.userId));
    assert.equal(ids.size, joined.length, "every joiner is a distinct viewer");

    platform.simulated.stopAutoChatter();
  });

  /**
   * M5's actual "done when", end to end and hands-off: pool → selection → a message from the
   * selected viewer → speech. Every message here was fabricated by the platform.
   */
  test("drives the full speech path with zero real viewers", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    const runtime = platform.manager.get(instanceId)!;

    assert.ok(
      (runtime.snapshot().pool["!play"]?.length ?? 0) > 0,
      "the previous test's pool persists — rehearsal state is ordinary durable state"
    );

    const before = platform.spoken.length;
    runtime.dispatchControl("reroll", null);

    await waitFor(
      () => (runtime.snapshot().data as SpotlightState).selected !== null,
      "reroll never selected anyone out of the fabricated pool"
    );
    const selected = (runtime.snapshot().data as SpotlightState).selected!;

    platform.simulated.startAutoChatter({
      description: "A viewer is picked from the pool and their chat is read aloud",
      messagesPerMinute: 1200,
    });

    await waitFor(
      () => platform.spoken.length > before,
      "the selected viewer never said anything the platform spoke",
      10_000
    );
    platform.simulated.stopAutoChatter();

    const state = runtime.snapshot().data as SpotlightState;
    assert.ok(state.lastSpoken, "the goof recorded what it spoke");
    assert.ok(
      selected.userId.startsWith("sim-"),
      "the speaker was a fabricated viewer, not a real one"
    );
  });

  /**
   * The two-goof rule, applied to this milestone. Bingo declares no capabilities at all, so a
   * rehearsal storm must be entirely invisible to it — if the cast could perturb a goof that
   * never asked for chat, the rehearsal layer would be reaching somewhere it should not.
   */
  test("a goof that reads no chat is untouched by a rehearsal storm", async () => {
    const { instanceId } = seededGoof(platform, BINGO);
    await platform.manager.startInstance(instanceId);
    const bingo = platform.manager.get(instanceId)!;

    const before = JSON.stringify(bingo.snapshot().data);
    const versionBefore = bingo.snapshot().version;

    platform.simulated.burst(120);

    assert.deepEqual(
      JSON.stringify(bingo.snapshot().data),
      before,
      "bingo's state must not move because chat got loud"
    );
    assert.equal(bingo.snapshot().version, versionBefore, "and it must not even republish");
    assert.deepEqual(bingo.poolCommands(), [], "it registers no pools to be joined");
  });
});

describe("bursts", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-burst-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    platform.simulated.stopAutoChatter();
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * The load shape the plan says to design for — everyone typing at once — and the only thing
   * in this repo that produces it. Without a burst, the coalescing, the channel budget and the
   * drop policy are three mitigations no test has ever engaged.
   */
  test("a commanded burst fills a pool in one shot", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    platform.simulated.burst(200, { command: "!play" });

    const joined = runtime.snapshot().pool["!play"] ?? [];
    assert.ok(joined.length > 1, "a stampede puts more than one person in the pool");
    assert.equal(
      joined.length,
      platform.simulated.cast().length,
      "and it caps at the cast — pools dedupe by user id, so 200 messages is not 200 people"
    );
  });
});

/**
 * Properties of the source itself, exercised without a whole platform behind it.
 */
describe("the simulated source", () => {
  const llm = createFixtureProvider();

  /**
   * Dry-mode's one inviolable rule. A goof reading `msg.source` during rehearsal must see the
   * identity of whatever is being stood in for — anything else hands generated code a way to
   * detect that it is being rehearsed.
   */
  test("wears the identity of the source it stands in for", () => {
    const source = new SimulatedChatSource({ source: TWITCH_SOURCE, llm });
    const seen: ChatMessage[] = [];
    source.onMessage((msg) => seen.push(msg));

    source.burst(3);

    assert.equal(seen.length, 3);
    for (const msg of seen) {
      assert.deepEqual(msg.source, TWITCH_SOURCE);
      assert.notEqual(msg.source.id, REHEARSAL_SOURCE.id);
    }
  });

  test("the cast keeps stable identities across separate messages", () => {
    const source = new SimulatedChatSource({ llm });
    const seen: ChatMessage[] = [];
    source.onMessage((msg) => seen.push(msg));

    source.burst(24);

    const byLogin = new Map<string, Set<string>>();
    for (const msg of seen) {
      const ids = byLogin.get(msg.userLogin) ?? new Set();
      ids.add(msg.userId);
      byLogin.set(msg.userLogin, ids);
    }

    assert.equal(byLogin.size, source.cast().length, "the whole cast spoke");
    for (const [login, ids] of byLogin) {
      assert.equal(ids.size, 1, `${login} must be one person, not a new one each message`);
    }
  });

  /**
   * Reproducibility is what makes a rehearsal a debugging tool rather than an anecdote: "it
   * broke when chat said that" is only chaseable if the same lines come back in the same
   * order. It comes from the fixture provider being deterministic per prompt, plus the batch
   * counter that stops every prompt being identical.
   */
  test("replays the same line sequence when restarted", async () => {
    const run = async () => {
      const source = new SimulatedChatSource({ llm });
      const lines: string[] = [];
      source.onMessage((msg) => lines.push(msg.text));
      source.startAutoChatter({ description: "a bingo board chat fills in", messagesPerMinute: 1200 });
      await waitFor(() => lines.length >= 12, "the chatter never produced enough lines", 10_000);
      source.stopAutoChatter();
      return lines.slice(0, 12);
    };

    assert.deepEqual(await run(), await run());
  });

  test("says something even when generation fails outright", async () => {
    const broken = new SimulatedChatSource({
      llm: {
        name: "broken",
        real: true,
        model: "broken",
        generateText: async () => {
          throw new Error("vendor down");
        },
        generateObject: async () => {
          throw new Error("vendor down");
        },
      },
    });

    const lines: string[] = [];
    broken.onMessage((msg) => lines.push(msg.text));
    broken.startAutoChatter({ description: "anything", messagesPerMinute: 1200 });

    // A rehearsal must not stall on a vendor outage — canned lines are what that fallback is
    // for, now that "no API key" is handled a layer down by the fixture provider.
    await waitFor(() => lines.length >= 3, "a failing vendor silenced the whole rehearsal", 10_000);
    broken.stopAutoChatter();

    assert.ok(lines.every((line) => line.length > 0));
  });
});
