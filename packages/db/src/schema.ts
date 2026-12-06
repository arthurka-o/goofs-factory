import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type {
  ControlDescriptor,
  ControlValue,
  GoofCapability,
  PlatformId,
  Viewer,
} from "@goofs/goof-sdk";
import type {
  GoofSpec,
  RunEvent,
  RunOutcome,
  Scenario,
  VoiceBinding,
} from "@goofs/types";

/**
 * The load-bearing split: **a goof's code is a separate entity from a streamer's use of
 * it.** Definitions and their immutable versions hold the code; instances hold one
 * streamer's state, config, and overlay URL. One definition, many instances — which is what
 * makes a curated library goof runnable by every streamer at once without their boards or
 * overlays colliding, and it costs nothing to build now versus a migration through every
 * goof ever generated later.
 */

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

/** What kind of metered call a usage row records. Matches `MeteredUsage.kind`. */
export type UsageKind = "tts" | "llm";

export const streamers = sqliteTable(
  "streamers",
  {
    id: text("id").primaryKey(),
    twitchUserId: text("twitch_user_id"),
    twitchLogin: text("twitch_login"),
    /** Display name and avatar, shown in the account menu. Filled at sign-in from Helix. */
    twitchDisplayName: text("twitch_display_name"),
    twitchProfileImageUrl: text("twitch_profile_image_url"),
    /** AES-256-GCM at rest. See crypto.ts. */
    twitchAccessTokenEnc: text("twitch_access_token_enc"),
    twitchRefreshTokenEnc: text("twitch_refresh_token_enc"),
    createdAt: text("created_at").notNull().default(now),
  },
  (table) => [uniqueIndex("streamers_twitch_user_id_idx").on(table.twitchUserId)]
);

/**
 * A signed-in browser. One row per login; the id is an opaque token carried in an httpOnly
 * cookie. Twitch OAuth is the only sign-in (it doubles as site login), so there is no password
 * or email-verification state to keep here — just the streamer this browser is acting as, and
 * when the session lapses.
 *
 * Deleted on logout and on expiry; cascades with the streamer.
 */
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    streamerId: text("streamer_id")
      .notNull()
      .references(() => streamers.id, { onDelete: "cascade" }),
    userAgent: text("user_agent"),
    createdAt: text("created_at").notNull().default(now),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [index("sessions_streamer_idx").on(table.streamerId)]
);

/**
 * A streamer's uploaded media, reusable across their goofs.
 *
 * The thing an `image` or `audio` control points at. Before this, an upload was an anonymous
 * file in a shared directory named by a random UUID: no owner, no type the platform could
 * read, no way to list what a streamer had uploaded, and the 500MB ceiling was global rather
 * than per-account. A row here is what turns "the streamer filled a slot" into "the streamer
 * has a library, and a slot references an item of the right kind".
 *
 * The stored **control value stays a URL** (`/api/assets/<id>`), not this id — a goof reads a
 * URL string exactly as it did when the value came from `/api/uploads`, and nothing in the
 * runtime has to resolve an id. This row exists for the web app: listing the picker, filtering
 * by kind, enforcing the quota, and deleting. The cost is that renaming or replacing an asset
 * does not propagate to slots already pointing at the old URL; acceptable for now, and the
 * same behaviour `image` already had.
 */
export const assets = sqliteTable(
  "assets",
  {
    id: text("id").primaryKey(),
    streamerId: text("streamer_id")
      .notNull()
      .references(() => streamers.id, { onDelete: "cascade" }),
    /** What a control's `accept` is matched against. `image` covers the existing upload path. */
    kind: text("kind").$type<"image" | "audio">().notNull(),
    /** Streamer-facing label, shown in the picker. Defaults from the uploaded filename. */
    name: text("name").notNull(),
    /** File on disk under `UPLOADS_DIR`, named `<id><ext>`. The URL is derived, not stored. */
    ext: text("ext").notNull(),
    mimeType: text("mime_type").notNull(),
    /** Bytes on disk, summed per streamer for the quota. */
    bytes: integer("bytes").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (table) => [index("assets_streamer_kind_idx").on(table.streamerId, table.kind)]
);

/** Identity and metadata only. No code, no streamer data. */
export const goofDefinitions = sqliteTable("goof_definitions", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  kind: text("kind").$type<"static" | "llm-enabled">().notNull().default("static"),
  origin: text("origin").$type<"generated" | "library">().notNull().default("generated"),
  authorStreamerId: text("author_streamer_id").references(() => streamers.id),
  visibility: text("visibility").$type<"private" | "library">().notNull().default("private"),
  /**
   * The streaming platform(s) this goof targets, picked at step 0 and **fixed for the life of
   * the definition** — a port to another platform is a regeneration, not an edit. Drives which
   * platform namespace (`goof.twitch`) the bundle was written against, so it is carried on
   * every version's `spec` too; this column is the definition-level convenience copy.
   *
   * Defaults to `["twitch"]`: v1 is Twitch-only, and every goof generated before step 0 existed
   * was a Twitch goof.
   */
  platforms: text("platforms", { mode: "json" })
    .$type<PlatformId[]>()
    .notNull()
    .default(sql`'["twitch"]'`),
  /**
   * The **living** copy of the approved scenarios — the ones a step-13 revision accrues to.
   *
   * The *frozen* copy is on each `goof_definition_versions.spec`: that says what the code in
   * that row was built against and never changes. This is the current agreed intent, rewritten
   * every time a new version is stored (`storeGoofVersion`), so a future revision starts from
   * the latest understanding rather than replaying the first one.
   *
   * Null for every definition created before step 13 existed — a reader wanting the scenarios
   * for such a goof falls back to the latest version's `spec.scenarios`, which is the honest
   * source for a goof nobody has revised.
   */
  scenarios: text("scenarios", { mode: "json" }).$type<Scenario[]>(),
  /**
   * Set when this private definition began as a **fork** of a library goof — the streamer hit
   * "Customize" on a shared goof, which cannot take an in-place new version, so v1 here is a
   * byte copy of `{ definitionId, version }` and the streamer owns everything after it.
   *
   * Distinct from `generation_runs.basis`, which is per-run and prunable: this is the
   * per-definition-forever fact the library UI shows ("started as a fork of Bingo v3", "Bingo
   * has since moved to v5"). Null for a goof generated from a description.
   */
  forkedFrom: text("forked_from", { mode: "json" }).$type<{
    definitionId: string;
    version: number;
  }>(),
  createdAt: text("created_at").notNull().default(now),
});

/**
 * The code. **Never mutated** — regeneration writes version N+1, because an instance pins a
 * version and a fix to a shared goof must not change it mid-stream.
 *
 * Files are one JSON column rather than a row per file: a bundle is always read and written
 * as a whole unit, so per-file rows would buy diffing convenience at the cost of atomicity
 * being something we implement rather than something we get.
 *
 * A row here exists only if its bundle already compiled (see the runtime's loader). That
 * moves "it didn't build" from stream time to generation time, permanently.
 */
export const goofDefinitionVersions = sqliteTable(
  "goof_definition_versions",
  {
    definitionId: text("definition_id")
      .notNull()
      .references(() => goofDefinitions.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** `path -> contents`. */
    files: text("files", { mode: "json" }).$type<Record<string, string>>().notNull(),
    /** sha256 of the canonical serialization. Dedup key, integrity check, and cache path. */
    bundleHash: text("bundle_hash").notNull(),
    /** The bundle's initial control declaration, so the panel renders before the goof starts. */
    controlsManifest: text("controls_manifest", { mode: "json" })
      .$type<ControlDescriptor[]>()
      .notNull()
      .default([]),
    /**
     * What the bundle declared it reaches for. Same kind of thing as `controlsManifest` and
     * stored the same way: read off the bundle at compile time and pinned to the immutable
     * version, so the platform can reason about a goof — cost, least authority, what an
     * isolate would need to marshal — before it has ever run.
     */
    capabilities: text("capabilities", { mode: "json" })
      .$type<GoofCapability[]>()
      .notNull()
      .default([]),
    /**
     * What this bundle was generated from — description, approved scenarios, and the triage
     * verdict where there was one worth keeping.
     *
     * In the immutable row beside the files, so the pair stays honest: the definition's
     * description is a living string the streamer can rewrite, and this is what the code in
     * *this* row was actually built against. Null for the contract goofs and for anything
     * generated before scenarios existed, which is the truth rather than a gap — nobody
     * approved anything.
     */
    spec: text("spec", { mode: "json" }).$type<GoofSpec>(),
    /**
     * The version this one was revised from — set by a step-13 revision, usually `version - 1`
     * but not always (a streamer can revise an older version after abandoning a newer one).
     *
     * Explicit rather than assumed so the Versions panel can draw the lineage without joining
     * `generation_runs` (which is prunable). Null for a first version and for the contract
     * goofs. A fork's v1 leaves this null and records the cross-definition origin on
     * `goof_definitions.forkedFrom` instead.
     */
    parentVersion: integer("parent_version"),
    /**
     * Plain-language bullets, written by a cheap model call after this version compiled, saying
     * what changed from `parentVersion` — for a streamer on an older version deciding whether to
     * move. Stream terms, not diffs. Never mutated after insert, like everything else in this
     * row. Null for a first version and anything generated before step 13.
     */
    changelog: text("changelog", { mode: "json" }).$type<string[]>(),
    /** Flags an instance as needing regeneration on load if the SDK moved under it. */
    sdkVersion: text("sdk_version").notNull(),
    compiledAt: text("compiled_at").notNull().default(now),
  },
  (table) => [
    primaryKey({ columns: [table.definitionId, table.version] }),
    index("goof_definition_versions_hash_idx").on(table.bundleHash),
  ]
);

/**
 * One streamer's installation. Config lives here rather than in the bundle — baking a voice
 * into the code would make a shared goof unshareable the moment two streamers want
 * different ones.
 */
export const goofInstances = sqliteTable(
  "goof_instances",
  {
    id: text("id").primaryKey(),
    streamerId: text("streamer_id")
      .notNull()
      .references(() => streamers.id, { onDelete: "cascade" }),
    goofDefinitionId: text("goof_definition_id")
      .notNull()
      .references(() => goofDefinitions.id, { onDelete: "cascade" }),
    pinnedVersion: integer("pinned_version").notNull(),
    /** Persisted lifecycle, not a fact about process uptime: a restart resumes what was live. */
    running: integer("running", { mode: "boolean" }).notNull().default(false),
    /**
     * Which panel this instance opens in, and where its chat comes from — **per instance, not
     * per process.** A streamer building one goof while another is on air needs the first in
     * `test` reading fabricated chat and the second in `live` reading the real channel, at the
     * same time.
     *
     * `panelMode` is a UI axis the runtime only stores and reports — it never reaches a goof,
     * exactly like `chatMode`. `chatMode` is the routing axis: `dry` subscribes the instance to
     * the one simulated source, `live` to the one real-platform source. Both sources run at
     * once; the instance picks. `live` panelMode pins `chatMode` to `live`; entering `test`
     * resets it to `dry`. Fresh installs open `('live', 'live')` — a streamer who installs a
     * goof wants it on their stream; seeded contract goofs are `('test', 'dry')` because they
     * exist to be exercised.
     */
    panelMode: text("panel_mode").notNull().default("live"),
    chatMode: text("chat_mode").notNull().default("live"),
    /** Persisted values of valued controls — this is also the per-instance config mechanism. */
    controlValues: text("control_values", { mode: "json" })
      .$type<Record<string, ControlValue>>()
      .notNull()
      .default({}),
    themeOverrides: text("theme_overrides", { mode: "json" })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    /**
     * Voice alias -> `{ provider, voiceId }`. Instance-level for the same reason a voice was
     * never allowed in the bundle: two streamers running one definition want different
     * voices. **Vendor-bearing** for a second reason — which vendor is worth paying for is a
     * judgement per role, so one goof can voice a cheap filler line and an expensive punchline
     * on two different providers.
     *
     * Rows written before the vendor was part of a binding hold a bare voice id string.
     * `normalizeVoiceBindings` reads both shapes; the JSON column meant no DDL change, so the
     * migration is entirely at the read boundary.
     */
    voiceBindings: text("voice_bindings", { mode: "json" })
      .$type<Record<string, VoiceBinding | string>>()
      .notNull()
      .default({}),
    /**
     * Nothing reads or writes this column any more, but `0000_harsh_goblin_queen.sql` creates it
     * and no migration drops it, so the declaration has to stay or `db:push` / `drizzle-kit
     * generate` would emit a drop nobody asked for. Dropping it is a migration, not a schema
     * edit.
     */
    anchor: text("anchor").notNull().default("bottom-center"),
    /**
     * Per *instance*, not per streamer and not per definition — so revoking one goof's
     * Browser Source URL doesn't invalidate every other one the streamer has configured,
     * and two streamers running the same library goof never share a URL.
     */
    overlayToken: text("overlay_token").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (table) => [index("goof_instances_streamer_idx").on(table.streamerId)]
);

/**
 * Durable goof state. `data` is the opaque blob the platform never parses; `controls` is the
 * currently published declaration; `pool` is the opt-in viewer pool, stored because losing
 * it mid-stream would mean asking every viewer to `!play` again.
 *
 * Written through on publish, coalesced to at most one write per instance per ~250ms plus a
 * flush on shutdown, so a chatty goof doesn't turn every chat message into a disk write.
 */
export const goofStateSnapshots = sqliteTable("goof_state_snapshots", {
  goofInstanceId: text("goof_instance_id")
    .primaryKey()
    .references(() => goofInstances.id, { onDelete: "cascade" }),
  version: integer("version").notNull().default(0),
  updatedAt: text("updated_at").notNull().default(now),
  data: text("data", { mode: "json" }).$type<unknown>(),
  controls: text("controls", { mode: "json" })
    .$type<ControlDescriptor[]>()
    .notNull()
    .default([]),
  pool: text("pool", { mode: "json" })
    .$type<Record<string, Viewer[]>>()
    .notNull()
    .default({}),
});

/**
 * One row per metered external call, attributed to the instance that caused it.
 *
 * `provider` is on every row because **rates differ per vendor**, so a count that only knew
 * "characters" would silently misprice the moment the provider changed — and switching TTS
 * vendor is a rebind here by design, so that moment is expected rather than hypothetical.
 * `model` is the provider-side SKU the rate actually hangs off: an LLM model id, or the
 * concrete voice id for speech, since a provider's premium voices are not priced like its
 * ordinary ones.
 *
 * **Deliberately not a foreign key to anything.** Every other table cascades from the
 * streamer or the instance, which is right for state and wrong for a financial record:
 * deleting a goof would erase the evidence of what it already spent, and re-adding it would
 * come back with a clean slate. The ids are recorded as plain columns so a row outlives
 * everything it refers to.
 *
 * Written straight through rather than coalesced like state, and the asymmetry is the point.
 * State publishes at chat frequency; metered calls are gated by the speech channel budget, so
 * there is nothing here worth batching — and a coalesced billing row lost to a crash is worse
 * than the write it saved.
 *
 * Grows without bound, like the generation event log, and is prunable the same way: aggregate
 * to a period and drop the detail once a period is billed.
 */
export const goofUsageEvents = sqliteTable(
  "goof_usage_events",
  {
    id: text("id").primaryKey(),
    /**
     * Denormalized, not a reference — see above. Who gets billed, and **the only id every row
     * is guaranteed to carry.** Both ids below are absent for spend that predates an install.
     */
    streamerId: text("streamer_id").notNull(),
    /**
     * Attribution is per instance, so two streamers running one goof are billed separately.
     *
     * **Null means the call had no instance to belong to yet**, which is the ordinary case for
     * the whole of creation: triage, generation and every repair round happen before an
     * instance exists. It was `notNull` until the create surface landed, and the effect was
     * that the largest spender in the system wrote no rows at all — a generation that burned
     * four rounds was free as far as the database was concerned.
     *
     * Consequence for readers: a query filtered by instance means **runtime spend**, not all
     * spend. `usageTotals` is exactly that and is left alone deliberately — what a goof costs
     * to *run* is a different question from what it cost to *make*, and the panel asks the
     * first one.
     */
    goofInstanceId: text("goof_instance_id"),
    /**
     * The axis for "what does this goof cost to run", which is what prices a library goof.
     *
     * Null alongside a null instance while a goof is being generated, because the definition
     * is written only once a bundle has compiled — the row is the cost of finding out whether
     * there would be a definition at all. A failed generation never gets one.
     */
    goofDefinitionId: text("goof_definition_id"),
    /**
     * The generation run this call belongs to, when it is creation spend — triage, drafting,
     * the tests call, every round. Null for a running goof's calls, which have an instance
     * instead. Denormalized like the ids above and for the same reason: a financial row must
     * outlive what it points at. Before this, a generation's cost was recoverable only by
     * correlating timestamps against `generation_events`.
     */
    runId: text("run_id"),
    kind: text("kind").$type<UsageKind>().notNull(),
    /** The vendor actually called. Rates differ, so a usage row without one is unpriceable. */
    provider: text("provider").notNull(),
    /** LLM model id, or the resolved voice id. Null means the provider's own default. */
    model: text("model"),
    /** The role the goof asked to speak as, so spend is answerable per voice, not just per goof. */
    voiceAlias: text("voice_alias"),
    /** TTS's billed unit. */
    characters: integer("characters").notNull().default(0),
    /** LLM's billed units, kept apart because input and output are not priced the same. */
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /**
     * The prefix-cached *subset* of `input_tokens` — never added to it. Nullable rather than
     * defaulted, because a vendor that does not report caching and a call that cached nothing
     * price differently and a zero would merge them.
     *
     * Codegen is built to hit this cache (`buildSystemPrompt` is byte-identical across rounds),
     * so on a generation row this is expected to be most of `input_tokens`. Pricing that treats
     * every input token as fresh will overstate the pipeline's input cost roughly tenfold.
     */
    cachedInputTokens: integer("cached_input_tokens"),
    createdAt: text("created_at").notNull().default(now),
  },
  (table) => [
    index("goof_usage_events_instance_idx").on(table.goofInstanceId, table.createdAt),
    index("goof_usage_events_streamer_idx").on(table.streamerId, table.createdAt),
    index("goof_usage_events_run_idx").on(table.runId),
  ]
);

/**
 * One generation, from the description to whatever became of it.
 *
 * The parent of `generation_events`. It replaced `goof_generation_attempts`, which held only
 * repair rounds and recorded nothing about triage, drafting, or a description that was refused
 * before a round was ever spent — so a refusal left no trace and nothing accumulated the data
 * that says where triage's line falls.
 *
 * **Not in the definition tables and not cascading from anything a streamer can delete.** A
 * run that never converged has no definition and never will, and those rows are precisely the
 * ones worth reading; a run that did produce one still must not lose its history when the goof
 * is removed. `streamerId` is denormalized for the same reason `goof_usage_events` denormalizes
 * it. Grows without bound; prunable on a retention window.
 */
export const generationRuns = sqliteTable(
  "generation_runs",
  {
    id: text("id").primaryKey(),
    /** Who asked, and who is billed for the rounds. Denormalized, no reference — see above. */
    streamerId: text("streamer_id").notNull(),
    /**
     * The streamer's words, verbatim and before any narrowing. The definition keeps a living
     * copy it can rewrite; this is what the run actually started from.
     */
    description: text("description").notNull(),
    origin: text("origin").$type<"web" | "cli">().notNull().default("web"),
    /**
     * Set once, when the run ends. Null while it is still going. An open vocabulary on purpose
     * — a new terminal state is a new string, not a migration. `RunOutcome` is the known set.
     */
    outcome: text("outcome").$type<RunOutcome>(),
    /** Set iff a bundle compiled and was stored. `set null` so removing the goof keeps the run. */
    definitionId: text("definition_id").references(() => goofDefinitions.id, {
      onDelete: "set null",
    }),
    /** The run was built past a triage refusal, on the streamer's insistence. */
    overridden: integer("overridden", { mode: "boolean" }).notNull().default(false),
    /**
     * What a chat run started from: the instance the message was typed into, the definition
     * behind it, and the version that instance ran. Null for a fresh build. `instanceId` is
     * what the chat history is found by.
     */
    basis: text("basis", { mode: "json" }).$type<{
      instanceId: string;
      definitionId: string;
      fromVersion: number;
    }>(),
    startedAt: text("started_at").notNull().default(now),
    finishedAt: text("finished_at"),
    /**
     * When the streamer's words were stripped out of this run and its events, leaving the
     * envelope — verdict, outcome, token counts, timings. Null means the text is still here.
     *
     * The log is kept indefinitely because refusal rate and prompt-comparison are questions
     * about the whole history, not the last quarter. Streamer-authored text is not: after
     * `GENERATION_RETENTION_DAYS` a finished run is redacted rather than deleted, so the counts
     * survive and the descriptions do not. See `pruneGenerationHistory` in the runtime.
     */
    redactedAt: text("redacted_at"),
  },
  (table) => [index("generation_runs_streamer_idx").on(table.streamerId, table.startedAt)]
);

/**
 * One `RunEvent` of a run: a stage, a turn, a tool call, a message, a set of problems.
 * Append-only, ordered by `seq` within a run.
 *
 * **The vocabulary is not in this schema.** `kind` is a bare string so that adding, removing or
 * reordering an event needs no migration — the known set and the payload shapes are `RunEvent`
 * in `@goofs/types`, and the mapping from a kind to a word a streamer reads is a web concern
 * that never enters a shared package. What this table guarantees is the envelope: a run has
 * ordered events, each carries a status, a time and a JSON payload. **The token counts are not
 * on the row**: what a call cost lives in `goof_usage_events`, the table that is read, and in
 * the event's own payload.
 *
 * `round`, `role`, `retries` and `files` were written by the path this replaced and are left
 * as they are: the harness writes one row per event and keeps no bundle on a failed run.
 */
export const generationEvents = sqliteTable(
  "generation_events",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => generationRuns.id, { onDelete: "cascade" }),
    /** Monotonic within the run. Ordering is data, not a fixed list of steps. */
    seq: integer("seq").notNull(),
    /** `RunEvent["kind"]` is the known set; the column is any string. */
    kind: text("kind").notNull(),
    /** The event's own status where it has one (`stage`, `turn`), `ok` otherwise. */
    status: text("status").notNull(),
    /** Not written any more: a turn's number is in its payload. */
    round: integer("round"),
    /** Not written any more: the model a call used is in `goof_usage_events` and in the payload. */
    model: text("model"),
    /** Not written any more: there is one model role. */
    role: text("role"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    /** Nullable so "the vendor did not say" stays apart from zero — as `goof_usage_events` does. */
    cachedInputTokens: integer("cached_input_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    latencyMs: integer("latency_ms"),
    /** Not written any more: a retry is its own `retry` event, with its own usage. */
    retries: integer("retries").notNull().default(0),
    payload: text("payload", { mode: "json" }).$type<RunEvent>(),
    /** Not written any more: a bundle that failed is not kept anywhere. */
    files: text("files", { mode: "json" }).$type<Record<string, string>>(),
    createdAt: text("created_at").notNull().default(now),
  },
  (table) => [
    index("generation_events_run_idx").on(table.runId, table.seq),
    index("generation_events_kind_idx").on(table.kind, table.createdAt),
  ]
);

export type StreamerRow = typeof streamers.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type AssetRow = typeof assets.$inferSelect;
export type GoofDefinitionRow = typeof goofDefinitions.$inferSelect;
export type GoofDefinitionVersionRow = typeof goofDefinitionVersions.$inferSelect;
export type GoofInstanceRow = typeof goofInstances.$inferSelect;
export type GoofStateSnapshotRow = typeof goofStateSnapshots.$inferSelect;
export type GoofUsageEventRow = typeof goofUsageEvents.$inferSelect;
export type GenerationRunRow = typeof generationRuns.$inferSelect;
export type GenerationEventRow = typeof generationEvents.$inferSelect;
