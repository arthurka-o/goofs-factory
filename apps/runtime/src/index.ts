import { createServer } from "node:http";
import { resolveLlmProvider } from "@goofs/llm";
import { resolveTtsRegistry } from "@goofs/tts";
import { env } from "./env";
import { db } from "./db";
import { SimulatedChatSource } from "./chatSource/simulated";
import { TWITCH_SOURCE, TwitchChatSource } from "./chatSource/twitch";
import { SimulatedTwitchSource } from "@goofs/twitch";
import { TwitchAuthSession, TwitchPlatformSource } from "@goofs/twitch/real";
import { GoofManager } from "./goof/manager";
import { GenerationJobs } from "./goof/generation";
import { pruneGenerationHistory } from "./goof/generationRetention";
import { seedContractGoofs } from "./goof/seed";
import { createHttpServer } from "./httpServer";
import { attachWsServer, broadcast, setOverlayEventHandler } from "./wsServer";
import { pruneTtsCache } from "./ttsPrune";

async function main(): Promise<void> {
  // Resolved once, here, and passed down from this point. Everything downstream sees a
  // TtsProvider and an LlmProvider and never learns which vendor either is. With no
  // credentials configured they are the local stand-ins, so the whole speech and generation
  // path still runs on a fresh checkout.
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

  // Both chat sources run for the whole process; each goof instance's router picks which it is
  // wired to, by its persisted `chatMode` (see `GoofManager`). Rehearsal is not a separate
  // environment — it is the same live goof runtime reading simulated chat instead of the
  // channel, and a goof cannot tell the difference because nothing generated ever branches on
  // it. The simulator wears the identity of the source it stands in for, so a goof reading
  // `msg.source` in rehearsal sees exactly what it will see live; announcing itself as a
  // simulator would hand generated code a way to detect that it is being rehearsed.
  const simulated = new SimulatedChatSource({ source: TWITCH_SOURCE });
  // One auth session for the streamer, shared by both real Twitch sources so they do not race
  // each other persisting Twitch's rotated refresh token. Nothing connects until an instance
  // goes `live`; `connectTwitch` / `connectTwitchPlatform` open their sockets.
  const twitchAuth = new TwitchAuthSession({
    db,
    streamerId: env.streamerId,
    clientId: env.twitchClientId,
    clientSecret: env.twitchClientSecret,
  });
  // Constructed eagerly (the constructors only stash the session) so the manager always has a
  // source object to route `live` instances to.
  const twitch = new TwitchChatSource(twitchAuth);

  // The same pair one namespace over — Twitch viewer count + stream events behind `goof.twitch`.
  const simulatedTwitch = new SimulatedTwitchSource({ source: TWITCH_SOURCE });
  const twitchPlatform = new TwitchPlatformSource({ authSession: twitchAuth });

  const manager = new GoofManager({
    db,
    simulated,
    twitch,
    connectTwitch: () => twitch.connect(),
    simulatedTwitch,
    twitchPlatform,
    connectTwitchPlatform: () => twitchPlatform.connect(),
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
  for (const goof of seeded) {
    console.log(
      `[runtime] seeded ${goof.definitionId} v${goof.version} as instance ${goof.instanceId}`
    );
  }

  // The generation log holds streamer-authored text; past the retention window a run's words
  // are stripped and its counts kept. Off by default (`GENERATION_RETENTION_DAYS=0`) — this
  // no-ops until there is real text to protect. Boot is the trigger when it is on: a streamer
  // builds a goof now and then, not on a schedule, so a daily job would mostly run over nothing.
  const pruned = pruneGenerationHistory(db, { olderThanDays: env.generationRetentionDays });
  if (pruned.redactedRuns > 0) {
    console.log(`[runtime] redacted ${pruned.redactedRuns} generation run(s) past the retention window`);
  }

  // TTS audio cache — oldest-first eviction to stay under `BETA_TTS_CACHE_BYTES`. TTS files
  // are not a replay path, so losing a stale file is free; we boot more often than the cache
  // could plausibly need sweeping, and the check is O(n) over a directory that is bounded by
  // its own cap.
  const ttsDir = process.env.TTS_AUDIO_DIR ?? "";
  if (ttsDir) {
    const ttsPrune = await pruneTtsCache(ttsDir, env.ttsCacheBytes);
    if (ttsPrune.deletedFiles > 0) {
      console.log(
        `[runtime] pruned ${ttsPrune.deletedFiles} TTS file(s) ` +
          `(${(ttsPrune.bytesBefore / 1024 / 1024).toFixed(1)} MB → ` +
          `${(ttsPrune.bytesAfter / 1024 / 1024).toFixed(1)} MB)`
      );
    }
  }

  // Resumes whatever was live when the process last went away — a mid-stream deploy or
  // crash is a recoverable event, not a manual repair.
  await manager.bootRunning();

  const app = createHttpServer({
    db,
    manager,
    simulated,
    generation: new GenerationJobs({
      db,
      goofsDir: env.goofsDir,
      cacheRoot: env.goofCacheDir,
      streamerId: env.streamerId,
    }),
  });

  const server = createServer(app);
  attachWsServer(server);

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
    twitch.disconnect();
    twitchPlatform.disconnect();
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
