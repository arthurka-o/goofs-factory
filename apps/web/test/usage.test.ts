import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";

/** `process.env.DATABASE_PATH` must be set before importing `@/lib/db`, which opens the database at module scope. */

const dir = await mkdtemp(join(tmpdir(), "goofs-usage-"));
process.env.DATABASE_PATH = join(dir, "test.db");

const { billedTokensSql, goofUsageEvents, rollingDayCutoff, streamers } = await import("@goofs/db");
const { db } = await import("@/lib/db");
const { adminStreamerRows, dailyPlatformTokens, dailyStreamerUsage, hoursUntilReset } =
  await import("@/lib/usage");

const HOUR = 60 * 60 * 1000;

/** The ISO shape the schema's `created_at` default writes, so the rows read like real ones. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** SQLite compares TEXT lexicographically: `T` in an ISO timestamp sorts after the space in `datetime('now','-1 day')`, so the whole cutoff date falls inside the window. */
const cutoff = new Date(Date.now() - 24 * HOUR);
const cutoffDate = cutoff.toISOString().slice(0, 10);
const staleAt = `${cutoffDate}T00:00:00.000Z`;
/** If the cutoff instant is exactly midnight there is no older row on that date to count out. */
const cutoffIsMidnight =
  cutoff.getUTCHours() === 0 &&
  cutoff.getUTCMinutes() === 0 &&
  cutoff.getUTCSeconds() === 0 &&
  cutoff.getUTCMilliseconds() === 0;

before(() => {
  db.insert(streamers).values({ id: "streamer-a" }).run();
  db.insert(streamers).values({ id: "streamer-b" }).run();
  db.insert(streamers).values({ id: "streamer-quiet" }).run();
  db.insert(streamers).values({ id: "streamer-stale" }).run();
  db.insert(streamers).values({ id: "streamer-cached" }).run();
  db.insert(streamers).values({ id: "streamer-window" }).run();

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

  // A call with a cached prefix (150 tokens) and one the vendor said nothing about caching
  // for (220 tokens: 200 in, 20 out, nothing for the unknown cache).
  db.insert(goofUsageEvents)
    .values({
      id: "ev-cached",
      streamerId: "streamer-cached",
      kind: "llm",
      provider: "anthropic",
      inputTokens: 100,
      outputTokens: 10,
      cachedInputTokens: 40,
    })
    .run();
  db.insert(goofUsageEvents)
    .values({
      id: "ev-uncached",
      streamerId: "streamer-cached",
      kind: "llm",
      provider: "anthropic",
      inputTokens: 200,
      outputTokens: 20,
    })
    .run();

  // An hour-old call, inside the window; and one from before the window opened that sits on
  // the cutoff's own calendar date, which is the row the old comparison counted.
  db.insert(goofUsageEvents)
    .values({
      id: "ev-window-recent",
      streamerId: "streamer-window",
      kind: "llm",
      provider: "anthropic",
      inputTokens: 10,
      createdAt: ago(HOUR),
    })
    .run();
  db.insert(goofUsageEvents)
    .values({
      id: "ev-window-stale",
      streamerId: "streamer-window",
      kind: "llm",
      provider: "anthropic",
      inputTokens: 5000,
      createdAt: staleAt,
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

/** The panel's token count must be the same sum the runtime's limiter enforces. */
describe("the panel's token meter", () => {
  /** Cached input tokens are a subset of the input they were billed for, but are counted in addition to it. */
  test("counts input, cached and output together", () => {
    assert.equal(dailyStreamerUsage("streamer-cached").tokens, 100 + 40 + 10 + 200 + 0 + 20);
  });

  /** A null cached count is zero tokens, and it costs the row nothing else. */
  test("a null cached count contributes nothing and does not cost the row its other tokens", () => {
    const usage = dailyStreamerUsage("streamer-cached");
    assert.equal(usage.tokens, 370);
    assert.equal(usage.calls, 2, "both calls are counted, cached or not");
  });

  /** The panel's number is the shared sum, applied to that streamer's rows. */
  test("is the shared sum over that streamer's rows", () => {
    const shared = db
      .select({ tokens: billedTokensSql(goofUsageEvents) })
      .from(goofUsageEvents)
      .where(eq(goofUsageEvents.streamerId, "streamer-cached"))
      .get();

    assert.equal(dailyStreamerUsage("streamer-cached").tokens, shared?.tokens ?? 0);
  });
});

const IN_WINDOW_TOTAL = 150 + 150 + 150 + 220 + 10;

describe("the rolling 24h window", () => {
  /** Comparing an ISO timestamp to `datetime('now','-1 day')` compares TEXT: `T` beats a space, so rows earlier on the cutoff's own date count as inside the window. */
  test(
    "a call from before the window opened is outside it, even on the cutoff's own date",
    { skip: cutoffIsMidnight ? "the cutoff instant is exactly midnight" : false },
    () => {
      assert.ok(
        Date.now() - Date.parse(staleAt) > 24 * HOUR,
        "the row is older than the window it is being counted out of"
      );
      assert.equal(staleAt.slice(0, 10), cutoffDate, "and it sits on the cutoff's own date");

      assert.equal(
        dailyStreamerUsage("streamer-window").tokens,
        10,
        "only the call from an hour ago is inside the window"
      );
    }
  );

  /** The platform figure the admin page shows is the same window, and the same sum. */
  test(
    "a call from before the window opened does not count against the platform total",
    { skip: cutoffIsMidnight ? "the cutoff instant is exactly midnight" : false },
    () => {
      assert.equal(
        dailyPlatformTokens(),
        IN_WINDOW_TOTAL,
        "the stale call is worth 5000 tokens and is not one of them"
      );
    }
  );

  /** The admin page's per-streamer rows use the same window, and the same sum. */
  test(
    "the admin page's daily column is the same window",
    { skip: cutoffIsMidnight ? "the cutoff instant is exactly midnight" : false },
    () => {
      const rows = adminStreamerRows();
      const windowed = rows.find((r) => r.streamerId === "streamer-window");
      assert.equal(windowed?.dailyTokens, 10);
      assert.equal(windowed?.lifetimeTokens, 5010, "lifetime is lifetime: it is not windowed");
    }
  );

  /** The shared cutoff is the same shape as the timestamps it is compared against. */
  test("the cutoff is written in the same shape as the timestamps it is compared to", () => {
    const cutoffText = db
      .select({ c: rollingDayCutoff })
      .from(goofUsageEvents)
      .limit(1)
      .get()?.c;

    assert.match(String(cutoffText), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});
