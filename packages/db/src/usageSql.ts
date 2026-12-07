import { gte, sql, type SQL } from "drizzle-orm";
import type { Db } from "./client";
import { goofUsageEvents } from "./schema";

export type BilledTokenColumns = Pick<
  typeof goofUsageEvents,
  "inputTokens" | "cachedInputTokens" | "outputTokens"
>;

/** Cached input tokens are counted even though they are a subset of input_tokens: the cap tracks what the platform owes the vendor, not how many tokens were fresh. */
export function billedTokensSql(columns: BilledTokenColumns): SQL<number> {
  return sql<number>`coalesce(sum(
    coalesce(${columns.inputTokens}, 0)
    + coalesce(${columns.cachedInputTokens}, 0)
    + coalesce(${columns.outputTokens}, 0)
  ), 0)`;
}

/** The cutoff must be shaped exactly like created_at (`%Y-%m-%dT%H:%M:%fZ`); SQLite compares TEXT lexicographically, so a space instead of `T` widens the window to 48h. */
export const rollingDayCutoff = sql<string>`strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')`;

export function platformTokensInRollingDay(db: Db): number {
  const row = db
    .select({ tokens: billedTokensSql(goofUsageEvents) })
    .from(goofUsageEvents)
    .where(gte(goofUsageEvents.createdAt, rollingDayCutoff))
    .get();
  return row?.tokens ?? 0;
}
