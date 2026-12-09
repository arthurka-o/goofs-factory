import { createServer } from "node:http";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import { createHarness, createModel, readBrandPalette, registerIntegrations } from "@goofs/harness";
import { resolveLlmProvider, resolveLlmVendor } from "@goofs/llm";
import { resolveTtsRegistry } from "@goofs/tts";
import { env } from "./env";
import { db } from "./db";
import { SimulatedChatSource } from "./chat/simulated";
import { TWITCH_SOURCE } from "./chat/twitch";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { TWITCH_ABI } from "@goofs/twitch/abi";
import { GoofManager } from "./goof/manager";
import { TwitchSources } from "./platform/twitch";
import { loadWorkedExample } from "./goof/example";
import { RunJobs } from "./generation/jobs";
import { pruneGenerationHistory } from "./generation/generation-retention";
import { createIconStock } from "./generation/icon-stock";
import { backfillIcons, type IconDeps } from "./generation/goof-icon";
import { seedContractGoofs } from "./goof/seed";
import { runBundleTests } from "./generation/test-runner";
import { createHttpServer } from "./http-server";
import { attachWsServer, broadcast, setOverlayEventHandler, setOverlayTokenVerifier } from "./ws-server";
import { pruneTtsCache } from "./tts-prune";

async function main(): Promise<void> {
  // Without credentials, TTS and LLM resolve to local stand-ins; speech and generation still run on a fresh checkout.
  const ttsRegistry = resolveTtsRegistry();
  console.log(
    `[runtime] TTS providers: ${ttsRegistry.available.map((p) => p.name).join(", ")} ` +
      `(default ${ttsRegistry.default.name})`
  );

  const llm = resolveLlmProvider();
  console.log(
    `[runtime] LLM provider: ${llm.name} (${llm.model})` +
      (llm.real ? "" : " — scripted output, not a real model")
  );

  registerIntegrations([TWITCH_ABI]);

  // Generation needs a real LLM vendor; with no keys the checkout still boots and reports it at the first build.
  const harness = createHarness({
    model: createModel(resolveLlmVendor()),
    runTests: (files, signal) => runBundleTests(files, { signal }),
    example: await loadWorkedExample(env.goofsDir),
  });

  // The simulator reports the identity of the source it stands in for; never label it a simulator, or generated code could detect rehearsal.
  const simulated = new SimulatedChatSource({ source: TWITCH_SOURCE });
  const twitchSources = new TwitchSources({
    db,
    clientId: env.twitchClientId,
    clientSecret: env.twitchClientSecret,
  });

  // The simulated mirror one namespace over — Twitch viewer count + stream events dressed as
  // the real source. Always live, never streamer-scoped.
  const simulatedTwitch = new SimulatedTwitchSource({ source: TWITCH_SOURCE });

  const manager = new GoofManager({
    db,
    simulated,
    twitchSources,
    simulatedTwitch,
    broadcast: (event) => broadcast(event.goofInstanceId, event),
    cacheRoot: env.goofCacheDir,
    ttsRegistry,
    llm,
  });

  const seeded = await seedContractGoofs({
    db,
    goofsDir: env.goofsDir,
    streamerId: env.streamerId,
    cacheRoot: env.goofCacheDir,
  });

  // One catalogue for every mark: seeded goofs, forked goofs and the ones generation draws. The
  // palette is read from the app's stylesheet, so a brand colour is written once.
  const iconDeps: IconDeps = {
    db,
    harness,
    stock: createIconStock({
      cataloguePath: join(env.iconDir, "catalogue.json"),
      cacheDir: join(env.iconDir, "parts"),
    }),
    palette: readBrandPalette(env.brandCssPath),
  };
  for (const goof of seeded) {
    console.log(
      `[runtime] seeded ${goof.definitionId} v${goof.version} as instance ${goof.instanceId}`
    );
  }

  // Definitions that never went through a build (seeded, forked) get their mark here, once.
  void backfillIcons(iconDeps).catch((err: unknown) => {
    console.warn(`[icon] backfill stopped: ${err instanceof Error ? err.message : String(err)}`);
  });

  // Past the retention window a run's text is stripped and its counts kept; off by default (GENERATION_RETENTION_DAYS=0).
  // Pruning runs at boot only.
  const pruned = pruneGenerationHistory(db, { olderThanDays: env.generationRetentionDays });
  if (pruned.redactedRuns > 0) {
    console.log(`[runtime] redacted ${pruned.redactedRuns} generation run(s) past the retention window`);
  }

  // The prune directory must be the one audio is written to and served from; a cache never pruned has no size ceiling.
  const ttsPrune = await pruneTtsCache(env.ttsAudioDir, env.ttsCacheBytes);
  if (ttsPrune.deletedFiles > 0) {
    console.log(
      `[runtime] pruned ${ttsPrune.deletedFiles} TTS file(s) ` +
        `(${(ttsPrune.bytesBefore / 1024 / 1024).toFixed(1)} MB → ` +
        `${(ttsPrune.bytesAfter / 1024 / 1024).toFixed(1)} MB)`
    );
  }

  // Resumes whatever was live when the process last went away — a mid-stream deploy or
  // crash is a recoverable event, not a manual repair.
  await manager.bootRunning();

  const app = createHttpServer({
    db,
    manager,
    simulated,
    runs: new RunJobs({ db, cacheRoot: env.goofCacheDir, harness, icon: iconDeps }),
  });

  const server = createServer(app);
  attachWsServer(server);

  // The socket proves it holds the overlay token, the same one the overlay URL carries. Without
  // it the socket is refused, so guessing an instance id is not enough to read its state.
  setOverlayTokenVerifier((goofInstanceId, token) => {
    const row = db
      .select({ overlayToken: goofInstances.overlayToken })
      .from(goofInstances)
      .where(eq(goofInstances.id, goofInstanceId))
      .get();
    return row?.overlayToken === token;
  });

  // The one thing the browser tells the runtime: a line or a clip stopped playing. Routed to
  // the instance the socket belongs to, so an overlay can only ever report on its own audio.
  setOverlayEventHandler((goofInstanceId, event) => {
    if (event.type === "speechEnded") manager?.get(goofInstanceId)?.speechEnded(event.speechId);
    if (event.type === "audioEnded") manager?.get(goofInstanceId)?.audioEnded(event.clipId);
  });

  server.listen(env.httpPort, () => {
    console.log(`[runtime] http + ws listening on :${env.httpPort}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[runtime] ${signal} — flushing goof state`);
    // Suspend rather than stop: `running` must survive, or boot comes back up with nothing.
    await manager.shutdown();
    twitchSources.disconnectAll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[runtime] failed to start:", err);
  process.exit(1);
});
