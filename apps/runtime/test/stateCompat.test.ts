import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { goofDefinitionVersions, goofInstances } from "@goofs/db";
import { BUNDLE_STATE, SDK_VERSION } from "@goofs/goof-sdk";
import { listVersions, stateCompatibleWith } from "../src/goof/library";
import { storeGoofBundle } from "../src/goof/seed";
import { createTestPlatform, readBundle, type TestPlatform } from "./harness";

/**
 * One rule for "does this switch keep the goof's live state?", and the two places that answer
 * it: the Versions panel (`listVersions`) and the promote route
 * (`GoofManager.stateCompatible`). They used to be two rules — the panel called a missing
 * `state.ts` compatible and the route called it incompatible — and the streamer was told
 * two different things about the same switch.
 */

let dir: string;
let platform: TestPlatform;
let cacheRoot: string;
const STREAMER = "state-compat";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-state-compat-"));
  platform = await createTestPlatform(dir);
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

/**
 * A definition whose **running** version has no `state.ts`.
 *
 * The compiler cannot write such a row — `checkBundleShape` requires `state.ts` — so the row
 * goes straight into the database. That is the point of the test: the rule has to hold for
 * the rows the normal path happens not to produce, not only for the ones it does.
 */
async function seedStatelessRunner(tag: string) {
  const files = await readBundle("bingo");
  const defId = `def-stateless-${tag}`;
  const instId = `inst-stateless-${tag}`;
  await storeGoofBundle({ db: platform.db, streamerId: STREAMER, cacheRoot }, files, {
    definitionId: defId,
    instanceId: instId,
    name: "Stateless Bingo",
    description: "bingo",
    origin: "generated",
    visibility: "private",
  });

  // v2: the same bundle with `state.ts` dropped.
  const withoutState: Record<string, string> = { ...files };
  delete withoutState[BUNDLE_STATE];
  platform.db
    .insert(goofDefinitionVersions)
    .values({
      definitionId: defId,
      version: 2,
      files: withoutState,
      bundleHash: `stateless-${tag}`,
      sdkVersion: SDK_VERSION,
    })
    .run();

  // The instance runs v2 — the version with no `state.ts`.
  platform.db
    .update(goofInstances)
    .set({ pinnedVersion: 2 })
    .where(eq(goofInstances.id, instId))
    .run();

  return { defId, instId };
}

describe("state compatibility", () => {
  test("a running version with no state.ts: the panel and the route agree, and both say compatible", async () => {
    const { defId, instId } = await seedStatelessRunner("a");

    const versions = listVersions(platform.db, defId, 2);
    const byVersion = new Map(versions.map((v) => [v.version, v]));

    assert.equal(
      byVersion.get(2)?.stateCompatibleWithPinned,
      true,
      "the panel: the running version has no state to conflict with"
    );
    assert.equal(
      byVersion.get(1)?.stateCompatibleWithPinned,
      true,
      "the panel: the running version has no state to conflict with"
    );
    assert.equal(
      platform.manager.stateCompatible(instId, defId, 1),
      true,
      "the route agrees with the panel: there is no state to conflict with"
    );
    assert.equal(platform.manager.stateCompatible(instId, defId, 2), true, "and about itself");

    // The invariant, stated once: for every version the panel shows, the panel and the route
    // answer the same question the same way.
    for (const v of versions) {
      assert.equal(
        platform.manager.stateCompatible(instId, defId, v.version),
        v.stateCompatibleWithPinned,
        `version ${v.version}: the panel and the route disagree`
      );
    }
  });

  test("a target version that does not exist is never compatible", async () => {
    const { defId, instId } = await seedStatelessRunner("b");

    assert.equal(
      platform.manager.stateCompatible(instId, defId, 99),
      false,
      "there is no version 99 to switch to"
    );

    const [pinned] = platform.db
      .select()
      .from(goofDefinitionVersions)
      .where(
        and(
          eq(goofDefinitionVersions.definitionId, defId),
          eq(goofDefinitionVersions.version, 2)
        )
      )
      .all();
    assert.equal(
      stateCompatibleWith(pinned, undefined),
      false,
      "the rule the panel applies says the same: a target that does not exist is not compatible"
    );
  });
});
