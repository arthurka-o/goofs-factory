import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatProblems, lintBundle, lintGeneratedFile } from "../src/rules";

/**
 * Each ban is asserted to actually fire. A rule set that silently matches nothing looks
 * exactly like a rule set that is working, which is the failure mode worth guarding against
 * when the thing being checked is generated code we never read.
 */

const messagesFor = (path: string, source: string) =>
  lintGeneratedFile(path, source).map((p) => p.message).join(" | ");

describe("banned APIs in generated logic", () => {
  test("network egress is blocked", () => {
    assert.match(messagesFor("logic.ts", `const r = await fetch("https://x.com");`), /fetch/);
    assert.match(
      messagesFor("logic.ts", `const x = new XMLHttpRequest();`),
      /XMLHttpRequest/
    );
  });

  test("filesystem, process, and socket imports are blocked", () => {
    for (const mod of ["node:fs", "fs", "node:child_process", "node:http", "https", "net"]) {
      assert.match(
        messagesFor("logic.ts", `import x from "${mod}";`),
        /filesystem\/process access is banned/,
        `${mod} should be rejected`
      );
    }
  });

  test("dynamic import and require are blocked", () => {
    assert.match(messagesFor("logic.ts", `const m = await import("node:fs");`), /Dynamic import/);
    assert.match(messagesFor("logic.ts", `const m = require("node:fs");`), /require\(\)/);
  });

  test("a well-behaved goof passes clean", () => {
    const source = `
      import type { GoofContext } from "@goofs/goof-sdk";
      import type { State } from "./state";

      export default function start(goof: GoofContext<State>) {
        goof.controls.on("go", () => {
          void goof.state.publish({ count: goof.state.get().count + 1 });
        });
        goof.chat.onMessage(async (msg) => {
          await goof.tts.speak(msg.text, { as: "narrator", voice: "narrator" });
        });
      }
    `;
    assert.deepEqual(lintGeneratedFile("logic.ts", source), []);
  });
});

describe("extra bans in view code", () => {
  test("raw HTML injection is blocked", () => {
    assert.match(
      messagesFor("view.tsx", `export default () => <div dangerouslySetInnerHTML={{__html: x}} />;`),
      /dangerouslySetInnerHTML is banned/
    );
  });

  test("DOM escape hatches are blocked", () => {
    assert.match(
      messagesFor("view.tsx", `export default () => { document.body.innerHTML = "x"; return null; };`),
      /Direct DOM access/
    );
    assert.match(
      messagesFor("view.tsx", `export default () => { window.location.href = "x"; return null; };`),
      /Direct window access/
    );
  });

  test("the universal bans still apply to views", () => {
    assert.match(messagesFor("view.tsx", `const m = require("node:fs");`), /require\(\)/);
  });

  test("a view built from primitives passes clean", () => {
    const source = `
      import { Stage, Anchor, NameTag } from "@goofs/overlay-primitives";
      import type { GoofViewProps } from "@goofs/goof-sdk";
      import type { State } from "./state";

      export default function View({ state }: GoofViewProps<State>) {
        return (
          <Stage>
            <Anchor at="bottom-center">
              <NameTag name={state.name} />
            </Anchor>
          </Stage>
        );
      }
    `;
    assert.deepEqual(lintGeneratedFile("view.tsx", source), []);
  });

  /** JSX must parse in .tsx and the view rules must not be applied to logic.ts. */
  test("logic.ts does not get the view-only bans", () => {
    const source = `export default function start() { document.title = "x"; }`;
    assert.deepEqual(lintGeneratedFile("logic.ts", source), []);
  });
});

describe("feedback shape", () => {
  /** The repair loop feeds these back to the model, so the line number has to survive. */
  test("problems are reported as file:line: message across a whole bundle", () => {
    const problems = lintBundle({
      "state.ts": `export const initialState = { n: 0 };`,
      "logic.ts": `\nconst m = require("node:fs");`,
      "view.tsx": `export default () => <div dangerouslySetInnerHTML={{__html: ""}} />;`,
    });

    const formatted = formatProblems(problems);
    assert.equal(formatted.length, 2);
    assert.ok(formatted.some((f) => f.startsWith("logic.ts:2: ")));
    assert.ok(formatted.some((f) => f.startsWith("view.tsx:1: ")));
  });
});
