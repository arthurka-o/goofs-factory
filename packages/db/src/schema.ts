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

/** Session id is an opaque token carried in an httpOnly cookie. Twitch OAuth is the only sign-in, so no password or email-verification state exists. */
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

/** Control values store the URL `/api/assets/<id>`, not the asset id; renaming or replacing an asset does not update slots already pointing at the old URL. */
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
  /** Platforms are fixed for the life of the definition: porting to another platform is a regeneration, not an edit. */
  platforms: text("platforms", { mode: "json" })
    .$type<PlatformId[]>()
    .notNull()
    .default(sql`'["twitch"]'`),
  /** Living copy of approved scenarios; each version's frozen copy is `goof_definition_versions.spec`. Null when nobody approved any scenarios. */
  scenarios: text("scenarios", { mode: "json" }).$type<Scenario[]>(),
  /** The goof's mark: one composed `<svg>` in the family. Null until an icon has been drawn for it. */
  iconSvg: text("icon_svg"),
  /** One sentence for a screen reader, written with the icon so the card never invents its own. */
  iconAlt: text("icon_alt"),
  /** Per-definition-forever fork origin, distinct from the per-run prunable `generation_runs.basis`. Null for a goof generated from a description. */
  forkedFrom: text("forked_from", { mode: "json" }).$type<{
    definitionId: string;
    version: number;
  }>(),
  createdAt: text("created_at").notNull().default(now),
});

/**
 * The code, never mutated: regeneration writes version N+1, since an instance pins a version.
 * A row exists only if its bundle already compiled.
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
    capabilities: text("capabilities", { mode: "json" })
      .$type<GoofCapability[]>()
      .notNull()
      .default([]),
    /** Null when the bundle was not built from an approved description: contract goofs, the browser harness fixture, and forks of a spec-less source. */
    spec: text("spec", { mode: "json" }).$type<GoofSpec>(),
    /** `parentVersion` is not always `version - 1`: a revision can target an older version. Null for a first version; a fork's v1 records origin on `goof_definitions.forkedFrom`. */
    parentVersion: integer("parent_version"),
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
     * `live` panelMode pins `chatMode` to `live`; entering `test` resets it to `dry`.
     * panelMode is UI-only and never reaches a goof; chatMode routes to the simulated or real chat source.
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
    /** Every writer must send `{ provider, voiceId }`; the panel edits the same shape, so a binding has no other reading. */
    voiceBindings: text("voice_bindings", { mode: "json" })
      .$type<Record<string, VoiceBinding>>()
      .notNull()
      .default({}),
    /** `overlayToken` is per instance, not per streamer or definition: revoking one goof's Browser Source URL leaves the streamer's others valid. */
    overlayToken: text("overlay_token").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (table) => [index("goof_instances_streamer_idx").on(table.streamerId)]
);

/** State writes are coalesced to at most one per instance per ~250ms plus a flush on shutdown; `pool` persists so viewers are not asked to `!play` again. */
export const goofStateSnapshots = sqliteTable("goof_state_snapshots", {
  goofInstanceId: text("goof_instance_id")
    .primaryKey()
    .references(() => goofInstances.id, { onDelete: "cascade" }),
  version: integer("version").notNull().default(0),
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

/** Usage rows use plain id columns, not foreign keys: a billing row must outlive the streamer, instance, or run it points at. */
export const goofUsageEvents = sqliteTable(
  "goof_usage_events",
  {
    id: text("id").primaryKey(),
    /**
     * Denormalized, not a reference — see above. Who gets billed, and **the only id every row
     * is guaranteed to carry.** Both ids below are absent for spend that predates an install.
     */
    streamerId: text("streamer_id").notNull(),
    /** A null `goofInstanceId` means the call predates any instance (triage, generation, repairs), so instance-filtered queries measure runtime spend only, not creation spend. */
    goofInstanceId: text("goof_instance_id"),
    /** `goofDefinitionId` is null while generating: the definition is written only after a bundle compiles, so a failed generation never gets one. */
    goofDefinitionId: text("goof_definition_id"),
    /** `runId` is set for creation spend (triage, drafting, tests, repair rounds) and null for a running goof's calls. */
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
     * `cachedInputTokens` is a subset of `input_tokens`, never added to it; null means caching was unreported.
     * Treating cached tokens as fresh overstates input cost about tenfold.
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

/** Generation runs never cascade from a deleted goof or streamer; `streamerId` is denormalized so a run outlives what it points at. */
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
    /** Null for a fresh build; the run's chat history is found by `basis.instanceId`. */
    basis: text("basis", { mode: "json" }).$type<{
      instanceId: string;
      definitionId: string;
      fromVersion: number;
    }>(),
    startedAt: text("started_at").notNull().default(now),
    finishedAt: text("finished_at"),
    /** Null means the text is still present. After `GENERATION_RETENTION_DAYS` a finished run is redacted, not deleted: counts survive, descriptions do not. */
    redactedAt: text("redacted_at"),
  },
  (table) => [index("generation_runs_streamer_idx").on(table.streamerId, table.startedAt)]
);

/**
 * `kind` is a free string, not an enum: adding or reordering event kinds needs no migration.
 * Token counts are not on the row; call cost lives in `goof_usage_events`.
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
    payload: text("payload", { mode: "json" }).$type<RunEvent>(),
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
