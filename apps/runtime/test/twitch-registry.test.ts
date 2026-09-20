import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createDb } from "@goofs/db";
import type { ChatSource, TwitchSource } from "@goofs/goof-sdk";
import { SimulatedChatSource } from "../src/chatSource/simulated";
import { TWITCH_SOURCE } from "../src/chatSource/twitch";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { TwitchSources } from "../src/twitch/registry";

/**
 * The bug that broke day-2 was the runtime holding one Twitch connection for the whole process,
 * built against `env.streamerId`'s row. Any streamer's instance going `live` ended up reading
 * chat through whatever tokens the env streamer had — wrong broadcaster, wrong token, silent
 * channel or a subscription Twitch refuses. This file pins the fix: each `streamerId` resolves
 * to its own source pair, two streamers do not share, and one streamer's two instances share
 * without rebuilding.
 */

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
      // Tag every construction with what was built and why — so the tests can tell "first call
      // for streamer A built one chat + one platform" from "second streamer B caused two more
      // constructions" without reaching into the registry.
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
    // No observable change against the simulated chat itself (it has no `connect`). The point
    // is that the registry's bookkeeping does not mutate `bChat` and that `chatFor` keeps
    // handing back the same memoized object on either side.
    assert.equal(registry.chatFor("streamer-a"), aChat);
    assert.equal(registry.chatFor("streamer-b"), bChat);
  });
});
