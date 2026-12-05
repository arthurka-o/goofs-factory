import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

/**
 * The reset countdown on the usage panel, and the one thing it has to be true about: it is a
 * promise about *your* calls.
 *
 * "Resets as your oldest call in the last 24h ages out" sits next to a streamer's own token
 * meter, so the window it counts down has to be theirs. Read platform-wide, the countdown is
 * set by whoever used the platform most — wrong for every other streamer, and wrong quietly
 * rather than loudly, which is the worst way to be wrong.
 *
 * Same `process.env`-before-import discipline as `routes.test.ts`: `@/lib/db` opens the
 * database at module scope, off the back of the env var.
 */

const dir = await mkdtemp(join(tmpdir(), "goofs-usage-"));
process.env.DATABASE_PATH = join(dir, "test.db");

const { goofUsageEvents, streamers } = await import("@goofs/db");
const { db } = await import("@/lib/db");
const { hoursUntilReset } = await import("@/lib/usage");

const HOUR = 60 * 60 * 1000;

/** The ISO shape the schema's `created_at` default writes, so the rows read like real ones. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

before(() => {
  db.insert(streamers).values({ id: "streamer-a" }).run();
  db.insert(streamers).values({ id: "streamer-b" }).run();
  db.insert(streamers).values({ id: "streamer-quiet" }).run();
  db.insert(streamers).values({ id: "streamer-stale" }).run();

  // Streamer A's oldest call in the window is 2h old, so their window clears in ~22h.
  db.insert(goofUsageEvents)
    .values({
      id: "ev-a-recent",
      streamerId: "streamer-a",
      kind: "llm",
      provider: "anthropic",
      inputTokens: 100,
      outputTokens: 50,
      createdAt: ago(2 * HOUR),
    })
    .run();
  // A call from three days ago: outside the rolling 24h window entirely.
  db.insert(goofUsageEvents)
    .values({
      id: "ev-a-stale",
      streamerId: "streamer-a",
      kind: "llm",
      provider: "anthropic",
      inputTokens: 100,
      outputTokens: 50,
      createdAt: ago(72 * HOUR),
    })
    .run();

  // Streamer B's oldest call in the window is 20h old, so their window clears in ~4h.
  db.insert(goofUsageEvents)
    .values({
      id: "ev-b-old",
      streamerId: "streamer-b",
      kind: "llm",
      provider: "anthropic",
      inputTokens: 100,
      outputTokens: 50,
      createdAt: ago(20 * HOUR),
    })
    .run();

  // Streamer "stale" has one call, and it fell out of the window days ago.
  db.insert(goofUsageEvents)
    .values({
      id: "ev-stale-only",
      streamerId: "streamer-stale",
      kind: "llm",
      provider: "anthropic",
      inputTokens: 100,
      outputTokens: 50,
      createdAt: ago(96 * HOUR),
    })
    .run();
});

after(() => rm(dir, { recursive: true, force: true }));

describe("the usage panel's reset countdown", () => {
  /**
   * The defect: the window was read platform-wide, so both streamers were shown streamer B's
   * countdown — the heaviest user's row deciding everyone else's promise.
   */
  test("each streamer counts down from their own oldest call", () => {
    assert.equal(hoursUntilReset("streamer-a"), 22);
    assert.equal(hoursUntilReset("streamer-b"), 4);
  });

  /** Nothing in the window means nothing to count down; the panel shows no estimate at all. */
  test("a streamer who has not spent in the last day has no countdown to show", () => {
    assert.equal(hoursUntilReset("streamer-quiet"), 24);
  });

  /** A call that has already aged out is not "the oldest call in the last 24h". */
  test("a call older than the window does not start one", () => {
    assert.equal(hoursUntilReset("streamer-stale"), 24);
  });
});
