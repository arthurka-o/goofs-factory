import { test } from "node:test";
import assert from "node:assert/strict";
import { replaceUnique } from "../src/edit";

const FILE = `import { GoofContext } from "@goofs/goof-sdk";

export default function start(goof: GoofContext<State>) {
  let pending: ReturnType<typeof setTimeout> | null = null;

  goof.controls.on("show", () => {
    pending = setTimeout(() => {
      pending = null;
      void goof.state.publish({ imageUrl: null });
    }, FLASH_MS);
  });
}
`;

/** The edit as applied, failing the test with the refusal the model would have read. */
function applied(source: string, oldText: string, newText: string) {
  const result = replaceUnique(source, oldText, newText);
  assert.ok(result.ok, result.ok ? "" : result.reason);
  return result;
}

function refused(source: string, oldText: string, newText: string): string {
  const result = replaceUnique(source, oldText, newText);
  assert.equal(result.ok, false);
  return result.ok ? "" : result.reason;
}

test("an exact match is replaced, whole lines or inside one", () => {
  assert.match(applied(FILE, "}, FLASH_MS);", "}, 5_000);").text, /}, 5_000\);/);
  assert.match(applied(FILE, "let pending:", "let pending: unknown").text, /let pending: unknown/);
  assert.equal(applied(FILE, "}, FLASH_MS);", "}, 5_000);").linesChanged, 1);
});

test("a stray newline the model carried with the old text is not a reason to fail", () => {
  // "\n}, FLASH_MS);" is not in the file — the line is indented — but "}, FLASH_MS);" is.
  const result = applied(FILE, "\n}, FLASH_MS);", "}, 5_000);");
  assert.match(result.text, /}, 5_000\);/);
  assert.doesNotMatch(result.text, /FLASH_MS/);
});

test("indentation on a continuation line is not a reason to fail", () => {
  // Six spaces in the file, four in the old text — the difference a round hits constantly.
  const result = applied(FILE, "pending = null;\n    void goof.state", "pending = null;\n    void goof.say");
  assert.match(result.text, /void goof\.say\.publish\(\{ imageUrl: null \}\);/);
});

test("a needle that stops mid-line leaves the rest of that line alone", () => {
  const result = applied("const a = 1;\n  const b = compute(2);\n", "const a = 1;\nconst b", "const a = 2;\n  const b");
  assert.equal(result.text, "const a = 2;\n  const b = compute(2);\n");
});

test("a match that is not unique is refused, and told apart from a miss", () => {
  const source = "doThing();\ndoThing();\n";
  const ambiguous = refused(source, "doThing();", "doOther();");
  const missing = refused(source, "doThing(1);", "doOther();");
  assert.notEqual(ambiguous, missing);
});

test("an edit that changes nothing is refused", () => {
  assert.equal(replaceUnique(FILE, "FLASH_MS", "FLASH_MS").ok, false);
  assert.equal(replaceUnique(FILE, "   \n  ", "something").ok, false);
});

test("an empty new text deletes the match", () => {
  assert.equal(applied("a();\nb();\n", "a();\n", "").text, "b();\n");
});
