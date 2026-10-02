import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  checkPolledControls,
  formatProblems,
  lintBundle,
  lintGeneratedFile,
} from "../src/rules";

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

/**
 * A control the goof pulls without saying so shows a streamer a false alarm.
 *
 * The platform persists a control's value before it looks for a handler, so a pull is a
 * working control; but the dispatch reports `handled: false` and the panel turns that into a
 * red *"Nothing is listening"*. `polled: true` is how a bundle says "I pull this on purpose".
 *
 * Every case below is asserted on whether it is *silent*, not only on whether it fires. A
 * check that cannot tell a correct bundle from a broken one costs a repair round on the
 * correct one, which is worse than the panel error it prevents.
 */
describe("a pulled control has to say so", () => {
  const controlsFile = (id: string, extra = "") =>
    `import type { ControlDescriptor } from "@goofs/goof-sdk";
     export const controls: ControlDescriptor[] = [
       { id: "${id}", kind: "select", options: [{ value: "a", label: "A" }], ${extra} },
     ];`;

  const entry = (body: string) =>
    `import { controls } from "./controls";
     export default function start(goof: any) { goof.controls.declare(controls); ${body} }`;

  test("a pulled, unsubscribed, undeclared control is reported", () => {
    const problems = checkPolledControls({
      "controls.ts": controlsFile("voice"),
      "logic.ts": entry(`void goof.controls.value("voice");`),
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /"voice"/);
    assert.match(problems[0].message, /polled: true/);
    // The line has to survive: the repair loop feeds `file:line: message` back to the model.
    assert.ok(problems[0].line > 0, "the read site is reported, not line 0");
    assert.equal(problems[0].file, "logic.ts");
  });

  test("a subscribed control says nothing, because absence is what subscribed means", () => {
    assert.deepEqual(
      checkPolledControls({
        "controls.ts": controlsFile("voice"),
        "logic.ts": entry(`goof.controls.on("voice", () => {});`),
      }),
      []
    );
  });

  test("a pulled control that declares polled is silent", () => {
    assert.deepEqual(
      checkPolledControls({
        "controls.ts": controlsFile("voice", "polled: true"),
        "logic.ts": entry(`void goof.controls.value("voice");`),
      }),
      []
    );
  });

  /**
   * The case that decides the whole design, and it is shipped: `goofs/curtain` pulls both of
   * its controls on every viewer poll *and* subscribes to both, so dragging the threshold
   * re-evaluates live. Pulling and subscribing are not exclusive
   * (`goof-sdk/src/controls.ts`), and `curtain` is a `CONTRACT_GOOFS` worked example — a
   * "pulled without polled" rule would reject the example every generated bundle compiles
   * against.
   */
  test("a control that is both pulled and subscribed is silent", () => {
    assert.deepEqual(
      checkPolledControls({
        "controls.ts": controlsFile("threshold", "min: 0"),
        "logic.ts": entry(`
          const evaluate = () => { void goof.controls.value("threshold"); };
          goof.controls.on("threshold", evaluate);
        `),
      }),
      []
    );
  });

  test("ids behind a const resolve, because that is how the real bundles write them", () => {
    assert.equal(
      checkPolledControls({
        "controls.ts": controlsFile("viewerThreshold", "min: 1"),
        "logic.ts": entry(`
          const id = 'viewerThreshold';
          void goof.controls.value(id);
        `),
      }).length,
      1,
      "a local const id is still a pull"
    );
  });

  test("a descriptor id behind an exported const resolves too", () => {
    assert.equal(
      checkPolledControls({
        "controls.ts": `import type { ControlDescriptor } from "@goofs/goof-sdk";
          export const VOICE = "voice";
          export const controls: ControlDescriptor[] = [{ id: VOICE, kind: "text" }];`,
        "logic.ts": entry(`void goof.controls.value("voice");`),
      }).length,
      1
    );
  });

  test("polled must be the literal true, as isPolledControl requires", () => {
    assert.equal(
      checkPolledControls({
        "controls.ts": controlsFile("voice", "polled: false"),
        "logic.ts": entry(`void goof.controls.value("voice");`),
      }).length,
      1,
      "polled: false is not a declaration"
    );
  });

  /**
   * Kinds the panel never warns about. `button` and `grid` carry no value to pull, and
   * `image`/`audio` are exempt from the warning in `controlListeners.ts` — so an undeclared
   * pull on those costs a streamer nothing and must not cost a repair round.
   */
  test("transient and image/audio kinds are exempt", () => {
    for (const kind of ["button", "grid", "image", "audio"]) {
      assert.deepEqual(
        checkPolledControls({
          "controls.ts": `import type { ControlDescriptor } from "@goofs/goof-sdk";
            export const controls: ControlDescriptor[] = [{ id: "x", kind: "${kind}" }];`,
          "logic.ts": entry(`void goof.controls.value("x");`),
        }),
        [],
        `${kind} should not be reported`
      );
    }
  });

  test("a pull with no matching descriptor reports nothing", () => {
    assert.deepEqual(
      checkPolledControls({
        "controls.ts": controlsFile("other"),
        "logic.ts": entry(`void goof.controls.value("voice");`),
      }),
      []
    );
  });

  test("two pulls of one control are reported once", () => {
    assert.equal(
      checkPolledControls({
        "controls.ts": controlsFile("voice"),
        "logic.ts": entry(
          `void goof.controls.value("voice"); void goof.controls.value("voice");`
        ),
      }).length,
      1
    );
  });

  /**
   * Fails open. A computed id, a spread descriptor or an id from a helper is invisible here,
   * and that is a missed defect rather than a report on a correct bundle — the safe
   * direction, since the alternative costs a repair round.
   */
  test("an unresolvable id is silent rather than guessed at", () => {
    assert.deepEqual(
      checkPolledControls({
        "controls.ts": controlsFile("voice"),
        "logic.ts": entry(`const id = compute(); void goof.controls.value(id);`),
      }),
      []
    );
  });

  test("a bundle missing either file has no cross-file question", () => {
    assert.deepEqual(checkPolledControls({ "logic.ts": `void goof.controls.value("v");` }), []);
    assert.deepEqual(checkPolledControls({ "controls.ts": controlsFile("v") }), []);
  });

  test("unparseable source is left to the typechecker, not a crash", () => {
    assert.deepEqual(
      checkPolledControls({ "controls.ts": controlsFile("v"), "logic.ts": `function ( { ]]` }),
      []
    );
  });

  /**
   * The scoping that keeps this out of the loader. `loader.ts` throws on a non-empty
   * `lintBundle`, so anything in there can make a stored, working goof refuse to load — which
   * is a far worse outcome than the panel error this prevents. This check has to stay in
   * `validateBundle` only.
   */
  test("a false positive here cannot break a stored bundle: it is not in lintBundle", () => {
    const files = {
      "controls.ts": controlsFile("voice"),
      "logic.ts": entry(`void goof.controls.value("voice");`),
    };
    assert.deepEqual(
      lintBundle(files),
      [],
      "lintBundle must stay free of this check, or the loader would refuse a working bundle"
    );
    assert.equal(checkPolledControls(files).length, 1);
  });
});
