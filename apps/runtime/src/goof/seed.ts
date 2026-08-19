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
import { SDK_VERSION, type GoofBundleFiles } from "@goofs/goof-sdk";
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
      "A randomly chosen viewer who typed !play gets their picture and name on stream, and their chat messages are spoken aloud.",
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
];

export interface SeedOptions {
  db: Db;
  /** Repo-root `goofs/` directory. */
  goofsDir: string;
  streamerId: string;
  cacheRoot: string;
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
  const { db, streamerId } = options;

  db.insert(streamers).values({ id: streamerId }).onConflictDoNothing().run();

  const files = await readBundle(join(options.goofsDir, fixture.slug));
  const compiled = await compileBundle(files, { cacheRoot: options.cacheRoot });

  db.insert(goofDefinitions)
    .values({
      id: fixture.definitionId,
      name: fixture.name,
      description: fixture.description,
      kind: fixture.kind,
      origin: "library",
      visibility: "library",
    })
    .onConflictDoNothing()
    .run();

  const versions = db
    .select()
    .from(goofDefinitionVersions)
    .where(eq(goofDefinitionVersions.definitionId, fixture.definitionId))
    .all();

  const match = versions.find((v) => v.bundleHash === compiled.bundleHash);
  let version = match?.version;

  if (version === undefined) {
    // Versions are immutable; edited source is always a new one, never a rewrite.
    version = versions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
    db.insert(goofDefinitionVersions)
      .values({
        definitionId: fixture.definitionId,
        version,
        files,
        bundleHash: compiled.bundleHash,
        controlsManifest: compiled.controlsManifest,
        capabilities: compiled.capabilities,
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
          eq(goofDefinitionVersions.definitionId, fixture.definitionId),
          eq(goofDefinitionVersions.version, version)
        )
      )
      .run();
  }

  const instanceId = `inst-${fixture.slug}`;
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
        goofDefinitionId: fixture.definitionId,
        pinnedVersion: version,
        running: false,
        overlayToken: randomUUID(),
      })
      .run();
  } else if (existing.pinnedVersion !== version) {
    // Fixture-only behaviour. A real instance pins its version precisely so a shared goof
    // can't change under a live stream; everything seeded through here is our own source,
    // edited by us, and leaving it pinned to stale code would just be confusing.
    console.log(
      `[seed] repinning ${instanceId} from version ${existing.pinnedVersion} to ${version}`
    );

    // A control the old code declared and the new code doesn't is gone, so its stored value
    // is too. Version change is the only point this can be decided — see `pruneControlValues`
    // for why "whatever the goof last declared" is the wrong test.
    const [previousVersion] = db
      .select({ controlsManifest: goofDefinitionVersions.controlsManifest })
      .from(goofDefinitionVersions)
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, fixture.definitionId),
          eq(goofDefinitionVersions.version, existing.pinnedVersion)
        )
      )
      .limit(1)
      .all();

    const { values, dropped } = pruneControlValues(
      existing.controlValues,
      asDescriptors(previousVersion?.controlsManifest),
      asDescriptors(compiled.controlsManifest)
    );
    if (dropped.length > 0) {
      console.log(`[seed] dropping values for removed controls: ${dropped.join(", ")}`);
    }

    db.update(goofInstances)
      .set({ pinnedVersion: version, controlValues: values })
      .where(eq(goofInstances.id, instanceId))
      .run();
  }

  return {
    definitionId: fixture.definitionId,
    instanceId,
    version,
    bundleHash: compiled.bundleHash,
  };
}

/**
 * Compile first, store second — always. A definition version that exists in the database is
 * compilable by construction, which is what moves "it didn't build" off the stream and into
 * generation time where it belongs.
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
      overlayToken: randomUUID(),
    })
    .onConflictDoNothing()
    .run();
  return params.id;
}
