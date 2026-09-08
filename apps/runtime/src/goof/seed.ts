import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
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
import { asDescriptors, pruneControlValues } from "./controlValues";
import { compileBundle } from "./loader";

/**
 * The two hand-written contract goofs, seeded as ordinary goof definitions. Nothing about
 * how they load differs from how a generated goof will load in M6 — that is the point of
 * seeding them rather than special-casing them.
 */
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

/**
 * What storing a bundle needs, with no opinion about where the bundle came from.
 *
 * Split out from {@link SeedOptions} because a generated bundle never touches `goofs/` — it
 * arrives as files in memory from the pipeline, and requiring a directory would mean writing
 * it to disk purely to read it back.
 */
export interface StoreOptions {
  db: Db;
  streamerId: string;
  cacheRoot: string;
}

export interface SeedOptions extends StoreOptions {
  /** Repo-root `goofs/` directory. */
  goofsDir: string;
}

/**
 * Whether a stored version's platform-derived columns still match what compiling its bundle
 * produces now. Compared as canonical JSON — these are small declarations, and a structural
 * comparison is what the column actually means.
 */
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

async function readBundle(dir: string): Promise<GoofBundleFiles> {
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!/\.(ts|tsx)$/.test(entry.name)) continue;
    files[entry.name] = await readFile(join(dir, entry.name), "utf8");
  }
  return files;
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

/**
 * Everything about a bundle that the bundle itself does not say, minus the instance — the part
 * a step-13 revision needs and an install does not.
 *
 * `origin` and `visibility` are the two the fixtures and generated goofs actually disagree
 * about: the contract goofs are `library`/`library` because they are ours and every streamer
 * gets them, and a goof a streamer described is `generated`/`private` because it is theirs.
 * Nothing downstream infers either from the code, so they are stated here or not at all.
 */
export interface StoreVersionIdentity {
  definitionId: string;
  name: string;
  description: string;
  /**
   * The platform(s) this goof targets. Written to the definition column and frozen onto the
   * version's `spec`. Defaults to `["twitch"]` when omitted — the CLI and pre-step-0 callers.
   */
  platforms?: PlatformId[];
  /**
   * Omit to derive it from what the bundle declared.
   *
   * A generated goof has no one to ask — nobody has read the code, and the streamer described
   * a bit rather than an architecture — but the answer is sitting in `capabilities.ts`, which
   * is required precisely so questions like this stop being guesses. The fixtures state theirs
   * because they were written before the declaration existed and it costs nothing to keep.
   */
  kind?: "static" | "llm-enabled";
  origin: "generated" | "library";
  visibility: "private" | "library";
  /**
   * What this bundle was generated from, frozen onto the version row beside the files.
   *
   * Omitted by everything that was not generated from a description someone approved: the
   * contract goofs are ours, the browser harness fixture is a test, and the CLI generates
   * without scenarios. A null column there is the honest answer — nobody approved anything —
   * rather than a gap to be filled in later.
   *
   * When present, `spec.scenarios` is also written to the definition's **living** `scenarios`
   * column — the copy a future revision starts from, which the frozen one on the version row
   * stops being the moment there is a newer version.
   */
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
  /**
   * The instance's opening surface and chat source. Omitted by a real install and a fresh
   * generation — a streamer wants their new goof on their stream, so the row default is
   * `('live', 'live')`. The contract goofs pass `('test', 'dry')`: they exist to be exercised
   * against the fabricated cast, not to sit on an unconnected live channel.
   */
  panelMode?: "live" | "test";
  chatMode?: "dry" | "live";
}

/**
 * Seeds one bundle directory as a definition, an immutable version, and an instance.
 *
 * Split out of `seedContractGoofs` so a caller with its own fixture can reach it without the
 * contract goofs' hardcoded list — the browser harness needs a bundle that voices two speakers
 * at once, which neither contract goof does, and a test fixture has no business being seeded
 * into every running process. Reusing this rather than reimplementing it is what keeps the
 * harness testing the real seeding path instead of a lookalike that can drift from it.
 */
export async function seedGoofBundle(
  options: SeedOptions,
  fixture: GoofFixture
): Promise<SeededGoof> {
  const files = await readBundle(join(options.goofsDir, fixture.slug));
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

/**
 * Compiles a bundle and writes it as a definition and an immutable version — **no instance**.
 *
 * Split out of `storeGoofBundle` for step 13: a revision writes version N+1 into an existing
 * definition and must *not* touch the instance (the streamer promotes from the Versions panel),
 * while a fresh generation and a seed both want the instance created in the same breath. The
 * shared half is here.
 *
 * Compile first, store second — always. A definition version that exists in the database is
 * compilable by construction, which is what moves "it didn't build" off the stream and into
 * generation time where it belongs. Nothing here is reached unless `compileBundle` returned.
 */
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

  /**
   * The living scenario copy on the definition, kept current for the *latest* version.
   *
   * Rewritten on every store that has approved scenarios — a revision's amended set replaces
   * the previous one, so the next revision starts from the current understanding. The *frozen*
   * copy on each version row is untouched: that says what the code in that row was built
   * against and must not change.
   */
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
        // Written only on insert, and never on the stale-row repair below: the derived columns
        // are a cache of what the platform can work out from the bytes, and this is a record of
        // what a person agreed to. Recomputing one is repair; overwriting the other would be
        // rewriting history against a bundle that already shipped.
        spec: identity.spec ?? null,
        parentVersion: identity.parentVersion ?? null,
        changelog: identity.changelog ?? null,
        sdkVersion: SDK_VERSION,
      })
      .run();
  } else if (isStale(match!, compiled)) {
    /**
     * Same bundle, different answer. `files` and `bundleHash` are immutable and stay put;
     * the other columns are *derived* from them by whatever platform version happened to
     * compile first, so they are a cache and go stale exactly when the platform learns
     * something new about the same bytes.
     *
     * Left alone, a row written before this change reads `capabilities: []` — which is not a
     * missing value but a valid declaration meaning "reaches for nothing", so a chat-reading
     * goof would look capability-free to anything querying the row.
     *
     * Compared by value rather than gated on an `sdkVersion` bump: the row and the compiled
     * bundle disagreeing is the condition worth repairing, and making the repair depend on
     * someone having remembered to bump a constant reintroduces the failure it exists to fix.
     */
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

/**
 * `storeGoofVersion`, then the instance — the one path from files to a goof a streamer can open.
 *
 * Deliberately the same path for both producers. The contract goofs go through it from disk on
 * every boot; a generated bundle goes through it from memory once. If the generated path had
 * its own copy, the thing seeding proves every single boot — that compiling, versioning,
 * pinning and instancing all still work — would stop being evidence about the path that matters.
 */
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
    // A caller that states the modes — the contract goofs — pins them on every boot. They are
    // fixtures for exercising the platform, not a streamer's install, so `('test', 'dry')` is
    // where they belong. This also carries a pre-existing dev row past the migration, which
    // added the columns at the `'live'` default.
    db.update(goofInstances)
      .set({
        panelMode: identity.panelMode ?? existing.panelMode,
        chatMode: identity.chatMode ?? existing.chatMode,
      })
      .where(eq(goofInstances.id, instanceId))
      .run();
  }

  if (existing && existing.pinnedVersion !== stored.version) {
    // Reachable only by re-seeding a fixture, and that is a property of the ids rather than a
    // check here: a generated goof gets a fresh definition and a fresh instance every time, so
    // it never finds an `existing` to repin. A real instance pins its version precisely so a
    // shared goof can't change under a live stream; the contract goofs are our own source,
    // edited by us, and leaving them pinned to stale code would just be confusing. A step-13
    // revision repins through `GoofManager.repin`, not here.
    console.log(
      `[seed] repinning ${instanceId} from version ${existing.pinnedVersion} to ${stored.version}`
    );

    // A control the old code declared and the new code doesn't is gone, so its stored value
    // is too. Version change is the only point this can be decided — see `pruneControlValues`
    // for why "whatever the goof last declared" is the wrong test.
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

/**
 * Adds a second instance of an existing definition. Used by the contract harness to prove
 * one definition can serve many instances with fully independent state — the cheapest
 * available check that the definition/instance split and capability-passing actually hold.
 *
 * Seeded `('test', 'dry')` like the contract goofs: the harness is a rehearsal rig, and its
 * tests drive goofs from `platform.simulated`, which only a `dry` instance hears.
 */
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
