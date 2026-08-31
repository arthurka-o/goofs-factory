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
  writeUsageRow(db, who, usage);
}

/**
 * Spend from before an instance exists — triage, generation, every repair round.
 *
 * A separate entry point rather than loosening {@link UsageAttribution}, because the runtime's
 * three-id guarantee is worth keeping at the type level: a running goof that writes a row
 * without an instance is a bug, and a signature that permits it stops saying so. Here the
 * missing ids are the truth rather than an omission, which is why this function names the
 * case instead of accepting `null` into the general one.
 *
 * The definition id is optional within the optional: a generation that fails never produces a
 * definition, so its rows carry the streamer alone. That is the floor — **every metered call
 * can name who to bill**, whatever else it cannot name.
 */
export function recordPreInstallUsage(
  db: Db,
  who: { streamerId: string; goofDefinitionId?: string | null; runId?: string | null },
  usage: MeteredUsage
): void {
  const attribution = {
    streamerId: who.streamerId,
    goofInstanceId: null,
    goofDefinitionId: who.goofDefinitionId ?? null,
    // The generation this call belongs to, so its cost is one query rather than a timestamp
    // correlation against `generation_events`. Null only for the test that calls this directly.
    runId: who.runId ?? null,
  };
  writeUsageRow(db, attribution, usage);
}

interface UsageRowAttribution {
  streamerId: string;
  goofInstanceId: string | null;
  goofDefinitionId: string | null;
  runId?: string | null;
}

function writeUsageRow(db: Db, who: UsageRowAttribution, usage: MeteredUsage): void {
  db.insert(goofUsageEvents)
    .values({
      id: randomUUID(),
      streamerId: who.streamerId,
      goofInstanceId: who.goofInstanceId,
      goofDefinitionId: who.goofDefinitionId,
      runId: who.runId ?? null,
      kind: usage.kind,
      provider: usage.provider,
      model: usage.model ?? null,
      voiceAlias: usage.voiceAlias ?? null,
      characters: usage.characters ?? 0,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      // `?? null` rather than `?? 0`: the column keeps "the vendor said nothing" apart from
      // "nothing was cached", and collapsing them here would invent the discount downstream.
      cachedInputTokens: usage.cachedInputTokens ?? null,
    })
    .run();
}

/**
 * What one instance has spent **running**, in raw metered quantities.
 *
 * Filtering by instance now excludes creation spend by construction, since those rows carry no
 * instance — see the schema. Left that way on purpose: the panel showing this is asking what a
 * goof costs to keep on stream, and folding in the one-off cost of generating it would make a
 * cheap goof look expensive for as long as its first day lasted.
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
