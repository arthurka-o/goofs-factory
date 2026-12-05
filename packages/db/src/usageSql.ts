/**
 * The billed-token sum, and the window it is measured over, in one place.
 *
 * Two apps need these: the runtime's limiter, which *enforces* a cap, and the dashboard,
 * which shows the streamer the same number. They were separate copies of the same SQL, and a
 * copy that gained or lost a term would stop being the number the streamer is shown — the
 * kind of disagreement nobody reports, because both numbers look plausible.
 */
import { gte, sql, type SQL } from "drizzle-orm";
import type { Db } from "./client";
import { goofUsageEvents } from "./schema";

/**
 * The three columns {@link billedTokensSql} reads. The sum takes them rather than the table
 * so that it composes into whatever `select({...})` is asking, and so that a caller cannot
 * quietly sum a different set of columns than the one the cap is enforced against.
 */
export type BilledTokenColumns = Pick<
  typeof goofUsageEvents,
  "inputTokens" | "cachedInputTokens" | "outputTokens"
>;

/**
 * **The billed-token sum**: `input + cached_input + output`, over the rows the surrounding
 * query selects.
 *
 * The rule it encodes:
 *
 * - **Cached input tokens are counted, and they are a subset of `input_tokens`.** In the
 *   vendor's accounting the cached prefix is *part of* the input it was billed for, not on top
 *   of it. It is counted here anyway, because **vendor-billed at a discount is still
 *   vendor-billed**: the cap is about what the platform owes the vendor, not about how many
 *   tokens were fresh. (The column is nullable rather than zero for a different reason —
 *   "the vendor did not say" and "nothing was cached" price differently.)
 * - **Each term is `coalesce(..., 0)`.** `cached_input_tokens` is nullable, and SQLite's
 *   `sum` *skips* a row whose expression is null — so an uncoalesced `input + cached +
 *   output` would throw away that row's input and output tokens as well, not just the cached
 *   ones. A null must not cost a row its whole bill.
 * - **The sum itself is `coalesce(..., 0)`.** With no rows in the window `sum` is null, and a
 *   cap compared against null is compared against nothing.
 */
export function billedTokensSql(columns: BilledTokenColumns): SQL<number> {
  return sql<number>`coalesce(sum(
    coalesce(${columns.inputTokens}, 0)
    + coalesce(${columns.cachedInputTokens}, 0)
    + coalesce(${columns.outputTokens}, 0)
  ), 0)`;
}

/**
 * The rolling-24h cutoff, **written in the same shape `created_at` is written in.**
 *
 * `goof_usage_events.created_at` is a TEXT column whose default is
 * `strftime('%Y-%m-%dT%H:%M:%fZ','now')` (see `schema.ts`), and SQLite compares TEXT
 * lexicographically — so the cutoff has to be `2026-12-05T14:00:00.000Z`-shaped too.
 *
 * It used not to be. `datetime('now','-1 day')` is `2026-12-05 14:00:00`, and comparing that
 * against a stored `2026-12-05T09:00:00.000Z` puts `'T'` (0x54) against `' '` (0x20) at
 * position 11, which makes *every* row on the cutoff's own calendar date compare as "inside
 * the window" — including rows up to 48 hours old. The window was therefore up to a day
 * wider than the 24 hours it claimed to be, **on the limiter that enforces it**.
 */
export const rollingDayCutoff = sql<string>`strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')`;

/**
 * Platform-wide tokens in the rolling 24h window — the number the beta's platform cap is
 * measured against, and the number the admin dashboard shows.
 *
 * One function rather than two, because the two were the same query written twice: once in
 * the runtime (which takes its database handle as an argument) and once in the web app (which
 * closes over its own). Both apps depend on `@goofs/db` and both hold a `Db`, so the query
 * lives here and each app passes its own handle.
 */
export function platformTokensInRollingDay(db: Db): number {
  const row = db
    .select({ tokens: billedTokensSql(goofUsageEvents) })
    .from(goofUsageEvents)
    .where(gte(goofUsageEvents.createdAt, rollingDayCutoff))
    .get();
  return row?.tokens ?? 0;
}
