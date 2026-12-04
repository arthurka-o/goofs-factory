import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { eq } from "drizzle-orm";
import { goofDefinitions, goofInstances, type Db } from "@goofs/db";
import { resolveLlmProvider } from "@goofs/llm";
import type {
  ControlDispatch,
  PlatformAction,
  PlatformId,
  SubmittedScenario,
} from "@goofs/types";
import { env } from "./env";
import { placeholderDescription } from "./goof/example";
import type { GenerationJobs } from "./goof/generation";
import type { RunJobs } from "./goof/jobs";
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
import type { SimulatedChatSource } from "./chatSource/simulated";

export interface HttpServerDeps {
  db: Db;
  manager: GoofManager;
  /** Injection, bursts and the cast drive this directly; instance routing is the manager's. */
  simulated: SimulatedChatSource;
  /**
   * The old generation path, which nothing here calls any more. It stays in the shape only until
   * integration wires `runs` from `index.ts` and deletes the old files with it.
   */
  generation: GenerationJobs;
  /** The job map the generation routes below run on. */
  runs?: RunJobs;
}

/**
 * Internal API. The browser never talks to this directly for anything privileged — control
 * actions go browser -> Next.js API route -> here, with the internal token attached
 * server-side, which keeps the overlay token gate in one place.
 */
export function createHttpServer(deps: HttpServerDeps) {
  const app = express();
  // inflate: false refuses a request body that arrives compressed. body-parser 2.x
  // (Express 5) inflates gzip, deflate and br by default, and the br path goes
  // through the Brotli decoder Node bundles — which had an out-of-bounds write
  // until 22.23.4 (CVE-2026-111497). This parser sits above the internal-token
  // gate, so an inflated body would be decoded before anything is authenticated:
  // a crafted br body would be enough to run code in this process.
  //
  // Nothing here needs a compressed body: the only client is the Next app in
  // this repo (apps/web/src/lib/runtime.ts), which posts plain JSON. Browsers
  // do not compress request bodies either. So refusing them costs nothing and
  // closes the path.
  app.use(express.json({ limit: "1mb", inflate: false }));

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

  /**
   * Everything the describe screen needs before a streamer types anything, in one call.
   *
   * The provider is on it because spending is about to be confirmed and the confirmation has
   * to name what it is confirming — "this calls deepseek-v4-pro" is the fact that makes the
   * second click meaningful rather than ceremony. The placeholder is on it because the
   * description that produced the worked example lives in the runtime's `CONTRACT_GOOFS`, and
   * the alternative is a second copy in the web app that can silently stop being the one the
   * model is taught from.
   */
  app.get("/goofs/new", (_req, res) => {
    const provider = resolveLlmProvider();
    res.json({
      ok: true,
      provider: { name: provider.name, model: provider.model, real: provider.real },
      placeholder: placeholderDescription(),
      // v1 is a 1-of-N pick with Twitch the only option. The list is here
      // rather than hardcoded in the web app so adding `youtube` is a runtime change.
      platforms: { options: [{ id: "twitch", label: "Twitch" }], default: ["twitch"] },
    });
  });

  /**
   * Starts a build and answers immediately with the job to poll: a whole build outlasts every
   * proxy in the path, so the work cannot happen inside the request.
   *
   * `override` is the streamer resubmitting past a triage refusal. Whether that is allowed at all
   * was decided when the refusal was written — see `TriageReport.overridable`. `scenarios` present
   * means this is the second call: they have read what would be built and approved it.
   */
  app.post(
    "/goofs",
    withRuns(deps, (runs, req, res) => {
      const body = req.body as {
        streamerId?: unknown;
        description?: unknown;
        override?: unknown;
        scenarios?: unknown;
        platforms?: unknown;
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

      try {
        const job = runs.start({
          streamerId,
          description,
          platforms: toPlatforms(body.platforms),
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
    })
  );

  /**
   * The poll: the job, plus every event its run has written so far.
   *
   * **Ownership is checked here**, and the check is a `streamerId` on the query string because
   * `RunJobs.get` takes the requesting streamer and reports a mismatch as absent. 404 covers both
   * "no such job" and "not yours" — a 403 would confirm the id exists.
   */
  app.get(
    "/goofs/jobs/:id",
    withRuns(deps, (runs, req, res) => {
      const streamerId =
        typeof req.query.streamerId === "string" ? req.query.streamerId : "";
      if (!streamerId) {
        res.status(400).json({ ok: false, error: "streamerId is required" });
        return;
      }
      const job = runs.get(req.params.id, streamerId);
      if (!job) {
        // Also what a restart looks like: jobs live in memory, so "gone" and "never existed"
        // are the same answer here, and the screen treats both as start again.
        res.status(404).json({ ok: false, error: "No such generation job" });
        return;
      }
      res.json({ ok: true, job, events: runs.events(job.id) });
    })
  );

  /**
   * Stop a running job. 404 covers both "no such job" and "not yours". 409 means it had already
   * finished — the run is no longer listening, but the streamer still sees their result via the
   * normal poll.
   */
  app.delete(
    "/goofs/jobs/:id",
    withRuns(deps, (runs, req, res) => {
      const streamerId =
        typeof req.query.streamerId === "string" ? req.query.streamerId : "";
      if (!streamerId) {
        res.status(400).json({ ok: false, error: "streamerId is required" });
        return;
      }
      const result = runs.cancel(req.params.id, streamerId);
      if (!result.ok) {
        const status = result.reason === "already finished" ? 409 : 404;
        res.status(status).json({ ok: false, error: result.reason ?? "cancel failed" });
        return;
      }
      res.json({ ok: true });
    })
  );

  /** One message against the goof this instance runs. Replaces `/revise`. */
  app.post(
    "/instances/:id/chat",
    withRuns(deps, (runs, req, res) => {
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
        const job = runs.startChat({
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
    })
  );

  /** The visible chat of an instance, oldest first. Tool calls are not part of it. */
  app.get(
    "/instances/:id/chat",
    withRuns(deps, (runs, req, res) => {
      const instance = instanceRow(deps.db, req.params.id);
      if (!instance) {
        res.status(404).json({ ok: false, error: "No such goof" });
        return;
      }
      res.json({ ok: true, messages: runs.history(instance.id) });
    })
  );

  // --- Library, versions, forking, and step 13 ----------------------------------------------
  //
  // Ownership is the web layer's job: `/api/instances/*` there runs `instanceGuardFromRequest`
  // before proxying, and the install/fork routes are handed the signed-in `streamerId`. This
  // internal API only checks that the ids resolve.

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
      case "setPanelMode":
        await deps.manager.setInstancePanelMode(instanceId, action.mode);
        break;
      case "setChatMode":
        await deps.manager.setInstanceChatMode(instanceId, action.mode);
        break;
      case "injectChatMessage":
        deps.simulated.inject(action.userLogin, action.text);
        break;
      /**
       * A take replays one of this goof's own `logic.test.ts` cases against its live instance
       * so the streamer can watch it on the overlay. Progress streams over the socket as
       * `take` events; this returns once it has started.
       */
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

/**
 * The scenarios as they arrive over the wire — untrusted, and reaching a prompt.
 *
 * Coerced rather than rejected: a sentence is text, and the only structural facts that matter
 * are that it is a non-empty string and that the two booleans are booleans. `outward` from a
 * browser is a hint that the second pass re-derives for anything the streamer touched, so a
 * client lying about it buys nothing; `edited` only ever costs an extra small call.
 */
/** The step-0 pick, validated. Anything unrecognised falls back to Twitch — the v1 default. */
function toPlatforms(raw: unknown): PlatformId[] {
  const known: PlatformId[] = ["twitch"];
  if (!Array.isArray(raw)) return ["twitch"];
  const picked = raw.filter((p): p is PlatformId => known.includes(p as PlatformId));
  return picked.length > 0 ? picked : ["twitch"];
}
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

/**
 * The generation routes run on `deps.runs`, which `index.ts` does not pass yet — wiring it is
 * integration's, since `index.ts` is not this unit's file. Until then they answer 503 instead of
 * crashing, and the `generation` field above is what the old callers still construct.
 */
function withRuns(
  deps: HttpServerDeps,
  handler: (runs: RunJobs, req: Request<Record<string, string>>, res: Response) => void
) {
  return (req: Request<Record<string, string>>, res: Response): void => {
    if (!deps.runs) {
      res.status(503).json({ ok: false, error: "Generation is not wired in this process" });
      return;
    }
    handler(deps.runs, req, res);
  };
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
