import { gte, sql, type SQL } from "drizzle-orm";
import type { InstanceUsage } from "@goofs/types";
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

/** One instance's or one streamer's metered totals, grouped by kind and provider. */
export function usageTotalsBy(db: Db, where: SQL | undefined): InstanceUsage {
  const rows = db
    .select({
      kind: goofUsageEvents.kind,
      provider: goofUsageEvents.provider,
      calls: sql<number>`count(*)`,
      characters: sql<number>`coalesce(sum(${goofUsageEvents.characters}), 0)`,
      inputTokens: sql<number>`coalesce(sum(${goofUsageEvents.inputTokens}), 0)`,
      outputTokens: sql<number>`coalesce(sum(${goofUsageEvents.outputTokens}), 0)`,
    })
    .from(goofUsageEvents)
    .where(where)
    .groupBy(goofUsageEvents.kind, goofUsageEvents.provider)
    .all();

  const totals: InstanceUsage = {
    tts: { calls: 0, characters: 0 },
    llm: { calls: 0, inputTokens: 0, outputTokens: 0 },
    providers: [],
  };
  const providers = new Set<string>();
  for (const row of rows) {
    providers.add(row.provider);
    if (row.kind === "tts") {
      totals.tts.calls += row.calls;
      totals.tts.characters += row.characters;
    } else {
      totals.llm.calls += row.calls;
      totals.llm.inputTokens += row.inputTokens;
      totals.llm.outputTokens += row.outputTokens;
    }
  }
  totals.providers = [...providers].sort();
  return totals;
}
