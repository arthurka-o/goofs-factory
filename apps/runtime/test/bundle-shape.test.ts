import assert from "node:assert/strict";
import { test } from "node:test";
import { checkBundleShape, type GoofBundleFiles } from "@goofs/goof-sdk";

/** The four required files, present and empty, plus whatever a case is about. */
function shape(extra: GoofBundleFiles = {}) {
  return checkBundleShape({
    "state.ts": "",
    "controls.ts": "",
    "logic.ts": "",
    "capabilities.ts": "",
    ...extra,
  });
}

test("a file name containing two dots is a file name, not a traversal", () => {
  assert.deepEqual(shape({ "notes..md": "", "a..b.ts": "" }), []);
});

test("a path that climbs out of the bundle is rejected", () => {
  assert.deepEqual(
    shape({ "../escape.ts": "", "nested/../../escape.ts": "" }).map((problem) => problem.file),
    ["../escape.ts", "nested/../../escape.ts"]
  );
});
