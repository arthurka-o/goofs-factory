import { createServer } from "node:http";
import { resolveTtsRegistry } from "@goofs/tts";
import { env } from "./env";
import { db } from "./db";
import { ChatSourceRouter } from "./chatSource/router";
import { SimulatedChatSource } from "./chatSource/simulated";
import { TWITCH_SOURCE, TwitchChatSource } from "./chatSource/twitch";
import { GoofManager } from "./goof/manager";
import { seedContractGoofs } from "./goof/seed";
import { createHttpServer } from "./httpServer";
import { attachWsServer, broadcast } from "./wsServer";

async function main(): Promise<void> {
  // Dry-mode is the default, and it is not a separate environment: it is the same live goof
  // runtime with the chat data source swapped. A goof cannot tell the difference, which is
  // the whole point — nothing generated ever branches on it.
  // The simulator wears the identity of the source it replaces, so a goof reading
  // `msg.source` in rehearsal sees exactly what it will see live. Announcing itself as a
  // simulator would hand generated code a way to detect that it is being rehearsed, which is
  // the one thing dry-mode may not do.
  const simulated = new SimulatedChatSource(TWITCH_SOURCE);
  const router = new ChatSourceRouter(simulated, "dry");
  let twitch: TwitchChatSource | null = null;

  // Resolved once, here. Everything downstream sees a TtsProvider and never learns which
  // vendor it is; with no credentials configured this is the silent provider, so the whole
  // speech path still runs.
  const ttsRegistry = resolveTtsRegistry();
  console.log(
    `[runtime] TTS providers: ${ttsRegistry.available.map((p) => p.name).join(", ")} ` +
      `(default ${ttsRegistry.default.name})`
  );

  const manager = new GoofManager({
    db,
    chat: router,
    broadcast: (event) => broadcast(event.goofInstanceId, event),
    cacheRoot: env.goofCacheDir,
    ttsRegistry,
    chatMode: () => router.mode(),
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

  // Resumes whatever was live when the process last went away — a mid-stream deploy or
  // crash is a recoverable event, not a manual repair.
  await manager.bootRunning();

  const app = createHttpServer({
    db,
    manager,
    router,
    simulated,
    connectLive: async () => {
      twitch ??= new TwitchChatSource(db, env.streamerId);
      await twitch.connect();
      router.setActive(twitch, "live");
    },
  });

  const server = createServer(app);
  attachWsServer(server);

  server.listen(env.httpPort, () => {
    console.log(`[runtime] http + ws listening on :${env.httpPort}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[runtime] ${signal} — flushing goof state`);
    // Suspend rather than stop: `running` must survive, or boot comes back up with nothing.
    await manager.shutdown();
    twitch?.disconnect();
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
