import assert from "node:assert/strict";
import { test } from "node:test";
import { lintBundle } from "../src/lint";

/**
 * Each ban is asserted to actually fire. A rule set that silently matches nothing looks exactly like
 * a rule set that is working, which is the failure mode worth guarding against when the thing being
 * checked is generated code nobody reads.
 */
const messages = (path: string, source: string) =>
  lintBundle({ [path]: source })
    .map((problem) => problem.message)
    .join(" | ");

test("a second door to the outside world is banned", () => {
  assert.match(messages("logic.ts", `const r = await fetch("https://x.com");`), /fetch/);
  assert.match(messages("logic.ts", `const x = new XMLHttpRequest();`), /XMLHttpRequest/);
  for (const mod of ["node:fs", "fs", "node:child_process", "node:http", "https", "net"]) {
    assert.match(messages("logic.ts", `import x from "${mod}";`), /filesystem\/process access is banned/, mod);
  }
  // `process.env` is the one that matters: the runtime's own environment holds real vendor
  // credentials, and publishing one into state exfiltrates it without a single network call.
  assert.match(messages("logic.ts", `const k = process.env.AZURE_TTS_KEY;`), /process is banned/);
  assert.match(messages("view.tsx", `const k = process.env.HOME;`), /process is banned/);
  assert.match(messages("logic.ts", `const m = await import("node:fs");`), /Dynamic import/);
  assert.match(messages("logic.ts", `const m = require("node:fs");`), /require\(\)/);
});

test("ambient randomness and clock reads are banned, the platform's own sources are not", () => {
  assert.match(messages("logic.ts", `const x = Math.random();`), /Math\.random is banned/);
  assert.match(messages("logic.ts", `const t = Date.now();`), /Date\.now is banned/);
  assert.match(messages("logic.ts", `const d = new Date();`), /ambient clock/);
  assert.match(messages("logic.ts", `const t = performance.now();`), /performance\.now/);
  assert.match(messages("logic.ts", `crypto.getRandomValues(new Uint8Array(4));`), /getRandomValues/);

  // Formatting a time the goof was handed reads no clock, so the argument-taking form stays legal.
  const sanctioned = `export default function start(goof) {
    const pick = Math.floor(goof.random() * 10);
    const at = new Date(goof.now()).toISOString();
    return () => [pick, at];
  }`;
  assert.deepEqual(lintBundle({ "logic.ts": sanctioned }), []);
});

test("a view gets the extra bans and keeps the universal ones", () => {
  const view = (body: string) => messages("view.tsx", `export default () => { ${body} };`);
  assert.match(view(`return <div dangerouslySetInnerHTML={{__html: x}} />;`), /dangerouslySetInnerHTML is banned/);
  assert.match(view(`document.body.innerHTML = "x"; return null;`), /Direct DOM access/);
  assert.match(view(`window.location.href = "x"; return null;`), /Direct window access/);
  assert.match(view(`return <div>{Math.random()}</div>;`), /Math\.random is banned/);
  // Overriding one rule for views once dropped the rest of the record, leaving the one
  // attacker-facing file free to call fetch.
  assert.match(messages("view.tsx", `const r = fetch("https://x.com");`), /fetch/);
  // Only `view.tsx` is a view: no other bundle file is handed a component to render.
  assert.deepEqual(lintBundle({ "logic.ts": `export default function start() { document.title = "x"; }` }), []);
});

test("a problem names the file and the line, which is what makes the feedback actionable", () => {
  const problems = lintBundle({
    "state.ts": `export const initialState = { n: 0 };`,
    "logic.ts": `\nconst m = require("node:fs");`,
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].file, "logic.ts");
  assert.equal(problems[0].line, 2);
});

test("capabilities are handed in, never imported", () => {
  // The ban list's message has always said "only static imports from the goof SDK are
  // allowed". Nothing checked it, so a bundle could import the platform directly and reach
  // around the context object — the exact thing the message claims to prevent.
  assert.match(messages("logic.ts", `import { zod } from "zod";`), /data literal, not a schema object/);
  assert.match(
    messages("logic.ts", `import { tts } from "@goofs/platform-primitives";`),
    /capabilities are handed in, never imported/,
  );
  assert.match(
    messages("logic.ts", `import { db } from "@goofs/db";`),
    /capabilities are handed in, never imported/,
  );
  assert.match(
    messages("view.tsx", `export { x } from "@goofs/platform-primitives";`),
    /capabilities are handed in, never imported/,
  );

  // The two packages a bundle may use, and its own files, are untouched.
  assert.deepEqual(
    lintBundle({
      "logic.ts": `import type { GoofContext } from "@goofs/goof-sdk";
import type { State } from "./state";
import { tts } from "@goofs/overlay-primitives";
export default function start(goof: GoofContext<State>) { return null; }`,
    }),
    [],
  );
});

