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

  test("reading the runtime's own process is blocked", () => {
    // `process.env` is the one that matters: the runtime loads real vendor credentials into
    // its environment, and publishing one into state exfiltrates it without any network call.
    assert.match(messagesFor("logic.ts", `const k = process.env.AZURE_TTS_KEY;`), /process is banned/);
    assert.match(messagesFor("logic.ts", `process.exit(0);`), /process is banned/);
    assert.match(messagesFor("view.tsx", `const k = process.env.HOME;`), /process is banned/);
  });

  test("dynamic import and require are blocked", () => {
    assert.match(messagesFor("logic.ts", `const m = await import("node:fs");`), /Dynamic import/);
    assert.match(messagesFor("logic.ts", `const m = require("node:fs");`), /require\(\)/);
  });

  test("ambient randomness and clock reads are blocked", () => {
    assert.match(messagesFor("logic.ts", `const x = Math.random();`), /Math\.random is banned/);
    assert.match(messagesFor("logic.ts", `const t = Date.now();`), /Date\.now is banned/);
    assert.match(messagesFor("logic.ts", `const d = new Date();`), /ambient clock/);
    assert.match(messagesFor("logic.ts", `const t = performance.now();`), /performance\.now/);
    assert.match(messagesFor("logic.ts", `const id = crypto.randomUUID();`), /randomUUID/);
    assert.match(
      messagesFor("logic.ts", `crypto.getRandomValues(new Uint8Array(4));`),
      /getRandomValues/
    );
  });

  /** Formatting a time the goof was handed reads no clock, so it stays legal. */
  test("new Date(goof.now()) is allowed", () => {
    assert.deepEqual(
      lintGeneratedFile("logic.ts", `const d = new Date(goof.now()).toISOString();`),
      []
    );
  });

  test("the sanctioned sources pass clean", () => {
    const source = `
      export default function start(goof) {
        const pick = Math.floor(goof.random() * 10);
        const at = goof.now();
        return () => [pick, at];
      }
    `;
    assert.deepEqual(lintGeneratedFile("logic.ts", source), []);
  });

  /**
   * A goof keeps what it knows across a restart. `start` re-runs on every boot, so a
   * `goof.state.publish` in its body — publishing `initialState` back, or empty arrays —
   * wipes the goof on load. The first web-screen generation did this from a scenario that
   * promised it; the prompt forbids the sentence now, this catches the code.
   */
  test("resetting state in the start body is blocked", () => {
    assert.match(
      messagesFor(
        "logic.ts",
        `import { initialState } from "./state";
         export default function start(goof) {
           goof.state.publish(initialState);
           goof.controls.on("go", () => { void goof.state.publish({ n: 1 }); });
         }`
      ),
      /runs on every restart and resets the goof/
    );
  });

  test("resetting via a top-level helper is blocked", () => {
    assert.match(
      messagesFor(
        "logic.ts",
        `export default function start(goof) {
           function wipe() { void goof.state.publish({ entries: [] }); }
           wipe();
         }`
      ),
      /runs on every restart and resets the goof/
    );
  });

  test("publishing from a handler is fine", () => {
    const source = `
      export default function start(goof) {
        goof.controls.declare([]);
        goof.controls.on("reset", () => { void goof.state.publish({ entries: [] }); });
        goof.chat.onMessage(async (msg) => {
          await goof.state.publish({ last: msg.text });
        });
      }
    `;
    assert.deepEqual(lintGeneratedFile("logic.ts", source), []);
  });

  /**
   * One reaction, several triggers: a named handler passed by reference to `onChange` and two
   * `controls.on` calls is reactive, same as if it were inlined three times. `curtain` is the
   * shape — a threshold compared against a live viewer count.
   */
  test("a named handler passed by reference to subscriptions is fine", () => {
    const source = `
      export default function start(goof) {
        goof.controls.declare([]);
        const evaluate = () => {
          void goof.state.publish({ covered: goof.twitch.viewers.current() >= 5 });
        };
        goof.twitch.viewers.onChange(evaluate);
        goof.controls.on("threshold", evaluate);
        goof.controls.on("direction", evaluate);
      }
    `;
    assert.deepEqual(lintGeneratedFile("logic.ts", source), []);
  });

  test("a named helper that is only called at load time is still blocked", () => {
    assert.match(
      messagesFor(
        "logic.ts",
        `export default function start(goof) {
           const wipe = () => { void goof.state.publish({ entries: [] }); };
           wipe();
         }`
      ),
      /runs on every restart and resets the goof/
    );
  });

  /** The check is entry-only: no other bundle file is handed a `goof`. */
  test("no-reset-on-start does not run outside logic.ts", () => {
    assert.deepEqual(
      lintGeneratedFile("state.ts", `goof.state.publish({ n: 0 });`),
      []
    );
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
    // Regression: overriding no-restricted-syntax for views used to drop no-restricted-globals
    // along with it, leaving the one attacker-facing file free to call fetch.
    assert.match(messagesFor("view.tsx", `const r = fetch("https://x.com");`), /fetch/);
  });

  /**
   * In a view these are a purity ban rather than a testability one — a view has no `goof` to
   * draw from, and anything ambient read during render jitters on unrelated re-renders.
   */
  test("ambient randomness and clock reads are blocked in views too", () => {
    assert.match(
      messagesFor("view.tsx", `export default () => <div>{Math.random()}</div>;`),
      /Math\.random is banned/
    );
    assert.match(
      messagesFor("view.tsx", `export default () => <div>{Date.now()}</div>;`),
      /Date\.now is banned/
    );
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
