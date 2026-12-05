import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { and, eq, gte, sql } from "drizzle-orm";
import {
  billedTokensSql,
  createDb,
  goofUsageEvents,
  rollingDayCutoff,
  streamers,
  type Db,
} from "@goofs/db";
import { dailyPlatformTokens, dailyTokensForStreamer } from "../src/limits";

/**
 * The billed-token sum, and the window it is measured over.
 *
 * Both are shared with the dashboard (`@goofs/db`), because the number the limiter enforces
 * and the number the streamer is shown have to be the same number — and because they used to
 * be two copies of the same SQL, in two apps, with nothing to stop them drifting.
 *
 * So this file pins the *behaviour* of the shared pieces: what the sum counts, and — the
 * part that was a real bug — which rows the rolling 24h window contains.
 */

const HOUR = 60 * 60 * 1000;

let dir: string;
let db: Db;

const SPENDER = "spender";
const OTHER = "other-spender";
const WINDOW = "window-spender";

/** A usage row, with the token counts spelled out. */
function row(
  id: string,
  streamerId: string,
  tokens: { input: number; cached: number | null; output: number; characters?: number },
  createdAt?: string
) {
  db.insert(goofUsageEvents)
    .values({
      id,
      streamerId,
      kind: "llm",
      provider: "test",
      characters: tokens.characters ?? 0,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      // `null` means "the vendor did not say", which is not the same as "nothing was cached".
      cachedInputTokens: tokens.cached,
      ...(createdAt ? { createdAt } : {}),
    })
    .run();
}

/** The shared sum applied by hand, over one streamer's rows. */
function sharedSumFor(streamerId: string): number {
  const row = db
    .select({ tokens: billedTokensSql(goofUsageEvents) })
    .from(goofUsageEvents)
    .where(eq(goofUsageEvents.streamerId, streamerId))
    .get();
  return row?.tokens ?? 0;
}

/** The same shared sum, over one streamer's rows *inside the rolling window*. */
function windowedSumFor(streamerId: string): number {
  const row = db
    .select({ tokens: billedTokensSql(goofUsageEvents) })
    .from(goofUsageEvents)
    .where(
      and(
        eq(goofUsageEvents.streamerId, streamerId),
        gte(goofUsageEvents.createdAt, rollingDayCutoff)
      )
    )
    .get();
  return row?.tokens ?? 0;
}

/**
 * The instant 24 hours ago, and the calendar date it falls on.
 *
 * The window used to be compared with `datetime('now','-1 day')`, which is
 * `2026-12-05 14:00:00` — a space where the stored timestamps have a `T`. SQLite compares
 * TEXT lexicographically, so `'T'` beat `' '` and *every* row on the cutoff's own calendar
 * date was counted, however old it was. The row below sits at midnight on that date: 24 to
 * 48 hours old, and always on the same date as the cutoff.
 */
const cutoff = new Date(Date.now() - 24 * HOUR);
const cutoffDate = cutoff.toISOString().slice(0, 10);
const staleAt = `${cutoffDate}T00:00:00.000Z`;
/**
 * If the cutoff instant is *exactly* midnight there is no row on that date older than the
 * window, so there is nothing to assert — a one-in-86-million edge, skipped rather than
 * failed.
 */
const cutoffIsMidnight =
  cutoff.getUTCHours() === 0 &&
  cutoff.getUTCMinutes() === 0 &&
  cutoff.getUTCSeconds() === 0 &&
  cutoff.getUTCMilliseconds() === 0;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-billed-tokens-"));
  db = createDb(join(dir, "test.db"));
  db.insert(streamers).values({ id: SPENDER }).run();
  db.insert(streamers).values({ id: OTHER }).run();
  db.insert(streamers).values({ id: WINDOW }).run();

  // A call with a cached prefix: the vendor bills the whole input, and bills the cached
  // part of it at a discount. Both numbers are spend.
  row("ev-cached", SPENDER, { input: 100, cached: 40, output: 10, characters: 7 });
  // A call the vendor said nothing about caching for: `cached_input_tokens` is null, and
  // null is not zero — it is "unknown". It contributes nothing, and the row still counts.
  row("ev-uncached", SPENDER, { input: 200, cached: null, output: 20 });
  // Somebody else's spend, which must never land in the first streamer's total.
  row("ev-other", OTHER, { input: 1000, cached: 0, output: 0 });

  // A call from an hour ago: inside the window, and it must stay inside it.
  row(
    "ev-recent",
    WINDOW,
    { input: 10, cached: null, output: 0 },
    new Date(Date.now() - HOUR).toISOString()
  );
  // A call from before the window opened, but on the cutoff's own calendar date — the row
  // the old comparison counted. It is worth a lot, so a cap that counts it is visibly wrong.
  row("ev-stale", WINDOW, { input: 5000, cached: null, output: 0 }, staleAt);
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("the shared billed-token sum", () => {
  /**
   * The rule the sum encodes: cached input tokens are a *subset* of the input they were
   * billed for, and they are counted anyway — vendor-billed at a discount is still
   * vendor-billed.
   */
  test("counts input, cached and output together", () => {
    assert.equal(sharedSumFor(SPENDER), 100 + 40 + 10 + 200 + 0 + 20);
  });

  /** A null cached count is zero tokens, and it costs the row nothing else. */
  test("a null cached count contributes nothing and does not cost the row its other tokens", () => {
    const uncached = db
      .select({ tokens: billedTokensSql(goofUsageEvents) })
      .from(goofUsageEvents)
      .where(eq(goofUsageEvents.id, "ev-uncached"))
      .get();

    assert.equal(uncached?.tokens, 220, "200 in, 20 out, and nothing for the unknown cache");
  });

  /**
   * Without the inner `coalesce`, SQLite's `sum` skips a row whose expression is null — which
   * would throw away that row's input and output tokens as well, not just the cached ones.
   */
  test("one null does not cost the other rows their tokens", () => {
    assert.equal(sharedSumFor(SPENDER), 370);
    assert.equal(sharedSumFor(OTHER), 1000, "and one streamer's spend is not another's");
  });

  /** A window with no rows in it is zero, not null — a cap compared against null is no cap. */
  test("no rows at all is zero", () => {
    assert.equal(sharedSumFor("nobody"), 0);
  });
});

describe("the limiter reads the shared sum, not a copy of it", () => {
  /**
   * The drift this whole change exists to prevent: the limiter and the dashboard were two
   * copies of this expression, and a copy that lost the cached term (or picked up the
   * characters column) would move a cap the streamer could feel.
   */
  test("the per-streamer cap is the shared sum over that streamer's rows", () => {
    assert.equal(dailyTokensForStreamer(db, SPENDER).tokens, sharedSumFor(SPENDER));
    assert.equal(dailyTokensForStreamer(db, OTHER).tokens, sharedSumFor(OTHER));
  });

  /** Characters are TTS's unit, not a token. They have no place in a token cap. */
  test("characters are not counted as tokens", () => {
    assert.equal(dailyTokensForStreamer(db, SPENDER).tokens, 370);
  });

  /** The platform cap is the same sum with no streamer filter. */
  test("the platform cap is the shared sum over everybody in the window", () => {
    assert.equal(
      dailyPlatformTokens(db).tokens,
      windowedSumFor(SPENDER) + windowedSumFor(OTHER) + windowedSumFor(WINDOW)
    );
  });
});

describe("the rolling 24h window", () => {
  /**
   * The defect: the cutoff was compared as `datetime('now','-1 day')` — `2026-12-05 14:00:00`
   * — against timestamps written as `2026-12-05T09:00:00.000Z`. The comparison is
   * lexicographic, `'T'` beats `' '`, so every row on the cutoff's calendar date counted,
   * including rows nearly two days old. The window was up to a day wider than it claimed to
   * be, **on the limiter that enforces it**.
   */
  test(
    "a call from before the window opened is outside it, even on the cutoff's own date",
    { skip: cutoffIsMidnight ? "the cutoff instant is exactly midnight" : false },
    () => {
      // The precondition, stated so the row cannot quietly stop being the interesting one:
      // it is older than the window, and it shares the cutoff's calendar date.
      assert.ok(
        Date.now() - Date.parse(staleAt) > 24 * HOUR,
        "the row is older than the window it is being counted out of"
      );
      assert.equal(staleAt.slice(0, 10), cutoffDate, "and it sits on the cutoff's own date");

      assert.equal(
        dailyTokensForStreamer(db, WINDOW).tokens,
        10,
        "only the call from an hour ago is inside the window"
      );
    }
  );

  /**
   * And the same row must not inflate the platform cap either — that number is what stops
   * the whole beta, so a stale row in it is a streamer being cut off for yesterday's spend.
   */
  test(
    "a call from before the window opened does not count against the platform cap",
    { skip: cutoffIsMidnight ? "the cutoff instant is exactly midnight" : false },
    () => {
      assert.equal(
        dailyPlatformTokens(db).tokens,
        370 + 1000 + 10,
        "the stale call is worth 5000 tokens and is not one of them"
      );
    }
  );

  /**
   * The root cause, stated as an invariant rather than as a SQL string: the cutoff has to be
   * the same *shape* as the timestamps it is compared against, or the comparison is a
   * comparison of text and not of instants.
   */
  test("the cutoff is written in the same shape as the timestamps it is compared to", () => {
    const cutoffText =
      db.select({ c: rollingDayCutoff }).from(goofUsageEvents).limit(1).get()?.c ?? "";
    const written =
      db.select({ c: sql<string>`strftime('%Y-%m-%dT%H:%M:%fZ','now')` })
        .from(goofUsageEvents)
        .limit(1)
        .get()?.c ?? "";

    assert.match(cutoffText, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(cutoffText.length, written.length, "same shape as a stored created_at");
  });
});
