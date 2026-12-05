import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb, type Db } from "@goofs/db";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import type { SynthesisRequest, TtsProvider, TtsRegistry } from "@goofs/tts";
import type { RuntimeEvent } from "@goofs/types";
import { SimulatedChatSource } from "../src/chatSource/simulated";
import { TWITCH_SOURCE } from "../src/chatSource/twitch";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { createFixtureProvider } from "@goofs/llm";
import { readAllBundleFiles } from "../src/goof/bundleFiles";
import { GoofManager } from "../src/goof/manager";
import { seedContractGoofs, type SeededGoof } from "../src/goof/seed";
import { TwitchSources } from "../src/twitch/registry";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(TEST_DIR, "..", "..", "..");
export const GOOFS_DIR = join(REPO_ROOT, "goofs");

/**
 * A checked-in bundle, exactly as the loader would receive it.
 *
 * Every file in the directory, not only the ones a test happens to care about — the loader's
 * job is to compile whatever a bundle contains, and a reader that filtered by extension would
 * quietly stop handing it the cases it exists to handle.
 *
 * That is why this asks for {@link readAllBundleFiles} and not the filtered reader the
 * seeder uses: the difference between the two is exactly the point, so it is a named choice
 * here rather than a flag somebody can flip by accident.
 *
 * `@goofs/contract-goofs` is a devDependency of this app for the build graph rather than the
 * import graph: nothing here imports it, but turbo hashes a package's dependencies, and
 * without that edge a changed goof leaves these tests cached and green.
 */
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
  /**
   * Stands in for the real platform source, so a test can exercise `live`-chat routing without
   * credentials. A `SimulatedChatSource` wearing the Twitch identity — `inject` on it lands on
   * instances the manager has routed to `live`.
   */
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

/**
 * A whole platform, in-process, against a scratch database.
 *
 * The point of building this at M2 rather than M9: M2's "done when" conditions *are* the
 * regression suite for the thing that failed last time, so writing them as an automated
 * harness now means every later milestone is checked against them for free. Left as manual
 * checks, they get run once.
 *
 * Deliberately needs no credentials and spends nothing metered — TTS is faked at the seam,
 * chat is simulated, and bingo touches nothing external at all. That is what lets this run
 * in CI on every commit rather than twice and then never again.
 */
export async function createTestPlatform(dir: string): Promise<TestPlatform> {
  const db = createDb(join(dir, "test.db"));
  const cacheRoot = join(dir, "goof-cache");

  const llm = createFixtureProvider();

  // Both wear the Twitch identity, exactly as production does: dry-mode stands in for the real
  // channel, so a goof reading `msg.source` cannot tell rehearsal from live.
  const simulated = new SimulatedChatSource({ source: TWITCH_SOURCE });
  /**
   * Stands in for the real Twitch chat source. The harness plugs it into the registry as the
   * `chat` factory output, so when the manager asks for the chat source for any streamer id
   * the registry hands back this same `SimulatedChatSource`. Tests call `inject` on it to
   * drive `live`-routed goofs without credentials.
   */
  const twitch = new SimulatedChatSource({ source: TWITCH_SOURCE });

  // The Twitch platform sources, both simulated: a test exercises `goof.twitch` without
  // credentials by driving `platform.simulatedTwitch` directly (viewer count, raids, subs),
  // exactly as it drives `platform.simulated` for chat. `twitchPlatform` plays the same role
  // for `live`-routed goofs and is exposed on `platform.twitchPlatform` so tests can drive it.
  const simulatedTwitch = new SimulatedTwitchSource({ source: TWITCH_SOURCE });
  const twitchPlatform = new SimulatedTwitchSource({ source: TWITCH_SOURCE });

  /**
   * One registry for every test, with simulated sources plugged in for both factories. Every
   * streamer id resolves to the same `twitch` / `twitchPlatform` singletons, which is fine
   * because nothing here distinguishes one streamer from another at the source level —
   * `msg.source` is what a goof keys off, and that is the same on both.
   */
  const twitchSources = new TwitchSources({
    db,
    clientId: "",
    clientSecret: "",
    createChat: () => twitch,
    createPlatform: () => twitchPlatform,
  });

  const events: RuntimeEvent[] = [];

  /**
   * A fake TTS vendor. That this is a plain `TtsProvider` and needs nothing else — no
   * filesystem, no URL minting, no queueing — is itself the check that provider concerns and
   * platform concerns actually separated.
   */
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

  /**
   * Two fake vendors, not one. A registry with a single provider cannot tell "resolves the
   * bound vendor" from "always uses the only vendor there is" — the same argument the two
   * contract goofs exist for, one layer down.
   */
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
    // The fixture rather than a stub: it needs no credentials, so the harness keeps its
    // promise of running on a fresh checkout, and it is the same provider the runtime
    // itself falls back to.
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
