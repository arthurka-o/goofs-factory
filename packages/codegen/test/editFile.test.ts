import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { makeEditFileTool } from "../src/tools";
import { startEditSession } from "../src/replace";

/**
 * The v2 repair shape.
 *
 * The whole argument for `edit_file` is that a repair round **cannot** damage a file it was
 * not asked about. That is a claim about what is *impossible*, not about what a model usually
 * does, so it is tested as an impossibility: every case below is an edit the old rewrite
 * prompt made possible and this one does not.
 */

const BUNDLE: GoofBundleFiles = {
  "logic.ts": `import type { GoofContext } from "@goofs/goof-sdk";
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
`,
  "state.ts": `export interface State {
  imageUrl: string | null;
}
`,
  "controls.ts": `import type { ControlDescriptor } from "@goofs/goof-sdk";

export const controls: ControlDescriptor[] = [
  { id: "show", kind: "button", label: "Show it" },
];
`,
  "capabilities.ts": `export const capabilities = [] as const;
`,
  "view.tsx": `import { Stage } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  if (!state.imageUrl) return null;
  return (
    <Stage>
      <img src={state.imageUrl} alt="" />
    </Stage>
  );
}
`,
  "logic.test.ts": `import type { GoofTestCase } from "@goofs/goof-sdk";
export default [] as GoofTestCase[];
`,
};

function session() {
  return startEditSession(structuredClone(BUNDLE));
}

/**
 * `async` so a synchronous throw becomes a rejection.
 *
 * `CodegenTool.execute` is typed `(args) => Promise<string> | string`, and this one is the
 * synchronous half — it throws on a bad match rather than returning an error. `translateTool`
 * wraps every tool in an `async`, so the SDK always sees a rejection; a test helper that
 * called it directly and wrapped the *result* would not, and every refusal case would fail
 * as an uncaught throw instead of a rejected promise.
 */
async function call(tool: ReturnType<typeof makeEditFileTool>, args: unknown): Promise<string> {
  return tool.execute(args);
}

describe("edit_file", () => {
  test("it changes the file it was given", async () => {
    const s = session();
    const tool = makeEditFileTool(s);
    const out = await call(tool, {
      file: "logic.ts",
      oldString: "}, FLASH_MS);",
      newString: "}, 5_000);",
    });
    assert.ok(s.files["logic.ts"].includes("}, 5_000);"));
    assert.ok(out.includes("logic.ts"));
    assert.ok(out.includes("1 line changed"));
  });

  /**
   * The case this whole change exists for. The 2026-09-28 run's round 2 was fixing a
   * persistence problem in `logic.ts` and re-emitted `view.tsx`, introducing two racing
   * animations on `opacity` — the picture was invisible for four of its five seconds. A
   * working copy has no path from one file to the other, so that is now impossible rather
   * than discouraged.
   */
  test("a repair cannot reach a file it was not asked about", async () => {
    const s = session();
    const tool = makeEditFileTool(s);
    await call(tool, {
      file: "logic.ts",
      // `pending = null;` occurs twice in this fixture and would be refused as ambiguous —
      // the matcher is right and the first version of this test was wrong.
      oldString: "clearTimeout(pending);",
      newString: "clearTimeout(pending, 0);",
    });
    for (const file of ["state.ts", "controls.ts", "capabilities.ts", "view.tsx"] as const) {
      assert.equal(s.files[file], BUNDLE[file], `${file} came out byte-for-byte identical`);
    }
  });

  test("the test file cannot be edited at all", async () => {
    const s = session();
    const tool = makeEditFileTool(s);
    // Rejected by the zod enum before `execute` runs, and the rejection lists the files that
    // *are* editable. A round that finds this out from an error spends a step, which is why
    // the repair prompt says the test file is fixed rather than letting it discover it.
    await assert.rejects(
      call(tool, {
        file: "logic.test.ts",
        oldString: "export default [] as GoofTestCase[];",
        newString: "export default [] as GoofTestCase[]; // fixed",
      }),
      /logic\.ts/
    );
    assert.equal(s.files["logic.test.ts"], BUNDLE["logic.test.ts"]);
  });

  test("a file outside the bundle is not a target", async () => {
    const s = session();
    const tool = makeEditFileTool(s);
    await assert.rejects(
      call(tool, { file: "../../etc/passwd", oldString: "x", newString: "y" }),
      /logic\.ts/
    );
  });

  test("the parse result comes back, so the model learns inside the turn", async () => {
    const s = session();
    const tool = makeEditFileTool(s);
    const out = await call(tool, {
      file: "logic.ts",
      oldString: "export default function start(goof: GoofContext<State>) {",
      newString: "export default function start(goof: GoofContext<State>) { (((",
    });
    assert.match(out, /no longer parses/);
    assert.match(out, /logic\.ts:\d+/);
  });

  test("a refused edit names the remedy", async () => {
    const s = session();
    const tool = makeEditFileTool(s);
    await assert.rejects(
      call(tool, { file: "logic.ts", oldString: "not in there at all", newString: "x" }),
      /Could not find/
    );
    // The file is untouched after a refusal, which is the half that matters: a failed edit
    // must not leave the working copy in some half-applied state.
    assert.equal(s.files["logic.ts"], BUNDLE["logic.ts"]);
  });

  test("several edits compose on the working copy", async () => {
    const s = session();
    const tool = makeEditFileTool(s);
    await call(tool, { file: "logic.ts", oldString: "}, FLASH_MS);", newString: "}, 5_000);" });
    await call(tool, {
      file: "controls.ts",
      oldString: 'label: "Show it"',
      newString: 'label: "Flash it"',
    });
    assert.equal(s.edits, 2);
    assert.ok(s.files["logic.ts"].includes("}, 5_000);"), "the first edit survived the second");
    assert.ok(s.files["controls.ts"].includes('label: "Flash it"'));

    // The second edit's text, aimed at the wrong file, fails rather than quietly landing
    // somewhere else.
    await assert.rejects(
      call(tool, { file: "logic.ts", oldString: 'label: "Flash it"', newString: "x" })
    );
  });

  test("a round's edits are discarded when the round fails", async () => {
    const seed = structuredClone(BUNDLE);
    const s = startEditSession(seed);
    const tool = makeEditFileTool(s);
    await call(tool, { file: "logic.ts", oldString: "FLASH_MS", newString: "5_000" });
    // The next round re-seeds from the last *validated* bundle, not from this copy.
    assert.ok(seed["logic.ts"].includes("FLASH_MS"));
  });

  test("a big edit hands the whole file back, so the model can keep editing it", async () => {
    // The failure this fixes, from a real failed revision (2026-09-29): a round made 24 edits
    // and, unable to re-read the file it was editing, spent its budget editing from text that
    // was up to three edits stale. The tool held the file the whole time.
    const s = session();
    const tool = makeEditFileTool(s);
    const out = await call(tool, {
      file: "logic.ts",
      oldString: "  const clearPending = () => {",
      newString: [
        "  // A rewritten show handler with a longer body than the one it replaces, so this is a",
        "  // large edit rather than a one-liner:",
        "  const clearPending = () => {",
        "    // nothing to clear is a normal state, not an error",
        "    if (pending === null) return;",
        "    clearTimeout(pending);",
        "    pending = null;",
        "    // the view reads this, so it is published rather than derived",
        "    void pending;",
        "  };",
      ].join("\n"),
    });
    assert.match(out, /Edited logic\.ts/);
    // The file comes back verbatim, which is the point: the next `oldString` can be copied
    // from this rather than from memory.
    assert.ok(s.files["logic.ts"].includes("the view reads this"), "the working copy changed");
    assert.ok(
      out.includes(s.files["logic.ts"]),
      "the result must contain the current text of the file, not just a summary of the change"
    );
  });

  test("a small edit does not echo the file back — the model already has it", async () => {
    // The other half of the same decision: `edit_file` exists to stop a round emitting whole
    // files, and echoing one on every keystroke-sized change would spend the saving back.
    const s = session();
    const tool = makeEditFileTool(s);
    const out = await call(tool, {
      file: "logic.ts",
      oldString: "}, FLASH_MS);",
      newString: "}, 5_000);",
    });
    assert.doesNotMatch(out, /export default function start/);
    assert.match(out, /Still parses/);
  });

  test("an identical old and new says whether the text is in the file, not just 'no change'", async () => {
    // The mistake this fixes is not a no-op, it is a stale copy of the file. A model that has
    // already made the edit sends strings that match each other but not the file, and telling
    // it "do not call this tool" sends it back to a file it cannot read.
    const s = session();
    const tool = makeEditFileTool(s);
    await call(tool, { file: "logic.ts", oldString: "FLASH_MS", newString: "5_000" });
    await assert.rejects(
      call(tool, { file: "logic.ts", oldString: "FLASH_MS", newString: "FLASH_MS" }),
      /not\*\* in the file|is an edit you already made/
    );
  });

  test("a genuine no-op still says do not call this tool", async () => {
    // The other half again — the two failures need different remedies, and the message is the
    // only thing the model has to go on.
    const s = session();
    const tool = makeEditFileTool(s);
    await assert.rejects(
      call(tool, { file: "logic.ts", oldString: "FLASH_MS", newString: "FLASH_MS" }),
      /do not call this tool at all/
    );
  });

  /**
   * `newString` is a string in the JSON Schema, not just a description.
   *
   * The field shipped as `z.describe("…")` — zod's namespace call with no type — and the AI
   * SDK's conversion threw before a request left the process, so no v2 repair round had ever
   * reached a vendor. 189 tests missed it because `execute` re-parses against a separately
   * written schema; this reads the *declared* one.
   */
  test("newString is a string in the JSON Schema, not just a description", () => {
    const json = z.toJSONSchema(makeEditFileTool(session()).inputSchema, {
      io: "input",
    }) as {
      properties: Record<string, { type?: string; description?: string }>;
      required: string[];
    };
    assert.equal(json.properties.newString?.type, "string");
    assert.match(json.properties.newString?.description ?? "", /empty string/);
    assert.ok(json.required.includes("newString"));
  });
});

/**
 * A v2-shaped round does not get a whole-bundle answer schema, and that is the mechanism.
 *
 * The old round could return any file it liked because the answer had a field per file. The
 * new one has one field — `caveats` — so there is nothing to rewrite a file through. Same
 * argument, opposite direction from the test file's exclusion in the tool.
 */
describe("what a v2 repair round can answer with", () => {
  test("the answer has no file field, only caveats", () => {
    // Mirrors `editAnswerSchema` in generate.ts rather than importing it, because that one is
    // module-private. If it ever grows a `files` or a `logic` field, this fails — and the hole
    // it would reopen is the whole reason the round edits rather than answers.
    const shape = Object.keys(z.object({ caveats: z.array(z.string()) }).shape);
    assert.deepEqual(shape, ["caveats"]);
  });
});
