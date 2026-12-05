import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  goofDefinitionVersions,
  goofDefinitions,
  goofInstances,
  streamers,
  type Db,
} from "@goofs/db";
import { BUNDLE_STATE, type GoofCapability } from "@goofs/goof-sdk";
import type { DeleteImpact, LibraryGoofSummary, Scenario, VersionSummary } from "@goofs/types";
import { storeGoofVersion, type StoreOptions } from "./seed";

/**
 * The goof library, forking, and version history — everything the definition/instance split
 * already supported and nothing had a reason to call until step 13.
 *
 * A **library** definition (`visibility: "library"`) is authored by us and instantiable by
 * anyone; a streamer picks a version (latest by default) and is pinned to it. A **private**
 * definition is one streamer's — generated from a description, or forked from a library goof
 * because a shared definition cannot take an in-place new version. Revising a private goof
 * writes version N+1 (`RunJobs.startChat`); revising a library goof forks it first.
 */

/** The latest `version` of a definition, or 0 if it somehow has none. */
export function latestVersion(db: Db, definitionId: string): number {
  const [row] = db
    .select({ version: goofDefinitionVersions.version })
    .from(goofDefinitionVersions)
    .where(eq(goofDefinitionVersions.definitionId, definitionId))
    .orderBy(desc(goofDefinitionVersions.version))
    .limit(1)
    .all();
  return row?.version ?? 0;
}

/**
 * One immutable version row — the definition's `version`th version, or `undefined` if the
 * definition has no such version.
 *
 * The one place that query is written. The manager asks for the same row when it repins an
 * instance and when it judges whether a switch keeps the goof's state, and two copies of
 * "find version N of definition D" is two places for the definition/version pair to be
 * spelled differently.
 */
export function versionRow(db: Db, definitionId: string, version: number) {
  const [row] = db
    .select()
    .from(goofDefinitionVersions)
    .where(
      and(
        eq(goofDefinitionVersions.definitionId, definitionId),
        eq(goofDefinitionVersions.version, version)
      )
    )
    .limit(1)
    .all();
  return row;
}

/** The living scenarios on the definition, falling back to the latest version's frozen copy. */
export function definitionScenarios(db: Db, definitionId: string): Scenario[] {
  const [def] = db
    .select({ scenarios: goofDefinitions.scenarios })
    .from(goofDefinitions)
    .where(eq(goofDefinitions.id, definitionId))
    .limit(1)
    .all();
  if (def?.scenarios && def.scenarios.length > 0) return def.scenarios;
  const latest = versionRow(db, definitionId, latestVersion(db, definitionId));
  return latest?.spec?.scenarios ?? [];
}

/**
 * Every `visibility: "library"` definition, joined to its latest version and — when a
 * `streamerId` is given — to that streamer's existing instance of it, so the card can open
 * an installed goof rather than add another.
 */
export function listLibrary(db: Db, streamerId?: string): LibraryGoofSummary[] {
  const defs = db
    .select()
    .from(goofDefinitions)
    .where(eq(goofDefinitions.visibility, "library"))
    .all();

  const installed = new Map<string, string>();
  if (streamerId) {
    for (const inst of db
      .select({ id: goofInstances.id, definitionId: goofInstances.goofDefinitionId })
      .from(goofInstances)
      .where(eq(goofInstances.streamerId, streamerId))
      .all()) {
      if (!installed.has(inst.definitionId)) installed.set(inst.definitionId, inst.id);
    }
  }

  return defs
    .map((def): LibraryGoofSummary => {
      const version = latestVersion(db, def.id);
      const row = versionRow(db, def.id, version);
      return {
        definitionId: def.id,
        name: def.name,
        description: def.description,
        latestVersion: version,
        capabilities: (row?.capabilities ?? []) as GoofCapability[],
        changelog: row?.changelog ?? null,
        installedInstanceId: installed.get(def.id) ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether switching a goof from the version it runs now to another version can keep its live
 * state — **one rule, for the panel and the promote route alike**.
 *
 * - A target version that does not exist is never compatible: there is nothing to switch to.
 * - If the version being switched *from* has no `state.ts`, there is no state to conflict
 *   with, so the switch is compatible.
 * - Otherwise the two `state.ts` payloads must be byte-identical.
 *
 * The middle clause is about a row the compiler cannot write — `checkBundleShape` requires
 * `state.ts` — but the database can hold. Two predicates that each answer the question for
 * the rows we happen to write today will disagree the first time they meet another, and the
 * panel and the promote route must not tell the streamer two different things about the
 * same switch.
 */
export function stateCompatibleWith(
  current: { files: Record<string, string> } | undefined,
  target: { files: Record<string, string> } | undefined
): boolean {
  if (!target) return false;
  const currentState = current?.files[BUNDLE_STATE];
  if (currentState === undefined) return true;
  return currentState === target.files[BUNDLE_STATE];
}

/**
 * A definition's version history, as the Versions panel renders it — every rollback target,
 * its changelog, and whether switching to it keeps the goof's live state.
 *
 * `pinnedVersion` is the version the instance being viewed currently runs; `state.ts` bytes
 * decide `stateCompatibleWithPinned`, by the rule in {@link stateCompatibleWith}. That is the
 * same rule `GoofManager.stateCompatible` applies, so the panel and the promote route agree.
 * (`GoofManager.repin` takes the reset decision from its caller — it does not make it.)
 */
export function listVersions(
  db: Db,
  definitionId: string,
  pinnedVersion: number
): VersionSummary[] {
  const rows = db
    .select()
    .from(goofDefinitionVersions)
    .where(eq(goofDefinitionVersions.definitionId, definitionId))
    .orderBy(desc(goofDefinitionVersions.version))
    .all();

  const pinned = rows.find((r) => r.version === pinnedVersion);

  return rows.map((row) => ({
    version: row.version,
    parentVersion: row.parentVersion ?? null,
    changelog: row.changelog ?? null,
    compiledAt: row.compiledAt,
    pinned: row.version === pinnedVersion,
    stateCompatibleWithPinned: stateCompatibleWith(pinned, row),
  }));
}

export interface InstallResult {
  instanceId: string;
  version: number;
  /** True when the streamer already had this goof and we returned that instance. */
  alreadyInstalled: boolean;
}

/**
 * Adds a streamer's installation of a library goof, pinned to the latest version.
 *
 * The same shape as `createInstance` (`seed.ts`) — a fresh instance row, its own overlay
 * token, empty state — but resolving "latest" here rather than making the caller do it, since
 * "give me this goof" is what a library card's button means.
 *
 * **One installation per definition.** If the streamer already has an instance of this goof,
 * that instance is returned untouched — the library card opens it rather than adding another.
 */
export function installFromLibrary(
  db: Db,
  params: { definitionId: string; streamerId: string }
): InstallResult {
  const version = latestVersion(db, params.definitionId);
  if (version === 0) {
    throw new Error(`Library goof ${params.definitionId} has no compiled version`);
  }
  db.insert(streamers).values({ id: params.streamerId }).onConflictDoNothing().run();

  const [existing] = db
    .select({ id: goofInstances.id, version: goofInstances.pinnedVersion })
    .from(goofInstances)
    .where(
      and(
        eq(goofInstances.streamerId, params.streamerId),
        eq(goofInstances.goofDefinitionId, params.definitionId)
      )
    )
    .limit(1)
    .all();
  if (existing) {
    return { instanceId: existing.id, version: existing.version, alreadyInstalled: true };
  }

  const instanceId = `inst-${randomUUID()}`;
  db.insert(goofInstances)
    .values({
      id: instanceId,
      streamerId: params.streamerId,
      goofDefinitionId: params.definitionId,
      pinnedVersion: version,
      running: false,
      overlayToken: randomUUID(),
    })
    .run();
  return { instanceId, version, alreadyInstalled: false };
}

/** What deleting an instance will destroy — the panel warns from this. See {@link DeleteImpact}. */
export function deleteImpact(db: Db, instanceId: string): DeleteImpact | null {
  const instance = db
    .select()
    .from(goofInstances)
    .where(eq(goofInstances.id, instanceId))
    .limit(1)
    .all()[0];
  if (!instance) return null;

  const [def] = db
    .select()
    .from(goofDefinitions)
    .where(eq(goofDefinitions.id, instance.goofDefinitionId))
    .limit(1)
    .all();

  const versionCount = db
    .select({ version: goofDefinitionVersions.version })
    .from(goofDefinitionVersions)
    .where(eq(goofDefinitionVersions.definitionId, instance.goofDefinitionId))
    .all().length;

  const isLibrary = def?.visibility === "library";
  return {
    kind: isLibrary ? "library" : "custom",
    goofName: def?.name ?? "this goof",
    reinstallable: isLibrary,
    versionCount,
    forkedFromLibrary: Boolean(def?.forkedFrom),
    revised: !isLibrary && versionCount > 1,
  };
}

export interface DeleteResult {
  /** True when the instance was the last handle on its private definition and it went too. */
  deletedDefinition: boolean;
}

/**
 * Deletes a streamer's installation. The row's `goof_state_snapshots` cascade with it.
 *
 * A **private** definition with no other instance pointing at it is deleted as well — it is
 * unreachable once its last instance is gone (nothing browses definitions), and leaving the
 * bundle rows behind would be a slow leak. Its `goof_definition_versions` cascade;
 * `generation_runs.definition_id` is nulled, so the generation and spend history survives.
 *
 * A **library** definition is shared and always stays.
 *
 * The caller is responsible for evicting the running runtime first (`GoofManager.forget`).
 */
export function deleteInstance(db: Db, instanceId: string): DeleteResult {
  const instance = db
    .select()
    .from(goofInstances)
    .where(eq(goofInstances.id, instanceId))
    .limit(1)
    .all()[0];
  if (!instance) throw new Error(`No goof instance ${instanceId}`);

  const [def] = db
    .select()
    .from(goofDefinitions)
    .where(eq(goofDefinitions.id, instance.goofDefinitionId))
    .limit(1)
    .all();

  db.delete(goofInstances).where(eq(goofInstances.id, instanceId)).run();

  const siblings = db
    .select({ id: goofInstances.id })
    .from(goofInstances)
    .where(eq(goofInstances.goofDefinitionId, instance.goofDefinitionId))
    .all();

  if (def && def.visibility !== "library" && siblings.length === 0) {
    db.delete(goofDefinitions).where(eq(goofDefinitions.id, def.id)).run();
    return { deletedDefinition: true };
  }
  return { deletedDefinition: false };
}

export interface ForkResult {
  definitionId: string;
  version: number;
}

/**
 * Forks a library goof into a new private definition owned by the streamer.
 *
 * v1 is a **byte copy** of the source version's files and frozen spec — a clean rollback
 * checkpoint and diff base — with `forkedFrom` recording where it came from. The caller repins
 * the instance to `<new def>@1` (`GoofManager.repin`); because `state.ts` is identical, that
 * repin keeps the goof's state and pool. A step-13 revision then runs on the private
 * definition.
 */
export async function forkDefinition(
  options: StoreOptions,
  params: { definitionId: string; fromVersion: number; streamerId: string }
): Promise<ForkResult> {
  const { db } = options;
  const source = versionRow(db, params.definitionId, params.fromVersion);
  if (!source) {
    throw new Error(
      `Cannot fork ${params.definitionId}@${params.fromVersion}: no such version`
    );
  }
  const [sourceDef] = db
    .select()
    .from(goofDefinitions)
    .where(eq(goofDefinitions.id, params.definitionId))
    .limit(1)
    .all();
  if (!sourceDef) throw new Error(`No definition ${params.definitionId}`);

  const newDefinitionId = `def-${randomUUID()}`;
  const stored = await storeGoofVersion({ ...options, streamerId: params.streamerId }, source.files, {
    definitionId: newDefinitionId,
    name: sourceDef.name,
    description: sourceDef.description,
    kind: sourceDef.kind,
    origin: "generated",
    visibility: "private",
    platforms: sourceDef.platforms,
    ...(source.spec ? { spec: source.spec } : {}),
    forkedFrom: { definitionId: params.definitionId, version: params.fromVersion },
  });

  return { definitionId: stored.definitionId, version: stored.version };
}

/**
 * Whether an in-place revision is allowed, or the streamer has to fork first.
 *
 * A revision writes a new version, so it is only the streamer's to make on a definition they
 * own: a private one they authored (or forked). A library goof is shared — its versions are
 * ours — so "Customize" forks it.
 */
export function canReviseInPlace(
  definition: { visibility: string; authorStreamerId: string | null },
  streamerId: string
): boolean {
  return definition.visibility !== "library" && definition.authorStreamerId === streamerId;
}
