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

/** Returns the highest version number, or 0 when the definition has no version row — 0 is a sentinel, never a real version. */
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

/** The living scenarios on the definition — the ones a revision accrues to. */
export function definitionScenarios(db: Db, definitionId: string): Scenario[] {
  const [def] = db
    .select({ scenarios: goofDefinitions.scenarios })
    .from(goofDefinitions)
    .where(eq(goofDefinitions.id, definitionId))
    .limit(1)
    .all();
  return def?.scenarios ?? [];
}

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

/** Compatible only when the target version exists and the two `state.ts` payloads are byte-identical; a current version without `state.ts` never conflicts. */
export function stateCompatibleWith(
  current: { files: Record<string, string> } | undefined,
  target: { files: Record<string, string> } | undefined
): boolean {
  if (!target) return false;
  const currentState = current?.files[BUNDLE_STATE];
  if (currentState === undefined) return true;
  return currentState === target.files[BUNDLE_STATE];
}

/** `pinnedVersion` must be the version the instance currently runs; each row's compatibility compares its `state.ts` bytes against that pinned version. */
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

/** One installation per definition: if the streamer already has an instance, that instance is returned unchanged instead of a second one. */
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

/** The caller must evict the running runtime first (`GoofManager.forget`); a private definition left with no instances is deleted, library definitions always stay. */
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

/** The caller must repin the instance to `<newDefinitionId>@1` after forking; `state.ts` is copied byte-identically, so the repin keeps the goof's state. */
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

  // A fork is a byte copy of the same goof, so its mark is copied too rather than drawn again.
  if (sourceDef.iconSvg !== null) {
    db.update(goofDefinitions)
      .set({ iconSvg: sourceDef.iconSvg, iconAlt: sourceDef.iconAlt })
      .where(eq(goofDefinitions.id, stored.definitionId))
      .run();
  }

  return { definitionId: stored.definitionId, version: stored.version };
}

/** In-place revision requires a private definition the streamer owns; library goofs must be forked into a private copy first. */
export function canReviseInPlace(
  definition: { visibility: string; authorStreamerId: string | null },
  streamerId: string
): boolean {
  return definition.visibility !== "library" && definition.authorStreamerId === streamerId;
}
