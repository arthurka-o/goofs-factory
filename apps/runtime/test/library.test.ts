import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { goofDefinitionVersions, goofDefinitions, goofInstances } from "@goofs/db";
import {
  canReviseInPlace,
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
    assert.deepEqual(names, ["Bingo Board", "Soundboard", "Viewer Spotlight"]);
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
