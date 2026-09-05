import "server-only";
import { asc, desc, eq, sql } from "drizzle-orm";
import {
  generationEvents,
  generationRuns,
  goofUsageEvents,
  type GenerationEventRow,
  type GenerationRunRow,
} from "@goofs/db";
import type {
  DecisionEventPayload,
  DraftEventPayload,
  GenerationEventKind,
  GenerationOutcome,
  Scenario,
  SubmittedScenario,
  TriageEventPayload,
  TriageReviewEventPayload,
} from "@goofs/types";
import { db } from "@/lib/db";

/**
 * The reader for the generation event log — refusal rate, parked capabilities, and what the
 * streamer did to a draft.
 *
 * `generation_events.kind` is a bare string in the schema on purpose: a pipeline step can be
 * added or reordered with no migration, and **the mapping from a kind to a word a person reads
 * is a web concern that must not enter a shared package** (see the schema and `@goofs/types`
 * comments). That mapping lives here, and nowhere upstream.
 *
 * Everything is computed in JS over the whole table rather than in SQL. This is a gated dev
 * page over a single-laptop database of at most a few hundred runs; a grouped query would be
 * premature, and the payloads need decoding in TS anyway.
 */

export const EVENT_LABEL: Record<GenerationEventKind, string> = {
  triage: "Triage",
  draft: "Drafted the scenarios",
  decision: "Streamer reviewed them",
  "triage-review": "Second triage pass",
  revise: "Streamer asked for a change",
  "write-tests": "Wrote the acceptance tests",
  round: "Round",
  compile: "Compiled",
  changelog: "Wrote the changelog",
  install: "Installed",
};

export const OUTCOME_LABEL: Record<GenerationOutcome, string> = {
  built: "Built",
  revised: "Revised — new version",
  drafted: "Drafted — browser holds the review",
  refused: "Refused at triage",
  "failed-empty-draft": "Failed — nothing drafted",
  "failed-nonconvergent": "Failed — rounds ran out",
  "failed-stuck": "Failed — stuck on our side, not the streamer's sentence",
  "failed-compile": "Failed — would not compile",
  "failed-error": "Failed — errored",
};

export type TriageClass = "passed" | "partial" | "parked" | "policy" | "waved";

export const TRIAGE_CLASS_LABEL: Record<TriageClass, string> = {
  passed: "Waved through",
  partial: "Narrowed (partial yes)",
  parked: "Can't build — capability parked",
  policy: "Won't build — policy",
  waved: "Overridden past a refusal",
};

/** A refusal is the streamer being told no, in any of the three ways. */
export function isRefusal(cls: TriageClass): boolean {
  return cls === "partial" || cls === "parked" || cls === "policy";
}

export function classifyTriage(
  status: string,
  payload: TriageEventPayload | null
): TriageClass | null {
  if (!payload) return null;
  if (payload.waved || status === "skipped") return "waved";
  if (payload.verdict === "cannot_build") return "parked";
  if (payload.verdict === "will_not_build") return "policy";
  if (payload.verdict === "build") return payload.dropped ? "partial" : "passed";
  return null;
}

interface RunEvents {
  run: GenerationRunRow;
  events: GenerationEventRow[];
  /** input + output tokens across every `goof_usage_events` row for this run. */
  tokens: number;
}

function loadRuns(): RunEvents[] {
  const runs = db.select().from(generationRuns).orderBy(desc(generationRuns.startedAt)).all();
  if (runs.length === 0) return [];

  const events = db
    .select()
    .from(generationEvents)
    .orderBy(asc(generationEvents.runId), asc(generationEvents.seq))
    .all();

  const spend = db
    .select({
      runId: goofUsageEvents.runId,
      tokens: sql<number>`coalesce(sum(${goofUsageEvents.inputTokens} + ${goofUsageEvents.outputTokens}), 0)`,
    })
    .from(goofUsageEvents)
    .groupBy(goofUsageEvents.runId)
    .all();

  const byRun = new Map<string, GenerationEventRow[]>();
  for (const event of events) {
    const list = byRun.get(event.runId) ?? [];
    list.push(event);
    byRun.set(event.runId, list);
  }
  const tokensByRun = new Map(spend.map((row) => [row.runId ?? "", row.tokens]));

  return runs.map((run) => ({
    run,
    events: byRun.get(run.id) ?? [],
    tokens: tokensByRun.get(run.id) ?? 0,
  }));
}

function firstEvent(events: GenerationEventRow[], kind: GenerationEventKind) {
  return events.find((event) => event.kind === kind);
}

// --- Section 1: refusal rate ------------------------------------------------

export interface TriageStats {
  triaged: number;
  byClass: Record<TriageClass, number>;
  refusals: number;
  refusalRate: number | null;
  /** Overrides (`waved`) and what became of the run that followed. */
  overridesBuilt: number;
  overridesFailed: number;
}

function triageStats(runs: RunEvents[]): TriageStats {
  const byClass: Record<TriageClass, number> = {
    passed: 0,
    partial: 0,
    parked: 0,
    policy: 0,
    waved: 0,
  };
  let triaged = 0;
  let overridesBuilt = 0;
  let overridesFailed = 0;

  for (const { run, events } of runs) {
    const triage = firstEvent(events, "triage");
    if (!triage) continue;
    const cls = classifyTriage(triage.status, triage.payload as TriageEventPayload | null);
    if (!cls) continue;
    triaged += 1;
    byClass[cls] += 1;
    if (cls === "waved") {
      if (run.outcome === "built") overridesBuilt += 1;
      else if (run.outcome?.startsWith("failed")) overridesFailed += 1;
    }
  }

  const refusals = byClass.partial + byClass.parked + byClass.policy;
  return {
    triaged,
    byClass,
    refusals,
    refusalRate: triaged > 0 ? refusals / triaged : null,
    overridesBuilt,
    overridesFailed,
  };
}

// --- Section 2: parked capabilities ---------------------------------------

export interface ParkedCapability {
  capability: string;
  count: number;
  runs: { id: string; description: string; startedAt: string; redacted: boolean }[];
}

function parkedCapabilities(runs: RunEvents[]): ParkedCapability[] {
  const groups = new Map<string, ParkedCapability>();

  const add = (capability: string, run: GenerationRunRow) => {
    const key = capability.trim().toLowerCase();
    const group = groups.get(key) ?? { capability: capability.trim(), count: 0, runs: [] };
    group.count += 1;
    if (!group.runs.some((r) => r.id === run.id)) {
      group.runs.push({
        id: run.id,
        description: run.description,
        startedAt: run.startedAt,
        redacted: run.redactedAt !== null,
      });
    }
    groups.set(key, group);
  };

  for (const { run, events } of runs) {
    const triage = firstEvent(events, "triage")?.payload as TriageEventPayload | null;
    if (triage?.missing) add(triage.missing, run);
    if (triage?.dropped) add(triage.dropped, run);

    for (const event of events) {
      if (event.kind !== "triage-review") continue;
      const payload = event.payload as TriageReviewEventPayload | null;
      for (const problem of payload?.scenarioProblems ?? []) {
        if (problem.missing) add(problem.missing, run);
      }
    }
  }

  return [...groups.values()].sort((a, b) => b.count - a.count);
}

// --- Section 3: draft vs approved ---------------------------------------

export interface DraftDiff {
  runId: string;
  description: string;
  startedAt: string;
  redacted: boolean;
  outcome: GenerationOutcome | null;
  drafted: number;
  approved: number;
  keptVerbatim: number;
  reworkedOrAdded: number;
  removed: number;
  approvedUntouched: boolean;
  secondPass: boolean;
  /** Only when not redacted — the sentences, tagged. */
  lines?: { text: string; tag: "kept" | "new" | "removed" }[];
}

function draftDiffs(runs: RunEvents[]): DraftDiff[] {
  const diffs: DraftDiff[] = [];

  for (const { run, events } of runs) {
    const draft = firstEvent(events, "draft")?.payload as DraftEventPayload | null;
    const decision = firstEvent(events, "decision")?.payload as DecisionEventPayload | null;
    if (!draft || !decision?.scenarios) continue;

    const drafted: Scenario[] = draft.scenarios;
    const approved: SubmittedScenario[] = decision.scenarios;
    const draftText = new Set(drafted.map((s) => s.text).filter(Boolean));
    const approvedText = new Set(approved.map((s) => s.text).filter(Boolean));
    const redacted = run.redactedAt !== null;

    const keptVerbatim = [...approvedText].filter((t) => draftText.has(t)).length;
    const reworkedOrAdded = approved.length - keptVerbatim;
    const removed = [...draftText].filter((t) => !approvedText.has(t)).length;

    const lines = redacted
      ? undefined
      : [
          ...drafted
            .filter((s) => !approvedText.has(s.text))
            .map((s) => ({ text: s.text, tag: "removed" as const })),
          ...approved.map((s) => ({
            text: s.text,
            tag: draftText.has(s.text) ? ("kept" as const) : ("new" as const),
          })),
        ];

    diffs.push({
      runId: run.id,
      description: run.description,
      startedAt: run.startedAt,
      redacted,
      outcome: run.outcome,
      drafted: drafted.length,
      approved: approved.length,
      keptVerbatim,
      reworkedOrAdded,
      removed,
      approvedUntouched: approved.every((s) => !s.edited),
      secondPass: events.some((e) => e.kind === "triage-review"),
      lines,
    });
  }

  return diffs;
}

export interface DraftStats {
  reviewed: number;
  approvedUntouched: number;
  meanChanged: number | null;
}

function draftStats(diffs: DraftDiff[]): DraftStats {
  if (diffs.length === 0) return { reviewed: 0, approvedUntouched: 0, meanChanged: null };
  const untouched = diffs.filter((d) => d.approvedUntouched).length;
  const changed = diffs.reduce((sum, d) => sum + d.reworkedOrAdded + d.removed, 0);
  return {
    reviewed: diffs.length,
    approvedUntouched: untouched,
    meanChanged: changed / diffs.length,
  };
}

// --- Section 4: every run ----------------------------------------------

export interface RunSummary {
  id: string;
  description: string;
  origin: string;
  outcome: GenerationOutcome | null;
  triage: TriageClass | null;
  rounds: number;
  tokens: number;
  startedAt: string;
  finishedAt: string | null;
  redacted: boolean;
}

function runSummaries(runs: RunEvents[]): RunSummary[] {
  return runs.map(({ run, events, tokens }) => {
    const triage = firstEvent(events, "triage");
    return {
      id: run.id,
      description: run.description,
      origin: run.origin,
      outcome: run.outcome,
      triage: triage
        ? classifyTriage(triage.status, triage.payload as TriageEventPayload | null)
        : null,
      rounds: events.filter((e) => e.kind === "round").length,
      tokens,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      redacted: run.redactedAt !== null,
    };
  });
}

// --- the page's whole payload ----------------------------------------

export interface RequestLogView {
  total: number;
  redactedCount: number;
  retentionDays: number;
  triage: TriageStats;
  parked: ParkedCapability[];
  diffs: DraftDiff[];
  draftStats: DraftStats;
  runs: RunSummary[];
}

/**
 * The retention window is the runtime's (`GENERATION_RETENTION_DAYS`, default `0` — off). The
 * web process does not run the prune, so it reads the same env var only to *state* the window
 * on the page — the number here is descriptive, not authoritative. `0` means words are kept.
 */
function retentionDays(): number {
  const raw = Number(process.env.GENERATION_RETENTION_DAYS ?? 0);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

export function loadRequestLog(): RequestLogView {
  const runs = loadRuns();
  const diffs = draftDiffs(runs);
  return {
    total: runs.length,
    redactedCount: runs.filter(({ run }) => run.redactedAt !== null).length,
    retentionDays: retentionDays(),
    triage: triageStats(runs),
    parked: parkedCapabilities(runs),
    diffs: diffs.sort(
      (a, b) => b.reworkedOrAdded + b.removed - (a.reworkedOrAdded + a.removed)
    ),
    draftStats: draftStats(diffs),
    runs: runSummaries(runs),
  };
}

export interface RunDetail {
  run: GenerationRunRow;
  events: GenerationEventRow[];
  tokens: number;
}

export function loadRun(runId: string): RunDetail | null {
  const run = db.select().from(generationRuns).where(eq(generationRuns.id, runId)).get();
  if (!run) return null;
  const events = db
    .select()
    .from(generationEvents)
    .where(eq(generationEvents.runId, runId))
    .orderBy(asc(generationEvents.seq))
    .all();
  const [spend] = db
    .select({
      tokens: sql<number>`coalesce(sum(${goofUsageEvents.inputTokens} + ${goofUsageEvents.outputTokens}), 0)`,
    })
    .from(goofUsageEvents)
    .where(eq(goofUsageEvents.runId, runId))
    .all();
  return { run, events, tokens: spend?.tokens ?? 0 };
}
