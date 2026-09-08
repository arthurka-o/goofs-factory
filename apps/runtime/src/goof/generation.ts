import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  DEFAULT_MAX_ATTEMPTS,
  draftScenarios,
  formatValidationProblems,
  generateGoof,
  reviseGoof,
  triageDescription,
  triageScenarios,
  writeChangelog,
  type GenerationAttempt,
  type GenerationResult,
  type TriageVerdict,
  type ValidationProblem,
} from "@goofs/codegen";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import {
  resolveLlmProvider,
  type LlmProvider,
  type LlmRole,
  type ReasoningEffort,
} from "@goofs/llm";
import { goofDefinitionVersions, goofDefinitions, type Db } from "@goofs/db";
import type {
  GenerationJob,
  GenerationOrigin,
  PlatformId,
  Scenario,
  SubmittedScenario,
  TriageReport,
} from "@goofs/types";
import { loadWorkedExample } from "./example";
import { canReviseInPlace, definitionScenarios } from "./library";
import { BundleCompileError } from "./loader";
import { DbGenerationLog, type GenerationLog } from "./generationLog";
import { storeGoofBundle, storeGoofVersion } from "./seed";
import { runBundleTests } from "./testRunner";

/**
 * Generation as something a screen can watch, rather than something a terminal blocks on.
 *
 * The CLI can afford to be one long `await` — a person is watching it and the process exists
 * to do this one thing. A browser cannot: four rounds against a real vendor is comfortably
 * past every proxy's patience, and a request that dies mid-flight would abandon a generation
 * that is still running and still spending. So the HTTP call starts a job and returns, and the
 * screen polls it.
 *
 * **In memory, and lost on restart.** The rounds are progress, not a record: what has to
 * survive is the money (written per round as it happens) and the bundle (stored the moment it
 * compiles). A restart mid-generation loses the streamer's place in a flow they can re-enter,
 * having already paid for the rounds that completed — which is the correct thing to lose,
 * `tsx watch` restarting the runtime being the common cause.
 */

/**
 * The wire shape plus the two fields the browser has no business seeing.
 *
 * Split rather than sent whole: `streamerId` is what the concurrency guard keys on, so it has
 * to be on the job, and it is also the only field on it that identifies a person. Keeping the
 * public type in `@goofs/types` and widening it here means the route cannot leak it by
 * forgetting to — `toJobView` is the only way out.
 */
interface TrackedJob extends GenerationJob {
  streamerId: string;
  /**
   * The scenarios exactly as submitted, `edited` flags and all.
   *
   * `GenerationJob.scenarios` is what the screen renders and carries no flags; this is what
   * decides which sentences the second pass judges, and it is nobody's business but this
   * class's — a browser that could see it could also read which of its own edits were noticed.
   */
  submitted: SubmittedScenario[];
}

export function toJobView(job: TrackedJob): GenerationJob {
  const { streamerId: _streamerId, submitted: _submitted, ...view } = job;
  return view;
}

/** Thrown before anything is spent, so the screen can say why rather than showing a failure. */
export class GenerationUnavailableError extends Error {}

export interface GenerationDeps {
  db: Db;
  goofsDir: string;
  cacheRoot: string;
  /**
   * The streamer a generation is billed to and its concurrency guard keys on. Every web
   * request now carries its own (the signed-in account), passed to `start`; this is the
   * fallback for the CLI and tests, which have no session.
   */
  streamerId: string;
  /**
   * Overridden only by tests, which is the point: everything this class does around the model
   * call — metering per round, persisting rounds, storing, installing — is logic worth
   * checking, and none of it is reachable without a provider. Scripting one is what lets the
   * failure path be tested at all, and the failure path is the one that has to keep evidence.
   */
  resolveProvider?: (role?: LlmRole) => LlmProvider;
  /**
   * Overrides for the two reasoning dials, in the same spirit as `resolveProvider`: a
   * measurement lever, not something a deployment sets. The web app never passes these — the
   * settings that ship live on `BUNDLE_REASONING` / `TESTS_REASONING` in `@goofs/codegen`.
   * `generate-web --reasoning` is the one caller, so a round's effort can be measured on the
   * web path the way `generate-goof --reasoning` measures it on the CLI path.
   */
  bundleReasoning?: ReasoningEffort;
  testsReasoning?: ReasoningEffort;
  /**
   * Total model calls the repair loop may make — the generation plus the rounds after it.
   * Same spirit as the reasoning dials: a measurement/debugging lever, never set by the web
   * app (which gets `DEFAULT_MAX_ATTEMPTS`). `generate-web --attempts 1` is the one caller,
   * for stopping after the first round to inspect a failure before paying for the rest.
   */
  maxAttempts?: number;
  /**
   * Where a run's history is written — `generation_runs`, `generation_events`, and the
   * `goof_usage_events` rows that pair with a model call. Overridable so a test can inspect
   * what was logged; defaults to the real `DbGenerationLog` over `deps.db`.
   */
  log?: GenerationLog;
  /** Recorded on the run row. `generate-web` is still `"web"` — it drives the same path. */
  origin?: GenerationOrigin;
}

/**
 * How many problems a streamer is shown when a generation gives up.
 *
 * Smaller than the repair loop's own cap, because these are two different audiences reading
 * for two different reasons: the model is being told everything that is wrong so it can fix
 * all of it, and the streamer is being told whether to try again with different words.
 */
const MAX_SHOWN_PROBLEMS = 6;

/** Finished jobs kept only long enough for a poll to find them after a redirect. */
const JOB_TTL_MS = 30 * 60 * 1000;

export class GenerationJobs {
  private readonly jobs = new Map<string, TrackedJob>();
  private readonly log: GenerationLog;
  private readonly origin: GenerationOrigin;

  constructor(private readonly deps: GenerationDeps) {
    this.log = deps.log ?? new DbGenerationLog(deps.db);
    this.origin = deps.origin ?? "web";
  }

  get(id: string): TrackedJob | undefined {
    return this.jobs.get(id);
  }

  /**
   * One generation at a time per streamer.
   *
   * Not a scaling decision — it is the only thing standing between a double-clicked button and
   * two paid generations of the same description. The flow has no queue and wants none: a
   * streamer mid-setup who submitted twice meant to submit once.
   */
  running(streamerId: string): TrackedJob | undefined {
    for (const job of this.jobs.values()) {
      if (job.streamerId === streamerId && job.status === "running") return job;
    }
    return undefined;
  }

  /**
   * `override` is the streamer answering a triage refusal with "build it anyway", and it
   * lands on the job as `overridden` — public, because the browser is what carries it across
   * the two calls and onto the spec of whatever gets built.
   *
   * It exists because the expensive mistake this gate can make is a wrong no. A streamer whose
   * goof needs three repair rounds is still building something; a streamer told no is out of
   * the flow entirely, and nothing downstream ever learns it was wrong. So the last word is
   * theirs — but only over *cannot build*. A policy refusal the streamer can wave away is not
   * a policy, which is why `TriageReport.overridable` is decided here and not by the screen.
   *
   * `scenarios` is which of the two phases this is. Without them the job drafts sentences and
   * stops for the streamer to read; with them it builds what they approved. **The pause between
   * the two lives in the browser**, not in a job here: a job holding a human stall would be
   * lost by every `tsx watch` restart, taking sentences that were paid for with it.
   */
  start(
    description: string,
    options: {
      streamerId?: string;
      override?: boolean;
      scenarios?: SubmittedScenario[];
      /** The step-0 platform pick. Defaults to Twitch — the only option in v1. */
      platforms?: PlatformId[];
    } = {}
  ): TrackedJob {
    const streamerId = options.streamerId ?? this.deps.streamerId;
    const existing = this.running(streamerId);
    if (existing) {
      throw new GenerationUnavailableError(
        `A goof is already being generated (job ${existing.id}). Wait for it to finish.`
      );
    }

    /**
     * Resolved here rather than inside the run, so "no vendor key" is an answer to the
     * request instead of a job that fails a second later. The fixture provider answers every
     * prompt from a fixed bank of canned text: it would burn the full round budget producing
     * nonsense and report a failed generation, which is indistinguishable on screen from the
     * model being bad at the job.
     */
    const resolve = this.deps.resolveProvider ?? resolveLlmProvider;
    const provider = resolve();
    /**
     * Drafting alone runs on its own model, which on a configured deployment is the cheaper
     * one — see `LlmRole`, and note that triage deliberately does *not* join it. Resolved
     * beside the generation provider rather than inside the call, so a job uses one of each
     * for its whole life rather than picking up an env change halfway through.
     */
    const draftWith = resolve("draft");
    if (!provider.real) {
      throw new GenerationUnavailableError(
        "No LLM vendor is configured, and the fixture provider cannot write code. Set" +
          " LLM_PROVIDER and its key, then check it with the runtime's `llm-probe`."
      );
    }

    this.prune();

    const submitted = options.scenarios ?? [];

    const job: TrackedJob = {
      id: randomUUID(),
      streamerId,
      description,
      platforms: options.platforms ?? ["twitch"],
      status: "running",
      round: 1,
      maxRounds: DEFAULT_MAX_ATTEMPTS,
      rounds: [],
      startedAt: Date.now(),
      ...(options.override === true ? { overridden: true } : {}),
      submitted,
    };
    this.jobs.set(job.id, job);

    // Deliberately not awaited: the caller is an HTTP handler that has to answer now.
    void this.run(job, provider, draftWith);

    return job;
  }

  /**
   * Step 13 — a revision. The streamer's feedback becomes a new approved sentence, and the
   * pipeline edits the running bundle rather than writing a new one.
   *
   * `definitionId` must be one the streamer may revise in place — a private definition they
   * authored or forked. A library goof is forked first (`POST /instances/:id/fork`), which is
   * the web layer's job; `startRevision` refuses a definition it is not allowed to version.
   *
   * On success the run writes **version N+1 into the same definition** and stops. The instance
   * is not repinned — the streamer promotes from the Versions panel — so the job ends with
   * `definitionId` and `revisedVersion` set, not `instanceId`.
   */
  startRevision(params: {
    streamerId: string;
    definitionId: string;
    fromVersion: number;
    feedback: string;
  }): TrackedJob {
    const existing = this.running(params.streamerId);
    if (existing) {
      throw new GenerationUnavailableError(
        `A goof is already being generated (job ${existing.id}). Wait for it to finish.`
      );
    }

    const [definition] = this.deps.db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, params.definitionId))
      .limit(1)
      .all();
    if (!definition) {
      throw new GenerationUnavailableError(`No goof definition ${params.definitionId}.`);
    }
    if (!canReviseInPlace(definition, params.streamerId)) {
      throw new GenerationUnavailableError(
        "This goof is from the library. Make your own copy of it first, then change that."
      );
    }

    const resolve = this.deps.resolveProvider ?? resolveLlmProvider;
    const provider = resolve();
    const draftWith = resolve("draft");
    if (!provider.real) {
      throw new GenerationUnavailableError(
        "No LLM vendor is configured, and the fixture provider cannot write code. Set" +
          " LLM_PROVIDER and its key, then check it with the runtime's `llm-probe`."
      );
    }

    this.prune();

    const job: TrackedJob = {
      id: randomUUID(),
      streamerId: params.streamerId,
      description: params.feedback,
      platforms: definition.platforms,
      status: "running",
      round: 1,
      maxRounds: DEFAULT_MAX_ATTEMPTS,
      rounds: [],
      startedAt: Date.now(),
      submitted: [],
    };
    this.jobs.set(job.id, job);

    void this.runRevision(job, provider, draftWith, {
      definitionId: params.definitionId,
      fromVersion: params.fromVersion,
      definitionName: definition.name,
      livingDescription: definition.description,
      origin: definition.origin,
      visibility: definition.visibility,
      kind: definition.kind,
      platforms: definition.platforms,
    });

    return job;
  }

  private async runRevision(
    job: TrackedJob,
    provider: LlmProvider,
    draftWith: LlmProvider,
    def: {
      definitionId: string;
      fromVersion: number;
      definitionName: string;
      livingDescription: string;
      origin: "generated" | "library";
      visibility: "private" | "library";
      kind: "static" | "llm-enabled";
      platforms: PlatformId[];
    }
  ): Promise<void> {
    this.log.startRun({
      runId: job.id,
      streamerId: job.streamerId,
      description: job.description,
      origin: this.origin,
      basis: { definitionId: def.definitionId, fromVersion: def.fromVersion },
    });

    try {
      const [version] = this.deps.db
        .select()
        .from(goofDefinitionVersions)
        .where(
          and(
            eq(goofDefinitionVersions.definitionId, def.definitionId),
            eq(goofDefinitionVersions.version, def.fromVersion)
          )
        )
        .limit(1)
        .all();
      if (!version) {
        throw new Error(`No version ${def.fromVersion} of ${def.definitionId}`);
      }

      const previousScenarios = definitionScenarios(this.deps.db, def.definitionId);
      // The feedback is appended as one new approved sentence. Phrasing it as a scenario the
      // streamer could edit is a later refinement; for now their words are the acceptance
      // criterion, and a case is named after them like any other.
      const feedbackScenario: Scenario = { text: job.description.trim(), outward: false };
      let amended: Scenario[] = [...previousScenarios, feedbackScenario];
      const changedIndex = amended.length - 1;

      job.phase = "triaging";
      const verdict = await triageScenarios({
        provider,
        description: def.livingDescription,
        scenarios: amended,
        changed: [changedIndex],
        platforms: def.platforms,
        onRetry: (err) => console.warn(`[revision] ${job.id}: scenario triage — ${err.message}`),
      });
      job.phase = undefined;

      this.log.event(job.id, {
        kind: "triage-review",
        status: verdict.refusal !== undefined || verdict.problems.length > 0 ? "refused" : "ok",
        role: "generate",
        usage: verdict.usage,
        payload: {
          editedIndices: [changedIndex],
          scenarioProblems: verdict.problems,
          reclassified: [...verdict.reclassified.entries()],
          ...(verdict.refusal !== undefined ? { refusal: verdict.refusal } : {}),
        },
      });

      if (verdict.refusal !== undefined || verdict.problems.length > 0) {
        job.status = "blocked";
        job.finishedAt = Date.now();
        job.triage = {
          outcome: verdict.refusal !== undefined ? "will_not_build" : "cannot_build",
          reason:
            verdict.refusal ??
            verdict.problems[0]?.reason ??
            "That change needs something the platform cannot do yet.",
          ...(verdict.problems[0]?.missing ? { missing: verdict.problems[0].missing } : {}),
          overridable: false,
        };
        this.log.finishRun(job.id, { outcome: "refused" });
        return;
      }

      amended = amended.map((scenario, index) => ({
        ...scenario,
        outward: verdict.reclassified.get(index) ?? scenario.outward,
      }));
      job.scenarios = amended;

      this.log.event(job.id, {
        kind: "revise",
        status: "ok",
        payload: {
          feedback: job.description,
          fromVersion: def.fromVersion,
          previousScenarios,
          amendedScenarios: amended,
        },
      });

      const example = await loadWorkedExample(this.deps.goofsDir);
      const result = await reviseGoof({
        provider,
        example,
        description: def.livingDescription,
        platforms: def.platforms,
        feedback: job.description,
        previousScenarios,
        scenarios: amended,
        currentFiles: version.files,
        maxAttempts: this.deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        ...(this.deps.bundleReasoning ? { reasoning: this.deps.bundleReasoning } : {}),
        ...(this.deps.testsReasoning ? { testsReasoning: this.deps.testsReasoning } : {}),
        runTests: runBundleTests,
        onRetry: (err) =>
          console.warn(`[revision] ${job.id}: ${err.message} — asking once more`),
        onTests: (written) => {
          this.log.event(job.id, {
            kind: "write-tests",
            status: "ok",
            role: "generate",
            usage: written.usage,
            payload: { missing: written.missing, testFile: written.tests },
          });
        },
        onAttempt: (attempt) => this.onAttempt(job, attempt),
        onPhase: (phase, round) => {
          job.phase = phase;
          job.round = round;
        },
      });

      job.name = result.name;
      job.summary = result.summary;

      if (!result.ok) {
        const outcome = applyGenerationFailure(job, result, amended);
        job.finishedAt = Date.now();
        this.log.finishRun(job.id, { outcome });
        return;
      }

      // Best-effort — a version with no changelog still stores. The panel shows "no notes".
      job.phase = "compiling";
      let changelog: string[] = [];
      try {
        const written = await writeChangelog({
          provider: draftWith,
          previousScenarios,
          scenarios: amended,
          feedback: job.description,
          caveats: result.caveats,
        });
        changelog = written.lines;
        this.log.event(job.id, {
          kind: "changelog",
          status: "ok",
          role: "draft",
          usage: written.usage,
          payload: {
            version: def.fromVersion + 1,
            lines: written.lines,
            ...(result.caveats.length > 0 ? { caveats: result.caveats } : {}),
          },
        });
      } catch (err) {
        console.warn(
          `[revision] ${job.id}: changelog failed — ${err instanceof Error ? err.message : String(err)}`
        );
      }

      const stored = await storeGoofVersion(
        {
          db: this.deps.db,
          streamerId: job.streamerId,
          cacheRoot: this.deps.cacheRoot,
        },
        result.files,
        {
          definitionId: def.definitionId,
          name: def.definitionName,
          description: def.livingDescription,
          kind: def.kind,
          origin: def.origin,
          visibility: def.visibility,
          platforms: def.platforms,
          spec: { description: def.livingDescription, platforms: def.platforms, scenarios: amended },
          parentVersion: def.fromVersion,
          ...(changelog.length > 0 ? { changelog } : {}),
        }
      );

      this.log.event(job.id, {
        kind: "compile",
        status: "ok",
        files: result.files,
        payload: { definitionId: stored.definitionId, version: stored.version },
      });

      job.definitionId = stored.definitionId;
      job.revisedVersion = stored.version;
      job.phase = undefined;
      job.status = "done";
      job.finishedAt = Date.now();
      this.log.finishRun(job.id, { outcome: "revised", definitionId: stored.definitionId });
    } catch (err) {
      job.status = "failed";
      job.phase = undefined;
      job.finishedAt = Date.now();
      if (err instanceof BundleCompileError) {
        job.error = "The revised bundle passed validation and then failed to compile.";
        job.problems = err.problems.slice(0, MAX_SHOWN_PROBLEMS);
        this.log.event(job.id, {
          kind: "compile",
          status: "failed",
          payload: { problems: err.problems },
        });
        this.log.finishRun(job.id, { outcome: "failed-compile" });
      } else {
        job.error = err instanceof Error ? err.message : String(err);
        this.log.finishRun(job.id, { outcome: "failed-error" });
      }
      console.error(`[revision] job ${job.id} failed`, err);
    }
  }

  private async run(job: TrackedJob, provider: LlmProvider, draftWith: LlmProvider): Promise<void> {
    this.log.startRun({
      runId: job.id,
      streamerId: job.streamerId,
      description: job.description,
      origin: this.origin,
    });

    try {
      const scenarios =
        job.submitted.length === 0
          ? await this.draft(job, provider, draftWith)
          : await this.approve(job, provider);

      // Either phase can end the job — a refusal, a draft to read, a sentence to fix. Each
      // sets its own status and finish time and closes the run; there is nothing left here.
      if (scenarios === undefined) return;

      const example = await loadWorkedExample(this.deps.goofsDir);

      const result = await generateGoof({
        provider,
        example,
        description: job.description,
        platforms: job.platforms,
        scenarios,
        maxAttempts: this.deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        ...(this.deps.bundleReasoning ? { reasoning: this.deps.bundleReasoning } : {}),
        ...(this.deps.testsReasoning ? { testsReasoning: this.deps.testsReasoning } : {}),
        runTests: runBundleTests,
        onRetry: (err) =>
          console.warn(`[generation] ${job.id}: ${err.message} — asking once more`),
        /**
         * The acceptance tests are a billed call like any other, and one that happens before
         * round one — so a run that dies in its first round has still paid for them. Logged
         * (and so billed) here for the same reason triage and drafting are, where they run.
         */
        onTests: (written) => {
          // Missing case names are reported, never a failure — the run continues. The payload
          // carries them; `status` stays "ok".
          this.log.event(job.id, {
            kind: "write-tests",
            status: "ok",
            role: "generate",
            usage: written.usage,
            payload: { missing: written.missing, testFile: written.tests },
          });
          for (const scenario of written.missing) {
            console.warn(
              `[generation] ${job.id}: no test case is named "${scenario.text}" — the sentence` +
                " was approved and the file that checks it does not carry its name"
            );
          }
        },
        onAttempt: (attempt) => this.onAttempt(job, attempt),
        onPhase: (phase, round) => {
          job.phase = phase;
          job.round = round;
        },
      });

      job.name = result.name;
      job.summary = result.summary;

      if (!result.ok) {
        const outcome = applyGenerationFailure(job, result, scenarios);
        job.finishedAt = Date.now();
        this.log.finishRun(job.id, { outcome });
        return;
      }

      /**
       * Compiling happens inside the store path, so this is the one place the two claims meet:
       * validation said the files are right, and storage only accepts what the real loader can
       * actually load. A bundle that passes the first and fails the second is a hole in
       * validation rather than a bad generation, which is why it is reported differently.
       */
      job.phase = "compiling";
      const stored = await storeGoofBundle(
        { db: this.deps.db, streamerId: job.streamerId, cacheRoot: this.deps.cacheRoot },
        result.files,
        {
          definitionId: `def-${randomUUID()}`,
          instanceId: `inst-${randomUUID()}`,
          name: result.name,
          // The streamer's own words, not the model's summary. This is the string step 13
          // amends when the goof turns out to be wrong, and a regeneration months from now
          // starts from it — the model's description of what it wrote is neither.
          description: job.description,
          origin: "generated",
          visibility: "private",
          /**
           * Frozen beside the files: what this bundle was actually built against, which the
           * definition's description stops being the moment the streamer rewrites it. The
           * scenarios are the half a person read and agreed to, and `overridden` is the one
           * fact reconstructible from nothing else — that this was built past a refusal.
           */
          platforms: job.platforms,
          spec: {
            description: job.description,
            platforms: job.platforms,
            scenarios: job.scenarios ?? [],
            ...(job.overridden ? { overridden: true } : {}),
          },
        }
      );

      /**
       * The compile that storing did, and the install it did after — recorded now that both
       * have happened. The rounds joined the run by `run_id` as they were written; the
       * definition joins by `generation_runs.definitionId`, set once by `finishRun` rather than
       * back-filled across every round row.
       */
      this.log.event(job.id, {
        kind: "compile",
        status: "ok",
        files: result.files,
        payload: { definitionId: stored.definitionId, version: stored.version },
      });
      this.log.event(job.id, {
        kind: "install",
        status: "ok",
        payload: { instanceId: stored.instanceId },
      });

      job.definitionId = stored.definitionId;
      job.instanceId = stored.instanceId;
      job.phase = undefined;
      job.status = "done";
      job.finishedAt = Date.now();
      this.log.finishRun(job.id, {
        outcome: "built",
        definitionId: stored.definitionId,
        overridden: job.overridden === true,
      });
    } catch (err) {
      job.status = "failed";
      job.phase = undefined;
      job.finishedAt = Date.now();
      if (err instanceof BundleCompileError) {
        job.error = "The generated bundle passed validation and then failed to compile.";
        job.problems = err.problems.slice(0, MAX_SHOWN_PROBLEMS);
        // Validation said the files were right and the loader disagreed — a hole in
        // validation, kept as its own event rather than folded into the last round, which
        // was a real round that really did validate.
        this.log.event(job.id, {
          kind: "compile",
          status: "failed",
          payload: { problems: err.problems },
        });
        this.log.finishRun(job.id, { outcome: "failed-compile" });
      } else {
        job.error = err instanceof Error ? err.message : String(err);
        this.log.finishRun(job.id, { outcome: "failed-error" });
      }
      console.error(`[generation] job ${job.id} failed`, err);
    }
  }

  /**
   * The first phase: steps 2 and 4, both in front of the money.
   *
   * Triage can end it here, and drafting ends it here by design — the job stops at
   * `scenarios` with the sentences on it, and the streamer reading them is what happens next.
   * Returns undefined in both cases, meaning the caller must not continue.
   *
   * Both calls are logged, and so billed. They are small, but "small" is not "free", and a
   * gate that spends unrecorded money is the same bug as a round that does: the whole argument
   * for the event log is that a run which never produced a goof still cost something.
   */
  private async draft(
    job: TrackedJob,
    provider: LlmProvider,
    draftWith: LlmProvider
  ): Promise<Scenario[] | undefined> {
    if (job.overridden === true) {
      // The streamer answered a refusal with "build it anyway". Triage did not run — recorded
      // as a step that was skipped, so the run does not look like triage silently passed.
      this.log.event(job.id, {
        kind: "triage",
        status: "skipped",
        payload: {
          verdict: "build",
          reason: "The streamer chose to build past a refusal.",
          waved: true,
        },
      });
    } else {
      job.phase = "triaging";
      const verdict = await triageDescription({
        provider,
        description: job.description,
        platforms: job.platforms,
        onRetry: (err) => console.warn(`[generation] ${job.id}: triage — ${err.message}`),
      });

      const report = toTriageReport(verdict);
      this.log.event(job.id, {
        kind: "triage",
        status: report === undefined ? "ok" : "refused",
        role: "generate",
        usage: verdict.usage,
        payload: {
          verdict: verdict.verdict,
          reason: verdict.reason,
          ...(verdict.missing ? { missing: verdict.missing } : {}),
          ...(verdict.dropped ? { dropped: verdict.dropped } : {}),
          ...(verdict.buildable ? { buildable: verdict.buildable } : {}),
          waved: false,
        },
      });

      if (report !== undefined) {
        job.triage = report;
        job.status = "blocked";
        job.phase = undefined;
        job.finishedAt = Date.now();
        this.log.finishRun(job.id, { outcome: "refused" });
        return undefined;
      }
    }

    job.phase = "drafting";
    const draft = await draftScenarios({
      // The one call that runs on the cheap model. Triage above it does not — see `LlmRole`.
      provider: draftWith,
      description: job.description,
      platforms: job.platforms,
      onRetry: (err) => console.warn(`[generation] ${job.id}: drafting — ${err.message}`),
    });

    /**
     * No sentences is a failed draft, not a licence to skip the gate.
     *
     * Generating anyway would spend four rounds on a description nobody was shown a reading
     * of — which is the state this whole step exists to end, arrived at by accident instead of
     * by decision. A retry costs one small call.
     */
    if (draft.scenarios.length === 0) {
      this.log.event(job.id, {
        kind: "draft",
        status: "failed",
        role: "draft",
        usage: draft.usage,
        payload: { scenarios: [] },
      });
      job.status = "failed";
      job.phase = undefined;
      job.error =
        "Nothing came back describing what this would do, so there is nothing to agree to" +
        " yet. Try again, or say it a different way.";
      job.finishedAt = Date.now();
      this.log.finishRun(job.id, { outcome: "failed-empty-draft" });
      return undefined;
    }

    this.log.event(job.id, {
      kind: "draft",
      status: "ok",
      role: "draft",
      usage: draft.usage,
      payload: { scenarios: draft.scenarios },
    });

    job.scenarios = draft.scenarios;
    job.status = "scenarios";
    job.phase = undefined;
    job.finishedAt = Date.now();
    this.log.finishRun(job.id, { outcome: "drafted" });
    return undefined;
  }

  /**
   * The second phase: step 5, over what the streamer sent back.
   *
   * Only the sentences they wrote or changed are judged — an untouched draft came from a
   * description that has already been through the gate, and most approvals change nothing and
   * so cost nothing.
   *
   * A **policy refusal blocks**, exactly as at step 2. A **missing capability parks the
   * sentence** and comes back to the review screen rather than building the goof without it:
   * triage may propose setting a sentence aside, but deciding on the streamer's behalf that
   * they did not want it is the one thing the flow has already refused to do once, at the
   * partial yes. Nothing has been spent past the small call at that point.
   */
  private async approve(
    job: TrackedJob,
    provider: LlmProvider
  ): Promise<Scenario[] | undefined> {
    const scenarios: Scenario[] = job.submitted.map(({ text, outward }) => ({ text, outward }));
    const changed = job.submitted.flatMap((scenario, index) =>
      scenario.edited ? [index] : []
    );

    // What the streamer did on the review screen, before any second pass — the row that says
    // whether a heavily-rewritten draft was a bad draft or a bad description.
    this.log.event(job.id, {
      kind: "decision",
      status: "ok",
      payload: {
        actor: "streamer",
        action: changed.length === 0 ? "approved-scenarios" : "edited-scenarios",
        scenarios: job.submitted,
      },
    });

    job.scenarios = scenarios;
    if (changed.length === 0) return scenarios;

    job.phase = "triaging";
    const verdict = await triageScenarios({
      provider,
      onRetry: (err) => console.warn(`[generation] ${job.id}: scenario triage — ${err.message}`),
      description: job.description,
      scenarios,
      changed,
      platforms: job.platforms,
    });
    job.phase = undefined;

    this.log.event(job.id, {
      kind: "triage-review",
      status: verdict.refusal !== undefined ? "refused" : "ok",
      role: "generate",
      usage: verdict.usage,
      payload: {
        editedIndices: changed,
        scenarioProblems: verdict.problems,
        reclassified: [...verdict.reclassified.entries()],
        ...(verdict.refusal !== undefined ? { refusal: verdict.refusal } : {}),
      },
    });

    if (verdict.refusal !== undefined) {
      job.triage = { outcome: "will_not_build", reason: verdict.refusal, overridable: false };
      job.status = "blocked";
      job.finishedAt = Date.now();
      this.log.finishRun(job.id, { outcome: "refused" });
      return undefined;
    }

    // The streamer's edit is what invalidated the draft's answer to this, so the judged
    // sentences take the flag the pass just worked out and the rest keep theirs.
    const approved = scenarios.map((scenario, index) => ({
      ...scenario,
      outward: verdict.reclassified.get(index) ?? scenario.outward,
    }));
    job.scenarios = approved;

    if (verdict.problems.length > 0) {
      job.scenarioProblems = verdict.problems;
      job.status = "scenarios";
      job.finishedAt = Date.now();
      this.log.finishRun(job.id, { outcome: "drafted" });
      return undefined;
    }

    return approved;
  }

  /**
   * A round has finished: record what it cost, and the bundle it wrote, before anything else
   * can go wrong.
   *
   * Written per round rather than summed at the end, for the same reason the runtime writes
   * usage straight through: the rows that matter most are the ones from a run that did not
   * finish. A generation abandoned at round three still spent three rounds of tokens, and it
   * wrote three bundles — a bundle that missed by one type error is the most useful artifact a
   * generation produces and the whole input to making the prompt better. The `round` events
   * join their run by `run_id`; the definition, when there is one, joins by
   * `generation_runs.definitionId`, so nothing is back-filled per round.
   *
   * `files` on the event is not on any load path — `generation_events` is deliberately not in
   * the definition tables, so code that failed validation cannot be loaded by anything that
   * reads a goof.
   */
  private onAttempt(job: TrackedJob, attempt: GenerationAttempt): void {
    job.rounds.push({
      round: attempt.round,
      problems: formatValidationProblems(attempt.problems, MAX_SHOWN_PROBLEMS),
      inputTokens: attempt.usage.inputTokens,
      outputTokens: attempt.usage.outputTokens,
    });

    this.log.event(job.id, {
      kind: "round",
      status: attempt.problems.length === 0 ? "ok" : "failed",
      round: attempt.round,
      role: "generate",
      usage: attempt.usage,
      files: attempt.files,
      payload: { problems: formatValidationProblems(attempt.problems) },
    });
  }

  private prune(): void {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of this.jobs) {
      if (job.finishedAt !== undefined && job.finishedAt < cutoff) this.jobs.delete(id);
    }
  }
}

/**
 * The verdict as the screen has to present it, or `undefined` for a description that goes
 * straight through.
 *
 * A **partial yes stops here rather than building the narrower goof quietly.** Triage is
 * allowed to propose dropping a clause; it is not allowed to decide on the streamer's behalf
 * that they did not want it. That is the exact failure the first generated goof showed — it
 * defaulted a fork nobody was asked about, and the goof was wrong in a way no check could see.
 * The screen puts the narrowed description back in the box, editable, so what gets built is
 * still a sentence the streamer chose.
 */
/**
 * Which approved sentences the last round could not satisfy, matched back from the test
 * failures by name.
 *
 * The test worker reports a failed case as `` `${caseName}: ${error}` `` on `logic.test.ts`
 * with line 0, and the case name is the scenario text verbatim — that binding is the whole
 * point of drafting sentences the streamer approves. So a problem whose file is the test file
 * and whose message starts with a known scenario is a failing scenario; anything else
 * (a type error, a lint ban, the "you approved N sentences" shape check) is not.
 */
function failingScenarioNames(
  problems: ValidationProblem[],
  scenarios: Scenario[]
): string[] {
  const texts = new Set(scenarios.map((scenario) => scenario.text));
  const failing = new Set<string>();
  for (const problem of problems) {
    if (problem.file !== BUNDLE_TEST || problem.line !== 0) continue;
    const split = problem.message.indexOf(": ");
    if (split < 0) continue;
    const name = problem.message.slice(0, split);
    if (texts.has(name)) failing.add(name);
  }
  return [...failing];
}

/**
 * What a non-`ok` result means for the job screen — and the one place `result.stuck` changes
 * the answer.
 *
 * An ordinary non-convergent run failed on the streamer's own words: `failingScenarioNames`
 * names the approved sentence a round could not satisfy, and "reword it" is honest advice — a
 * clearer sentence might genuinely help. A *stuck* run (`GenerationResult.stuck`) failed
 * because a round came back with the identical `problems` its predecessor had, which points at
 * `logic.test.ts` itself — an assertion no bundle could ever satisfy, most often — not at
 * anything the streamer wrote. Telling them to reword their sentence would send them chasing a
 * defect that survives the reword unchanged, so a stuck run gets no `failingScenarios` and a
 * generic message instead, the same "something went wrong, try again" a compile error already
 * gets.
 */
function applyGenerationFailure(
  job: GenerationJob,
  result: GenerationResult,
  scenarios: Scenario[]
): "failed-nonconvergent" | "failed-stuck" {
  job.status = "failed";
  job.phase = undefined;
  job.problems = formatValidationProblems(result.problems, MAX_SHOWN_PROBLEMS);

  if (result.stuck) {
    job.error =
      "Generating this failed on our side, not because of anything in your description. Try again.";
    return "failed-stuck";
  }

  const failing = failingScenarioNames(result.problems, scenarios);
  if (failing.length > 0) job.failingScenarios = failing;
  return "failed-nonconvergent";
}

function toTriageReport(verdict: TriageVerdict): TriageReport | undefined {
  if (verdict.verdict === "cannot_build") {
    return {
      outcome: "cannot_build",
      reason: verdict.reason,
      missing: verdict.missing,
      overridable: true,
    };
  }

  if (verdict.verdict === "will_not_build") {
    return { outcome: "will_not_build", reason: verdict.reason, overridable: false };
  }

  if (verdict.dropped !== undefined && verdict.buildable !== undefined) {
    return {
      outcome: "partial",
      reason: verdict.reason,
      dropped: verdict.dropped,
      buildable: verdict.buildable,
      overridable: true,
    };
  }

  return undefined;
}
