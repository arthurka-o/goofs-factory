import { test } from "node:test";
import assert from "node:assert/strict";
import { BUNDLE_ENTRY, BUNDLE_STATE, BUNDLE_TEST } from "@goofs/goof-sdk";
import { createWorkspace, type WorkspaceInput } from "../src/tools";

const FILES = {
  [BUNDLE_STATE]: "export interface State {\n  count: number;\n  total: number;\n}\n",
  [BUNDLE_ENTRY]: "export default function start() {\n  return 1;\n}\n",
  [BUNDLE_TEST]: "export const cases = [];\n",
};

function workspace(over: Partial<WorkspaceInput> = {}) {
  const input: WorkspaceInput = {
    files: { ...FILES },
    check: () => [],
    runTests: async () => [],
    scenarios: [{ text: "The counter starts at zero", outward: false }],
    platforms: ["twitch"],
    testsEditable: false,
    signal: new AbortController().signal,
    ...over,
  };
  const ws = createWorkspace(input);
  const call = (name: string, args: unknown = {}) => {
    const tool = ws.tools.find((candidate) => candidate.name === name);
    assert.ok(tool, `no tool called ${name}`);
    return tool.execute(args);
  };
  return { ws, call };
}

test("read_file gives the file back, and write_file replaces it", async () => {
  const { ws, call } = workspace();
  assert.equal(await call("read_file", { path: BUNDLE_STATE }), FILES[BUNDLE_STATE]);

  await call("write_file", { path: BUNDLE_ENTRY, contents: "export default 2;\n" });
  assert.equal(ws.files[BUNDLE_ENTRY], "export default 2;\n");
  assert.equal(ws.changed, true);
});

test("a write that breaks the syntax is reported where it is, and the file stays written", async () => {
  const { ws, call } = workspace();
  const result = await call("write_file", { path: BUNDLE_ENTRY, contents: "export default function ( {\n" });
  assert.match(result, /logic\.ts:\d+:/);
  assert.equal(ws.files[BUNDLE_ENTRY], "export default function ( {\n");
});

test("edit_file changes one place, and hands the whole file back when it changed a lot", async () => {
  const { ws, call } = workspace();
  const small = await call("edit_file", { path: BUNDLE_ENTRY, oldText: "return 1;", newText: "return 2;" });
  assert.equal(ws.files[BUNDLE_ENTRY], "export default function start() {\n  return 2;\n}\n");
  assert.doesNotMatch(small, /return 2;/);

  const long = `${Array.from({ length: 12 }, (_, i) => `const line${i} = ${i};`).join("\n")}\n`;
  const big = workspace({ files: { ...FILES, [BUNDLE_ENTRY]: long } });
  const echoed = await big.call("edit_file", { path: BUNDLE_ENTRY, oldText: long, newText: "const line0 = 99;\n" });
  assert.match(echoed, /const line0 = 99;/);
  assert.equal(big.ws.files[BUNDLE_ENTRY], "const line0 = 99;\n");
});

test("an edit that cannot be placed is refused as text, and nothing changes", async () => {
  const { ws, call } = workspace();
  const result = await call("edit_file", { path: BUNDLE_STATE, oldText: ": number;", newText: ": bigint;" });
  assert.equal(result.length > 0, true);
  assert.equal(ws.files[BUNDLE_STATE], FILES[BUNDLE_STATE]);
  assert.equal(ws.changed, false);
});

test("the checks and the tests see what the tools wrote", async () => {
  const stale = [{ file: BUNDLE_ENTRY, line: 2, message: "stale" }];
  const { call } = workspace({
    check: (files) => (files[BUNDLE_ENTRY].includes("return 2;") ? [] : stale),
    runTests: async (files) => (files[BUNDLE_ENTRY].includes("return 2;") ? [] : stale),
  });

  assert.equal(await call("run_checks"), "logic.ts:2: stale");
  await call("edit_file", { path: BUNDLE_ENTRY, oldText: "return 1;", newText: "return 2;" });
  assert.equal(await call("run_checks"), "No problems.");
  assert.equal(await call("run_tests"), "Every test passed.");
});

test("logic.test.ts is editable only when the session says so", async () => {
  const repairing = workspace({ testsEditable: false });
  const refused = await repairing.call("write_file", { path: BUNDLE_TEST, contents: "export const cases = [1];\n" });
  assert.equal(repairing.ws.files[BUNDLE_TEST], FILES[BUNDLE_TEST]);
  assert.equal(repairing.ws.changed, false);
  // The refusal has to name what it may write, or the model has no way back.
  assert.match(refused, /state\.ts/);

  const chatting = workspace({ testsEditable: true });
  await chatting.call("write_file", { path: BUNDLE_TEST, contents: "export const cases = [1];\n" });
  assert.equal(chatting.ws.files[BUNDLE_TEST], "export const cases = [1];\n");
});

test("writing the same bytes back is not a change", async () => {
  const { ws, call } = workspace();
  await call("write_file", { path: BUNDLE_ENTRY, contents: FILES[BUNDLE_ENTRY] });
  assert.equal(ws.changed, false);

  await call("edit_file", { path: BUNDLE_ENTRY, oldText: "return 1;", newText: "return 2;" });
  assert.equal(ws.changed, true);

  await call("write_file", { path: BUNDLE_ENTRY, contents: FILES[BUNDLE_ENTRY] });
  assert.equal(ws.changed, false);
});

test("a bundle with no view can gain one", async () => {
  const { ws, call } = workspace();
  assert.match(await call("read_file", { path: "view.tsx" }), /no view\.tsx/);
  await call("write_file", { path: "view.tsx", contents: "export default () => null;\n" });
  assert.equal(ws.changed, true);
});

test("arguments that do not fit come back as text, not an exception", async () => {
  const { ws, call } = workspace();
  const result = await call("read_file", { path: "helpers.ts" });
  assert.match(result, /state\.ts/);
  assert.equal(ws.changed, false);
});
