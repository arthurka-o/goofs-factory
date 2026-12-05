import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";

/**
 * The reset countdown on the usage panel, and the one thing it has to be true about: it is a
 * promise about *your* calls.
 *
 * "Resets as your oldest call in the last 24h ages out" sits next to a streamer's own token
 * meter, so the window it counts down has to be theirs. Read platform-wide, the countdown is
 * set by whoever used the platform most — wrong for every other streamer, and wrong quietly
 * rather than loudly, which is the worst way to be wrong.
 *
 * The same file also pins the two numbers the panel shows, because they are the numbers the
 * runtime's limiter enforces: the billed-token sum and the rolling 24h window it is measured
 * over. Both are shared with the runtime (`@goofs/db`), and both used to be written out
 * separately in each app.
 *
 * Same `process.env`-before-import discipline as `routes.test.ts`: `@/lib/db` opens the
 * database at module scope, off the back of the env var.
 */

const dir = await mkdtemp(join(tmpdir(), "goofs-usage-"));
process.env.DATABASE_PATH = join(dir, "test.db");

const { billedTokensSql, goofUsageEvents, rollingDayCutoff, streamers } = await import("@goofs/db");
const { db } = await import("@/lib/db");
const { adminStreamerRows, dailyPlatformTokens, dailyStreamerUsage, hoursUntilReset } =
  await import("@/lib/usage");

const HOUR = 60 * 60 * 1000;

/** The ISO shape the schema's `created_at` default writes, so the rows read like real ones. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/**
 * The instant 24 hours ago, and the calendar date it falls on.
 *
 * The window used to be compared with `datetime('now','-1 day')` — `2026-12-05 14:00:00` — a
 * space where the stored timestamps have a `T`. SQLite compares TEXT lexicographically, so
 * `'T'` beat `' '` and *every* row on the cutoff's own calendar date was counted, however
 * old it was.
 */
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

/**
 * The number the panel shows is the number the runtime's limiter enforces, so it is worth
 * pinning here as well as there: a copy of the sum that drifted would show the streamer one
 * figure and cut them off at another.
 */
describe("the panel's token meter", () => {
  /**
   * The rule the sum encodes: cached input tokens are a *subset* of the input they were
   * billed for, and they are counted anyway — vendor-billed at a discount is still
   * vendor-billed.
   */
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

/**
 * Every row inside the window, across every streamer: a's 2h call (150), b's 20h call (150),
 * the cached streamer's two calls (150 + 220) and the window streamer's hour-old call (10).
 * The stale calls — 72h, 96h and the cutoff-date one — are outside it.
 */
const IN_WINDOW_TOTAL = 150 + 150 + 150 + 220 + 10;

describe("the rolling 24h window", () => {
  /**
   * The defect: the cutoff was compared as `datetime('now','-1 day')` against timestamps
   * written as `2026-12-05T09:00:00.000Z`. The comparison is lexicographic, `'T'` beats
   * `' '`, so every row on the cutoff's calendar date counted — including rows up to two days
   * old. The window was wider than it claimed to be, and the limiter enforced the wide one.
   */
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
