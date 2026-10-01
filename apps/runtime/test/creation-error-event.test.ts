import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createDb, generationEvents, type Db } from "@goofs/db";
import { LlmAnswerUnusableError, type LlmProvider } from "@goofs/llm";
import { GenerationJobs } from "../src/goof/generation";
import { GOOFS_DIR, waitFor } from "./harness";
import { APPROVED } from "./creationHarness";

/**
 * When the vendor's answer does not match the schema, the failure is paid for in tokens —
 * the call completed, was billed, and only then did parsing fail. Before this commit, the
 * run's history recorded nothing about which phase tripped, what the model actually returned,
 * or how many tokens the failure cost. The streamer saw "answered outside the requested
 * schema" and the operator had to read the runtime's stdout to even start debugging.
 *
 * These tests pin the contract: a failed call writes a `generation_events` row with `kind:
 * "error"`, carrying `text` (the raw response), `cause` (the parse / zod error, stringified),
 * `phase`, `usage`, and `retrying` (true for the first attempt the retry wrapper is about
 * to re-issue, false at terminal failure). Same shape as every other event on the table —
 * `goof_usage_events` is also written for the failed call's tokens, the same way as a
 * successful one.
 */

let dir: string;
let db: Db;
let cacheRoot: string;

const STREAMER = "error-event-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-error-event-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

/**
 * A provider whose every object call returns text that is not valid JSON. The retry path
 * is exercised on the first failed call; the retry itself also returns bad text, so the
 * pipeline lands in a terminal `failed-error` rather than recovering.
 */
function alwaysGarbageProvider(): LlmProvider {
  return {
    name: "garbage",
    real: true,
    model: "garbage-1",
    async generateText() {
      throw new Error("not used");
    },
    async generateObject() {
      const usage = { provider: "garbage", model: "garbage-1", inputTokens: 50, outputTokens: 25 };
      throw new LlmAnswerUnusableError("garbage/garbage-1 answered outside the requested schema", {
        usage,
        text: "this is not json at all",
        cause: new SyntaxError("Unexpected token 't', \"this is not...\" is not valid JSON"),
      });
    },
  };
}

function eventsFor(runId: string) {
  return db.select().from(generationEvents).where(eq(generationEvents.runId, runId)).all();
}

describe("a vendor call that returns an unusable answer", () => {
  test("writes a kind:error event with text, cause, usage and phase", async () => {
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => alwaysGarbageProvider(),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(() => jobs.get(job.id, STREAMER)?.finishedAt !== undefined, "the run ends", 10_000);

    const events = eventsFor(job.id);
    const errorEvents = events.filter((e) => e.kind === "error");

    assert.ok(errorEvents.length > 0, "at least one error event landed in the run history");

    // Every error event carries the model's text and the parse / validation cause. This is
    // the whole point of the row: "answered outside the requested schema" with no way to
    // see what was answered is the bug.
    for (const e of errorEvents) {
      const payload = e.payload as {
        phase?: string;
        text?: string;
        cause?: string;
        retrying?: boolean;
      } | null;
      const p = payload ?? {};
      assert.equal(p.text, "this is not json at all", "raw response is on the row");
      assert.match(p.cause ?? "", /SyntaxError/, "the cause names the parse error");
      assert.ok(p.phase, "the row names which phase tripped");
      assert.ok(
        p.retrying === true || p.retrying === false,
        "retrying is set on every row (true for the in-loop attempt, false at terminal)"
      );
    }

    // The retry wrapper fires the in-loop event first, then a final event after the retry
    // also failed. Both must be present: the in-loop event is the only record of the first
    // attempt's answer, which the retry overwrites in memory.
    const retryingEvents = errorEvents.filter(
      (e) => (e.payload as { retrying?: boolean } | null)?.retrying === true
    );
    const terminalEvents = errorEvents.filter(
      (e) => (e.payload as { retrying?: boolean } | null)?.retrying === false
    );
    assert.ok(retryingEvents.length >= 1, "the first attempt was logged with retrying: true");
    assert.ok(
      terminalEvents.length >= 1,
      "the final failed retry was logged with retrying: false"
    );
  });

  test("the failed call's tokens are billed on goof_usage_events, like a successful call", async () => {
    // A separate jobs instance so we can isolate this run from the test above. Same setup:
    // the garbage provider's first object call is the one whose tokens we expect to see
    // counted in the metered ledger.
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => alwaysGarbageProvider(),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(() => jobs.get(job.id, STREAMER)?.finishedAt !== undefined, "the run ends", 10_000);

    const events = eventsFor(job.id);
    const errorEvent = events.find((e) => e.kind === "error");
    assert.ok(errorEvent, "an error event landed");
    assert.equal(errorEvent.inputTokens, 50, "input tokens of the failed call are on the row");
    assert.equal(errorEvent.outputTokens, 25, "output tokens of the failed call are on the row");

    // `generationLog.event` calls `recordPreInstallUsage` for any event with `usage`. The
    // failed call should be on the ledger the same way a successful triage or round is —
    // the spend happened, the row is the audit. `withOneRetryMetered` records usage for
    // *every* failed attempt, so two attempts × 50 in = 100 in the metered ledger.
    const { goofUsageEvents } = await import("@goofs/db");
    const usageRows = db.select().from(goofUsageEvents).where(eq(goofUsageEvents.runId, job.id)).all();
    const fromFailedCall = usageRows.filter(
      (r) => r.provider === "garbage" && r.model === "garbage-1"
    );
    assert.ok(fromFailedCall.length >= 2, "every failed attempt's tokens are on goof_usage_events");
    assert.equal(
      fromFailedCall.reduce((s, r) => s + r.inputTokens, 0),
      100,
      "input tokens of both failed attempts (50 + 50) are summed, like a successful call's would be"
    );
    assert.equal(
      fromFailedCall.reduce((s, r) => s + r.outputTokens, 0),
      50,
      "and output tokens likewise (25 + 25)"
    );
  });
});
