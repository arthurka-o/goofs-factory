import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import { createCheck } from "../src/checks";
import type { BundleFiles, Scenario } from "../src/ports";
import { registerDrivers } from "../src/surface";
import { TWITCH_DRIVER_INFO } from "../../integrations/twitch/src/driver";

registerDrivers([TWITCH_DRIVER_INFO]);

const check = createCheck();
const approved: Scenario[] = [{ text: "the counter starts at zero", outward: false }];

const bundle: BundleFiles = {
  "state.ts": `export interface State { count: number }
export const initialState: State = { count: 0 };`,
  "controls.ts": `import type { ControlDescriptor } from "@goofs/goof-sdk";
export const controls: ControlDescriptor[] = [{ id: "up", kind: "button", label: "Up" }];`,
  "logic.ts": `import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";
export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);
  goof.controls.on("up", () => void goof.state.publish({ count: goof.state.get().count + 1 }));
}`,
  "logic.test.ts": `import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";
export default [
  { name: "the counter starts at zero", async run(test) { test.assertEqual(test.state().count, 0); } },
] satisfies GoofTestCase<State>[];
`,
};

/** The bundle with one extra line in the start function: the call that acts in public. */
const calling = (body: string): BundleFiles => ({
  ...bundle,
  "logic.ts": bundle["logic.ts"].replace(
    "  goof.controls.declare(controls);",
    `  goof.controls.declare(controls);
${body}`
  ),
});

const message = (problems: { message: string }[]) => problems.map((problem) => problem.message).join(" | ");

test("the shape check gates the rest: a missing file is reported alone", () => {
  const { "state.ts": _state, ...missing } = bundle;
  const problems = check(missing, { scenarios: approved, picked: [] });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /Missing required file state\.ts/);
});

test("a bundle that holds together is clean", () => {
  assert.deepEqual(check(bundle, { scenarios: approved, picked: [] }), []);
});

test("a banned API and a type error come back in the same pass", () => {
  const bad = bundle["logic.ts"].replace(
    "export default function start",
    `const leak = fetch;\nconst wrong: number = "no";\nexport default function start`
  );
  const problems = check({ ...bundle, "logic.ts": bad }, { scenarios: approved, picked: [] });
  assert.equal(problems.length, 2);
  assert.match(message(problems), /fetch.*not assignable to type 'number'/s);
});

test("tests are required once sentences were approved, and only then", () => {
  const { "logic.test.ts": _tests, ...untested } = bundle;
  const problems = check(untested, { scenarios: approved, picked: [] });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].file, BUNDLE_TEST);
  assert.match(problems[0].message, /one case per sentence/);
  // A bundle with no tests is reported clean by the runner, which is indistinguishable from one whose
  // tests passed — tolerable while nothing had promised anything.
  assert.deepEqual(check(untested, { scenarios: [], picked: [] }), []);
});

test("posting in the streamer's chat with no sentence saying so is a problem", () => {
  const sends = calling("  void goof.chat.send(\"hi\");");
  const problems = check(sends, { scenarios: approved, picked: [] });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].file, "logic.ts");
  assert.equal(problems[0].line, 6);
  assert.match(problems[0].message, /no approved sentence says/);
  const outward = [...approved, { text: "it says hello", outward: true }];
  assert.deepEqual(check(sends, { scenarios: outward, picked: [] }), []);
});

test("a call through an alias is the same call", () => {
  const sends = calling("  const chat = goof.chat;\n  void chat.send(\"hi\");");
  const problems = check(sends, { scenarios: approved, picked: [] });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].file, "logic.ts");
  assert.equal(problems[0].line, 7);
  assert.match(problems[0].message, /no approved sentence says/);
});

test("a bundle that only mentions the call in prose does not make it", () => {
  // The call is read off the program, so a comment naming it is not a call.
  const mentions = calling("  // this goof never calls goof.chat.send");
  assert.deepEqual(check(mentions, { scenarios: approved, picked: [] }), []);
});

test("a bundle whose context is not typed is reported, because nothing it calls can be seen", () => {
  const untyped: BundleFiles = {
    ...bundle,
    "logic.ts": `export default function start(goof: any) {
  void goof.chat.send("hi");
}`,
  };
  // An outward sentence would licence the call, so the report here is about the untyped context.
  const outward = [{ text: "it says hello", outward: true }];
  const problems = check(untyped, { scenarios: outward, picked: [] });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /must be typed as `GoofContext`/);
});

test("the goofs that ship in this repo pass, at the driver each one picked", () => {
  // A check asserted only against bundles written to exercise it will happily reject every real goof.
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "goofs");
  for (const [slug, picked] of [["spotlight", []], ["bingo", []], ["soundboard", []], ["curtain", ["twitch"]]] as const) {
    const files: BundleFiles = {};
    for (const name of readdirSync(join(dir, slug))) {
      if (/\.(ts|tsx)$/.test(name)) files[name] = readFileSync(join(dir, slug, name), "utf8");
    }
    assert.deepEqual(check(files, { scenarios: [], picked: [...picked] }), [], slug);
  }
});
