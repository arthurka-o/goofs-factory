import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import {
  goofDefinitionVersions,
  goofDefinitions,
  goofInstances,
  streamers,
  type Db,
} from "@goofs/db";
import {
  SDK_VERSION,
  type ControlDescriptor,
  type GoofBundleFiles,
  type PlatformId,
} from "@goofs/goof-sdk";
import type { GoofSpec } from "@goofs/types";
import { readBundleFiles } from "./bundle-files";
import { asDescriptors, pruneControlValues } from "./control-values";
import { compileBundle } from "./loader";

export const CONTRACT_GOOFS = [
  {
    slug: "spotlight",
    definitionId: "def-spotlight",
    name: "Viewer Spotlight",
    description:
      "A randomly chosen viewer who typed !play gets their picture and name on stream, and their chat messages are spoken aloud. A short fanfare plays each time a new viewer is picked.",
    kind: "static" as const,
  },
  {
    slug: "bingo",
    definitionId: "def-bingo",
    name: "Bingo Board",
    description:
      "A bingo board the streamer writes themselves, then marks from the control panel as the squares happen. Sized 3x3 to 8x8.",
    kind: "static" as const,
  },
  {
    slug: "soundboard",
    definitionId: "def-soundboard",
    name: "Soundboard",
    description:
      "Twelve pads the streamer assigns their own sound clips to, then plays from the control panel or the number-row hotkeys.",
    kind: "static" as const,
  },
  {
    slug: "curtain",
    definitionId: "def-curtain",
    name: "Capacity Curtain",
    description:
      "A curtain falls over the whole stream when the viewer count crosses a threshold the streamer sets — for a bit like 'only 8,000 people can watch this stream'.",
    kind: "static" as const,
  },
];

/** StoreOptions carries no `goofsDir`: a generated bundle arrives as in-memory files, not a directory. */
export interface StoreOptions {
  db: Db;
  streamerId: string;
  cacheRoot: string;
}

export interface SeedOptions extends StoreOptions {
  /** Repo-root `goofs/` directory. */
  goofsDir: string;
}

function isStale(
  row: { controlsManifest: unknown; capabilities: unknown; sdkVersion: string },
  compiled: { controlsManifest: unknown; capabilities: unknown }
): boolean {
  return (
    row.sdkVersion !== SDK_VERSION ||
    JSON.stringify(row.controlsManifest) !== JSON.stringify(compiled.controlsManifest) ||
    JSON.stringify(row.capabilities) !== JSON.stringify(compiled.capabilities)
  );
}

export interface SeededGoof {
  definitionId: string;
  instanceId: string;
  version: number;
  bundleHash: string;
}

/** One bundle directory's worth of identity, supplied by whoever is doing the seeding. */
export interface GoofFixture {
  /** Directory name under `goofsDir`. */
  slug: string;
  definitionId: string;
  name: string;
  description: string;
  kind: "static" | "llm-enabled";
}

/** `origin` and `visibility` are not derivable from code; they must be stated explicitly. */
export interface StoreVersionIdentity {
  definitionId: string;
  name: string;
  description: string;
  /**
   * The platform(s) this goof targets. Written to the definition column and frozen onto the
   * version's `spec`. Defaults to `["twitch"]` when omitted — the CLI and pre-step-0 callers.
   */
  platforms?: PlatformId[];
  kind?: "static" | "llm-enabled";
  origin: "generated" | "library";
  visibility: "private" | "library";
  /** When `spec` is present, `spec.scenarios` is also written to the definition's living `scenarios` column; the version row keeps its frozen copy. */
  spec?: GoofSpec;
  /**
   * Step 13: the version this one was revised from, and the plain-language changelog saying
   * what changed. Both land on the immutable version row. Unset for a first version.
   */
  parentVersion?: number;
  changelog?: string[];
  /**
   * A fork's cross-definition origin — set once, on the new private definition's insert, and
   * never afterwards. Unset for a goof generated from a description.
   */
  forkedFrom?: { definitionId: string; version: number };
}

/** {@link StoreVersionIdentity} plus the instance an install or a seed also creates. */
export interface StoredGoofIdentity extends StoreVersionIdentity {
  instanceId: string;
  /** Omitted, the instance opens ('live', 'live'); the contract goofs pass ('test', 'dry'). */
  panelMode?: "live" | "test";
  chatMode?: "dry" | "live";
}

export async function seedGoofBundle(
  options: SeedOptions,
  fixture: GoofFixture
): Promise<SeededGoof> {
  const files = await readBundleFiles(join(options.goofsDir, fixture.slug));
  return storeGoofBundle(options, files, {
    definitionId: fixture.definitionId,
    instanceId: `inst-${fixture.slug}`,
    name: fixture.name,
    description: fixture.description,
    kind: fixture.kind,
    origin: "library",
    visibility: "library",
    // Every contract goof targets Twitch — the only platform, and the one `goof.twitch` (which
    // the curtain goof exercises) lives under.
    platforms: ["twitch"],
    panelMode: "test",
    chatMode: "dry",
  });
}

/** What {@link storeGoofVersion} wrote — the definition/version half, with no instance. */
export interface StoredVersion {
  definitionId: string;
  version: number;
  bundleHash: string;
  /** The compiled bundle's control declaration — what a repin prunes stale values against. */
  controlsManifest: ControlDescriptor[];
}

/** Compile first, store second: nothing is written unless `compileBundle` returned successfully. */
export async function storeGoofVersion(
  options: StoreOptions,
  files: GoofBundleFiles,
  identity: StoreVersionIdentity
): Promise<StoredVersion> {
  const { db, streamerId } = options;

  db.insert(streamers).values({ id: streamerId }).onConflictDoNothing().run();

  const compiled = await compileBundle(files, { cacheRoot: options.cacheRoot });
  const platforms = identity.platforms ?? identity.spec?.platforms ?? ["twitch"];

  db.insert(goofDefinitions)
    .values({
      id: identity.definitionId,
      name: identity.name,
      description: identity.description,
      kind: identity.kind ?? (compiled.capabilities.includes("llm") ? "llm-enabled" : "static"),
      origin: identity.origin,
      visibility: identity.visibility,
      platforms,
      authorStreamerId: identity.origin === "generated" ? streamerId : null,
      // Set once, on the insert; `onConflictDoNothing` leaves an existing definition's alone.
      forkedFrom: identity.forkedFrom ?? null,
    })
    .onConflictDoNothing()
    .run();

  /** Rewrites the definition's living `scenarios` column; each version row's frozen copy stays untouched. */
  if (identity.spec?.scenarios !== undefined) {
    db.update(goofDefinitions)
      .set({ scenarios: identity.spec.scenarios })
      .where(eq(goofDefinitions.id, identity.definitionId))
      .run();
  }

  const versions = db
    .select()
    .from(goofDefinitionVersions)
    .where(eq(goofDefinitionVersions.definitionId, identity.definitionId))
    .all();

  const match = versions.find((v) => v.bundleHash === compiled.bundleHash);
  let version = match?.version;

  if (version === undefined) {
    // Versions are immutable; edited source is always a new one, never a rewrite.
    version = versions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
    db.insert(goofDefinitionVersions)
      .values({
        definitionId: identity.definitionId,
        version,
        files,
        bundleHash: compiled.bundleHash,
        controlsManifest: compiled.controlsManifest,
        capabilities: compiled.capabilities,
        // `spec`, `parentVersion` and `changelog` are written on insert only; the stale-row repair never touches them.
        spec: identity.spec ?? null,
        parentVersion: identity.parentVersion ?? null,
        changelog: identity.changelog ?? null,
        sdkVersion: SDK_VERSION,
      })
      .run();
  } else if (isStale(match!, compiled)) {
    /** The repair triggers on the row disagreeing with the compiled bundle, not on an `sdkVersion` bump. */
    db.update(goofDefinitionVersions)
      .set({
        controlsManifest: compiled.controlsManifest,
        capabilities: compiled.capabilities,
        sdkVersion: SDK_VERSION,
      })
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, identity.definitionId),
          eq(goofDefinitionVersions.version, version)
        )
      )
      .run();
  }

  return {
    definitionId: identity.definitionId,
    version,
    bundleHash: compiled.bundleHash,
    controlsManifest: compiled.controlsManifest,
  };
}

export async function storeGoofBundle(
  options: StoreOptions,
  files: GoofBundleFiles,
  identity: StoredGoofIdentity
): Promise<SeededGoof> {
  const { db, streamerId } = options;
  const stored = await storeGoofVersion(options, files, identity);

  const instanceId = identity.instanceId;
  const [existing] = db
    .select()
    .from(goofInstances)
    .where(eq(goofInstances.id, instanceId))
    .limit(1)
    .all();

  if (!existing) {
    db.insert(goofInstances)
      .values({
        id: instanceId,
        streamerId,
        goofDefinitionId: identity.definitionId,
        pinnedVersion: stored.version,
        running: false,
        panelMode: identity.panelMode ?? "live",
        chatMode: identity.chatMode ?? "live",
        overlayToken: randomUUID(),
      })
      .run();
  } else if (identity.panelMode !== undefined || identity.chatMode !== undefined) {
    // The contract goofs pin ('test', 'dry') on every boot, overriding the migration's 'live' default.
    db.update(goofInstances)
      .set({
        panelMode: identity.panelMode ?? existing.panelMode,
        chatMode: identity.chatMode ?? existing.chatMode,
      })
      .where(eq(goofInstances.id, instanceId))
      .run();
  }

  if (existing && existing.pinnedVersion !== stored.version) {
    // Only re-seeding a fixture reaches this; step-13 revisions repin through `GoofManager.repin`.
    console.log(
      `[seed] repinning ${instanceId} from version ${existing.pinnedVersion} to ${stored.version}`
    );

    // Control values are pruned only when the pinned version changes.
    const [previousVersion] = db
      .select({ controlsManifest: goofDefinitionVersions.controlsManifest })
      .from(goofDefinitionVersions)
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, identity.definitionId),
          eq(goofDefinitionVersions.version, existing.pinnedVersion)
        )
      )
      .limit(1)
      .all();

    const { values, dropped } = pruneControlValues(
      existing.controlValues,
      asDescriptors(previousVersion?.controlsManifest),
      asDescriptors(stored.controlsManifest)
    );
    if (dropped.length > 0) {
      console.log(`[seed] dropping values for removed controls: ${dropped.join(", ")}`);
    }

    db.update(goofInstances)
      .set({ pinnedVersion: stored.version, controlValues: values })
      .where(eq(goofInstances.id, instanceId))
      .run();
  }

  return {
    definitionId: stored.definitionId,
    instanceId,
    version: stored.version,
    bundleHash: stored.bundleHash,
  };
}

/**
 * Both contract goofs, on every boot, through the same store path a generated goof takes.
 */
export async function seedContractGoofs(options: SeedOptions): Promise<SeededGoof[]> {
  const seeded: SeededGoof[] = [];
  for (const fixture of CONTRACT_GOOFS) {
    seeded.push(await seedGoofBundle(options, fixture));
  }
  return seeded;
}

/** Seeded ('test', 'dry'): the harness drives goofs from `platform.simulated`, which only a `dry` instance hears. */
export function createInstance(
  db: Db,
  params: { id: string; streamerId: string; definitionId: string; version: number }
): string {
  db.insert(streamers).values({ id: params.streamerId }).onConflictDoNothing().run();
  db.insert(goofInstances)
    .values({
      id: params.id,
      streamerId: params.streamerId,
      goofDefinitionId: params.definitionId,
      pinnedVersion: params.version,
      running: false,
      panelMode: "test",
      chatMode: "dry",
      overlayToken: randomUUID(),
    })
    .onConflictDoNothing()
    .run();
  return params.id;
}
