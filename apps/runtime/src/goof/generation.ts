import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  DEFAULT_MAX_ATTEMPTS,
  formatValidationProblems,
  generateGoof,
  triageDescription,
  type GenerationAttempt,
  type TriageVerdict,
} from "@goofs/codegen";
import { resolveLlmProvider, type LlmProvider } from "@goofs/llm";
import { goofGenerationAttempts, type Db } from "@goofs/db";
import type { GenerationJob, TriageReport } from "@goofs/types";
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
 * The wire shape plus the one field the browser has no business seeing.
 *
 * Split rather than sent whole: `streamerId` is what the concurrency guard keys on, so it has
 * to be on the job, and it is also the only field on it that identifies a person. Keeping the
 * public type in `@goofs/types` and widening it here means the route cannot leak it by
 * forgetting to — `toJobView` is the only way out.
 */
interface TrackedJob extends GenerationJob {
  streamerId: string;
  /** The streamer said "build it anyway" to a triage refusal. Skips the gate, spends the money. */
  override: boolean;
}

export function toJobView(job: TrackedJob): GenerationJob {
  const { streamerId: _streamerId, override: _override, ...view } = job;
  return view;
}

/** Thrown before anything is spent, so the screen can say why rather than showing a failure. */
export class GenerationUnavailableError extends Error {}

export interface GenerationDeps {
  db: Db;
  goofsDir: string;
  cacheRoot: string;
  streamerId: string;
  /**
   * Overridden only by tests, which is the point: everything this class does around the model
   * call — metering per round, persisting rounds, storing, installing — is logic worth
   * checking, and none of it is reachable without a provider. Scripting one is what lets the
   * failure path be tested at all, and the failure path is the one that has to keep evidence.
   */
  resolveProvider?: () => LlmProvider;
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
   * `override` is the streamer answering a triage refusal with "build it anyway".
   *
   * It exists because the expensive mistake this gate can make is a wrong no. A streamer whose
   * goof needs three repair rounds is still building something; a streamer told no is out of
   * the flow entirely, and nothing downstream ever learns it was wrong. So the last word is
   * theirs — but only over *cannot build*. A policy refusal the streamer can wave away is not
   * a policy, which is why `TriageReport.overridable` is decided here and not by the screen.
   */
  start(description: string, options: { override?: boolean } = {}): TrackedJob {
    const streamerId = this.deps.streamerId;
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
    const provider = (this.deps.resolveProvider ?? resolveLlmProvider)();
    if (!provider.real) {
      throw new GenerationUnavailableError(
        "No LLM vendor is configured, and the fixture provider cannot write code. Set" +
          " LLM_PROVIDER and its key, then check it with the runtime's `llm-probe`."
      );
    }

    this.prune();

    const job: TrackedJob = {
      id: randomUUID(),
      streamerId,
      description,
      status: "running",
      round: 1,
      maxRounds: DEFAULT_MAX_ATTEMPTS,
      rounds: [],
      startedAt: Date.now(),
      override: options.override === true,
    };
    this.jobs.set(job.id, job);

    // Deliberately not awaited: the caller is an HTTP handler that has to answer now.
    void this.run(job, provider);

    return job;
  }

  private async run(job: TrackedJob, provider: LlmProvider): Promise<void> {
    try {
      if (!job.override && (await this.blockedByTriage(job, provider))) return;

      const example = await loadWorkedExample(this.deps.goofsDir);

      const result = await generateGoof({
        provider,
        example,
        description: job.description,
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
        runTests: runBundleTests,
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
   * Step 2, in front of everything expensive: one small call that can end the job before a
   * single generation round is paid for.
   *
   * Returns true when the job is finished — blocked — and the caller must not continue.
   *
   * The call is metered like any other. It is small, but "small" is not "free", and a gate
   * that spends unrecorded money is the same bug as a round that does: the whole argument for
   * this table is that a run which never produced a goof still cost something.
   */
  private async blockedByTriage(job: TrackedJob, provider: LlmProvider): Promise<boolean> {
    job.phase = "triaging";
    const verdict = await triageDescription({ provider, description: job.description });

    recordPreInstallUsage(
      this.deps.db,
      { streamerId: job.streamerId },
      {
        kind: "llm",
        provider: verdict.usage.provider,
        model: verdict.usage.model,
        inputTokens: verdict.usage.inputTokens,
        outputTokens: verdict.usage.outputTokens,
      }
    );

    const report = toTriageReport(verdict);
    if (report === undefined) {
      job.phase = undefined;
      return false;
    }

    job.triage = report;
    job.status = "blocked";
    job.phase = undefined;
    job.finishedAt = Date.now();
    return true;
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
