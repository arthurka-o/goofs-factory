import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import { assets, goofUsageEvents, streamers } from "@goofs/db";
import { db } from "./db";

/**
 * Lifetime metered spend for one streamer, in the raw units vendors bill on.
 *
 * Deliberately not money and not "goof tokens": the conversion rates are undecided
 * ([Business Model]) and a made-up figure on a streamer's screen would be believed. The
 * dashboard shows these raw counts alongside the per-day window.
 *
 * `generationCalls` is LLM spend with no instance attached — triage, drafting, tests and every
 * repair round happen before an instance exists, so a null `goofInstanceId` is the marker.
 */
export interface StreamerUsage {
  tts: { calls: number; characters: number };
  llm: { calls: number; inputTokens: number; outputTokens: number };
  generationCalls: number;
  providers: string[];
}

export function streamerUsage(streamerId: string): StreamerUsage {
  const rows = db
    .select({
      kind: goofUsageEvents.kind,
      provider: goofUsageEvents.provider,
      preInstall: sql<number>`(${goofUsageEvents.goofInstanceId} is null)`,
      calls: sql<number>`count(*)`,
      characters: sql<number>`coalesce(sum(${goofUsageEvents.characters}), 0)`,
      inputTokens: sql<number>`coalesce(sum(${goofUsageEvents.inputTokens}), 0)`,
      outputTokens: sql<number>`coalesce(sum(${goofUsageEvents.outputTokens}), 0)`,
    })
    .from(goofUsageEvents)
    .where(eq(goofUsageEvents.streamerId, streamerId))
    .groupBy(
      goofUsageEvents.kind,
      goofUsageEvents.provider,
      sql`(${goofUsageEvents.goofInstanceId} is null)`
    )
    .all();

  const usage: StreamerUsage = {
    tts: { calls: 0, characters: 0 },
    llm: { calls: 0, inputTokens: 0, outputTokens: 0 },
    generationCalls: 0,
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
      if (row.preInstall) usage.generationCalls += row.calls;
    }
  }
  usage.providers = [...providers].sort();
  return usage;
}

/**
 * One streamer's rolling 24h spend, summed across every metered call — pre-install and
 * runtime, LLM and TTS — so a single number against which `BETA_TOKENS_PER_USER_PER_DAY` is
 * the cap. Cached input tokens count: vendor-billed at a discount is still vendor-billed.
 *
 * The 24h window is *rolling* rather than calendar UTC: a streamer who hits the cap at 23:50
 * is back in budget at 23:50 the next day, and the math is just `now - 1 day`. The index on
 * `(streamerId, createdAt)` covers this query without a table scan.
 */
export interface DailyStreamerUsage {
  tokens: number;
  ttsCharacters: number;
  calls: number;
}

export function dailyStreamerUsage(streamerId: string): DailyStreamerUsage {
  const row = db
    .select({
      tokens: sql<number>`coalesce(sum(
        coalesce(${goofUsageEvents.inputTokens}, 0)
        + coalesce(${goofUsageEvents.cachedInputTokens}, 0)
        + coalesce(${goofUsageEvents.outputTokens}, 0)
      ), 0)`,
      ttsCharacters: sql<number>`coalesce(sum(${goofUsageEvents.characters}), 0)`,
      calls: sql<number>`count(*)`,
    })
    .from(goofUsageEvents)
    .where(
      and(
        eq(goofUsageEvents.streamerId, streamerId),
        gte(goofUsageEvents.createdAt, sql`datetime('now', '-1 day')`)
      )
    )
    .get();
  return {
    tokens: row?.tokens ?? 0,
    ttsCharacters: row?.ttsCharacters ?? 0,
    calls: row?.calls ?? 0,
  };
}

/** Platform-wide rolling 24h tokens, the number against `BETA_TOKENS_TOTAL_PER_DAY`. */
export function dailyPlatformTokens(): number {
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
  return row?.tokens ?? 0;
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

/**
 * Hours until *this streamer's* rolling 24h window is clear of their own oldest call.
 *
 * Scoped to the streamer, like `dailyStreamerUsage` above: the panel promises "your oldest
 * call ages out", and a platform-wide window set the countdown by the heaviest user's row
 * instead — wrong for everyone else, and a table-wide scan on every dashboard render.
 */
export function hoursUntilReset(streamerId: string): number {
  const row = db
    .select({ oldest: sql<string | null>`min(${goofUsageEvents.createdAt})` })
    .from(goofUsageEvents)
    .where(
      and(
        eq(goofUsageEvents.streamerId, streamerId),
        gte(goofUsageEvents.createdAt, sql`datetime('now', '-1 day')`)
      )
    )
    .get();
  if (!row?.oldest) return 24;
  const ageMs = Date.now() - Date.parse(row.oldest);
  const remainingMs = 24 * 60 * 60 * 1000 - ageMs;
  return Math.max(0, Math.round(remainingMs / (60 * 60 * 1000)));
}

/**
 * Per-streamer rows for the admin page: today's tokens + lifetime tokens + asset bytes +
 * last activity. Three grouped subqueries left-joined onto `streamers` — the planner picks
 * one index lookup per streamer row, which beats three separate queries when we want a
 * single shape.
 */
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
  const dailyTokens = db
    .select({
      streamerId: goofUsageEvents.streamerId,
      tokens: sql<number>`coalesce(sum(
        coalesce(${goofUsageEvents.inputTokens}, 0)
        + coalesce(${goofUsageEvents.cachedInputTokens}, 0)
        + coalesce(${goofUsageEvents.outputTokens}, 0)
      ), 0)`,
    })
    .from(goofUsageEvents)
    .where(gte(goofUsageEvents.createdAt, sql`datetime('now', '-1 day')`))
    .groupBy(goofUsageEvents.streamerId)
    .as("daily_tokens");

  const lifetimeTokens = db
    .select({
      streamerId: goofUsageEvents.streamerId,
      tokens: sql<number>`coalesce(sum(
        coalesce(${goofUsageEvents.inputTokens}, 0)
        + coalesce(${goofUsageEvents.cachedInputTokens}, 0)
        + coalesce(${goofUsageEvents.outputTokens}, 0)
      ), 0)`,
      lastActiveAt: sql<string | null>`max(${goofUsageEvents.createdAt})`,
    })
    .from(goofUsageEvents)
    .groupBy(goofUsageEvents.streamerId)
    .as("lifetime_tokens");

  const assetBytes = db
    .select({
      streamerId: assets.streamerId,
      bytes: sql<number>`coalesce(sum(${assets.bytes}), 0)`,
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
    // Streamers with lifetime usage float to the top; everyone else, alphabetical. The admin
    // is reading this for "who is using the beta", which is the upper slice; new sign-ins
    // with no activity belong at the bottom, not invisible at the top.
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
      tokens: sql<number>`coalesce(sum(
        coalesce(${goofUsageEvents.inputTokens}, 0)
        + coalesce(${goofUsageEvents.cachedInputTokens}, 0)
        + coalesce(${goofUsageEvents.outputTokens}, 0)
      ), 0)`,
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