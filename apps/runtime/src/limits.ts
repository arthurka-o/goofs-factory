import { and, eq, gte } from "drizzle-orm";
import {
  billedTokensSql,
  goofUsageEvents,
  platformTokensInRollingDay,
  rollingDayCutoff,
  type Db,
} from "@goofs/db";
import { env } from "./env";
import { GenerationUnavailableError } from "./goof/errors";

/** One streamer's rolling 24h tokens, summed across every metered call. The window is rolling (`now - 1 day`), not a midnight reset. */
export function dailyTokensForStreamer(db: Db, streamerId: string): number {
  const row = db
    .select({
      tokens: billedTokensSql(goofUsageEvents),
    })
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

/** A cap breach is a `GenerationUnavailableError`, so it surfaces as HTTP 409, not 429. */
export function assertWithinTokenBudget(db: Db, streamerId: string): void {
  const spent = dailyTokensForStreamer(db, streamerId);
  if (spent >= env.tokensPerUserPerDay) {
    throw new GenerationUnavailableError(
      `You used your ${env.tokensPerUserPerDay.toLocaleString()}-token daily limit. ` +
        `Resets as your oldest call in the last 24 hours falls out of the window.`
    );
  }
  const total = platformTokensInRollingDay(db);
  if (total >= env.tokensTotalPerDay) {
    throw new GenerationUnavailableError(
      "The beta hit its daily token limit. Try again in a few hours."
    );
  }
}

/**
 * Free-form check for endpoints that want a 409-style error without throwing. Returns null
 * when the streamer is in budget, or the message a 409 should carry.
 */
export function tokenBudgetError(db: Db, streamerId: string): string | null {
  const spent = dailyTokensForStreamer(db, streamerId);
  if (spent >= env.tokensPerUserPerDay) {
    return `You used your ${env.tokensPerUserPerDay.toLocaleString()}-token daily limit.`;
  }
  const total = platformTokensInRollingDay(db);
  if (total >= env.tokensTotalPerDay) {
    return "The beta hit its daily token limit. Try again in a few hours.";
  }
  return null;
}
