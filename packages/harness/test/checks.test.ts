import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { BUNDLE_CAPABILITIES, BUNDLE_TEST, type PlatformId } from "@goofs/goof-sdk";
import { createCheck } from "../src/checks";
import type { BundleFiles, Scenario } from "../src/ports";
import { registerIntegrations } from "../src/surface";
import { TWITCH_ABI } from "../../integrations/twitch/src/abi";

registerIntegrations([TWITCH_ABI]);

const check = createCheck();
const approved: Scenario[] = [{ text: "the counter starts at zero", outward: false }];

const bundle: BundleFiles = {
  "state.ts": `export interface State { count: number }
export const initialState: State = { count: 0 };`,
  "controls.ts": `import type { ControlDescriptor } from "@goofs/goof-sdk";
export const controls: ControlDescriptor[] = [{ id: "up", kind: "button", label: "Up" }];`,
  "capabilities.ts": `import type { GoofCapabilityManifest } from "@goofs/goof-sdk";
export const capabilities: GoofCapabilityManifest = [];`,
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

const declaring = (tokens: string) => ({
  ...bundle,
  "capabilities.ts": `import type { GoofCapabilityManifest } from "@goofs/goof-sdk";
export const capabilities: GoofCapabilityManifest = [${tokens}];`,
});

const message = (problems: { message: string }[]) => problems.map((problem) => problem.message).join(" | ");

test("the shape check gates the rest: a missing file is reported alone", () => {
  const { "state.ts": _state, ...missing } = bundle;
  const problems = check(missing, { scenarios: approved, platforms: [] });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /Missing required file state\.ts/);
});

test("a bundle that holds together is clean", () => {
  assert.deepEqual(check(bundle, { scenarios: approved, platforms: [] }), []);
});

test("a banned API and a type error come back in the same pass", () => {
  const bad = bundle["logic.ts"].replace(
    "export default function start",
    `const leak = fetch;\nconst wrong: number = "no";\nexport default function start`
  );
  const problems = check({ ...bundle, "logic.ts": bad }, { scenarios: approved, platforms: [] });
  assert.equal(problems.length, 2);
  assert.match(message(problems), /fetch.*not assignable to type 'number'/s);
});

test("tests are required once sentences were approved, and only then", () => {
  const { "logic.test.ts": _tests, ...untested } = bundle;
  const problems = check(untested, { scenarios: approved, platforms: [] });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].file, BUNDLE_TEST);
  assert.match(problems[0].message, /one case per sentence/);
  // A bundle with no tests is reported clean by the runner, which is indistinguishable from one whose
  // tests passed — tolerable while nothing had promised anything.
  assert.deepEqual(check(untested, { scenarios: [], platforms: [] }), []);
});

test("posting in the streamer's chat with no sentence saying so is a problem", () => {
  const sends = declaring(`"chat:read", "chat:send"`);
  const problems = check(sends, { scenarios: approved, platforms: [] });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].file, BUNDLE_CAPABILITIES);
  assert.match(problems[0].message, /no approved sentence says the goof posts/);
  const outward = [...approved, { text: "it says hello", outward: true }];
  assert.deepEqual(check(sends, { scenarios: outward, platforms: [] }), []);
  // Read out of the array literal: spotlight's manifest explains in a comment why it does not declare
  // `chat:send`, and a search over the whole file flagged the explanation as the thing it explains.
  const explains = declaring(`/* no chat:send: this goof only reads chat */ "chat:read"`);
  assert.deepEqual(check(explains, { scenarios: approved, platforms: [] }), []);
});

test("a capability token that typechecks but is not available is a problem", () => {
  const declares = (tokens: string, platforms: PlatformId[] = []) =>
    message(check(declaring(tokens), { scenarios: [], platforms }));
  assert.match(declares(`"twitch:polls"`), /reserved capability/);
  assert.match(declares(`"twitch:viewers"`), /did not pick Twitch/);
  assert.deepEqual(check(declaring(`"twitch:viewers"`), { scenarios: [], platforms: ["twitch"] }), []);
});

test("the goofs that ship in this repo pass, at the platform each one picked", () => {
  // A check asserted only against bundles written to exercise it will happily reject every real goof.
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "goofs");
  for (const [slug, platforms] of [["spotlight", []], ["bingo", []], ["soundboard", []], ["curtain", ["twitch"]]] as const) {
    const files: BundleFiles = {};
    for (const name of readdirSync(join(dir, slug))) {
      if (/\.(ts|tsx)$/.test(name)) files[name] = readFileSync(join(dir, slug, name), "utf8");
    }
    assert.deepEqual(check(files, { scenarios: [], platforms: [...platforms] }), [], slug);
  }
});
