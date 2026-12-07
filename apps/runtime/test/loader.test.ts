import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readBundle } from "./harness";
import { compileBundle } from "../src/goof/loader";

/** The view entry is synthesized as a string, written to disk as `__view-entry.jsx` and handed to esbuild, so the loader source is the only place its text can be read. */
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

  /** The artifact path must carry a compiler fingerprint alongside the bundle hash; flattening it to `cacheRoot/<hash>` reuses stale artifacts when the compiler changes. */
  test("artifacts are addressed by compiler fingerprint as well as bundle hash", async () => {
    const files = await readBundle("bingo");
    const compiled = await compileBundle(files, { cacheRoot });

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
 * The overlay primitives package must still export `installAudioBridge`, and the synthesized view entry must still import and install it by that exact name.
 * A rename on either side must fail here.
 */
describe("the view entry's coupling to the overlay primitives", () => {
  /** The specifier must stay a variable: a literal import pulls the primitives' `.tsx` sources into this app's typecheck program, which lacks a `jsx` flag and the DOM lib. */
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
