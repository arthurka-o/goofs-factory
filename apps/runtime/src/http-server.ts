import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { eq } from "drizzle-orm";
import { goofDefinitions, goofInstances, type Db } from "@goofs/db";
import { resolveLlmProvider } from "@goofs/llm";
import { registeredDrivers } from "@goofs/harness";
import type {
  ControlDispatch,
  PlatformAction,
  PickedId,
  SubmittedScenario,
} from "@goofs/types";
import { env } from "./env";
import { CONTRACT_GOOFS } from "./goof/seed";
import type { RunJobs } from "./generation/jobs";
import { GenerationUnavailableError } from "./goof/errors";
import {
  canReviseInPlace,
  deleteImpact,
  deleteInstance,
  forkDefinition,
  installFromLibrary,
  listLibrary,
  listVersions,
} from "./goof/library";
import type { GoofManager } from "./goof/manager";
import type { SimulatedChatSource } from "./chat/simulated";

export interface HttpServerDeps {
  db: Db;
  manager: GoofManager;
  /** Injection, bursts and the cast drive this directly; instance routing is the manager's. */
  simulated: SimulatedChatSource;
  /** The job map the generation routes below run on. */
  runs: RunJobs;
}

/** Privileged control actions reach this server only via the Next.js API route, which attaches the internal token server-side. */
export function createHttpServer(deps: HttpServerDeps) {
  const app = express();
  // inflate: false refuses compressed request bodies; this parser runs above the internal-token gate, so a crafted body would be decoded before authentication.
  app.use(express.json({ limit: "1mb", inflate: false }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // The <audio> element cannot send a header; the CORS grant is required because the overlay runs on another origin and its AnalyserNode reads a tainted stream as silence.
  app.get("/tts/:file", (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const dir = env.ttsAudioDir;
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

  app.get("/goofs/new", (_req, res) => {
    const provider = resolveLlmProvider();
    res.json({
      ok: true,
      provider: { name: provider.name, model: provider.model, real: provider.real },
      examples: CONTRACT_GOOFS.map(({ name, description }) => ({ name, description })),
    });
  });

  /** override is honoured only when the triage refusal was marked overridable (TriageReport.overridable); scenarios present means the streamer already approved the build. */
  app.post(
    "/goofs",
    (req, res) => {
      const body = req.body as {
        streamerId?: unknown;
        description?: unknown;
        override?: unknown;
        scenarios?: unknown;
        picked?: unknown;
      };
      const description = String(body.description ?? "").trim();
      if (!description) {
        res.status(400).json({ ok: false, error: "Describe the goof you want." });
        return;
      }
      // The web app attaches the signed-in account; only the runtime's own CLI omits it, and that
      // path does not come through here.
      const streamerId = String(body.streamerId ?? "").trim();
      if (!streamerId) {
        res.status(400).json({ ok: false, error: "streamerId is required" });
        return;
      }

      const picked = toPicked(body.picked);
      if ("error" in picked) {
        res.status(400).json({ ok: false, error: picked.error });
        return;
      }

      try {
        const job = deps.runs.start({
          streamerId,
          description,
          picked: picked.picked,
          override: body.override === true,
          scenarios: toSubmittedScenarios(body.scenarios),
        });
        res.json({ ok: true, job });
      } catch (err) {
        // 409 rather than 500: nothing is broken, the request is just not one we will serve —
        // a build already running for this streamer, or the daily token cap.
        if (err instanceof GenerationUnavailableError) {
          res.status(409).json({ ok: false, error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  /** 404 covers both 'no such job' and 'not yours': RunJobs.get reports a streamer mismatch as absent, so a 403 would confirm the id exists. */
  app.get(
    "/goofs/jobs/:id",
    (req, res) => {
      const streamerId =
        typeof req.query.streamerId === "string" ? req.query.streamerId : "";
      if (!streamerId) {
        res.status(400).json({ ok: false, error: "streamerId is required" });
        return;
      }
      const job = deps.runs.get(req.params.id, streamerId);
      if (!job) {
        // Also what a restart looks like: jobs live in memory, so "gone" and "never existed"
        // are the same answer here, and the screen treats both as start again.
        res.status(404).json({ ok: false, error: "No such generation job" });
        return;
      }
      res.json({ ok: true, job, events: deps.runs.events(job.id) });
    }
  );

  /** 404 means 'no such job' or 'not yours'; 409 means the run already finished — it no longer listens but the streamer still sees the result via the normal poll. */
  app.delete(
    "/goofs/jobs/:id",
    (req, res) => {
      const streamerId =
        typeof req.query.streamerId === "string" ? req.query.streamerId : "";
      if (!streamerId) {
        res.status(400).json({ ok: false, error: "streamerId is required" });
        return;
      }
      const result = deps.runs.cancel(req.params.id, streamerId);
      if (!result.ok) {
        const status = result.reason === "already finished" ? 409 : 404;
        res.status(status).json({ ok: false, error: result.reason ?? "cancel failed" });
        return;
      }
      res.json({ ok: true });
    }
  );

  /** One message against the goof this instance runs. Replaces `/revise`. */
  app.post(
    "/instances/:id/chat",
    (req, res) => {
      const instance = instanceRow(deps.db, req.params.id);
      if (!instance) {
        res.status(404).json({ ok: false, error: "No such goof" });
        return;
      }
      const body = req.body as { text?: unknown; override?: unknown };
      const text = String(body.text ?? "").trim();
      if (!text) {
        res.status(400).json({ ok: false, error: "Say what you want changed." });
        return;
      }
      try {
        const job = deps.runs.startChat({
          streamerId: instance.streamerId,
          instanceId: instance.id,
          definitionId: instance.goofDefinitionId,
          fromVersion: instance.pinnedVersion,
          text,
          // "Do it anyway", answering a refusal that offered it. Whether it is offered at all was
          // decided when the refusal was written — see `TriageReport.overridable`.
          override: body.override === true,
        });
        res.json({ ok: true, job });
      } catch (err) {
        if (err instanceof GenerationUnavailableError) {
          res.status(409).json({ ok: false, error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  /** The visible chat of an instance, oldest first. Tool calls are not part of it. */
  app.get(
    "/instances/:id/chat",
    (req, res) => {
      const instance = instanceRow(deps.db, req.params.id);
      if (!instance) {
        res.status(404).json({ ok: false, error: "No such goof" });
        return;
      }
      res.json({ ok: true, messages: deps.runs.history(instance.id) });
    }
  );

  // Ownership is enforced by the web layer (instanceGuardFromRequest, signed-in streamerId); this API only checks that ids resolve.

  app.get("/library", (req, res) => {
    const streamerId = String((req.query as { streamerId?: unknown }).streamerId ?? "").trim();
    res.json({ ok: true, goofs: listLibrary(deps.db, streamerId || undefined) });
  });

  app.post("/library/:definitionId/install", (req, res) => {
    const streamerId = String((req.body as { streamerId?: unknown }).streamerId ?? "").trim();
    if (!streamerId) {
      res.status(400).json({ ok: false, error: "streamerId is required" });
      return;
    }
    try {
      res.json({ ok: true, ...installFromLibrary(deps.db, { definitionId: req.params.definitionId, streamerId }) });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  /** A goof's version history, from the instance viewing it (so `pinned` and state-compat resolve). */
  app.get("/instances/:id/versions", (req, res) => {
    const instance = instanceRow(deps.db, req.params.id);
    if (!instance) {
      res.status(404).json({ ok: false, error: "No such goof" });
      return;
    }
    const [definition] = deps.db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, instance.goofDefinitionId))
      .limit(1)
      .all();
    res.json({
      ok: true,
      definitionId: instance.goofDefinitionId,
      pinnedVersion: instance.pinnedVersion,
      visibility: definition?.visibility ?? "private",
      forkedFrom: definition?.forkedFrom ?? null,
      canRevise: definition ? canReviseInPlace(definition, instance.streamerId) : false,
      versions: listVersions(deps.db, instance.goofDefinitionId, instance.pinnedVersion),
    });
  });

  /** What deleting this instance would destroy — the panel builds its warning from this. */
  app.get("/instances/:id/delete-impact", (req, res) => {
    const impact = deleteImpact(deps.db, req.params.id);
    if (!impact) {
      res.status(404).json({ ok: false, error: "No such goof" });
      return;
    }
    res.json({ ok: true, impact });
  });

  /** Delete a streamer's installation. A private definition with no instance left goes too. */
  app.delete("/instances/:id", async (req, res) => {
    const instance = instanceRow(deps.db, req.params.id);
    if (!instance) {
      res.status(404).json({ ok: false, error: "No such goof" });
      return;
    }
    await deps.manager.forget(req.params.id);
    const result = deleteInstance(deps.db, req.params.id);
    res.json({ ok: true, ...result });
  });

  /** Promote / rollback: repin this instance to another version of its definition. */
  app.post("/instances/:id/version", async (req, res) => {
    const instance = instanceRow(deps.db, req.params.id);
    if (!instance) {
      res.status(404).json({ ok: false, error: "No such goof" });
      return;
    }
    const body = req.body as { version?: unknown; definitionId?: unknown; resetState?: unknown };
    const version = Number(body.version);
    if (!Number.isInteger(version) || version < 1) {
      res.status(400).json({ ok: false, error: "A version number is required" });
      return;
    }
    const definitionId =
      typeof body.definitionId === "string" ? body.definitionId : instance.goofDefinitionId;
    // The server decides whether state resets unless the client is explicit: an incompatible
    // `state.ts` cannot keep the old blob, and the panel already warned the streamer.
    const resetState =
      typeof body.resetState === "boolean"
        ? body.resetState
        : !deps.manager.stateCompatible(instance.id, definitionId, version);
    try {
      await deps.manager.repin(instance.id, { definitionId, version, resetState });
      res.json({ ok: true, snapshot: await deps.manager.snapshot(instance.id) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  /** "Customize": fork the library goof this instance runs into a private definition, and repin to it. */
  app.post("/instances/:id/fork", async (req, res) => {
    const instance = instanceRow(deps.db, req.params.id);
    if (!instance) {
      res.status(404).json({ ok: false, error: "No such goof" });
      return;
    }
    try {
      const fork = await forkDefinition(
        { db: deps.db, streamerId: instance.streamerId, cacheRoot: env.goofCacheDir },
        {
          definitionId: instance.goofDefinitionId,
          fromVersion: instance.pinnedVersion,
          streamerId: instance.streamerId,
        }
      );
      // v1 is a byte copy — `state.ts` is identical — so the repin keeps state and pool.
      await deps.manager.repin(instance.id, {
        definitionId: fork.definitionId,
        version: fork.version,
        resetState: false,
      });
      res.json({ ok: true, ...fork });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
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

    const handled = runtime.routeControl(body.controlId, body.value ?? null);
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
      case "setPanelMode":
        await deps.manager.setInstancePanelMode(instanceId, action.mode);
        break;
      case "setChatMode":
        await deps.manager.setInstanceChatMode(instanceId, action.mode);
        break;
      case "injectChatMessage":
        deps.simulated.inject(action.userLogin, action.text);
        break;
      /** A take replays one of the goof's own logic.test.ts cases on its live instance; progress streams over the socket as `take` events and this call returns once it has started. */
      case "playTake":
        await deps.manager.playTake(instanceId, action.index, action.mode);
        break;
      case "stopTake":
        await deps.manager.stopTake();
        break;
      case "takeStep":
        deps.manager.takeStep();
        break;
      case "setFiller":
        deps.manager.setFiller(action.on);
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
    // dotfiles: 'allow' is required: the compiled cache lives in .goof-cache, and sendFile's default of 'ignore' 404s on any dotted path component.
    res.sendFile(path, { dotfiles: "allow" });
  });

  app.use(errorHandler);

  return app;
}

/** A pick must name a registered driver: an unknown id is refused with its name, not dropped in silence. */
function toPicked(raw: unknown): { picked: PickedId[] } | { error: string } {
  const registered = registeredDrivers().map((info) => info.id);
  const picked: PickedId[] = [];
  if (raw !== undefined && raw !== null) {
    if (!Array.isArray(raw)) return { error: "picked must be a list of driver ids" };
    for (const entry of raw) {
      if (typeof entry !== "string") return { error: "picked must be a list of driver ids" };
      if (!registered.includes(entry as PickedId)) {
        return { error: `No driver is registered for "${entry}".` };
      }
      picked.push(entry as PickedId);
    }
  }
  // An empty pick falls back to the first registered driver: a request that names no reach
  // still gets one.
  if (picked.length === 0) {
    const first = registered[0];
    return { picked: first ? [first] : [] };
  }
  return { picked };
}
/** Scenario input is untrusted and reaches a prompt: keep only a non-empty string and two booleans; `outward` is re-derived in the second pass, so a client lie buys nothing. */
function toSubmittedScenarios(raw: unknown): SubmittedScenario[] {
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { text, outward, edited } = entry as Record<string, unknown>;
    const sentence = typeof text === "string" ? text.trim() : "";
    if (sentence.length === 0) return [];
    return [{ text: sentence, outward: outward === true, edited: edited === true }];
  });
}

function instanceRow(db: Db, id: string) {
  const [row] = db.select().from(goofInstances).where(eq(goofInstances.id, id)).limit(1).all();
  return row;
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

/** Failures must answer as { ok: false, error } JSON: never let a raw HTML 500 with a stack trace reach the browser. */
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
