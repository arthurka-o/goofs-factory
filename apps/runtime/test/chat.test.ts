import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ChatMessage } from "@goofs/goof-sdk";
import { TwitchPlatformSource, type TwitchAuthSession } from "@goofs/twitch/real";
import { REHEARSAL_SOURCE, SimulatedChatSource } from "../src/chat/simulated";
import { ChatSourceRouter } from "../src/chat/router";
import { TWITCH_SOURCE } from "../src/chat/twitch";

describe("chat messages carry the source that delivered them", () => {
  test("a simulated source stamps the identity it was given", () => {
    const source = new SimulatedChatSource({ source: TWITCH_SOURCE });

    const seen: ChatMessage[] = [];
    source.onMessage((msg) => seen.push(msg));
    source.inject("pixel_pat", "hello");

    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0]?.source, TWITCH_SOURCE);
  });

  /** The simulator reports the identity it was given, even in dry mode where the source isn't detectable; the rehearsal identity is only the fallback for standing in for nothing. */
  test("the fallback identity applies only when none was given", () => {
    const source = new SimulatedChatSource();
    assert.deepEqual(source.identity(), REHEARSAL_SOURCE);
    assert.notEqual(REHEARSAL_SOURCE.id, TWITCH_SOURCE.id);
  });

  test("a goof can group chatters by origin without naming a platform", () => {
    const twitch = new SimulatedChatSource({ source: { id: "a", label: "Side A" } });
    const other = new SimulatedChatSource({ source: { id: "b", label: "Side B" } });

    // One router per source is what multi-source will replace with a fan-in; until then this
    // is the shape a versus goof needs, exercised directly.
    const scores = new Map<string, number>();
    const count = (msg: ChatMessage) => {
      scores.set(msg.source.id, (scores.get(msg.source.id) ?? 0) + 1);
    };
    twitch.onMessage(count);
    other.onMessage(count);

    twitch.inject("pat", "go");
    twitch.inject("sam", "go");
    other.inject("kim", "go");

    assert.deepEqual([...scores.entries()].sort(), [
      ["a", 2],
      ["b", 1],
    ]);
  });

  test("the router forwards the identity unchanged when the active source swaps", () => {
    const first = new SimulatedChatSource({ source: { id: "first", label: "First" } });
    const second = new SimulatedChatSource({ source: { id: "second", label: "Second" } });
    const router = new ChatSourceRouter(first, "dry");

    const labels: string[] = [];
    router.onMessage((msg) => labels.push(msg.source.label));

    first.inject("pat", "before");
    router.setActive(second, "live");
    second.inject("pat", "after");

    assert.deepEqual(labels, ["First", "Second"]);
  });
});

/** The origin id is the content of the origin bit, so both Twitch surfaces must report the same id or a goof grouping chatters by it splits one channel. */
describe("the Twitch connection has one identity across both surfaces", () => {
  test("the platform source reports the identity the chat source stamps on messages", () => {
    // The platform source's identity needs no session — only `connect()` does — so this is the
    // real source's answer, not a stand-in for it.
    const platform = new TwitchPlatformSource({ authSession: {} as TwitchAuthSession });

    assert.deepEqual(platform.identity(), TWITCH_SOURCE);
  });
});
