import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { formatValidationProblems, validateBundle } from "../src/validate";

/**
 * The two hand-written bundles are the fixtures, which is the same argument the contract
 * harness runs on: a validator asserted only against bundles written to exercise it will
 * happily reject every real goof in the repo. These two are real, they are structurally
 * different from each other, and one of them is what M6 has to regenerate.
 *
 * Every rejection is asserted by *mutating* one of them, so each check is shown failing on a
 * bundle that was passing a moment earlier. A validator that silently matches nothing looks
 * exactly like one that works.
 */

const GOOFS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "goofs");

function readBundle(slug: string): GoofBundleFiles {
  const dir = join(GOOFS_DIR, slug);
  const files: GoofBundleFiles = {};
  for (const name of readdirSync(dir)) {
    if (/\.(ts|tsx)$/.test(name)) files[name] = readFileSync(join(dir, name), "utf8");
  }
  return files;
}

const spotlight = readBundle("spotlight");
const bingo = readBundle("bingo");

const messagesFor = (files: GoofBundleFiles) =>
  formatValidationProblems(validateBundle(files).problems).join(" | ");

describe("the bundles that exist today", () => {
  test("spotlight validates", () => {
    assert.deepEqual(validateBundle(spotlight).problems, []);
  });

  test("bingo validates", () => {
    assert.deepEqual(validateBundle(bingo).problems, []);
  });

  test("a goof with no overlay is not a broken goof", () => {
    const { "view.tsx": _view, ...headless } = spotlight;
    assert.deepEqual(validateBundle(headless).problems, []);
  });
});

describe("the shape gate", () => {
  test("a missing required file is reported alone, not buried in import errors", () => {
    const { "state.ts": _state, ...missing } = spotlight;
    const result = validateBundle(missing);
    assert.equal(result.ok, false);
    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0].message, /Missing required file state\.ts/);
  });
});

describe("what the platform loads out of a bundle", () => {
  test("a capability declaration that isn't there is caught, not read as 'nothing'", () => {
    const renamed = {
      ...spotlight,
      "capabilities.ts": spotlight["capabilities.ts"].replace(
        "export const capabilities",
        "export const caps"
      ),
    };
    assert.match(messagesFor(renamed), /has no exported member 'capabilities'/);
  });

  test("initial state that isn't there is caught", () => {
    const renamed = {
      ...spotlight,
      "state.ts": spotlight["state.ts"].replace("export const initialState", "export const start"),
    };
    assert.match(messagesFor(renamed), /has no exported member 'initialState'/);
  });

  test("controls that are not control descriptors are caught", () => {
    const loose = {
      ...spotlight,
      "controls.ts": `export const controls = [{ id: "go", kind: "buton", label: "Go" }];`,
    };
    assert.match(messagesFor(loose), /not assignable to type 'ControlDescriptor/);
  });
});

describe("cross-file coherence", () => {
  test("logic written against a different state than state.ts declares", () => {
    const divergent = {
      ...spotlight,
      "logic.ts": spotlight["logic.ts"].replace(
        `import type { State } from "./state";`,
        `interface State { somethingElse: string }`
      ),
    };
    assert.match(messagesFor(divergent), /not assignable to type 'GoofStart</);
  });

  test("a view reading a field the state does not have", () => {
    const wrong = {
      ...spotlight,
      "view.tsx": spotlight["view.tsx"].replace("state.lastSpoken", "state.lastSaid"),
    };
    assert.match(messagesFor(wrong), /Property 'lastSaid' does not exist on type 'State'/);
  });

  test("a view rendering some other goof's state", () => {
    const foreign = {
      ...spotlight,
      "view.tsx": spotlight["view.tsx"].replace(
        `import type { State } from "./state";`,
        `interface State { selected: null; imageUrl: null; lastSpoken: null; extra: number }`
      ),
    };
    assert.match(messagesFor(foreign), /ComponentType<GoofViewProps</);
  });
});

describe("what a bundle may reach for", () => {
  test("node globals do not exist in a bundle", () => {
    const nodey = {
      ...spotlight,
      "logic.ts": `const home = process.env.HOME;\n${spotlight["logic.ts"]}`,
    };
    assert.match(messagesFor(nodey), /Cannot find name 'process'/);
  });

  test("banned APIs are reported in the same pass as type errors", () => {
    const bad = {
      ...spotlight,
      "logic.ts": spotlight["logic.ts"].replace(
        "export default function start",
        `const wrong: number = "no";\nconst leak = fetch;\nexport default function start`
      ),
    };
    const messages = messagesFor(bad);
    assert.match(messages, /fetch/);
    assert.match(messages, /not assignable to type 'number'/);
  });
});

describe("what a repair round is shown", () => {
  test("problems carry a file and a line", () => {
    const wrong = {
      ...spotlight,
      "view.tsx": spotlight["view.tsx"].replace("state.lastSpoken", "state.lastSaid"),
    };
    assert.match(formatValidationProblems(validateBundle(wrong).problems)[0], /^view\.tsx:\d+: /);
  });

  test("no absolute path reaches the model", () => {
    // A `capabilities.ts` holding only a comment is a real answer a model gave, and the
    // diagnostic for it names the file by absolute path rather than through `import(...)`.
    const commentOnly = { ...spotlight, "capabilities.ts": "// nothing to declare\n" };
    const messages = messagesFor(commentOnly);

    assert.match(messages, /File '\.\/capabilities\.ts' is not a module/);
    assert.ok(!/'\/[^']*'/.test(messages), `absolute path leaked: ${messages}`);
  });

  test("a cascade is truncated rather than burying its own cause", () => {
    // One renamed field on the state, and every read of it downstream, in both files.
    const cascade = {
      ...spotlight,
      "state.ts": spotlight["state.ts"].replace(/selected/g, "chosen"),
    };
    const problems = validateBundle(cascade).problems;
    const lines = formatValidationProblems(problems, 3);
    assert.ok(problems.length > 3, "expected a cascade to assert against");
    assert.equal(lines.length, 4);
    assert.match(lines[3], /and \d+ more/);
  });
});
