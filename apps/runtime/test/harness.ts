import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb, goofInstances, streamers, type Db } from "@goofs/db";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import type { SynthesisRequest, TtsProvider, TtsRegistry } from "@goofs/tts";
import type { RuntimeEvent } from "@goofs/types";
import { SimulatedChatSource } from "../src/chat/simulated";
import { TWITCH_SOURCE } from "../src/chat/twitch";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { TWITCH_DRIVER_INFO } from "@goofs/twitch/driver";
import { registerDrivers } from "@goofs/harness";
import { createFixtureProvider } from "@goofs/llm";
import { readAllBundleFiles } from "../src/goof/bundle-files";
import { GoofManager } from "../src/goof/manager";
import { seedContractGoofs, type SeededGoof } from "../src/goof/seed";
import { TwitchSources } from "../src/platform/twitch";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(TEST_DIR, "..", "..", "..");
export const GOOFS_DIR = join(REPO_ROOT, "goofs");

/** Seeded ('test', 'dry'): the harness drives goofs from `platform.simulated`, which only a `dry` instance hears. */
export function createInstance(
  db: Db,
  params: { id: string; streamerId: string; definitionId: string; version: number }
): string {
  db.insert(streamers).values({ id: params.streamerId }).onConflictDoNothing().run();
  db.insert(goofInstances)
    .values({
      id: params.id,
      streamerId: params.streamerId,
      goofDefinitionId: params.definitionId,
      pinnedVersion: params.version,
      running: false,
      panelMode: "test",
      chatMode: "dry",
      overlayToken: randomUUID(),
    })
    .onConflictDoNothing()
    .run();
  return params.id;
}

/** `@goofs/contract-goofs` must stay a devDependency of this app: turbo hashes a package's dependencies, and without that edge a changed goof leaves these tests cached and green. */
export async function readBundle(slug: string): Promise<GoofBundleFiles> {
  return readAllBundleFiles(join(GOOFS_DIR, slug));
}

/** A synthesis request plus the vendor it was routed to, which is what voice binding decides. */
export interface SpokenRequest extends SynthesisRequest {
  provider: string;
}

export interface TestPlatform {
  db: Db;
  manager: GoofManager;
  simulated: SimulatedChatSource;
  twitch: SimulatedChatSource;
  /**
   * The Twitch platform source (`goof.twitch`) behind every instance in `test`/`dry`. Drive it
   * — `setViewers`, `raid`, `subscribe`, … — to exercise a goof's `goof.twitch` reach.
   */
  simulatedTwitch: SimulatedTwitchSource;
  /** The `live`-routed Twitch platform source, the parallel of `twitch` for chat. */
  twitchPlatform: SimulatedTwitchSource;
  seeded: SeededGoof[];
  events: RuntimeEvent[];
  eventsFor(instanceId: string): RuntimeEvent[];
  /** Every synthesis request the platform made, and which vendor got it. */
  spoken: SpokenRequest[];
  /** Mirrors process shutdown: suspend in memory, leave `running` persisted. */
  shutdown(): Promise<void>;
}

/** Needs no credentials and spends nothing metered: TTS is faked at the seam, chat is simulated, and nothing external is touched, so it runs in CI on every commit. */
export async function createTestPlatform(dir: string): Promise<TestPlatform> {
  // The runtime registers its drivers at boot; the platform under test must answer the same way.
  registerDrivers([TWITCH_DRIVER_INFO]);

  const db = createDb(join(dir, "test.db"));
  const cacheRoot = join(dir, "goof-cache");

  const llm = createFixtureProvider();

  // Both wear the Twitch identity, exactly as production does: dry-mode stands in for the real
  // channel, so a goof reading `msg.source` cannot tell rehearsal from live.
  const simulated = new SimulatedChatSource({ source: TWITCH_SOURCE });
  const twitch = new SimulatedChatSource({ source: TWITCH_SOURCE });

  const simulatedTwitch = new SimulatedTwitchSource({ source: TWITCH_SOURCE });
  const twitchPlatform = new SimulatedTwitchSource({ source: TWITCH_SOURCE });

  /** Every streamer id resolves to the same `twitch`/`twitchPlatform` instances; goofs key off `msg.source`, which is identical on both. */
  const twitchSources = new TwitchSources({
    db,
    clientId: "",
    clientSecret: "",
    createChat: () => twitch,
    createPlatform: () => twitchPlatform,
  });

  const events: RuntimeEvent[] = [];

  const spoken: SpokenRequest[] = [];
  const fakeVendor = (name: string, defaultVoiceId: string): TtsProvider => ({
    name,
    audible: true,
    defaultVoiceId,
    async synthesize(request) {
      spoken.push({ ...request, provider: name });
      return { audio: new Uint8Array([0]), contentType: "audio/wav" };
    },
  });

  /** Keep two fake vendors: with one provider a test cannot tell vendor resolution from always using the only vendor. */
  const providers = [fakeVendor("test", "test-default-voice"), fakeVendor("other", "other-default-voice")];
  const ttsRegistry: TtsRegistry = {
    default: providers[0],
    available: providers,
    get: (name) =>
      name === undefined ? providers[0] : providers.find((p) => p.name === name) ?? providers[0],
  };

  const manager = new GoofManager({
    db,
    simulated,
    twitchSources,
    simulatedTwitch,
    broadcast: (event) => events.push(event),
    cacheRoot,
    ttsRegistry,
    // Uses the fixture provider, not a stub: it needs no credentials, so the harness runs on a fresh checkout.
    llm,

    // Never touch disk, and never wait on a real channel-occupancy estimate.
    storeAudio: async () => `test://audio/${spoken.length}`,
    estimateSpeechDurationMs: () => 0,
    // Persist immediately: the restart tests assert what actually reached disk.
    coalesceMs: 0,
    broadcastIntervalMs: 0,
    // Exercise the real take-pacing path with no artificial pause.
    takeBeatMs: 0,
  });

  const seeded = await seedContractGoofs({
    db,
    goofsDir: GOOFS_DIR,
    streamerId: "test-streamer",
    cacheRoot,
  });

  return {
    db,
    manager,
    simulated,
    twitch,
    simulatedTwitch,
    twitchPlatform,
    seeded,
    events,
    spoken,
    eventsFor: (instanceId) =>
      events.filter((event) => event.goofInstanceId === instanceId),
    async shutdown() {
      await manager.shutdown();
      (db as unknown as { $client: { close(): void } }).$client.close();
    },
  };
}

export function seededGoof(platform: TestPlatform, definitionId: string): SeededGoof {
  const goof = platform.seeded.find((s) => s.definitionId === definitionId);
  if (!goof) throw new Error(`Fixture ${definitionId} was not seeded`);
  return goof;
}

/** Goof handlers are async; polling beats guessing at how many microtasks to await. */
export async function waitFor(
  predicate: () => boolean,
  message = "condition never became true",
  timeoutMs = 2000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for: ${message}`);
}
