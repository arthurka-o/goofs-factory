import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  DEFAULT_MAX_ATTEMPTS,
  codegenTools,
  draftScenarios,
  formatValidationProblems,
  generateGoof,
  reviseGoof,
  triageDescription,
  triageScenarios,
  writeChangelog,
  type GenerationAttempt,
  type ToolCallRow,
  type ToolResultRow,
  type WrittenTests,
} from "@goofs/codegen";
import {
  LlmAnswerUnusableError,
  resolveLlmProvider,
  type LlmProvider,
  type LlmRole,
  type ReasoningEffort,
} from "@goofs/llm";
import { goofDefinitionVersions, type Db } from "@goofs/db";
import type {
  GenerationOrigin,
  PlatformId,
  Scenario,
  SubmittedScenario,
  ToolEventPayload,
} from "@goofs/types";
import {
  applyGenerationFailure,
  MAX_SHOWN_PROBLEMS,
  toTriageReport,
} from "./generationOutcomes";
import { loadWorkedExample } from "./example";
import { definitionScenarios } from "./library";
import { BundleCompileError } from "./loader";
import type { GenerationLog } from "./generationLog";
import { storeGoofBundle, storeGoofVersion } from "./seed";
import { runBundleTests } from "./testRunner";
import type { GenerationDeps, TrackedJob } from "./generation";

/**
 * What the runner needs that the orchestrator already has: the resolved provider, the log,
 * the deps (for db/paths), and the origin. Bundled so the runner's signatures are short.
 */
export interface GenerationContext {
  job: TrackedJob;
  deps: GenerationDeps;
  log: GenerationLog;
  origin: GenerationOrigin;
  provider: LlmProvider;
  draftWith: LlmProvider;
  /**
   * The streamer asked to stop. The run loop checks it at every phase boundary — triage,
   * draft, repair round, store — and an aborted signal unwinds the loop without spending
   * the next phase. Vendor calls already in flight finish on the vendor side and bill for
   * their tokens; that cost is real and the cancellation does not pretend otherwise.
   */
  signal: AbortSignal;
}

/**
 * Sentinel thrown from the run loop when the signal is aborted. The outer `try/catch` in
 * `runGeneration` / `runRevision` recognises it and returns — the cancellation bookkeeping
 * (`status: "failed"`, `outcome: "cancelled"` in the log) is already done by the helper.
 *
 * Distinct from a generic error because nothing here went wrong: the streamer decided the
 * next round was not worth its tokens.
 */
class GenerationCancelledError extends Error {
  constructor() {
    super("cancelled by streamer");
    this.name = "GenerationCancelledError";
  }
}

/**
 * Marks the job as cancelled and throws to unwind the run loop. Place it at every phase
 * boundary; the throw is the contract that lets the outer `try/catch` skip its error
 * classification (this is not a `failed-error`).
 */
function checkCancelled(ctx: GenerationContext): void {
  if (!ctx.signal.aborted) return;
  ctx.job.status = "failed";
  ctx.job.phase = undefined;
  ctx.job.error = "Cancelled";
  ctx.job.finishedAt = Date.now();
  ctx.log.finishRun(ctx.job.id, { outcome: "cancelled" });
  throw new GenerationCancelledError();
}

/**
 * Serialises an `LlmAnswerUnusableError` into the shape that lands on a `generation_events`
 * row. The model call was billed and the answer was unusable, so the row carries the call's
 * `usage` (already on the error) **and** the raw text — empty string if the call came back
 * with nothing, which is itself the signal that distinguishes a 16k-cap truncation from a
 * schema misshape.
 *
 * Lives here rather than in `@goofs/codegen` because the codegen package does not see the
 * `generation_events` table; only the runtime does.
 */
function errorEventPayload(
  err: LlmAnswerUnusableError,
  phase: string | undefined,
  retrying: boolean
) {
  return {
    phase,
    message: err.message,
    text: err.text ?? "",
    cause:
      err.cause instanceof Error
        ? `${err.cause.name}: ${err.cause.message}`
        : String(err.cause),
    retrying,
  };
}

/**
 * Writes a `kind: "error"` event to the run's history. Called both during the retry loop
 * (so the *first* attempt's bad answer is on record — the second attempt's `onTests`/`onAttempt`
 * callback only fires on success, and would otherwise hide what we already paid for) and once
 * at terminal failure (after a retry also failed).
 *
 * The row is on `generation_events`, same shape as a successful call's row, so reading
 * refusal/failure rates does not need a separate table.
 */
function logLlmError(
  ctx: GenerationContext,
  err: unknown,
  phase: string | undefined,
  retrying: boolean
): void {
  if (!(err instanceof LlmAnswerUnusableError)) return;
  ctx.log.event(ctx.job.id, {
    kind: "error",
    status: "failed",
    role: phase === "drafting" ? "draft" : "generate",
    ...(err.usage ? { usage: err.usage } : {}),
    payload: errorEventPayload(err, phase, retrying),
  });
}

/**
 * Builds the `onToolEvent` callback the agent loop in `@goofs/codegen` fires for every
 * tool invocation. Two rows land in `generation_events` per call (call then result); the
 * dashboard's "model activity" timeline reads them in order.
 *
 * v2 only. Returns `undefined` when no tools are configured, which lets every call site
 * skip the `onToolEvent` parameter rather than threading `undefined` through five places.
 * Same condition that gates the v2 path on the codegen side.
 */
function buildToolEventCallback(
  ctx: GenerationContext
): ((row: ToolCallRow | ToolResultRow) => void) | undefined {
  if ((ctx.deps.tools?.length ?? 0) === 0) return undefined;
  return (row) => {
    const payload: ToolEventPayload = {
      name: row.name,
      ok: row.kind === "tool-result" ? row.ok : true,
      t: row.t,
      ...(row.kind === "tool-call" ? { args: row.args } : {}),
      ...(row.kind === "tool-result" && row.result !== undefined
        ? { result: row.result }
        : {}),
      ...(row.kind === "tool-result" ? { durationMs: row.durationMs } : {}),
      ...(row.kind === "tool-result" && !row.ok && row.error !== undefined
        ? { error: row.error }
        : {}),
      ...(row.kind === "tool-result" && row.batchSibling
        ? { batchSibling: true, batchOf: row.batchOf ?? "" }
        : {}),
    };
    ctx.log.event(ctx.job.id, {
      kind: row.kind,
      status: "ok",
      role: "generate",
      // Which round this was, so the dashboard can group the steps under the round they belong
      // to. Without it every row lands with `round: null` and the whole run reads as one
      // undifferentiated stream — `payload.t` is milliseconds *since this round started*, so it
      // cannot stand in, and two rounds both starting near zero would interleave.
      round: ctx.job.round,
      payload,
    });
  };
}

/**
 * Resolves the provider for a job — preferring the deps override, falling back to the env.
 * Drafting uses its own role so a job is held to one pair of (provider, model) for its life.
 * Refuses the fixture because pointing a real generation at it would burn the round budget
 * producing canned text and report a failure indistinguishable from a bad model.
 */
export function resolveProviders(deps: GenerationDeps): {
  provider: LlmProvider;
  draftWith: LlmProvider;
} {
  const resolve = deps.resolveProvider ?? resolveLlmProvider;
  const provider = resolve();
  const draftWith = resolve("draft");
  if (!provider.real) {
    throw new Error(
      "No LLM vendor is configured, and the fixture provider cannot write code. Set" +
        " LLM_PROVIDER and its key, then check it with the runtime's `llm-probe`."
    );
  }
  return { provider, draftWith };
}

/**
 * Step 13 — the revision. A streamer's feedback becomes a new approved sentence and the
 * pipeline edits the running bundle rather than writing a new one. Returns when the job has
 * settled (done / blocked / failed); the caller does not need to await the run to know it
 * ended.
 */
export async function runRevision(
  ctx: GenerationContext,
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
  const { job, deps, log, origin, provider, draftWith, signal } = ctx;

  log.startRun({
    runId: job.id,
    streamerId: job.streamerId,
    description: job.description,
    origin,
    basis: { definitionId: def.definitionId, fromVersion: def.fromVersion },
  });

  try {
    checkCancelled(ctx);

    const [version] = deps.db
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

    const previousScenarios = definitionScenarios(deps.db, def.definitionId);
    // The feedback is appended as one new approved sentence. Phrasing it as a scenario the
    // streamer could edit is a later refinement; for now their words are the acceptance
    // criterion, and a case is named after them like any other.
    const feedbackScenario: Scenario = { text: job.description.trim(), outward: false };
    let amended: Scenario[] = [...previousScenarios, feedbackScenario];
    const changedIndex = amended.length - 1;

    checkCancelled(ctx);

    job.phase = "triaging";
    const verdict = await triageScenarios({
      provider,
      description: def.livingDescription,
      scenarios: amended,
      changed: [changedIndex],
      platforms: def.platforms,
      onRetry: (err) => {
        console.warn(`[revision] ${job.id}: scenario triage — ${err.message}`);
        logLlmError(ctx, err, "triage-review", true);
      },
    });
    job.phase = undefined;

    log.event(job.id, {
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
      log.finishRun(job.id, { outcome: "refused" });
      return;
    }

    amended = amended.map((scenario, index) => ({
      ...scenario,
      outward: verdict.reclassified.get(index) ?? scenario.outward,
    }));
    job.scenarios = amended;

    log.event(job.id, {
      kind: "revise",
      status: "ok",
      payload: {
        feedback: job.description,
        fromVersion: def.fromVersion,
        previousScenarios,
        amendedScenarios: amended,
      },
    });

    const example = await loadWorkedExample(deps.goofsDir);

    checkCancelled(ctx);

    const onToolEvent = buildToolEventCallback(ctx);
    const result = await reviseGoof({
      provider,
      example,
      description: def.livingDescription,
      platforms: def.platforms,
      feedback: job.description,
      previousScenarios,
      scenarios: amended,
      currentFiles: version.files,
      // The name the definition already has, which is also the name `storeGoofVersion` will
      // write — so an edit-shaped round that cannot answer a name is not losing one, and a
      // rename the model used to be able to answer with was being discarded on store anyway.
      name: def.definitionName,
      maxAttempts: deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      ...(deps.bundleReasoning ? { reasoning: deps.bundleReasoning } : {}),
      ...(deps.testsReasoning ? { testsReasoning: deps.testsReasoning } : {}),
      ...(deps.tools && deps.tools.length > 0 ? { tools: deps.tools } : {}),
      ...(onToolEvent ? { onToolEvent } : {}),
      runTests: runBundleTests,
      onRetry: (err) => {
        console.warn(`[revision] ${job.id}: ${err.message} — asking once more`);
        logLlmError(ctx, err, job.phase, true);
      },
      onTests: (written) => {
        log.event(job.id, {
          kind: "write-tests",
          status: "ok",
          role: "generate",
          usage: written.usage,
          payload: {
            missing: written.missing,
            typeProblems: written.typeProblems,
            testFile: written.tests,
          },
        });
        warnAboutUnusableTests(`[revision] ${job.id}`, written);
      },
      // Checked between repair rounds — vendor calls already in flight complete, the next
      // round never starts.
      onAttempt: (attempt) => {
        checkCancelled(ctx);
        onAttempt(ctx, attempt);
      },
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
      log.finishRun(job.id, { outcome });
      return;
    }

    // Best-effort — a version with no changelog still stores. The panel shows "no notes".
    job.phase = "compiling";

    checkCancelled(ctx);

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
      log.event(job.id, {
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
      logLlmError(ctx, err, "changelog", false);
    }

    checkCancelled(ctx);

    const stored = await storeGoofVersion(
      { db: deps.db, streamerId: job.streamerId, cacheRoot: deps.cacheRoot },
      result.files,
      {
        definitionId: def.definitionId,
        name: def.definitionName,
        description: def.livingDescription,
        kind: def.kind,
        origin: def.origin,
        visibility: def.visibility,
        platforms: def.platforms,
        spec: {
          description: def.livingDescription,
          platforms: def.platforms,
          scenarios: amended,
        },
        parentVersion: def.fromVersion,
        ...(changelog.length > 0 ? { changelog } : {}),
      }
    );

    log.event(job.id, {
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
    log.finishRun(job.id, { outcome: "revised", definitionId: stored.definitionId });
  } catch (err) {
    if (err instanceof GenerationCancelledError) {
      // `checkCancelled` already wrote status + outcome; nothing more to do here.
      return;
    }
    job.status = "failed";
    job.finishedAt = Date.now();
    if (err instanceof BundleCompileError) {
      job.phase = undefined;
      job.error = "The revised bundle passed validation and then failed to compile.";
      job.problems = err.problems.slice(0, MAX_SHOWN_PROBLEMS);
      log.event(job.id, {
        kind: "compile",
        status: "failed",
        payload: { problems: err.problems },
      });
      log.finishRun(job.id, { outcome: "failed-compile" });
    } else {
      // The vendor's actual answer is the row the panel / admin path needs to see — without
      // it, "answered outside the requested schema" is a message with no message. Capture
      // the phase *before* clearing it below, otherwise the row would land without context.
      const phaseAtFailure = job.phase;
      job.phase = undefined;
      logLlmError(ctx, err, phaseAtFailure, false);
      job.error = err instanceof Error ? err.message : String(err);
      log.finishRun(job.id, { outcome: "failed-error" });
    }
    console.error(`[revision] job ${job.id} failed`, err);
  }
}

/**
 * The default path: triage → draft → approve → build → compile → store. `job.submitted` decides
 * which phase runs first — empty means the streamer hasn't seen the draft yet, and the run
 * stops at `scenarios` for them to read; non-empty means they approved and the build starts
 * immediately.
 */
export async function runGeneration(ctx: GenerationContext): Promise<void> {
  const { job, deps, log, origin, provider, draftWith } = ctx;

  log.startRun({
    runId: job.id,
    streamerId: job.streamerId,
    description: job.description,
    origin,
  });

  try {
    checkCancelled(ctx);

    const scenarios =
      job.submitted.length === 0
        ? await draftPhase(ctx)
        : await approvePhase(ctx);

    // Either phase can end the job — a refusal, a draft to read, a sentence to fix. Each
    // sets its own status and finish time and closes the run; there is nothing left here.
    if (scenarios === undefined) return;

    const example = await loadWorkedExample(deps.goofsDir);

    checkCancelled(ctx);

    const onToolEvent = buildToolEventCallback(ctx);
    const result = await generateGoof({
      provider,
      example,
      description: job.description,
      platforms: job.platforms,
      scenarios,
      maxAttempts: deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      ...(deps.bundleReasoning ? { reasoning: deps.bundleReasoning } : {}),
      ...(deps.testsReasoning ? { testsReasoning: deps.testsReasoning } : {}),
      ...(deps.tools && deps.tools.length > 0 ? { tools: deps.tools } : {}),
      ...(onToolEvent ? { onToolEvent } : {}),
      runTests: runBundleTests,
      onRetry: (err) => {
        console.warn(`[generation] ${job.id}: ${err.message} — asking once more`);
        logLlmError(ctx, err, job.phase, true);
      },
      /**
       * The acceptance tests are a billed call like any other, and one that happens before
       * round one — so a run that dies in its first round has still paid for them. Logged
       * (and so billed) here for the same reason triage and drafting are, where they run.
       */
      onTests: (written) => {
        // Both defects are reported, never a failure — the run continues. The payload carries
        // them; `status` stays "ok". See `warnAboutUnusableTests` for why neither can be fixed
        // by a round.
        log.event(job.id, {
          kind: "write-tests",
          status: "ok",
          role: "generate",
          usage: written.usage,
          payload: {
            missing: written.missing,
            typeProblems: written.typeProblems,
            testFile: written.tests,
          },
        });
        warnAboutUnusableTests(`[generation] ${job.id}`, written);
      },
      // Checked between repair rounds — vendor calls already in flight complete, the next
      // round never starts.
      onAttempt: (attempt) => {
        checkCancelled(ctx);
        onAttempt(ctx, attempt);
      },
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
      log.finishRun(job.id, { outcome });
      return;
    }

    /**
     * Compiling happens inside the store path, so this is the one place the two claims meet:
     * validation said the files are right, and storage only accepts what the real loader can
     * actually load. A bundle that passes the first and fails the second is a hole in
     * validation rather than a bad generation, which is why it is reported differently.
     */
    job.phase = "compiling";

    checkCancelled(ctx);

    const stored = await storeGoofBundle(
      { db: deps.db, streamerId: job.streamerId, cacheRoot: deps.cacheRoot },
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
    log.event(job.id, {
      kind: "compile",
      status: "ok",
      files: result.files,
      payload: { definitionId: stored.definitionId, version: stored.version },
    });
    log.event(job.id, {
      kind: "install",
      status: "ok",
      payload: { instanceId: stored.instanceId },
    });

    job.definitionId = stored.definitionId;
    job.instanceId = stored.instanceId;
    job.phase = undefined;
    job.status = "done";
    job.finishedAt = Date.now();
    log.finishRun(job.id, {
      outcome: "built",
      definitionId: stored.definitionId,
      overridden: job.overridden === true,
    });
  } catch (err) {
    if (err instanceof GenerationCancelledError) {
      // `checkCancelled` already wrote status + outcome; nothing more to do here.
      return;
    }
    job.status = "failed";
    job.finishedAt = Date.now();
    if (err instanceof BundleCompileError) {
      job.phase = undefined;
      job.error = "The generated bundle passed validation and then failed to compile.";
      job.problems = err.problems.slice(0, MAX_SHOWN_PROBLEMS);
      // Validation said the files were right and the loader disagreed — a hole in
      // validation, kept as its own event rather than folded into the last round, which
      // was a real round that really did validate.
      log.event(job.id, {
        kind: "compile",
        status: "failed",
        payload: { problems: err.problems },
      });
      log.finishRun(job.id, { outcome: "failed-compile" });
    } else {
      // The vendor's actual answer is the row the panel / admin path needs to see — without
      // it, "answered outside the requested schema" is a message with no message. Capture
      // the phase *before* clearing it below, otherwise the row would land without context.
      const phaseAtFailure = job.phase;
      job.phase = undefined;
      logLlmError(ctx, err, phaseAtFailure, false);
      job.error = err instanceof Error ? err.message : String(err);
      log.finishRun(job.id, { outcome: "failed-error" });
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
async function draftPhase(
  ctx: GenerationContext
): Promise<Scenario[] | undefined> {
  const { job, log, provider, draftWith } = ctx;

  if (job.overridden === true) {
    // The streamer answered a refusal with "build it anyway". Triage did not run — recorded
    // as a step that was skipped, so the run does not look like triage silently passed.
    log.event(job.id, {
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
      onRetry: (err) => {
        console.warn(`[generation] ${job.id}: triage — ${err.message}`);
        logLlmError(ctx, err, "triaging", true);
      },
    });

    const report = toTriageReport(verdict);
    log.event(job.id, {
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
      log.finishRun(job.id, { outcome: "refused" });
      return undefined;
    }
  }

  job.phase = "drafting";
  const draft = await draftScenarios({
    // The one call that runs on the cheap model. Triage above it does not — see `LlmRole`.
    provider: draftWith,
    description: job.description,
    platforms: job.platforms,
    onRetry: (err) => {
      console.warn(`[generation] ${job.id}: drafting — ${err.message}`);
      logLlmError(ctx, err, "drafting", true);
    },
  });

  /**
   * No sentences is a failed draft, not a licence to skip the gate.
   *
   * Generating anyway would spend four rounds on a description nobody was shown a reading
   * of — which is the state this whole step exists to end, arrived at by accident instead of
   * by decision. A retry costs one small call.
   */
  if (draft.scenarios.length === 0) {
    log.event(job.id, {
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
    log.finishRun(job.id, { outcome: "failed-empty-draft" });
    return undefined;
  }

  log.event(job.id, {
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
  log.finishRun(job.id, { outcome: "drafted" });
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
async function approvePhase(
  ctx: GenerationContext
): Promise<Scenario[] | undefined> {
  const { job, log, provider } = ctx;

  const scenarios: Scenario[] = job.submitted.map(({ text, outward }: SubmittedScenario) => ({
    text,
    outward,
  }));
  const changed = job.submitted.flatMap((scenario: SubmittedScenario, index: number) =>
    scenario.edited ? [index] : []
  );

  // What the streamer did on the review screen, before any second pass — the row that says
  // whether a heavily-rewritten draft was a bad draft or a bad description.
  log.event(job.id, {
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
    onRetry: (err) => {
      console.warn(`[generation] ${job.id}: scenario triage — ${err.message}`);
      logLlmError(ctx, err, "triage-review", true);
    },
    description: job.description,
    scenarios,
    changed,
    platforms: job.platforms,
  });
  job.phase = undefined;

  log.event(job.id, {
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
    log.finishRun(job.id, { outcome: "refused" });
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
    log.finishRun(job.id, { outcome: "drafted" });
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
function onAttempt(ctx: GenerationContext, attempt: GenerationAttempt): void {
  const { job, log } = ctx;
  job.rounds.push({
    round: attempt.round,
    problems: formatValidationProblems(attempt.problems, MAX_SHOWN_PROBLEMS),
    inputTokens: attempt.usage.inputTokens,
    outputTokens: attempt.usage.outputTokens,
  });

  log.event(job.id, {
    kind: "round",
    status: attempt.problems.length === 0 ? "ok" : "failed",
    round: attempt.round,
    role: "generate",
    usage: attempt.usage,
    files: attempt.files,
    payload: { problems: formatValidationProblems(attempt.problems) },
  });
}

/**
 * What is still wrong with `logic.test.ts` after the call that wrote it was asked once more.
 *
 * Both defects here are the same kind of thing, which is why they are reported together: the
 * file is **fixed input** for every round that follows, so nothing downstream can answer either.
 * A missing case name reports a failing assertion under a name the streamer never wrote, and a
 * file that does not compile fails the typecheck that gates every round — in both cases the
 * model is shown a problem it is forbidden to open the file to fix, and burns the rest of the
 * budget on it.
 *
 * `writeTests` asks once more naming what it found, and this is what is left if that did not
 * land. It goes to the console and onto the `write-tests` event rather than failing the run,
 * because the alternative is throwing away a streamer's generation over a defect the streamer
 * never caused and cannot see — the same call `missingScenarioCases` has always made.
 */
function warnAboutUnusableTests(prefix: string, written: WrittenTests): void {
  for (const scenario of written.missing) {
    console.warn(
      `${prefix}: no test case is named "${scenario.text}" — the sentence` +
        " was approved and the file that checks it does not carry its name"
    );
  }
  for (const problem of written.typeProblems) {
    const where = problem.line > 0 ? `${problem.file}:${problem.line}` : problem.file;
    console.warn(
      `${prefix}: ${where}: ${problem.message} — in logic.test.ts, which no round may edit`
    );
  }
}

// `resolveProviders` and the `GenerationContext` shape are the only bits the orchestrator
// imports; everything else is internal to the run lifecycle.
export type { ReasoningEffort, LlmRole };
