import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  formatExample,
  formatFiles,
  formatProblemList,
  formatScenarios,
  renderPrompt,
  type PromptName,
  type PromptSlots,
} from "../src/prompts";

const dir = (name: string): string => fileURLToPath(new URL(`../${name}/`, import.meta.url));
const names = readdirSync(dir("prompts")).map((file) => file.replace(/\.md$/, "") as PromptName);

const slots: PromptSlots = {
  surface: "// surface",
  testing_surface: "interface GoofTest {}",
  capabilities: "chat:read\nchat:send",
  controls: "button\ntext",
  platforms: "This goof targets Twitch.",
  example: 'Asked for: "a counter"\n\n```ts\n// logic.ts\nexport default () => {};\n```',
  description: "count the viewers",
  scenarios: "0. A viewer is picked.",
  tests: "export default [];",
  files: "```ts\n// state.ts\nexport const initialState = {};\n```",
  problems: "- logic.ts:3: boom",
  missing: "- A viewer is picked.",
  feedback: "make it louder",
  reply: "Added a louder button.",
};

test("every prompt file renders with every slot, and leaves no placeholder", () => {
  for (const name of names) {
    assert.doesNotMatch(renderPrompt(name, slots), /\{\{/, name);
  }
});

test("a prompt throws when it names a slot it was not given, and ignores the slots it does not name", () => {
  for (const name of names) {
    const text = readFileSync(join(dir("prompts"), `${name}.md`), "utf8");
    for (const slot of Object.keys(slots) as (keyof PromptSlots)[]) {
      const { [slot]: _omitted, ...rest } = slots;
      if (text.includes(`{{${slot}}}`)) {
        assert.throws(() => renderPrompt(name, rest), new RegExp(slot), `${name} without ${slot}`);
      } else {
        assert.equal(renderPrompt(name, rest), renderPrompt(name, slots), `${name} without ${slot}`);
      }
    }
  }
});

test("the system prompt is byte-identical for the tests, bundle and patch stages", () => {
  const forStage = (over: Partial<PromptSlots>): string => renderPrompt("system-code", { ...slots, ...over });
  const tests = forStage({ scenarios: "0. one", tests: "export default [];" });
  const bundle = forStage({ scenarios: "0. two", tests: "export default [{}];" });
  const patch = forStage({ scenarios: "0. three", files: "```ts\n// view.tsx\n```", feedback: "louder" });
  assert.equal(tests, bundle);
  assert.equal(bundle, patch);
  assert.ok(tests.includes(slots.surface));
});

test("sentences are numbered from zero and marked for what they are", () => {
  const scenarios = [
    { text: "The board clears on Reset", outward: false },
    { text: "The winner is announced in chat", outward: true },
  ];
  assert.equal(
    formatScenarios(scenarios),
    "0. The board clears on Reset\n1. The winner is announced in chat  ← posts as the streamer"
  );
  assert.equal(
    formatScenarios(scenarios, [0]),
    "0. The board clears on Reset  ← judge this one\n1. The winner is announced in chat  ← posts as the streamer"
  );
  assert.equal(formatScenarios([]), "");
});

test("files are fenced, labelled and in a stable order; the example and the problems carry their own framing", () => {
  const files = { "view.tsx": "export default () => null;", "state.ts": "export const initialState = {};\n" };
  assert.equal(
    formatFiles(files),
    "```ts\n// state.ts\nexport const initialState = {};\n```\n\n```ts\n// view.tsx\nexport default () => null;\n```"
  );
  assert.equal(formatExample({ description: "a counter", files }), `Asked for: "a counter"\n\n${formatFiles(files)}`);
  const many = Array.from({ length: 30 }, (_, i) => ({ file: "logic.ts", line: i + 1, message: `e${i}` }));
  assert.equal(formatProblemList(many).split("\n").length, 26);
  assert.equal(formatProblemList([{ file: "logic.ts", line: 3, message: "boom" }]), "- logic.ts:3: boom");
  assert.equal(formatProblemList([]), "");
});

test("no prompt prose is left in TypeScript: no literal over 400 characters, tool descriptions aside", () => {
  const offenders: string[] = [];
  for (const file of readdirSync(dir("src")).filter((name) => name.endsWith(".ts"))) {
    const source = readFileSync(join(dir("src"), file), "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
    const visit = (node: ts.Node): void => {
      const long = (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && node.getText(ast).length > 400;
      if (long && !isExempt(node)) {
        offenders.push(`${file}: ${node.getText(ast).slice(0, 60)}…`);
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  assert.deepEqual(offenders, []);
});

/**
 * Two long literals that are not prompt prose: a `description` beside an `inputSchema`, which is a
 * tool telling the model what it is for, and the synthetic module the in-memory compiler checks a
 * bundle against, which is a compiler fixture.
 */
function isExempt(node: ts.Node): boolean {
  if (node.getText().startsWith("`import type {")) return true;
  const property = node.parent;
  if (!ts.isPropertyAssignment(property) || property.name.getText() !== "description") return false;
  const object = property.parent;
  return ts.isObjectLiteralExpression(object) && object.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === "inputSchema");
}
