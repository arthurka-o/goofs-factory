import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { goofUsageEvents, type Db } from "@goofs/db";
import type { MeteredUsage } from "@goofs/platform-primitives";
import type { InstanceUsage } from "@goofs/types";

/**
 * Who a metered call is billed to. Three ids rather than one, because the row outlives all
 * three: usage carries no foreign keys (see the schema), so anything a bill needs to name has
 * to be on the row at the moment it is written.
 */
export interface UsageAttribution {
  streamerId: string;
  goofInstanceId: string;
  goofDefinitionId: string;
}

/**
 * One metered call, written straight through.
 *
 * Not coalesced like durable state, and the asymmetry is deliberate: state publishes at chat
 * frequency, while a metered call is already rate-limited by the speech channel budget and by
 * how fast a vendor answers. There is nothing here worth batching, and a billing row lost to a
 * crash costs more than the write it saved.
 */
export function recordUsage(db: Db, who: UsageAttribution, usage: MeteredUsage): void {
  db.insert(goofUsageEvents)
    .values({
      id: randomUUID(),
      streamerId: who.streamerId,
      goofInstanceId: who.goofInstanceId,
      goofDefinitionId: who.goofDefinitionId,
      kind: usage.kind,
      provider: usage.provider,
      model: usage.model ?? null,
      voiceAlias: usage.voiceAlias ?? null,
      characters: usage.characters ?? 0,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
    })
    .run();
}

/**
 * What one instance has spent, in raw metered quantities.
 *
 * **No rate is applied here.** Turning characters and tokens into goof tokens is a pricing
 * decision that changes independently of the runtime — and the rates are an open question in
 * [Business Model](../../../../docs/Business%20Model.md) — so the runtime reports what
 * happened and nothing else. A markup baked in at this layer would have to be un-applied to
 * reprice history.
 *
 * One grouped query rather than several: kind and provider together answer both "what did
 * this cost" and "with whom", and the second question is the one that makes the first
 * priceable at all.
 *
 * Lifetime-to-date, with no period filter, because there is no billing period yet — the
 * `(instance, createdAt)` index is what a windowed version will want, and adding the window
 * before anything defines one would be guessing at its boundaries.
 */
export function usageTotals(db: Db, instanceId: string): InstanceUsage {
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
    .where(eq(goofUsageEvents.goofInstanceId, instanceId))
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
