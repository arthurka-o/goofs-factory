import "server-only";
import { eq, sql } from "drizzle-orm";
import { goofUsageEvents } from "@goofs/db";
import { db } from "./db";

/**
 * Lifetime metered spend for one streamer, in the raw units vendors bill on.
 *
 * Deliberately not money and not "goof tokens": the conversion rates are undecided
 * ([Business Model]) and a made-up figure on a streamer's screen would be believed. The
 * dashboard shows these raw counts and mocks the token balance on top, clearly labelled.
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
 * MOCK. A stand-in "goof token" balance so the dashboard has a number to show — there is no
 * billing period, denomination or subscription yet (`docs/Business Model.md`). The formula is
 * arbitrary (1 token per 20 output tokens + 1 per 100 TTS characters); it is not a rate and is
 * labelled as a placeholder everywhere it appears.
 */
export const MOCK_TOKEN_ALLOWANCE = 2000;

export function mockTokenBalance(usage: StreamerUsage): {
  allowance: number;
  spent: number;
  left: number;
  pct: number;
} {
  const spent = Math.min(
    MOCK_TOKEN_ALLOWANCE,
    Math.round(usage.llm.outputTokens / 20 + usage.tts.characters / 100)
  );
  return {
    allowance: MOCK_TOKEN_ALLOWANCE,
    spent,
    left: MOCK_TOKEN_ALLOWANCE - spent,
    pct: Math.round((spent / MOCK_TOKEN_ALLOWANCE) * 100),
  };
}
