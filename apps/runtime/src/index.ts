import { createServer } from "node:http";
import { createFixtureProvider, resolveLlmProvider } from "@goofs/llm";
import { resolveTtsRegistry } from "@goofs/tts";
import { env } from "./env";
import { db } from "./db";
import { SimulatedChatSource } from "./chatSource/simulated";
import { TWITCH_SOURCE, TwitchChatSource } from "./chatSource/twitch";
import { GoofManager } from "./goof/manager";
import { GenerationJobs } from "./goof/generation";
import { pruneGenerationHistory } from "./goof/generationRetention";
import { seedContractGoofs } from "./goof/seed";
import { createHttpServer } from "./httpServer";
import { attachWsServer, broadcast, setOverlayEventHandler } from "./wsServer";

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

  // Declared here and assigned below, because the manager and the rehearsal source genuinely
  // need each other: the manager runs on the router the simulator sits behind, and the
  // simulator asks the manager which pool commands exist. The cycle is a declaration-order
  // one only — nothing calls `poolCommands()` until a goof is running, long after both exist.
  let manager: GoofManager | undefined;

  // Both chat sources run for the whole process; each goof instance's router picks which it
  // is wired to, by its persisted `chatMode` (see `GoofManager`). Rehearsal is not a separate
  // environment — it is the same live goof runtime reading fabricated chat instead of the
  // channel, and a goof cannot tell the difference because nothing generated ever branches on
  // it. The simulator wears the identity of the source it stands in for, so a goof reading
  // `msg.source` in rehearsal sees exactly what it will see live; announcing itself as a
  // simulator would hand generated code a way to detect that it is being rehearsed.
  const simulated = new SimulatedChatSource({
    source: TWITCH_SOURCE,
    // Always the fixture, never the deployment's vendor — even when a key is configured for
    // goof creation. Auto-chatter runs on a bare interval for as long as the runtime is up, so
    // wiring it to a paid vendor turns "left the rehearsal on" into unbounded spend on fake
    // people talking. Goof *generation* is the only thing that may reach the real vendor; a
    // rehearsal chat line is not worth a metered call.
    llm: createFixtureProvider(),
    // Every pool registered by the running goofs on simulated chat. One rehearsal channel
    // feeds every such instance, exactly as one Twitch channel does — a rehearsal with a
    // different fan-out shape than the live path would be rehearsing something we never run.
    poolCommands: () => manager?.poolCommands() ?? [],
  });
  // Constructed eagerly (the constructor only stores db + streamerId) so the manager always
  // has a source object to route `live` instances to; `connectTwitch` opens the socket.
  const twitch = new TwitchChatSource(db, env.streamerId);

  manager = new GoofManager({
    db,
    simulated,
    twitch,
    connectTwitch: () => twitch.connect(),
    broadcast: (event) => broadcast(event.goofInstanceId, event),
    cacheRoot: env.goofCacheDir,
    ttsRegistry,
    llm,
    rehearsal: () => ({
      autoChatter: simulated.isAutoChattering(),
      castSize: simulated.cast().length,
      generation: { provider: llm.name, real: llm.real },
    }),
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

  // The one thing the browser tells the runtime: a line stopped playing. Routed to the
  // instance the socket belongs to, so an overlay can only ever report on its own speech.
  setOverlayEventHandler((goofInstanceId, event) => {
    if (event.type === "speechEnded") manager?.get(goofInstanceId)?.speechEnded(event.speechId);
  });

  server.listen(env.httpPort, () => {
    console.log(`[runtime] http + ws listening on :${env.httpPort}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[runtime] ${signal} — flushing goof state`);
    // Suspend rather than stop: `running` must survive, or boot comes back up with nothing.
    await manager.shutdown();
    twitch.disconnect();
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
