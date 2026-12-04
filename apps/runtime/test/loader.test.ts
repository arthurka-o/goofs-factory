import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { readBundle } from "./harness";
import { compileBundle, hashBundle } from "../src/goof/loader";

describe("the compiled-bundle cache", () => {
  let cacheRoot: string;

  before(async () => {
    cacheRoot = await mkdtemp(join(tmpdir(), "goofs-loader-"));
  });

  after(async () => {
    await rm(cacheRoot, { recursive: true, force: true });
  });

  /**
   * The cache is keyed by bundle hash, which covers the goof's own files and *nothing about
   * how the platform compiles them*. Adding the `capabilities` export to the synthesized entry
   * silently reused every existing artifact, and the failure was near-invisible: a stale
   * artifact has no such export, `?? []` reads that as a valid declaration meaning "reaches
   * for nothing", and a correctly-declared goof then warns about everything it does.
   *
   * So the artifact path must carry a fingerprint of the compiler alongside the bundle hash.
   * Flattening it back to `cacheRoot/<hash>` reintroduces that whole class of bug.
   */
  test("artifacts are addressed by compiler fingerprint as well as bundle hash", async () => {
    const files = await readBundle("bingo");
    const compiled = await compileBundle(files, { cacheRoot });

    assert.equal(compiled.bundleHash, hashBundle(files));

    const outDir = dirname(compiled.viewChunkPath!);
    assert.equal(basename(outDir), compiled.bundleHash, "the leaf is still the bundle hash");

    const fingerprint = basename(dirname(outDir));
    assert.notEqual(
      fingerprint,
      basename(cacheRoot),
      "a compiler fingerprint segment must sit between the cache root and the bundle hash"
    );
    assert.match(fingerprint, /^[0-9a-f]+$/);
  });

  test("a second compile of identical files reuses the same artifact", async () => {
    const files = await readBundle("bingo");
    const first = await compileBundle(files, { cacheRoot });
    const second = await compileBundle(files, { cacheRoot });

    assert.equal(first.bundleHash, second.bundleHash);
    assert.equal(first.viewChunkPath, second.viewChunkPath);
  });

  /** What the staleness bug actually cost: the declaration silently reading as empty. */
  test("a compiled bundle carries the declaration its capabilities.ts exports", async () => {
    const bingo = await compileBundle(await readBundle("bingo"), { cacheRoot });
    const spotlight = await compileBundle(await readBundle("spotlight"), { cacheRoot });

    assert.deepEqual(bingo.capabilities, []);
    assert.deepEqual([...spotlight.capabilities].sort(), ["audio", "chat:read", "pool", "tts"]);
  });

  /**
   * A cache hit that only looks for `logic.mjs` hands back a `viewChunkPath` for a chunk that
   * is not there, and the overlay host then fails to load a goof the platform says is compiled.
   */
  test("a cached artifact that lost its view chunk is rebuilt", async () => {
    const files = await readBundle("bingo");
    const first = await compileBundle(files, { cacheRoot });
    await rm(first.viewChunkPath!, { force: true });

    const second = await compileBundle(files, { cacheRoot });
    assert.ok(existsSync(second.viewChunkPath!), "the chunk the cache claims to hold must exist");
  });

  /** "Declared nothing" and "said nothing" are different things, and only one of them is a bundle. */
  test("a bundle that says nothing about its capabilities does not load as one that declared nothing", async () => {
    const files = await readBundle("bingo");
    files["capabilities.ts"] = "export default [];\n";

    await assert.rejects(() => compileBundle(files, { cacheRoot }));
  });
});
