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

/** The cap window is rolling (`now - 1 day`), not a midnight reset: the limit lifts as the oldest call in the window ages out. */

export type LimitKind = "streamer-tokens" | "platform-tokens";

export class LimitExceededError extends GenerationUnavailableError {
  constructor(
    public readonly kind: LimitKind,
    message: string
  ) {
    super(message);
    this.name = "LimitExceededError";
  }
}

export interface DailyTokens {
  tokens: number;
}

/** One streamer's rolling 24h tokens, summed across every metered call. */
export function dailyTokensForStreamer(db: Db, streamerId: string): DailyTokens {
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
  return { tokens: row?.tokens ?? 0 };
}

/** The platform cap and the admin page must use the same query: `platformTokensInRollingDay` from `@goofs/db`, not a local copy. */
export function dailyPlatformTokens(db: Db): DailyTokens {
  return { tokens: platformTokensInRollingDay(db) };
}

/** `LimitExceededError` extends `GenerationUnavailableError`, so a cap breach surfaces as HTTP 409, not 429. */
export function assertWithinTokenBudget(db: Db, streamerId: string): void {
  const spent = dailyTokensForStreamer(db, streamerId).tokens;
  if (spent >= env.tokensPerUserPerDay) {
    throw new LimitExceededError(
      "streamer-tokens",
      `You used your ${env.tokensPerUserPerDay.toLocaleString()}-token daily limit. ` +
        `Resets as your oldest call in the last 24 hours falls out of the window.`
    );
  }
  const total = dailyPlatformTokens(db).tokens;
  if (total >= env.tokensTotalPerDay) {
    throw new LimitExceededError(
      "platform-tokens",
      `The beta hit its daily token limit. Try again in a few hours.`
    );
  }
}

/**
 * Free-form check for endpoints that want a 409-style error without throwing. Returns null
 * when the streamer is in budget, or the message a 409 should carry.
 */
export function tokenBudgetError(db: Db, streamerId: string): string | null {
  const spent = dailyTokensForStreamer(db, streamerId).tokens;
  if (spent >= env.tokensPerUserPerDay) {
    return `You used your ${env.tokensPerUserPerDay.toLocaleString()}-token daily limit.`;
  }
  const total = dailyPlatformTokens(db).tokens;
  if (total >= env.tokensTotalPerDay) {
    return `The beta hit its daily token limit. Try again in a few hours.`;
  }
  return null;
}