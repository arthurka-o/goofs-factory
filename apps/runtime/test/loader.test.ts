import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readBundle } from "./harness";
import { compileBundle, hashBundle } from "../src/goof/loader";

/**
 * The loader's own source, read as text.
 *
 * The view entry it synthesizes is a *string* — written to disk as `__view-entry.jsx` and
 * handed to esbuild — so this is the only place its text can be read from.
 */
const LOADER_SOURCE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "goof",
  "loader.ts",
);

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

/**
 * The view entry is a string the loader writes to disk and hands to esbuild, so nothing in
 * the toolchain ever reads it: no TypeScript compiler sees the import it names, and no
 * bundler resolves it until a goof builds a real view chunk, on a real stream.
 *
 * That leaves exactly one link between the platform and the overlay primitives — the
 * `installAudioBridge` import — invisible to every check we run. Rename or drop that
 * export in `packages/overlay-primitives` and `pn typecheck` stays green, the whole unit
 * suite stays green, and the failure lands on the overlay host at the worst possible
 * moment: every view chunk of every goof fails to load, live, with nothing in CI pointing
 * at it. Nothing is broken today; this is the tripwire for the next rename.
 *
 * So the coupling is pinned from both ends: the package must still export the bridge, and
 * the synthesized entry must still import and install it by that exact name. A rename on
 * either side fails here, and that is the intent — renaming the bridge is exactly the
 * moment somebody should be looking at what depends on it.
 */
describe("the view entry's coupling to the overlay primitives", () => {
  /**
   * The specifier is a variable on purpose.
   *
   * A literal import would pull the primitives package's `.tsx` sources into *this* app's
   * typecheck program, and this app compiles without a `jsx` flag or the DOM lib, so the
   * typecheck would fail on files that are not ours to fix. What this test is about is the
   * runtime shape of the package's public surface, and the runtime import is unaffected.
   */
  const OVERLAY_PRIMITIVES = "@goofs/overlay-primitives";

  test("the overlay primitives still export the audio bridge the view entry installs", async () => {
    const primitives = (await import(OVERLAY_PRIMITIVES)) as Record<string, unknown>;

    assert.equal(
      typeof primitives.installAudioBridge,
      "function",
      "@goofs/overlay-primitives must keep exporting installAudioBridge: the synthesized view entry imports it by name",
    );
  });

  test("the synthesized view entry still imports and installs the audio bridge", async () => {
    const source = await readFile(LOADER_SOURCE, "utf8");

    assert.ok(
      source.includes('import { installAudioBridge } from "@goofs/overlay-primitives"'),
      "VIEW_ENTRY_SOURCE must keep importing installAudioBridge from @goofs/overlay-primitives",
    );
    assert.ok(
      source.includes("installAudioBridge(options.audio)"),
      "VIEW_ENTRY_SOURCE must keep installing the bridge it is handed at mount",
    );
  });
});
