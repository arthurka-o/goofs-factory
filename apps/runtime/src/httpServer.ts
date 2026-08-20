import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { goofInstances, type Db } from "@goofs/db";
import type { ControlDispatch, PlatformAction } from "@goofs/types";
import { env } from "./env";
import type { GoofManager } from "./goof/manager";
import type { ChatSourceRouter } from "./chatSource/router";
import type { SimulatedChatSource } from "./chatSource/simulated";

export interface HttpServerDeps {
  db: Db;
  manager: GoofManager;
  router: ChatSourceRouter;
  simulated: SimulatedChatSource;
  /** Swapping to live chat needs credentials, so it's injected rather than built here. */
  connectLive: () => Promise<void>;
}

/**
 * Internal API. The browser never talks to this directly for anything privileged — control
 * actions go browser -> Next.js API route -> here, with the internal token attached
 * server-side, which keeps the overlay token gate in one place.
 */
export function createHttpServer(deps: HttpServerDeps) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // TTS audio is fetched by the overlay's <audio> element, so it cannot require a header.
  // Nothing sensitive is here: the filenames are random UUIDs.
  //
  // CORS matters more than it looks: the overlay page is served by the Next app on a
  // different origin, and without an explicit grant the AnalyserNode reads a tainted stream
  // as pure silence — audible speech, motionless avatar, no error anywhere.
  app.get("/tts/:file", (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const dir = process.env.TTS_AUDIO_DIR ?? join(process.cwd(), "data", "tts");
    const file = join(dir, basename(req.params.file));
    if (!existsSync(file)) {
      res.status(404).json({ ok: false, error: "No such audio" });
      return;
    }
    res.sendFile(file);
  });

  app.use(requireInternalToken);

  app.get("/instances", (_req, res) => {
    const rows = deps.db.select().from(goofInstances).all();
    res.json({ ok: true, instances: rows });
  });

  app.get("/instances/:id/snapshot", async (req, res) => {
    res.json({ ok: true, snapshot: await deps.manager.snapshot(req.params.id) });
  });

  /**
   * The wire format is `{ controlId, value }` and stays open by construction — the platform
   * never enumerates a goof's controls in its own types, so `cell:7` needs no special case.
   */
  app.post("/instances/:id/control", async (req, res) => {
    const body = req.body as Partial<ControlDispatch>;
    if (typeof body.controlId !== "string") {
      res.status(400).json({ ok: false, error: "controlId is required" });
      return;
    }

    const runtime = deps.manager.get(req.params.id);
    if (!runtime?.isRunning()) {
      res.status(409).json({ ok: false, error: "Goof is not running" });
      return;
    }

    const handled = runtime.dispatchControl(body.controlId, body.value ?? null);
    res.json({ ok: true, handled });
  });

  /** Platform controls are a separate channel from goof controls, deliberately. */
  app.post("/instances/:id/platform", async (req, res) => {
    const action = req.body as PlatformAction;
    const instanceId = req.params.id;

    switch (action?.type) {
      case "start":
        await deps.manager.startInstance(instanceId);
        break;
      case "stop":
        await deps.manager.stopInstance(instanceId);
        break;
      case "resetState": {
        const runtime = await deps.manager.load(instanceId);
        await runtime.resetState();
        break;
      }
      case "setChatMode":
        if (action.mode === "live") await deps.connectLive();
        else deps.router.setActive(deps.simulated, "dry");
        break;
      case "injectChatMessage":
        deps.simulated.inject(action.userLogin, action.text);
        break;
      /**
       * Description-aware, and the description comes from the definition rather than from the
       * browser: the panel would only be echoing back what it was shown, and the runtime
       * already holds the authoritative row.
       *
       * The cast is process-wide — one rehearsal channel feeding every running goof, mirroring
       * the one live channel — so this reads as "rehearse *for* this goof", not "rehearse this
       * goof alone".
       */
      case "startAutoChatter": {
        const { definition } = await deps.manager.snapshot(instanceId);
        deps.simulated.startAutoChatter({
          description: `${definition.name}: ${definition.description}`,
          messagesPerMinute: action.messagesPerMinute,
        });
        break;
      }
      case "stopAutoChatter":
        deps.simulated.stopAutoChatter();
        break;
      case "burstChat":
        deps.simulated.burst(action.count, { command: action.command });
        break;
      case "setVoiceBindings": {
        const runtime = await deps.manager.load(instanceId);
        runtime.setVoiceBindings(action.bindings);
        break;
      }
      default:
        res.status(400).json({ ok: false, error: `Unknown platform action` });
        return;
    }

    res.json({ ok: true, snapshot: await deps.manager.snapshot(instanceId) });
  });

  /**
   * The compiled view chunk. Content-addressed in the path, so a Browser Source's aggressive
   * caching becomes an asset rather than an hour lost to debugging something already fixed.
   */
  app.get("/instances/:id/view/:hash", (req, res) => {
    const path = deps.manager.viewChunkPath(req.params.hash);
    if (!path || !existsSync(path)) {
      res.status(404).json({ ok: false, error: "No view chunk for that bundle" });
      return;
    }
    res.type("application/javascript");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    // `dotfiles: "allow"` is load-bearing, not tidying: the compiled cache lives in
    // `.goof-cache`, and sendFile's default of "ignore" 404s on any path with a dotted
    // component. That 404 is why the overlay's view chunk never loaded and the overlay has
    // never rendered. Nothing here is user-supplied — the hash is looked up in the compiled
    // map and the file's existence is checked above — so there is no traversal to open up.
    res.sendFile(path, { dotfiles: "allow" });
  });

  app.use(errorHandler);

  return app;
}

function requireInternalToken(req: Request, res: Response, next: NextFunction): void {
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token !== env.internalApiToken) {
    res.status(401).json({ ok: false, error: "Bad internal token" });
    return;
  }
  next();
}

/**
 * Every failure leaves as `{ ok: false, error }`. The first build leaked a raw HTML 500 with
 * a full stack trace when a route threw, which is both a bad debugging experience and the
 * wrong thing to hand a browser.
 */
function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error("[runtime http]", err);
  if (res.headersSent) return;
  res.status(500).json({ ok: false, error: message });
}
