import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { formatValidationProblems, validateBundle } from "../src/validate";
import { readBundle, SHIPPED_BUNDLES } from "./bundles";

/**
 * Every rejection is asserted by *mutating* one of the two real bundles, so each check is
 * shown failing on a bundle that was passing a moment earlier. A validator that silently
 * matches nothing looks exactly like one that works.
 */

const spotlight = readBundle("spotlight");
const bingo = readBundle("bingo");
const curtain = readBundle("curtain");

const messagesFor = (files: GoofBundleFiles) =>
  formatValidationProblems(validateBundle(files).problems).join(" | ");

describe("the bundles that exist today", () => {
  // `validateBundle` is the gate every generation round is put through. A bundle that ships in
  // the repo but fails it is a repair loop that can never converge — the shape the synthesized
  // `__platform-contract.ts` drifting from the goof's picked platform produced, unseen, because
  // no fixture here was a Twitch goof. Every shipped bundle, at the platform it picked.
  for (const { slug, platforms } of SHIPPED_BUNDLES) {
    test(`${slug} validates${platforms.length ? ` (${platforms.join(", ")})` : ""}`, () => {
      assert.deepEqual(validateBundle(readBundle(slug), { platforms }).problems, []);
    });
  }

  test("a goof with no overlay is not a broken goof", () => {
    const { "view.tsx": _view, ...headless } = spotlight;
    assert.deepEqual(validateBundle(headless).problems, []);
  });

  /**
   * The wiring, which the unit tests for the check itself cannot prove: that a pull reaching
   * this gate is a repair round rather than a bundle that quietly ships. Every other case
   * above is a false-positive guard, and the loop over `SHIPPED_BUNDLES` is the strongest of
   * them — a check that flagged a shipped goof would make a repair loop that can never
   * converge on a bundle the repo ships today.
   */
  test("a control pulled without saying so is a repair round, not a quiet ship", () => {
    const files: GoofBundleFiles = {
      ...spotlight,
      "logic.ts": spotlight["logic.ts"].replace(
        "goof.controls.declare(controls);",
        'goof.controls.declare(controls); void goof.controls.value("narrationSpeed");'
      ),
      "controls.ts": `import type { ControlDescriptor } from "@goofs/goof-sdk";
        export const controls: ControlDescriptor[] = [
          { id: "narrationSpeed", kind: "select", label: "Speed", options: [{ value: "a", label: "A" }] },
        ];`,
    };
    assert.match(messagesFor(files), /polled: true/);
  });

  /** The same bundle once it says so: the check stops being a second opinion. */
  test("and it passes once the descriptor declares it", () => {
    const files: GoofBundleFiles = {
      ...spotlight,
      "logic.ts": spotlight["logic.ts"].replace(
        "goof.controls.declare(controls);",
        'goof.controls.declare(controls); void goof.controls.value("narrationSpeed");'
      ),
      "controls.ts": `import type { ControlDescriptor } from "@goofs/goof-sdk";
        export const controls: ControlDescriptor[] = [
          { id: "narrationSpeed", kind: "select", label: "Speed", options: [{ value: "a", label: "A" }], polled: true },
        ];`,
    };
    assert.deepEqual(validateBundle(files).problems, []);
  });

  test("the plain `GoofContext<State>` signature is also fine for a Twitch goof", () => {
    assert.deepEqual(validateBundle(bingo, { platforms: ["twitch"] }).problems, []);
  });

  test("a `GoofContext<State, \"twitch\">` bundle is rejected when no platform was picked", () => {
    assert.match(messagesFor(curtain), /not assignable to type 'GoofStart<State>'/);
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

  test("`polled` is accepted on a valued control", () => {
    // The flag is how a generated bundle says "I read this on demand", which is what stops
    // the panel warning a streamer about a control that works. It has to survive the gate,
    // or every bundle that uses it is stuck in a repair loop that cannot converge.
    const polled = {
      ...spotlight,
      "controls.ts": spotlight["controls.ts"].replace(
        `kind: "image"`,
        `kind: "image", polled: true`
      ),
    };
    assert.deepEqual(validateBundle(polled).problems, []);
  });

  test("`polled` on a button is rejected — a transient control has no value to pull", () => {
    // The type is where this is caught, deliberately. A generated goof that marks its trigger
    // button as polled would silence the one warning that catches a dead button, and doing it
    // silently is the whole failure mode this flag risks.
    const bad = {
      ...spotlight,
      "controls.ts": spotlight["controls.ts"].replace(
        `kind: "button"`,
        `kind: "button", polled: true`
      ),
    };
    assert.match(messagesFor(bad), /polled/);
  });

  test("a misspelled flag is rejected rather than silently ignored", () => {
    // Excess-property checking on the descriptor literal. Without this, `polled: true` written
    // as `poll: true` would compile, the control would go unexcused, and the streamer gets the
    // red banner again — with the model believing it had annotated the control.
    const typo = {
      ...spotlight,
      "controls.ts": spotlight["controls.ts"].replace(
        `kind: "image"`,
        `kind: "image", poll: true`
      ),
    };
    assert.match(messagesFor(typo), /poll/);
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

  test("a goof cannot reset its own state at startup", () => {
    // Spotlight's `start` reads state and wires handlers; drop an `initialState` publish into
    // the body and it wipes the pick on every restart — the one thing generated code must not
    // do, and the thing the first real web-screen generation did.
    const wipes = {
      ...spotlight,
      "logic.ts": spotlight["logic.ts"].replace(
        "const pool = goof.pool.create(\"!play\");",
        "const pool = goof.pool.create(\"!play\");\n  void goof.state.publish({ selected: null });"
      ),
    };
    assert.match(messagesFor(wipes), /runs on every restart and resets the goof/);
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

/**
 * The two checks that only exist once a person has agreed to something.
 *
 * Everything above asks whether a bundle is well-formed. These ask whether it is the bundle
 * that was approved — which is a different question, and the one the whole scenario step
 * exists to make askable.
 */
describe("a bundle held to the sentences the streamer approved", () => {
  const approved = [
    { text: "rerolling before anyone has opted in selects nobody and says why", outward: false },
    { text: "a viewer who typed the join command can be spotlighted", outward: false },
  ];

  test("a bundle whose tests are named after the sentences passes", () => {
    assert.deepEqual(validateBundle(spotlight, { scenarios: approved }).problems, []);
  });

  /**
   * The sentence-to-case-name check lives with the call that writes the names now — see
   * `missingScenarioCases` in `tests.test.ts`. Here it would be an opinion about input the
   * bundle model never wrote and cannot change, failing every round identically.
   */
  test("a sentence with no test named after it is not this pass's problem", () => {
    const missing = [...approved, { text: "restarting keeps who was spotlighted", outward: false }];

    assert.deepEqual(validateBundle(spotlight, { scenarios: missing }).problems, []);
  });

  /**
   * Tests stop being optional the moment five sentences describe what a goof does. A bundle
   * with none is reported clean by the runner, which is indistinguishable from one whose tests
   * passed — tolerable while nothing had promised anything, and not tolerable after.
   */
  test("a bundle with no tests at all fails once there are sentences to assert", () => {
    const { "logic.test.ts": _tests, ...untested } = spotlight;
    const problems = validateBundle(untested, { scenarios: approved }).problems;

    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /one case per sentence/);
  });

  test("with no sentences, nothing here has an opinion", () => {
    const { "logic.test.ts": _tests, ...untested } = spotlight;
    assert.deepEqual(validateBundle(untested).problems, []);
  });

  /**
   * The near miss, mechanically. Spotlight announced every pick in its streamer's channel and
   * nobody noticed until they asked why it was talking for them — the missing scenario was the
   * only one where the goof acted outward.
   */
  test("posting in the streamer's chat with no sentence saying so is a problem", () => {
    const posts = {
      ...spotlight,
      "capabilities.ts": spotlight["capabilities.ts"].replace('"chat:read"', '"chat:read", "chat:send"'),
    };
    const problems = validateBundle(posts, { scenarios: approved }).problems;

    assert.equal(problems.length, 1);
    assert.equal(problems[0].file, "capabilities.ts");
    assert.match(problems[0].message, /no approved sentence says the goof posts/);
  });

  test("the same bundle is fine once a sentence says it posts", () => {
    const posts = {
      ...spotlight,
      "capabilities.ts": spotlight["capabilities.ts"].replace('"chat:read"', '"chat:read", "chat:send"'),
    };
    const outward = [...approved, { text: "a viewer who typed the join command can be spotlighted", outward: true }];

    assert.deepEqual(validateBundle(posts, { scenarios: outward }).problems, []);
  });
});
