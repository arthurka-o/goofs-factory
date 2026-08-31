import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  DEFAULT_MAX_ATTEMPTS,
  draftScenarios,
  formatValidationProblems,
  generateGoof,
  triageDescription,
  triageScenarios,
  type GenerationAttempt,
  type TriageVerdict,
} from "@goofs/codegen";
import {
  resolveLlmProvider,
  type LlmProvider,
  type LlmRole,
  type LlmUsage,
  type ReasoningEffort,
} from "@goofs/llm";
import { goofGenerationAttempts, type Db } from "@goofs/db";
import type {
  GenerationJob,
  Scenario,
  SubmittedScenario,
  TriageReport,
} from "@goofs/types";
import { loadWorkedExample } from "./example";
import { BundleCompileError } from "./loader";
import { storeGoofBundle } from "./seed";
import { runBundleTests } from "./testRunner";
import { recordPreInstallUsage } from "./usage";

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

  constructor(private readonly deps: GenerationDeps) {}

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

  private async run(job: TrackedJob, provider: LlmProvider, draftWith: LlmProvider): Promise<void> {
    try {
      const scenarios =
        job.submitted.length === 0
          ? await this.draft(job, provider, draftWith)
          : await this.approve(job, provider);

      // Either phase can end the job — a refusal, a draft to read, a sentence to fix. Each
      // sets its own status and finish time; there is nothing left here but to stop.
      if (scenarios === undefined) return;

      const example = await loadWorkedExample(this.deps.goofsDir);

      const result = await generateGoof({
        provider,
        example,
        description: job.description,
        scenarios,
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
        ...(this.deps.bundleReasoning ? { reasoning: this.deps.bundleReasoning } : {}),
        ...(this.deps.testsReasoning ? { testsReasoning: this.deps.testsReasoning } : {}),
        runTests: runBundleTests,
        onRetry: (err) =>
          console.warn(`[generation] ${job.id}: ${err.message} — asking once more`),
        /**
         * The acceptance tests are a billed call like any other, and one that happens before
         * round one — so a run that dies in its first round has still paid for them. Metered
         * here for the same reason triage and drafting are metered where they are called.
         */
        onTests: (written) => {
          this.meter(job, written.usage);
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
        job.status = "failed";
        job.phase = undefined;
        job.problems = formatValidationProblems(result.problems, MAX_SHOWN_PROBLEMS);
        job.finishedAt = Date.now();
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
          spec: {
            description: job.description,
            scenarios: job.scenarios ?? [],
            ...(job.overridden ? { overridden: true } : {}),
          },
        }
      );

      /**
       * Back-fill the rounds now that there is something to attribute them to. Written after
       * the fact because the definition is created by storing, and the rounds are written as
       * they happen — the alternative is holding four rounds in memory until the end, which is
       * exactly what makes a crash lose them.
       */
      this.deps.db
        .update(goofGenerationAttempts)
        .set({ definitionId: stored.definitionId })
        .where(eq(goofGenerationAttempts.runId, job.id))
        .run();

      job.definitionId = stored.definitionId;
      job.instanceId = stored.instanceId;
      job.phase = undefined;
      job.status = "done";
      job.finishedAt = Date.now();
    } catch (err) {
      job.status = "failed";
      job.phase = undefined;
      job.finishedAt = Date.now();
      if (err instanceof BundleCompileError) {
        job.error = "The generated bundle passed validation and then failed to compile.";
        job.problems = err.problems.slice(0, MAX_SHOWN_PROBLEMS);
        // The round was written as succeeded — validation had passed. It did not, and a row
        // claiming otherwise would hide the only evidence that validation has a hole in it.
        this.deps.db
          .update(goofGenerationAttempts)
          .set({ succeeded: false, errors: err.problems })
          .where(
            and(
              eq(goofGenerationAttempts.runId, job.id),
              eq(goofGenerationAttempts.round, job.rounds.length)
            )
          )
          .run();
      } else {
        job.error = err instanceof Error ? err.message : String(err);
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
   * Both calls are metered. They are small, but "small" is not "free", and a gate that spends
   * unrecorded money is the same bug as a round that does: the whole argument for these rows
   * is that a run which never produced a goof still cost something.
   */
  private async draft(
    job: TrackedJob,
    provider: LlmProvider,
    draftWith: LlmProvider
  ): Promise<Scenario[] | undefined> {
    if (job.overridden !== true) {
      job.phase = "triaging";
      const verdict = await triageDescription({
        provider,
        description: job.description,
        onRetry: (err) => console.warn(`[generation] ${job.id}: triage — ${err.message}`),
      });
      this.meter(job, verdict.usage);

      const report = toTriageReport(verdict);
      if (report !== undefined) {
        job.triage = report;
        job.status = "blocked";
        job.phase = undefined;
        job.finishedAt = Date.now();
        return undefined;
      }
    }

    job.phase = "drafting";
    const draft = await draftScenarios({
      // The one call that runs on the cheap model. Triage above it does not — see `LlmRole`.
      provider: draftWith,
      description: job.description,
      onRetry: (err) => console.warn(`[generation] ${job.id}: drafting — ${err.message}`),
    });
    this.meter(job, draft.usage);

    /**
     * No sentences is a failed draft, not a licence to skip the gate.
     *
     * Generating anyway would spend four rounds on a description nobody was shown a reading
     * of — which is the state this whole step exists to end, arrived at by accident instead of
     * by decision. A retry costs one small call.
     */
    if (draft.scenarios.length === 0) {
      job.status = "failed";
      job.phase = undefined;
      job.error =
        "Nothing came back describing what this would do, so there is nothing to agree to" +
        " yet. Try again, or say it a different way.";
      job.finishedAt = Date.now();
      return undefined;
    }

    job.scenarios = draft.scenarios;
    job.status = "scenarios";
    job.phase = undefined;
    job.finishedAt = Date.now();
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

    job.scenarios = scenarios;
    if (changed.length === 0) return scenarios;

    job.phase = "triaging";
    const verdict = await triageScenarios({
      provider,
      onRetry: (err) => console.warn(`[generation] ${job.id}: scenario triage — ${err.message}`),
      description: job.description,
      scenarios,
      changed,
    });
    this.meter(job, verdict.usage);
    job.phase = undefined;

    if (verdict.refusal !== undefined) {
      job.triage = { outcome: "will_not_build", reason: verdict.refusal, overridable: false };
      job.status = "blocked";
      job.finishedAt = Date.now();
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
      return undefined;
    }

    return approved;
  }

  /** Every model call this class makes, billed to the streamer as it happens. */
  private meter(job: TrackedJob, usage: LlmUsage): void {
    recordPreInstallUsage(
      this.deps.db,
      { streamerId: job.streamerId },
      {
        kind: "llm",
        provider: usage.provider,
        model: usage.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedInputTokens: usage.cachedInputTokens,
      }
    );
  }

  /**
   * A round has finished: record what it cost before anything else can go wrong.
   *
   * Written per round rather than summed at the end, for the same reason the runtime writes
   * usage straight through: the rows that matter most are the ones from a run that did not
   * finish. A generation abandoned at round three still spent three rounds of tokens, and a
   * total computed after the loop is exactly the number a crash takes with it.
   *
   * There is no definition to name yet — it does not exist until a bundle compiles, and for a
   * failed generation it never will — so these rows carry the streamer alone.
   */
  private onAttempt(job: TrackedJob, attempt: GenerationAttempt): void {
    job.rounds.push({
      round: attempt.round,
      problems: formatValidationProblems(attempt.problems, MAX_SHOWN_PROBLEMS),
      inputTokens: attempt.usage.inputTokens,
      outputTokens: attempt.usage.outputTokens,
    });

    /**
     * The round itself, files and all — the only durable record of what the model actually
     * wrote, and the only one that survives a run that never converged.
     *
     * Kept for failures above all. A bundle that missed by one type error is the most useful
     * artifact a generation produces and the whole input to making the prompt better; without
     * this the web path discarded it, while the CLI had been writing it to disk since the day
     * it was built. The rounds of a *successful* run matter for the same reason one round
     * short of it does: "converged on round three" and "first time" are the same outcome and
     * opposite evidence.
     *
     * Every round is stored, not only the failures, and never on a load path — this table is
     * deliberately not in the definition tables, so code that failed validation cannot be
     * loaded by any path that reads a goof.
     */
    this.deps.db
      .insert(goofGenerationAttempts)
      .values({
        id: randomUUID(),
        runId: job.id,
        description: job.description,
        // Filled in below once a definition exists. Null here is the truth rather than a
        // placeholder: at this moment nothing has compiled and there may never be one.
        definitionId: null,
        round: attempt.round,
        files: attempt.files,
        errors: formatValidationProblems(attempt.problems),
        model: attempt.usage.model,
        promptTokens: attempt.usage.inputTokens,
        completionTokens: attempt.usage.outputTokens,
        cachedPromptTokens: attempt.usage.cachedInputTokens ?? null,
        succeeded: attempt.problems.length === 0,
      })
      .run();

    recordPreInstallUsage(
      this.deps.db,
      { streamerId: job.streamerId },
      {
        kind: "llm",
        provider: attempt.usage.provider,
        model: attempt.usage.model,
        inputTokens: attempt.usage.inputTokens,
        outputTokens: attempt.usage.outputTokens,
        cachedInputTokens: attempt.usage.cachedInputTokens,
      }
    );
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
