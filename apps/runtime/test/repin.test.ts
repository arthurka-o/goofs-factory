import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { goofInstances } from "@goofs/db";
import { storeGoofBundle, storeGoofVersion } from "../src/goof/seed";
import { createTestPlatform, readBundle, type TestPlatform } from "./harness";

/**
 * `GoofManager.repin` — the shared primitive under step-13 promote/rollback, a library
 * "update available", and the second half of a fork.
 */

let dir: string;
let platform: TestPlatform;
let cacheRoot: string;
const STREAMER = "test-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-repin-"));
  platform = await createTestPlatform(dir);
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

async function seedTwoVersions(compatible: boolean, tag: string) {
  const v1 = await readBundle("bingo");
  const defId = `def-repin-${tag}`;
  const instId = `inst-repin-${tag}`;
  await storeGoofBundle({ db: platform.db, streamerId: STREAMER, cacheRoot }, v1, {
    definitionId: defId,
    instanceId: instId,
    name: "Repin Bingo",
    description: "bingo",
    origin: "generated",
    visibility: "private",
    picked: [],
  });

  const v2 = await readBundle("bingo");
  if (!compatible) {
    // A new top-level state key changes state.ts, so the old blob is the wrong shape.
    v2["state.ts"] = v2["state.ts"]
      .replace("export interface State {", "export interface State {\n  streak: number;")
      .replace(
        "export const initialState: State = {",
        "export const initialState: State = {\n  streak: 0,"
      );
  } else {
    // A comment-only change: state.ts stays byte-identical, logic.ts differs.
    v2["logic.ts"] = `// v2\n${v2["logic.ts"]}`;
  }
  const stored = await storeGoofVersion(
    { db: platform.db, streamerId: STREAMER, cacheRoot },
    v2,
    {
      definitionId: defId,
      name: "Repin Bingo",
      description: "bingo",
      origin: "generated",
      visibility: "private",
      picked: [],
      parentVersion: 1,
    }
  );
  return { defId, instId, v2Version: stored.version };
}

describe("repin", () => {
  test("a state-compatible switch keeps state; stateCompatible says so", async () => {
    const { defId, instId, v2Version } = await seedTwoVersions(true, "a");
    assert.equal(v2Version, 2);
    assert.equal(
      platform.manager.stateCompatible(instId, defId, 2),
      true,
      "state.ts is byte-identical between v1 and v2"
    );

    await platform.manager.repin(instId, { version: 2, resetState: false });

    const [instance] = platform.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, instId))
      .all();
    assert.equal(instance.pinnedVersion, 2);
  });

  test("an incompatible state.ts is reported, and the switch resets state", async () => {
    const { defId, instId } = await seedTwoVersions(false, "b");
    assert.equal(
      platform.manager.stateCompatible(instId, defId, 2),
      false,
      "v2 added a state key, so the old blob cannot be kept"
    );

    await platform.manager.repin(instId, { version: 2, resetState: true });

    const [instance] = platform.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, instId))
      .all();
    assert.equal(instance.pinnedVersion, 2);

    // The rebuilt runtime is on v2's initial state.
    const runtime = await platform.manager.load(instId);
    assert.equal(
      (runtime.snapshot().data as { streak?: number }).streak,
      0,
      "state was reset to v2's initialState"
    );
  });

  test("repinning to where it already is does nothing", async () => {
    const { instId } = await seedTwoVersions(true, "a");
    await platform.manager.repin(instId, { version: 2, resetState: false });
    await platform.manager.repin(instId, { version: 2, resetState: false }); // no-op
    const [instance] = platform.db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, instId))
      .all();
    assert.equal(instance.pinnedVersion, 2);
  });
});
