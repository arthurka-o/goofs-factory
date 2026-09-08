import { Linter, type Rule } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { BUNDLE_ENTRY, BUNDLE_VIEW } from "@goofs/goof-sdk";

/**
 * Static bans on generated code.
 *
 * These are the *structural* half of the security model. Generated code can only reach the
 * outside world through the capabilities handed to it in `GoofContext`, so anything here that
 * would open a second door — raw network, the filesystem, a dynamic import, a `require` — is
 * banned outright rather than trusted not to appear.
 *
 * That posture matters more than it looks even before sandboxing exists: a goof's view renders
 * chat text, which is attacker-controlled by nature, and the view itself is model-written. So
 * the checks have to be structural rather than a habit somebody remembers.
 *
 * Carried over from the first build, which is the only part of its validation worth keeping.
 */

/**
 * Ambient randomness and clock reads.
 *
 * The only ban here that is not about security. A goof draws from `goof.random()` and
 * `goof.now()` so that the platform owns the sequence and a run can be replayed — see the doc
 * comments on `GoofContext.random`, which state the reason and are shipped to the model. The
 * reason is generated *tests*: a test written against `Math.random` either asserts something
 * too weak to catch a broken shuffle or fails one run in twenty, and inside a capped repair
 * loop an intermittent test is worse than no test, because the loop can converge by luck and
 * ship a broken bundle behind a green suite.
 *
 * Enforced rather than merely prompted for the usual reason: the model's own test is the only
 * signal the loop has about whether generated code works, so the one thing that must not be
 * left to a habit is the thing that makes that signal lie in the direction of "accept".
 *
 * `view.tsx` gets these too, where they are a purity ban instead. A view receives `state` and
 * `controls` "and the entirety of it" (`GoofViewProps`), so it has no `goof` to draw
 * from and nothing legitimate to draw for: a re-render can happen at any time, so anything
 * ambient read during render jitters on frames that have nothing to do with it.
 */
const NONDETERMINISM_SYNTAX = [
  {
    selector: "MemberExpression[object.name='Math'][property.name='random']",
    message:
      "Math.random is banned — call goof.random(). A view has no goof: derive per-item variation from state.",
  },
  {
    selector: "MemberExpression[object.name='Date'][property.name='now']",
    message:
      "Date.now is banned — call goof.now(). A view renders whatever time its state carries.",
  },
  {
    // Argument-taking `new Date(goof.now())` is fine: formatting a timestamp the goof was
    // given reads no clock. It is the zero-argument form that reaches for the ambient one.
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message:
      "new Date() reads the ambient clock — pass the time in, as new Date(goof.now()).",
  },
  {
    selector: "MemberExpression[object.name='performance'][property.name='now']",
    message:
      "performance.now is banned — logic reads goof.now(), and a view animates through the motion primitives rather than hand-rolling.",
  },
  {
    selector:
      "MemberExpression[object.name='crypto'][property.name=/^(randomUUID|getRandomValues)$/]",
    message:
      "crypto.randomUUID/getRandomValues are banned — an id a goof invents should come from goof.random().",
  },
];

/** Applies to every file in a bundle. */
const UNIVERSAL_SYNTAX = [
  {
    selector: "ImportExpression",
    message: "Dynamic import() is banned — only static imports from the goof SDK are allowed.",
  },
  {
    selector: "ImportDeclaration[source.value=/^(node:)?(http|https|fs|child_process|net|dns)$/]",
    message: "Direct network/filesystem/process access is banned — use the goof context instead.",
  },
  {
    selector: "CallExpression[callee.name='require']",
    message: "require() is banned — only static imports from the goof SDK are allowed.",
  },
  {
    /**
     * `process.env` is the reason this is here. The runtime loads `.env` — real vendor
     * credentials — into its own environment, and a goof that reads one and publishes it into
     * state has exfiltrated it to the overlay without touching the network. The test runner
     * hands generated code a scrubbed environment for the same reason; this is the half that
     * applies to a goof running for real, where the environment is the runtime's own.
     *
     * `process.exit` and the rest come along with it, and none of them have a legitimate use:
     * a goof's entire access to the world outside itself is the context it is handed.
     */
    selector: "MemberExpression[object.name='process']",
    message:
      "process is banned — a goof reaches everything outside itself through the goof context.",
  },
  ...NONDETERMINISM_SYNTAX,
];

const UNIVERSAL_RULES: Linter.RulesRecord = {
  "no-restricted-globals": ["error", "fetch", "XMLHttpRequest"],
  "no-restricted-syntax": ["error", ...UNIVERSAL_SYNTAX],
};

/**
 * Additional bans for `view.tsx`. React escapes interpolated text by default, which is most of
 * the "sanitize anything chat-derived" requirement met structurally — these close the escape
 * hatches around it.
 *
 * Spreads `UNIVERSAL_RULES` rather than restating one of its entries. Overriding a single rule
 * used to drop the rest of the record, which quietly exempted views from `no-restricted-globals`
 * — so the file whose whole reason for extra scrutiny is that it renders attacker-controlled
 * text was the one file allowed to call `fetch`.
 */
const VIEW_RULES: Linter.RulesRecord = {
  ...UNIVERSAL_RULES,
  "no-restricted-syntax": [
    "error",
    ...UNIVERSAL_SYNTAX,
    {
      selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
      message:
        "dangerouslySetInnerHTML is banned — chat-derived text must stay escaped by construction.",
    },
    {
      selector: "MemberExpression[object.name='document']",
      message: "Direct DOM access is banned in view code — render through overlay primitives.",
    },
    {
      selector: "MemberExpression[object.name='window']",
      message: "Direct window access is banned in view code.",
    },
  ],
};

/**
 * A goof may not reset its own state when it loads.
 *
 * `start(goof)` runs again on every process restart, and a goof is supposed to keep what it
 * knows across one without being asked — `GoofContext.state.get` is documented as "rehydrated
 * from storage on restart". A `goof.state.publish(...)` in the synchronous body of `start`,
 * typically publishing `initialState` back or an empty array, wipes that on every boot.
 *
 * The first goof ever generated from the web screen did exactly this, from a scenario sentence
 * that promised it. The scenario prompt now forbids the sentence (`scenarios.ts`), and the
 * probe says that rule holds — but nothing looked at the code, so a model that writes the
 * reset without a sentence telling it to would sail through. This is that check.
 *
 * Clearing is a streamer action: the platform derives a per-key reset control from the state
 * shape (Goof Creation Flow, "Nothing clears itself"). So `publish` is legitimate only in
 * *reaction* to something — a control press, a chat message, a timer. Structurally: the call's
 * nearest enclosing function must be a callback *passed to* another call — the arrow handed to
 * `controls.on`, `chat.onMessage`, `onPrefix`, `setTimeout`. A `publish` whose nearest
 * enclosing function is `start` itself, or a plain helper `function`, or that is at module
 * scope, is a load-time write.
 *
 * A handler hoisted to a name and passed by reference —
 * `const evaluate = () => goof.state.publish(...); goof.twitch.viewers.onChange(evaluate)` —
 * counts as reactive too: the check collects every identifier handed as a call argument and a
 * named handler among them is treated the same as an inline one. This is not a full call
 * graph — a name that is both passed somewhere and also invoked at load time would slip
 * through — but it covers the shape a shared reaction (one handler, three triggers) actually
 * takes, which the curtain contract goof needs.
 */
const NO_RESET_ON_START: Rule.RuleModule = {
  create(context) {
    const functions: Rule.Node[] = [];
    /** Identifiers handed as an argument to some call — `onChange(evaluate)`, `on(id, evaluate)`. */
    const passedByName = new Set<string>();
    /** Publish sites that were not inline-reactive, checked against `passedByName` at the end. */
    const deferred: { node: Rule.Node; handlerName: string | null }[] = [];

    const enter = (node: Rule.Node) => {
      functions.push(node);
    };
    const exit = () => {
      functions.pop();
    };

    return {
      FunctionDeclaration: enter,
      "FunctionDeclaration:exit": exit,
      FunctionExpression: enter,
      "FunctionExpression:exit": exit,
      ArrowFunctionExpression: enter,
      "ArrowFunctionExpression:exit": exit,

      CallExpression(node) {
        for (const arg of node.arguments) {
          if (arg.type === "Identifier") passedByName.add(arg.name);
        }

        const callee = node.callee;
        const isStatePublish =
          callee.type === "MemberExpression" &&
          callee.property.type === "Identifier" &&
          callee.property.name === "publish" &&
          callee.object.type === "MemberExpression" &&
          callee.object.property.type === "Identifier" &&
          callee.object.property.name === "state";
        if (!isStatePublish) return;

        // The publish is reactive if the function it sits in was itself handed to a call —
        // `controls.on(id, () => …)`, `chat.onMessage(async () => …)`, `setTimeout(…)`.
        const enclosing = functions[functions.length - 1];
        if (
          enclosing !== undefined &&
          (enclosing.type === "ArrowFunctionExpression" ||
            enclosing.type === "FunctionExpression") &&
          enclosing.parent.type === "CallExpression" &&
          enclosing.parent.arguments.includes(enclosing)
        ) {
          return;
        }

        // …or the function is named and that name is passed to a call somewhere in the file.
        const parent = enclosing?.parent;
        const handlerName =
          parent?.type === "VariableDeclarator" && parent.id.type === "Identifier"
            ? parent.id.name
            : null;
        deferred.push({ node, handlerName });
      },

      "Program:exit"() {
        for (const { node, handlerName } of deferred) {
          if (handlerName !== null && passedByName.has(handlerName)) continue;
          context.report({
            node,
            message:
              "goof.state.publish() here runs on every restart and resets the goof. A goof keeps" +
              " what it knows across a restart; clearing is a control the streamer presses." +
              " Publish only from a handler — a control press, a chat message, an event.",
          });
        }
      },
    };
  },
};

export interface LintProblem {
  file: string;
  line: number;
  message: string;
}

/**
 * Runs in-process via ESLint's `Linter` — no config file, no disk round-trip, so validating a
 * generated bundle costs milliseconds and can sit inside the generate request.
 */
export function lintGeneratedFile(path: string, source: string): LintProblem[] {
  const linter = new Linter();

  // `no-reset-on-start` only makes sense for the entry module — it is the only file handed a
  // `goof`, and the only one whose top level is re-run on every restart.
  const isEntry = path === BUNDLE_ENTRY;

  const messages = linter.verify(source, {
    plugins: isEntry ? { goof: { rules: { "no-reset-on-start": NO_RESET_ON_START } } } : {},
    languageOptions: {
      parser: tsParser as Linter.Parser,
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: path.endsWith(".tsx") } },
    },
    rules: {
      ...(path === BUNDLE_VIEW ? VIEW_RULES : UNIVERSAL_RULES),
      ...(isEntry ? { "goof/no-reset-on-start": "error" } : {}),
    },
  });

  return (
    messages
      // Severity 2 only: warnings are nudges for the model, not reasons to reject a bundle.
      .filter((message) => message.severity === 2)
      .map((message) => ({ file: path, line: message.line, message: message.message }))
  );
}

export function lintBundle(files: Record<string, string>): LintProblem[] {
  return Object.entries(files).flatMap(([path, source]) =>
    lintGeneratedFile(path, source)
  );
}

/**
 * `file:line: message`, because the repair loop feeds these straight back to the model and the
 * line number is what makes the feedback actionable rather than a guess.
 */
export function formatProblems(problems: LintProblem[]): string[] {
  return problems.map((p) => `${p.file}:${p.line}: ${p.message}`);
}

/**
 * Still missing: bans on raw color and dimension literals in `view.tsx` (token references
 * only), which need custom rules rather than core ESLint selectors. The prompt states the
 * rule and nothing enforces it, so a view with a hex value in it validates today.
 *
 * The cross-file coherence checks that used to be listed here are done, and not as lint rules
 * — `typecheck.ts` compiles a bundle together with the entry module the loader synthesizes
 * around it, which turns "the view reads a field `State` does not have" into an ordinary type
 * error. Rules that would have walked the AST to rediscover what the compiler already knows
 * are not worth writing.
 */
