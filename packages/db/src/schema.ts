import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import type {
  ControlDescriptor,
  ControlValue,
  GoofCapability,
  Viewer,
} from "@goofs/goof-sdk";

/**
 * The load-bearing split: **a goof's code is a separate entity from a streamer's use of
 * it.** Definitions and their immutable versions hold the code; instances hold one
 * streamer's state, config, and overlay URL. One definition, many instances — which is what
 * makes a curated library goof runnable by every streamer at once without their boards or
 * overlays colliding, and it costs nothing to build now versus a migration through every
 * goof ever generated later.
 */

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const streamers = sqliteTable("streamers", {
  id: text("id").primaryKey(),
  twitchUserId: text("twitch_user_id"),
  twitchLogin: text("twitch_login"),
  /** AES-256-GCM at rest. See crypto.ts. */
  twitchAccessTokenEnc: text("twitch_access_token_enc"),
  twitchRefreshTokenEnc: text("twitch_refresh_token_enc"),
  createdAt: text("created_at").notNull().default(now),
});

/** Identity and metadata only. No code, no streamer data. */
export const goofDefinitions = sqliteTable("goof_definitions", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  kind: text("kind").$type<"static" | "llm-enabled">().notNull().default("static"),
  origin: text("origin").$type<"generated" | "library">().notNull().default("generated"),
  authorStreamerId: text("author_streamer_id").references(() => streamers.id),
  visibility: text("visibility").$type<"private" | "library">().notNull().default("private"),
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
     * Voice alias -> the configured provider's voice id. Instance-level for the same reason
     * a voice was never allowed in the bundle: two streamers running one definition want
     * different voices. Provider-level for a second reason — switching TTS vendors rebinds
     * this column instead of invalidating every goof that ever named a voice.
     */
    voiceBindings: text("voice_bindings", { mode: "json" })
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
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
 * Failed and successful generation rounds alike. Deliberately *not* in the definition
 * tables, so code that failed validation can never be loaded by any path.
 *
 * Kept because three later things need it: the debugging UX (showing the streamer what
 * actually went wrong), prompt tuning against real failure data, and token counts as the raw
 * input to goof-token accounting. The only table here that grows without bound — prunable on
 * a retention window.
 */
export const goofGenerationAttempts = sqliteTable(
  "goof_generation_attempts",
  {
    id: text("id").primaryKey(),
    definitionId: text("definition_id").references(() => goofDefinitions.id, {
      onDelete: "cascade",
    }),
    round: integer("round").notNull(),
    files: text("files", { mode: "json" }).$type<Record<string, string>>(),
    errors: text("errors", { mode: "json" }).$type<string[]>(),
    model: text("model"),
    promptTokens: integer("prompt_tokens"),
    completionTokens: integer("completion_tokens"),
    succeeded: integer("succeeded", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull().default(now),
  },
  (table) => [index("goof_generation_attempts_definition_idx").on(table.definitionId)]
);

export type StreamerRow = typeof streamers.$inferSelect;
export type GoofDefinitionRow = typeof goofDefinitions.$inferSelect;
export type GoofDefinitionVersionRow = typeof goofDefinitionVersions.$inferSelect;
export type GoofInstanceRow = typeof goofInstances.$inferSelect;
export type GoofStateSnapshotRow = typeof goofStateSnapshots.$inferSelect;
export type GoofGenerationAttemptRow = typeof goofGenerationAttempts.$inferSelect;
