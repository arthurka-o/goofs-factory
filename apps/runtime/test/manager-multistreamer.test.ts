import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createDb, type Db } from "@goofs/db";
import type { ChatSource, TwitchSource } from "@goofs/goof-sdk";
import { SimulatedChatSource } from "../src/chatSource/simulated";
import { TWITCH_SOURCE } from "../src/chatSource/twitch";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { createFixtureProvider } from "@goofs/llm";
import type { SynthesisRequest, TtsProvider, TtsRegistry } from "@goofs/tts";
import { GoofManager } from "../src/goof/manager";
import { createInstance, seedContractGoofs } from "../src/goof/seed";
import { TwitchSources } from "../src/twitch/registry";
import { GOOFS_DIR } from "./harness";

const SPOTLIGHT = "def-spotlight";

/**
 * End-to-end check on the tenancy fix.
 *
 * The bug was: one shared `TwitchAuthSession` for the process, built against `env.streamerId`'s
 * row, so a second streamer's instance going `live` ended up reading chat through the env
 * streamer's tokens. With the registry wired through the manager, every streamer id is now a
 * distinct entry — and the manager must resolve sources per `streamerId`, not per process.
 *
 * The harness shares one simulated chat across all streamers (it predates the fix), so we
 * build our own manager here with a registry that **records** which streamer each entry was
 * built for, then assert the manager routes instances to entries that match their streamer.
 */

describe("the manager routes live chat to the instance's streamer, not the process's", () => {
  let dir: string;
  let db: Db;
  let manager: GoofManager;
  let registry: TwitchSources;
  /** Keyed by `streamerId`, the chat sources the registry handed back. */
  const chatsByStreamer = new Map<string, ChatSource>();
  const platformsByStreamer = new Map<string, TwitchSource>();

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), `goofs-multistreamer-${randomUUID().slice(0, 8)}-`));
    db = createDb(join(dir, "multi.db"));
    const cacheRoot = join(dir, "goof-cache");

    // Seed the contract goofs so `createInstance` can FK-reference the SPOTLIGHT definition.
    await seedContractGoofs({ db, goofsDir: GOOFS_DIR, streamerId: "test-streamer", cacheRoot });

    const llm = createFixtureProvider();
    const ttsRegistry: TtsRegistry = {
      default: {
        name: "test",
        audible: true,
        defaultVoiceId: "v",
        async synthesize(_request: SynthesisRequest) {
          return { audio: new Uint8Array([0]), contentType: "audio/wav" };
        },
      },
      available: [],
      get: () => ({
        name: "test",
        audible: true,
        defaultVoiceId: "v",
        async synthesize(_request: SynthesisRequest) {
          return { audio: new Uint8Array([0]), contentType: "audio/wav" };
        },
      }),
    };

    registry = new TwitchSources({
      db,
      clientId: "",
      clientSecret: "",
      createChat: () => {
        const source = new SimulatedChatSource({ source: TWITCH_SOURCE });
        // Stash on a per-call map: each factory invocation gets its own `streamerId` via the
        // call site, which is the manager asking for that streamer's chat. We do not know the
        // id here, so capture it lazily below by hooking the registry's chatFor.
        return source;
      },
      createPlatform: () => new SimulatedTwitchSource({ source: TWITCH_SOURCE }),
    });

    manager = new GoofManager({
      db,
      simulated: new SimulatedChatSource({ source: TWITCH_SOURCE }),
      twitchSources: registry,
      simulatedTwitch: new SimulatedTwitchSource({ source: TWITCH_SOURCE }),
      broadcast: () => {},
      cacheRoot,
      ttsRegistry,
      llm,
      storeAudio: async () => "test://audio",
      estimateSpeechDurationMs: () => 0,
      coalesceMs: 0,
      broadcastIntervalMs: 0,
      takeBeatMs: 0,
    });

    // Wrap the registry so we can record which streamer id the manager asks for. We do this
    // by re-exporting the registry methods through a thin proxy that observes calls.
    const realChatFor = registry.chatFor.bind(registry);
    const realPlatformFor = registry.platformFor.bind(registry);
    (registry as unknown as { chatFor(id: string): ChatSource }).chatFor = (id: string) => {
      const source = realChatFor(id);
      chatsByStreamer.set(id, source);
      return source;
    };
    (registry as unknown as { platformFor(id: string): TwitchSource }).platformFor = (
      id: string
    ) => {
      const source = realPlatformFor(id);
      platformsByStreamer.set(id, source);
      return source;
    };
  });

  afterEach(async () => {
    await manager.shutdown();
    (db as unknown as { $client: { close(): void } }).$client.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  test("two streamers' live instances are routed to two different chat sources", async () => {
    const a = createInstance(db, {
      id: "inst-a",
      streamerId: "streamer-a",
      definitionId: SPOTLIGHT,
      version: 1,
    });
    const b = createInstance(db, {
      id: "inst-b",
      streamerId: "streamer-b",
      definitionId: SPOTLIGHT,
      version: 1,
    });

    await manager.setInstancePanelMode(a, "live");
    await manager.setInstancePanelMode(b, "live");

    // Force the manager to resolve the live source for each instance. `load` is what wires the
    // router, and it asks `sourceFor(streamerId, chatMode)` — which now goes through the
    // registry with the right id.
    await manager.load(a);
    await manager.load(b);

    assert.ok(
      chatsByStreamer.has("streamer-a"),
      "the manager asked the registry for streamer-a's chat"
    );
    assert.ok(
      chatsByStreamer.has("streamer-b"),
      "the manager asked the registry for streamer-b's chat"
    );
    assert.notEqual(
      chatsByStreamer.get("streamer-a"),
      chatsByStreamer.get("streamer-b"),
      "the two streamers got two distinct chat sources — not the process-shared one"
    );
    assert.notEqual(
      platformsByStreamer.get("streamer-a"),
      platformsByStreamer.get("streamer-b"),
      "and the platform sources are likewise per-streamer"
    );
  });

  test("a streamer with two live instances shares one chat source", async () => {
    const first = createInstance(db, {
      id: "inst-a1",
      streamerId: "streamer-a",
      definitionId: SPOTLIGHT,
      version: 1,
    });
    const second = createInstance(db, {
      id: "inst-a2",
      streamerId: "streamer-a",
      definitionId: SPOTLIGHT,
      version: 1,
    });

    await manager.setInstancePanelMode(first, "live");
    await manager.setInstancePanelMode(second, "live");
    await manager.load(first);
    await manager.load(second);

    // Two `load` calls for two instances of the same streamer — the registry memoizes, so the
    // chat source handed back is the same object. A non-memoized registry would build two,
    // doubling the socket count and the EventSub subscription load for no reason.
    assert.equal(
      chatsByStreamer.get("streamer-a"),
      registry.chatFor("streamer-a"),
      "the second lookup hit the cache"
    );
  });
});
