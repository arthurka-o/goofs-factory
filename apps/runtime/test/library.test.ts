import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import {
  goofDefinitionVersions,
  goofDefinitions,
  goofInstances,
  goofStateSnapshots,
} from "@goofs/db";
import {
  canReviseInPlace,
  deleteImpact,
  deleteInstance,
  forkDefinition,
  installFromLibrary,
  listLibrary,
  listVersions,
} from "../src/goof/library";
import { createTestPlatform, type TestPlatform } from "./harness";

let dir: string;
let platform: TestPlatform;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-library-"));
  platform = await createTestPlatform(dir);
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

describe("the library", () => {
  test("lists the seeded contract goofs", () => {
    const goofs = listLibrary(platform.db);
    const names = goofs.map((g) => g.name).sort();
    assert.deepEqual(names, [
      "Bingo Board",
      "Capacity Curtain",
      "Soundboard",
      "Viewer Spotlight",
    ]);
    assert.ok(goofs.every((g) => g.latestVersion >= 1));
  });

  test("installFromLibrary creates a fresh instance at the latest version", () => {
    const { instanceId, version, alreadyInstalled } = installFromLibrary(platform.db, {
      definitionId: "def-bingo",
      streamerId: "someone-else",
    });
    assert.equal(alreadyInstalled, false);
    const [instance] = platform.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, instanceId))
      .all();
    assert.equal(instance.goofDefinitionId, "def-bingo");
    assert.equal(instance.pinnedVersion, version);
    assert.equal(instance.streamerId, "someone-else");
    assert.equal(instance.running, false);
    assert.ok(instance.overlayToken);
  });

  test("installFromLibrary is one-per-definition: a second add returns the same instance", () => {
    const first = installFromLibrary(platform.db, {
      definitionId: "def-spotlight",
      streamerId: "repeat-adder",
    });
    assert.equal(first.alreadyInstalled, false);
    const second = installFromLibrary(platform.db, {
      definitionId: "def-spotlight",
      streamerId: "repeat-adder",
    });
    assert.equal(second.alreadyInstalled, true);
    assert.equal(second.instanceId, first.instanceId);
    const rows = platform.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.streamerId, "repeat-adder"))
      .all();
    assert.equal(rows.length, 1);
  });

  test("listLibrary reports the streamer's existing instance as installedInstanceId", () => {
    const { instanceId } = installFromLibrary(platform.db, {
      definitionId: "def-soundboard",
      streamerId: "installer",
    });
    const mine = listLibrary(platform.db, "installer");
    const soundboard = mine.find((g) => g.definitionId === "def-soundboard");
    assert.equal(soundboard?.installedInstanceId, instanceId);
    const bingo = mine.find((g) => g.definitionId === "def-bingo");
    assert.equal(bingo?.installedInstanceId, null);
    // No streamer given: no installation info.
    assert.equal(listLibrary(platform.db)[0].installedInstanceId, null);
  });

  test("forkDefinition makes a private byte copy with forkedFrom set", async () => {
    platform.db
      .update(goofDefinitions)
      .set({ iconSvg: "<svg/>", iconAlt: "a mark" })
      .where(eq(goofDefinitions.id, "def-bingo"))
      .run();
    const fork = await forkDefinition(
      { db: platform.db, streamerId: "forker", cacheRoot: join(dir, "goof-cache") },
      { definitionId: "def-bingo", fromVersion: 1, streamerId: "forker" }
    );
    assert.equal(fork.version, 1, "a fork starts at v1");
    assert.notEqual(fork.definitionId, "def-bingo");

    const [def] = platform.db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, fork.definitionId))
      .all();
    assert.equal(def.visibility, "private");
    assert.equal(def.authorStreamerId, "forker");
    assert.deepEqual(def.forkedFrom, { definitionId: "def-bingo", version: 1 });
    assert.equal(def.iconSvg, "<svg/>", "the fork carries the source's mark");
    assert.equal(def.iconAlt, "a mark");

    const [srcVersion] = platform.db
      .select()
      .from(goofDefinitionVersions)
      .where(eq(goofDefinitionVersions.definitionId, "def-bingo"))
      .all();
    const [forkVersion] = platform.db
      .select()
      .from(goofDefinitionVersions)
      .where(eq(goofDefinitionVersions.definitionId, fork.definitionId))
      .all();
    assert.deepEqual(forkVersion.files, srcVersion.files, "v1 is a byte copy of the source");

    assert.equal(
      canReviseInPlace(def, "forker"),
      true,
      "the streamer can now revise their own copy in place"
    );
    assert.equal(canReviseInPlace({ visibility: "library", authorStreamerId: null }, "forker"), false);
  });

  test("deleting a library install drops the instance and its state, keeps the definition", () => {
    const { instanceId } = installFromLibrary(platform.db, {
      definitionId: "def-bingo",
      streamerId: "deleter-lib",
    });
    platform.db.insert(goofStateSnapshots).values({ goofInstanceId: instanceId }).run();

    const impact = deleteImpact(platform.db, instanceId);
    assert.equal(impact?.kind, "library");
    assert.equal(impact?.reinstallable, true);

    const result = deleteInstance(platform.db, instanceId);
    assert.equal(result.deletedDefinition, false);

    assert.equal(
      platform.db.select().from(goofInstances).where(eq(goofInstances.id, instanceId)).all().length,
      0
    );
    assert.equal(
      platform.db
        .select()
        .from(goofStateSnapshots)
        .where(eq(goofStateSnapshots.goofInstanceId, instanceId))
        .all().length,
      0,
      "state cascades with the instance"
    );
    assert.equal(
      platform.db.select().from(goofDefinitions).where(eq(goofDefinitions.id, "def-bingo")).all()
        .length,
      1,
      "the shared library definition stays"
    );
  });

  test("deleting the last instance of a private definition takes the definition and its versions", async () => {
    const fork = await forkDefinition(
      { db: platform.db, streamerId: "deleter-priv", cacheRoot: join(dir, "goof-cache") },
      { definitionId: "def-bingo", fromVersion: 1, streamerId: "deleter-priv" }
    );
    const instanceId = `inst-${randomUUID()}`;
    platform.db
      .insert(goofInstances)
      .values({
        id: instanceId,
        streamerId: "deleter-priv",
        goofDefinitionId: fork.definitionId,
        pinnedVersion: fork.version,
        overlayToken: randomUUID(),
      })
      .run();

    const impact = deleteImpact(platform.db, instanceId);
    assert.equal(impact?.kind, "custom");
    assert.equal(impact?.reinstallable, false);
    assert.equal(impact?.forkedFromLibrary, true);
    assert.equal(impact?.versionCount, 1);

    const result = deleteInstance(platform.db, instanceId);
    assert.equal(result.deletedDefinition, true);

    assert.equal(
      platform.db
        .select()
        .from(goofDefinitions)
        .where(eq(goofDefinitions.id, fork.definitionId))
        .all().length,
      0
    );
    assert.equal(
      platform.db
        .select()
        .from(goofDefinitionVersions)
        .where(eq(goofDefinitionVersions.definitionId, fork.definitionId))
        .all().length,
      0,
      "versions cascade with the definition"
    );
  });

  test("a private definition with another instance still pointing at it is kept", async () => {
    const fork = await forkDefinition(
      { db: platform.db, streamerId: "sharer", cacheRoot: join(dir, "goof-cache") },
      { definitionId: "def-bingo", fromVersion: 1, streamerId: "sharer" }
    );
    const mk = () => {
      const id = `inst-${randomUUID()}`;
      platform.db
        .insert(goofInstances)
        .values({
          id,
          streamerId: "sharer",
          goofDefinitionId: fork.definitionId,
          pinnedVersion: fork.version,
          overlayToken: randomUUID(),
        })
        .run();
      return id;
    };
    const a = mk();
    mk();

    assert.equal(deleteInstance(platform.db, a).deletedDefinition, false);
    assert.equal(
      platform.db
        .select()
        .from(goofDefinitions)
        .where(eq(goofDefinitions.id, fork.definitionId))
        .all().length,
      1
    );
  });

  test("listVersions marks the pinned one and reports state compatibility", () => {
    const [bingo] = platform.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.goofDefinitionId, "def-bingo"))
      .all();
    const versions = listVersions(platform.db, "def-bingo", bingo.pinnedVersion);
    assert.ok(versions.length >= 1);
    assert.equal(versions.filter((v) => v.pinned).length, 1);
    assert.ok(versions.every((v) => v.stateCompatibleWithPinned));
  });
});
