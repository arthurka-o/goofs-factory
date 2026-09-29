import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  EditError,
  EDITABLE_BUNDLE_FILES,
  isDisproportionateMatch,
  isEditableBundleFile,
  parseCheck,
  replaceInFile,
  startEditSession,
} from "../src/replace";

/**
 * The matcher.
 *
 * Every case here is a way a fuzzy edit can be wrong *and still produce a file*. Nothing here
 * throws a type error: a mangled bundle is well-formed, which is exactly why the parse check
 * exists and why the guard is the part worth being strict about.
 */

const FILE = `
import { GoofContext } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function start(goof: GoofContext<State>) {
  let pending: ReturnType<typeof setTimeout> | null = null;

  const clearPending = () => {
    if (pending !== null) {
      clearTimeout(pending);
      pending = null;
    }
  };

  goof.controls.on("show", () => {
    clearPending();
    pending = setTimeout(() => {
      pending = null;
      void goof.state.publish({ imageUrl: null });
    }, FLASH_MS);
  });

  return clearPending;
}
`;

describe("replaceInFile — the exact tier", () => {
  test("replaces a literal block", () => {
    const out = replaceInFile(FILE, "}, FLASH_MS);", "}, 5_000);");
    assert.ok(out.includes("}, 5_000);"));
    assert.ok(!out.includes("FLASH_MS);"));
  });

  test("replaces inside a line, not only whole lines", () => {
    const out = replaceInFile(FILE, "let pending:", "let pending: unknown");
    assert.ok(out.includes("let pending: unknown"));
  });

  test("replaceAll changes every occurrence, and only with the flag", () => {
    const src = "a(); b(); a();";
    assert.equal(replaceInFile(src, "a()", "z()", { replaceAll: true }), "z(); b(); z();");
    // Without the flag an ambiguous string is an error, never a silent "first one wins".
    assert.throws(() => replaceInFile(src, "a()", "z()"), /more lines|Found|Could not find/);
  });
});

describe("replaceInFile — the guard", () => {
  test("a one-line oldString cannot swallow the file", () => {
    // The failure this exists for. A model that meant one line, matched forty, and the edit
    // deletes the goof. `isDisproportionateMatch` is opencode's, and it is what makes the
    // looser tiers safe to ship at all.
    const long = "line one\nline two\nline three\nline four\nline five\nline six";
    assert.equal(isDisproportionateMatch(long, "line one"), true);
    assert.equal(isDisproportionateMatch("line one", "line one"), false);
  });

  test("a single-line match is never disproportionate, however long", () => {
    // The old rule's own escape hatch: a one-line needle that matches one enormous line is
    // still the thing they asked for.
    assert.equal(isDisproportionateMatch("x".repeat(3000), "y".repeat(10)), false);
  });

  test("a single-line oldString cannot match across a line break", () => {
    // The bug this caught: the whitespace tier used `\s+`, and `\s` includes newlines, so a
    // one-line oldString could match a three-line span. A model asking to change one line
    // and the edit landing on three is the failure the guard exists for, prevented at the
    // tier rather than caught after it.
    const src = "const a =\n  1;";
    assert.throws(() => replaceInFile(src, "const a = 1;", "const a = 2;"), EditError);
    assert.equal(replaceInFile(src, "const a =", "const b ="), "const b =\n  1;");
  });

  test("a guard that never fires is still a guard", () => {
    // Worth stating rather than discovering later: with this cascade nothing reaches the
    // disproportionate check, because no tier can produce a span longer than the needle.
    // It stays for the day a fifth tier is added.
    assert.equal(isDisproportionateMatch("a\nb\nc\nd", "a"), true);
  });
});

describe("replaceInFile — the fuzzy tiers", () => {
  test("a stray leading newline is not a reason to fail", () => {
    // `clearTimeout(pending)` is unique in the file. The first fixture I wrote for this used
    // `pending = null`, which occurs twice, and the test passed for the wrong reason — the
    // ambiguity path, not the newline path.
    const out = replaceInFile(FILE, "\n      clearTimeout(pending);", "      clearTimeout(pending, 0);");
    assert.ok(out.includes("clearTimeout(pending, 0);"));
  });

  test("indentation on a continuation line is not a reason to fail", () => {
    // The single most common transcription difference: the model indents four where the file
    // has two. Everything after tier 1 was guessing about *content* when the answer was
    // two spaces of indent.
    const out = replaceInFile(FILE, "    pending = null;\n    void goof.state", "    pending = null;\n      void goof.state");
    assert.ok(out.includes("      void goof.state"));
  });

  test("inner spacing is not a reason to fail", () => {
    const src = "const total   =   count(items);";
    const out = replaceInFile(src, "const total = count(items);", "const total = count(items, 2);");
    assert.equal(out, "const total = count(items, 2);");
  });

  test("text that appears twice is an error, and says *which* error", () => {
    // The distinction matters because the remedy differs and the model only has the message.
    // "Not found" sends it back to re-read a file it already has; "not unique" sends it to
    // widen the text. Reporting the first when the truth is the second costs a round on a
    // loop that was never going to resolve.
    const src = "doThing();\ndoThing();\n";
    try {
      replaceInFile(src, "doThing();", "doOther();");
      assert.fail("should have thrown");
    } catch (err) {
      assert.ok(err instanceof EditError);
      assert.match((err as Error).message, /more than once/);
      assert.match((err as Error).message, /unique|replaceAll/);
      assert.doesNotMatch((err as Error).message, /Could not find/);
    }
  });

  test("replaceAll is the escape from ambiguity", () => {
    const src = "doThing();\ndoThing();\n";
    assert.equal(
      replaceInFile(src, "doThing();", "doOther();", { replaceAll: true }),
      "doOther();\ndoOther();\n"
    );
  });
});

describe("replaceInFile — refusals", () => {
  test("no-op is refused with the reason it is a no-op", () => {
    assert.throws(() => replaceInFile(FILE, "x", "x"), /identical/);
  });

  test("empty oldString is refused and points at the alternative", () => {
    assert.throws(() => replaceInFile(FILE, "  ", "  "), /identical|empty/);
    assert.throws(() => replaceInFile(FILE, "   \n  ", "something"), /empty/);
  });

  test("a miss quotes what it was looking for", () => {
    // The remedy is in the message, because the model's only move after an error is to
    // re-read or re-try and it will pick whichever the message suggests.
    assert.throws(() => replaceInFile(FILE, "not in the file at all", "x"), /Could not find/);
    try {
      replaceInFile(FILE, "not in the file at all", "x");
      assert.fail("should have thrown");
    } catch (err) {
      assert.ok((err as Error).message.includes("not in the file at all"));
      // Not-found and not-unique are different failures with different remedies, so the
      // not-found message must not tell the model to add context — that is the other one's
      // advice and it would send a round down the wrong path.
      assert.doesNotMatch((err as Error).message, /unique|more than once/);
    }
  });
});

describe("the test file is not editable", () => {
  test("it is not in the enum", () => {
    assert.ok(!EDITABLE_BUNDLE_FILES.includes("logic.test.ts" as never));
    assert.equal(isEditableBundleFile("logic.test.ts"), false);
  });

  test("every other bundle file is", () => {
    // The guarantee is structural: a round told its test is failing has no channel to
    // weaken it through, and now no channel to change it in place either.
    for (const file of ["logic.ts", "state.ts", "controls.ts", "capabilities.ts", "view.tsx"]) {
      assert.equal(isEditableBundleFile(file), true, file);
    }
  });
});

describe("the parse check", () => {
  test("a good file reports nothing", () => {
    assert.deepEqual(parseCheck("logic.ts", FILE), []);
  });

  test("a botched edit is caught, and says where", () => {
    const broken = FILE.replace("export default function start", "export default function startt (((");
    const problems = parseCheck("logic.ts", broken);
    assert.ok(problems.length > 0, "the damage a replacement does is structural, and this sees it");
    assert.ok(problems[0].startsWith("logic.ts:"));
  });

  test("a tsx file is parsed as tsx, not ts", () => {
    // Parsing JSX as TS gives errors on every element; a check that cries wolf on the view
    // file would be a check the model learns to ignore.
    const viewx = `export default function V({ state }: { state: { url: string | null } }) {
  if (!state.url) return null;
  return <img src={state.url} alt="" />;
}`;
    assert.deepEqual(parseCheck("view.tsx", viewx), []);
  });
});

describe("the working copy", () => {
  test("it is a copy, so a failed round's edits are discarded with the round", () => {
    const seed = { "logic.ts": FILE, "state.ts": "export interface State { a: number }" };
    const session = startEditSession(seed);
    session.files["logic.ts"] = replaceInFile(FILE, "FLASH_MS", "5_000");

    assert.ok(seed["logic.ts"].includes("FLASH_MS"), "the seed is untouched");
    assert.equal(session.edits, 0);
  });
});
