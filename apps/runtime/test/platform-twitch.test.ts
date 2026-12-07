import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createDb } from "@goofs/db";
import { SimulatedChatSource } from "../src/chat/simulated";
import { TWITCH_SOURCE } from "../src/chat/twitch";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { TwitchSources } from "../src/platform/twitch";

describe("TwitchSources registry is per-streamer", () => {
  let dir: string;
  let registry: TwitchSources;
  let factoryCalls: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), `goofs-twitch-registry-${randomUUID().slice(0, 8)}-`));
    const db = createDb(join(dir, "registry.db"));
    factoryCalls = [];
    registry = new TwitchSources({
      db,
      clientId: "",
      clientSecret: "",
      createChat: () => {
        factoryCalls.push("chat");
        return new SimulatedChatSource({ source: TWITCH_SOURCE });
      },
      createPlatform: () => {
        factoryCalls.push("platform");
        return new SimulatedTwitchSource({ source: TWITCH_SOURCE });
      },
    });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  test("two streamers get two distinct source pairs", () => {
    const aChat = registry.chatFor("streamer-a");
    const bChat = registry.chatFor("streamer-b");
    const aPlatform = registry.platformFor("streamer-a");
    const bPlatform = registry.platformFor("streamer-b");

    assert.notEqual(aChat, bChat, "chat sources are not shared across streamers");
    assert.notEqual(aPlatform, bPlatform, "platform sources are not shared across streamers");
    assert.equal(aChat, registry.chatFor("streamer-a"), "memoized per streamer");
    assert.equal(aPlatform, registry.platformFor("streamer-a"), "platform also memoized");
  });

  test("a first lookup for a streamer builds both sources, lookups after that build nothing", () => {
    registry.chatFor("streamer-a");
    const builtAfterFirst = factoryCalls.length;
    assert.equal(builtAfterFirst, 2, "the first call built the chat and platform together");
    registry.chatFor("streamer-a");
    registry.platformFor("streamer-a");
    assert.equal(factoryCalls.length, builtAfterFirst, "subsequent lookups are pure cache hits");
  });

  test("constructing entries for two streamers calls each factory twice", () => {
    registry.chatFor("streamer-a");
    registry.platformFor("streamer-a");
    registry.chatFor("streamer-b");
    registry.platformFor("streamer-b");
    // Two streamers × (chat + platform) = 4 calls. No memoization across streamers.
    assert.equal(factoryCalls.length, 4);
  });

  test("connecting one streamer does not touch another's sources", async () => {
    const aChat = registry.chatFor("streamer-a");
    const bChat = registry.chatFor("streamer-b");

    await registry.connectChat("streamer-a");
    // SimulatedChatSource has no `connect`, so only registry bookkeeping and object identity are observable here.
    assert.equal(registry.chatFor("streamer-a"), aChat);
    assert.equal(registry.chatFor("streamer-b"), bChat);
  });
});
