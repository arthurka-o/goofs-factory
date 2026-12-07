import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { themeToCssVars, defaultTheme } from "@goofs/overlay-primitives/tokens";
import { createTestPlatform, seededGoof, type TestPlatform } from "./harness";
import { BINGO, SOUNDBOARD, SPOTLIGHT } from "./contract-harness";

let dir: string;
let platform: TestPlatform;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-overlay-"));
  platform = await createTestPlatform(dir);
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

describe("M3 — the overlay host contract", () => {
  /** A chunk is renderable only if it exports `mount`; the loader synthesizes that export. */
  test("each goof compiles to a mountable view chunk, distinct per goof", async () => {
    const chunks = new Map<string, string>();

    for (const definitionId of [SPOTLIGHT, BINGO]) {
      const goof = seededGoof(platform, definitionId);
      await platform.manager.load(goof.instanceId);

      const path = platform.manager.viewChunkPath(goof.bundleHash);
      assert.ok(path, `${definitionId} produced no view chunk`);

      const source = await readFile(path, "utf8");
      assert.match(source, /as mount/, "the chunk must export mount()");
      chunks.set(definitionId, source);
    }

    assert.notEqual(
      chunks.get(SPOTLIGHT),
      chunks.get(BINGO),
      "two structurally different goofs must not compile to the same view"
    );
  });

  /** No `view.tsx` means no chunk is emitted; the host reports `hasView: false` rather than 404ing. */
  test("a goof with no view.tsx produces no chunk and says so on the snapshot", async () => {
    const goof = seededGoof(platform, SOUNDBOARD);
    await platform.manager.load(goof.instanceId);

    assert.equal(
      platform.manager.viewChunkPath(goof.bundleHash),
      null,
      "no view.tsx, no chunk"
    );

    const snapshot = await platform.manager.snapshot(goof.instanceId);
    assert.equal(snapshot.hasView, false, "the host is told not to fetch a chunk");

    const spotlight = seededGoof(platform, SPOTLIGHT);
    await platform.manager.load(spotlight.instanceId);
    assert.equal(
      (await platform.manager.snapshot(spotlight.instanceId)).hasView,
      true,
      "and a goof that has one still reports it"
    );
  });

  test("a theme override changes one token and touches nothing else", async () => {
    const base = themeToCssVars();
    const themed = themeToCssVars({ "color-accent": "#00e5a0" });

    assert.equal(base["--goof-color-accent"], defaultTheme["color-accent"]);
    assert.equal(themed["--goof-color-accent"], "#00e5a0");

    const changed = Object.keys(themed).filter((key) => themed[key] !== base[key]);
    assert.deepEqual(changed, ["--goof-color-accent"]);

    // Every token is addressable, so nothing a view references can fall outside the theme.
    assert.equal(Object.keys(base).length, Object.keys(defaultTheme).length);
  });
});
