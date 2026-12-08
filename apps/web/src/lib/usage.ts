import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import {
  assets,
  billedTokensSql,
  goofUsageEvents,
  platformTokensInRollingDay,
  rollingDayCutoff,
  streamers,
} from "@goofs/db";
import { db } from "./db";

export interface StreamerUsage {
  tts: { calls: number; characters: number };
  llm: { calls: number; inputTokens: number; outputTokens: number };
  providers: string[];
}

export function streamerUsage(streamerId: string): StreamerUsage {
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
    .where(eq(goofUsageEvents.streamerId, streamerId))
    .groupBy(goofUsageEvents.kind, goofUsageEvents.provider)
    .all();

  const usage: StreamerUsage = {
    tts: { calls: 0, characters: 0 },
    llm: { calls: 0, inputTokens: 0, outputTokens: 0 },
    providers: [],
  };
  const providers = new Set<string>();

  for (const row of rows) {
    providers.add(row.provider);
    if (row.kind === "tts") {
      usage.tts.calls += row.calls;
      usage.tts.characters += row.characters;
    } else {
      usage.llm.calls += row.calls;
      usage.llm.inputTokens += row.inputTokens;
      usage.llm.outputTokens += row.outputTokens;
    }
  }
  usage.providers = [...providers].sort();
  return usage;
}

/** Must use the same sum the runtime limiter enforces against (`billedTokensSql` in `@goofs/db`); a differing total misreports the cap. */
export interface DailyStreamerUsage {
  tokens: number;
  ttsCharacters: number;
  calls: number;
}

export function dailyStreamerUsage(streamerId: string): DailyStreamerUsage {
  const row = db
    .select({
      tokens: billedTokensSql(goofUsageEvents),
      ttsCharacters: sql<number>`coalesce(sum(${goofUsageEvents.characters}), 0)`,
      calls: sql<number>`count(*)`,
    })
    .from(goofUsageEvents)
    .where(
      and(
        eq(goofUsageEvents.streamerId, streamerId),
        gte(goofUsageEvents.createdAt, rollingDayCutoff)
      )
    )
    .get();
  return {
    tokens: row?.tokens ?? 0,
    ttsCharacters: row?.ttsCharacters ?? 0,
    calls: row?.calls ?? 0,
  };
}

/** Must stay equal to the runtime limiter's sum (`platformTokensInRollingDay` in `@goofs/db`); a differing total misreports the platform cap. */
export function dailyPlatformTokens(): number {
  return platformTokensInRollingDay(db);
}

/**
 * Total bytes in the `assets` table across every streamer — the only DB-tracked user content.
 * TTS cache bytes come from a directory walk the caller adds; see `platformStorage.ts`.
 */
export function platformAssetsBytes(): number {
  const row = db
    .select({ bytes: sql<number>`coalesce(sum(${assets.bytes}), 0)` })
    .from(assets)
    .get();
  return row?.bytes ?? 0;
}

/** Countdown must use the streamer's own oldest call; a platform-wide window gives every streamer the heaviest user's reset time. */
export function hoursUntilReset(streamerId: string): number {
  const row = db
    .select({ oldest: sql<string | null>`min(${goofUsageEvents.createdAt})` })
    .from(goofUsageEvents)
    .where(
      and(
        eq(goofUsageEvents.streamerId, streamerId),
        gte(goofUsageEvents.createdAt, rollingDayCutoff)
      )
    )
    .get();
  if (!row?.oldest) return 24;
  const ageMs = Date.now() - Date.parse(row.oldest);
  const remainingMs = 24 * 60 * 60 * 1000 - ageMs;
  // Between one and twenty-four hours: "in 0h" reads as "now", and a day is the whole window.
  return Math.min(24, Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000))));
}

export interface StreamerAdminRow {
  streamerId: string;
  login: string;
  displayName: string;
  dailyTokens: number;
  lifetimeTokens: number;
  assetBytes: number;
  lastActiveAt: string | null;
}

export function adminStreamerRows(): StreamerAdminRow[] {
  // Drizzle rejects unaliased raw SQL fields, and each alias must be unique across the three joined subqueries.
  const dailyTokens = db
    .select({
      streamerId: goofUsageEvents.streamerId,
      tokens: billedTokensSql(goofUsageEvents).as("daily_tokens_value"),
    })
    .from(goofUsageEvents)
    .where(gte(goofUsageEvents.createdAt, rollingDayCutoff))
    .groupBy(goofUsageEvents.streamerId)
    .as("daily_tokens");

  const lifetimeTokens = db
    .select({
      streamerId: goofUsageEvents.streamerId,
      tokens: billedTokensSql(goofUsageEvents).as("lifetime_tokens_value"),
      lastActiveAt: sql<string | null>`max(${goofUsageEvents.createdAt})`.as("last_active_at"),
    })
    .from(goofUsageEvents)
    .groupBy(goofUsageEvents.streamerId)
    .as("lifetime_tokens");

  const assetBytes = db
    .select({
      streamerId: assets.streamerId,
      bytes: sql<number>`coalesce(sum(${assets.bytes}), 0)`.as("asset_bytes_value"),
    })
    .from(assets)
    .groupBy(assets.streamerId)
    .as("asset_bytes");

  const rows = db
    .select({
      streamerId: streamers.id,
      login: streamers.twitchLogin,
      displayName: streamers.twitchDisplayName,
      dailyTokens: sql<number>`coalesce(${dailyTokens.tokens}, 0)`,
      lifetimeTokens: sql<number>`coalesce(${lifetimeTokens.tokens}, 0)`,
      assetBytes: sql<number>`coalesce(${assetBytes.bytes}, 0)`,
      lastActiveAt: lifetimeTokens.lastActiveAt,
    })
    .from(streamers)
    .leftJoin(dailyTokens, eq(dailyTokens.streamerId, streamers.id))
    .leftJoin(lifetimeTokens, eq(lifetimeTokens.streamerId, streamers.id))
    .leftJoin(assetBytes, eq(assetBytes.streamerId, streamers.id))
    .orderBy(
      sql`coalesce(${lifetimeTokens.tokens}, 0) desc`,
      sql`${streamers.twitchLogin} asc`
    )
    .all();

  return rows.map((r) => ({
    streamerId: r.streamerId,
    login: r.login ?? "",
    displayName: r.displayName ?? r.login ?? "",
    dailyTokens: r.dailyTokens,
    lifetimeTokens: r.lifetimeTokens,
    assetBytes: r.assetBytes,
    lastActiveAt: r.lastActiveAt,
  }));
}

/**
 * Last `days` days of platform token totals, oldest first, with zero-fill so the sparkline is
 * unbroken. Bucketed by UTC day using `date(created_at)`.
 */
export interface DailyTotalPoint {
  date: string;
  tokens: number;
}

export function platformDailyHistory(days: number): DailyTotalPoint[] {
  const cutoff = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const rows = db
    .select({
      date: sql<string>`date(${goofUsageEvents.createdAt})`,
      tokens: billedTokensSql(goofUsageEvents),
    })
    .from(goofUsageEvents)
    .where(gte(sql`date(${goofUsageEvents.createdAt})`, cutoff))
    .groupBy(sql`date(${goofUsageEvents.createdAt})`)
    .all();

  const byDate = new Map<string, number>();
  for (const row of rows) byDate.set(row.date, row.tokens);

  const out: DailyTotalPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    out.push({ date, tokens: byDate.get(date) ?? 0 });
  }
  return out;
}