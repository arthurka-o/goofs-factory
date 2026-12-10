import assert from "node:assert/strict";
import { test } from "node:test";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import { publicCall, typecheckBundle, typecheckTestsFile } from "../src/typecheck";
import { TWITCH_DRIVER_INFO } from "../../integrations/twitch/src/driver";

/**
 * A small real bundle — the shape the platform assembles — and mutations of it, so each failure is
 * shown on a bundle that was passing a moment earlier.
 */
const bundle = {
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
  "view.tsx": `import { Anchor, Callout, Stage } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";
export default function View({ state }: GoofViewProps<State>) {
  return (
    <Stage>
      <Anchor at="bottom-center">
        <Callout label="Count" value={String(state.count)} />
      </Anchor>
    </Stage>
  );
}`,
  "logic.test.ts": `import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";
export default [
  { name: "the counter starts at zero", async run(test) { test.assertEqual(test.state().count, 0); } },
  { name: "pressing up counts", async run(test) { await test.press("up"); test.assertEqual(test.state().count, 1); } },
] satisfies GoofTestCase<State>[];
`,
};

const withLogic = (source: string) => ({ ...bundle, "logic.ts": source });
const message = (problems: { message: string }[]) => problems.map((problem) => problem.message).join(" | ");

test("a bundle the platform could assemble is clean, with or without an overlay", () => {
  assert.deepEqual(typecheckBundle(bundle, []).problems, []);
  const { "view.tsx": _view, ...headless } = bundle;
  assert.deepEqual(typecheckBundle(headless, []).problems, []);
});

test("a type error is reported in the file and at the line that has it", () => {
  const bad = bundle["logic.ts"].replace("count: goof.state.get().count + 1", `count: "one"`);
  const { problems } = typecheckBundle(withLogic(bad), []);
  assert.equal(problems.length, 1);
  assert.deepEqual([problems[0].file, problems[0].line], ["logic.ts", 6]);
  assert.match(problems[0].message, /Type 'string' is not assignable to type 'number'/);
});

test("a missing import is a problem, whether the module or only the name is missing", () => {
  const imported = (line: string) => message(typecheckBundle(withLogic(`${line}\n${bundle["logic.ts"]}`), []).problems);
  assert.match(imported(`import { nope } from "./state";`), /has no exported member 'nope'/);
  assert.match(imported(`import x from "./helpers";`), /Cannot find module '\.\/helpers'/);
});

test("view.tsx is typechecked against the state it renders", () => {
  const { problems } = typecheckBundle(
    { ...bundle, "view.tsx": bundle["view.tsx"].replace("state.count", "state.total") },
    []
  );
  assert.equal(problems.length, 1);
  assert.equal(problems[0].file, "view.tsx");
  assert.match(problems[0].message, /Property 'total' does not exist on type 'State'/);
});

test("no absolute path reaches the model, and a bundle that will not assemble is one problem", () => {
  // A `view.tsx` holding only a comment is a real answer a model gave, and the diagnostic for
  // it names the file by absolute path unless it is scrubbed.
  const { problems } = typecheckBundle({ ...bundle, "view.tsx": "// nothing to render\n" }, []);
  assert.equal(problems.length, 1);
  assert.deepEqual([problems[0].file, problems[0].line], ["", 0]);
  assert.match(problems[0].message, /File '\.\/view\.tsx' is not a module/);
  assert.ok(!/'\/[^']*'/.test(problems[0].message), `absolute path leaked: ${problems[0].message}`);
});

test("the call that acts in public is found, and it is the call that counts", () => {
  const sending = withLogic(`import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";
export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);
  void goof.chat.send("hi");
}`);
  const { problems, program } = typecheckBundle(sending, []);
  assert.deepEqual(problems, []);
  const call = publicCall(program, [TWITCH_DRIVER_INFO]);
  assert.ok(call !== null);
  assert.deepEqual([call.file, call.line], ["logic.ts", 6]);
  assert.match(call.message, /goof\.chat\.send/);
  assert.equal(publicCall(typecheckBundle(bundle, []).program, [TWITCH_DRIVER_INFO]), null);
});

const cases = (body: string) => `import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";
export default [{ name: "n", async run(test) { ${body} } }] satisfies GoofTestCase<State>[];
`;

test("a test file on its own is held to the SDK surface, and to nothing it cannot see", () => {
  // The state does not exist yet, so every read through it is `any` and the file compiles.
  assert.deepEqual(typecheckTestsFile(cases(`test.assertEqual(test.state().count, 0);`), []), []);

  // A method invented on the handle is the shape that motivated this: no later round may open the file.
  const invented = typecheckTestsFile(cases(`await test.restart();`), []);
  assert.equal(invented.length, 1);
  assert.equal(invented[0].file, BUNDLE_TEST);
  assert.ok(invented[0].line > 0, "with a line to go to");
  assert.match(invented[0].message, /'restart' does not exist/);
});

test("a Twitch step needs the driver, and the default export has to be a list of cases", () => {
  const step = `import type { GoofTestCase } from "@goofs/goof-sdk";
export default [{ name: "n", async run(t) { await t.setViewers(5); } }] as GoofTestCase<unknown>[];`;
  assert.match(message(typecheckTestsFile(step, [])), /'setViewers' does not exist/);
  assert.deepEqual(typecheckTestsFile(step.replace("unknown>[]", `unknown, "twitch">[]`), ["twitch"]), []);

  // A diagnostic against the synthesized contract is a statement about the file the model wrote, at no
  // line: the line would point into scaffolding it has never seen.
  const notCases = typecheckTestsFile(`export default { name: "x" };`, []);
  assert.equal(notCases.length, 1);
  assert.deepEqual([notCases[0].file, notCases[0].line], [BUNDLE_TEST, 0]);
  assert.match(notCases[0].message, /is missing the following properties from type 'GoofTestCase/);
});
