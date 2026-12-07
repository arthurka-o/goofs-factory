import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { goofUsageEvents, type Db } from "@goofs/db";
import type { MeteredUsage } from "@goofs/platform-primitives";
import type { InstanceUsage } from "@goofs/types";

/**
 * Usage rows have no foreign keys: any id a bill needs must be written on the row at write time.
 * Runtime rows name both an instance and a definition; pre-install rows alone pass null.
 */
export interface UsageAttribution<
  InstanceId extends string | null = string,
  DefinitionId extends string | null = string
> {
  streamerId: string;
  goofInstanceId: InstanceId;
  goofDefinitionId: DefinitionId;
  /**
   * The generation this call belongs to, so its cost is one query rather than a timestamp
   * correlation against `generation_events`. Null for a runtime row.
   */
  runId?: string | null;
}

/** Usage rows are written one per metered call and never coalesced; losing a billing row to a crash costs more than the write. */
export function recordUsage(db: Db, who: UsageAttribution, usage: MeteredUsage): void {
  writeUsageRow(db, who, usage);
}

/** Every metered call must name who to bill; only pre-install rows may omit instance and definition ids, which do not exist yet. */
export function recordPreInstallUsage(
  db: Db,
  who: { streamerId: string; runId?: string | null },
  usage: MeteredUsage
): void {
  const attribution: UsageAttribution<null, null> = {
    streamerId: who.streamerId,
    goofInstanceId: null,
    goofDefinitionId: null,
    runId: who.runId ?? null,
  };
  writeUsageRow(db, attribution, usage);
}

function writeUsageRow(
  db: Db,
  who: UsageAttribution<string | null, string | null>,
  usage: MeteredUsage
): void {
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
 * Totals are lifetime-to-date raw quantities; characters and tokens are not converted to a goof-token rate.
 * Instance totals exclude creation spend, whose rows carry no instance id.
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
