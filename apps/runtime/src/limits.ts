import { and, eq, gte, sql } from "drizzle-orm";
import { goofUsageEvents, type Db } from "@goofs/db";
import { env } from "./env";
import { GenerationUnavailableError } from "./goof/errors";

/**
 * Closed-beta spend guard.
 *
 * Two layers, deliberately redundant rather than nested:
 *  - **per-streamer daily tokens** — checked at every pre-flight. Cheap, runs against the
 *    `(streamerId, createdAt)` index, and a streamer who hits it sees the message they ran
 *    out for the day.
 *  - **platform-wide daily tokens** — same query minus the streamer filter. Catches the case
 *    the per-streamer guard cannot: a thousand streamers spending 100k tokens each.
 *
 * Cached input tokens are counted: vendor-billed at a discount is still vendor-billed. The
 * 24h window is rolling (`now - 1 day`) so "midnight reset" never moves a streamer into or
 * out of the cap.
 *
 * `LimitExceededError extends GenerationUnavailableError` — both go to HTTP 409 via the same
 * catch in `httpServer.ts`, and the streaming screen reads them as the same "try again later"
 * shape. The `kind` distinguishes them in logs and in the admin alerts.
 */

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
      tokens: sql<number>`coalesce(sum(
        coalesce(${goofUsageEvents.inputTokens}, 0)
        + coalesce(${goofUsageEvents.cachedInputTokens}, 0)
        + coalesce(${goofUsageEvents.outputTokens}, 0)
      ), 0)`,
    })
    .from(goofUsageEvents)
    .where(
      and(
        eq(goofUsageEvents.streamerId, streamerId),
        gte(goofUsageEvents.createdAt, sql`datetime('now', '-1 day')`)
      )
    )
    .get();
  return { tokens: row?.tokens ?? 0 };
}

/** Platform-wide rolling 24h tokens. */
export function dailyPlatformTokens(db: Db): DailyTokens {
  const row = db
    .select({
      tokens: sql<number>`coalesce(sum(
        coalesce(${goofUsageEvents.inputTokens}, 0)
        + coalesce(${goofUsageEvents.cachedInputTokens}, 0)
        + coalesce(${goofUsageEvents.outputTokens}, 0)
      ), 0)`,
    })
    .from(goofUsageEvents)
    .where(gte(goofUsageEvents.createdAt, sql`datetime('now', '-1 day')`))
    .get();
  return { tokens: row?.tokens ?? 0 };
}

/**
 * Pre-flight for the two token caps. Throws `LimitExceededError` (which extends
 * `GenerationUnavailableError`, so it surfaces as 409) on either breach.
 *
 * Called from `GenerationJobs.start` / `startRevision` before any token is spent, and from
 * the runtime goof context before each LLM/TTS call. Cheap — two aggregate queries, each
 * covered by `(streamerId, createdAt)`.
 */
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