/**
 * The APIs a generated bundle may not reach. Generated code can only reach the outside world through
 * the capabilities handed to it in `GoofContext`, so anything that would open a second door is banned
 * outright rather than trusted not to appear — a goof's view renders attacker-controlled chat text and
 * is itself model-written, so this is structural rather than a habit somebody remembers.
 */
import { Linter } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { BUNDLE_VIEW } from "@goofs/goof-sdk";
import type { BundleFiles, Problem } from "./ports";

/**
 * Ambient randomness and clock reads: the only bans here that are not about security. A goof draws from
 * `goof.random()` and `goof.now()` so a run can be replayed — a test written against `Math.random` fails one
 * run in twenty, and in a capped repair loop an intermittent test is worse than none. In a view they are a
 * purity ban instead: a re-render can happen at any time.
 */
const NONDETERMINISM = [
  {
    selector: "MemberExpression[object.name='Math'][property.name='random']",
    message:
      "Math.random is banned — call goof.random(). A view has no goof: derive per-item variation from state.",
  },
  {
    selector: "MemberExpression[object.name='Date'][property.name='now']",
    message: "Date.now is banned — call goof.now(). A view renders whatever time its state carries.",
  },
  {
    // Argument-taking `new Date(goof.now())` is fine: formatting a timestamp the goof was given
    // reads no clock. It is the zero-argument form that reaches for the ambient one.
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message: "new Date() reads the ambient clock — pass the time in, as new Date(goof.now()).",
  },
  {
    selector: "MemberExpression[object.name='performance'][property.name='now']",
    message:
      "performance.now is banned — logic reads goof.now(), and a view animates through the motion primitives rather than hand-rolling.",
  },
  {
    selector: "MemberExpression[object.name='crypto'][property.name=/^(randomUUID|getRandomValues)$/]",
    message:
      "crypto.randomUUID/getRandomValues are banned — an id a goof invents should come from goof.random().",
  },
];

/**
 * The only packages a bundle may import.
 *
 * A goof reaches the outside world through the context object it is handed, never by importing
 * the platform itself. That rule is easy to state and easy to violate quietly — `import { zod }
 * from "zod"` typechecks, works, and leaves the bundle depending on a validation library the
 * platform happens to use; `import { something } from "@goofs/platform-primitives"` hands the
 * goof a back door around the capability surface. So the ban list is an allow list: the SDK, the
 * overlay library the view is built from, and the bundle's own files.
 *
 * A shape is a data literal in a bundle, not a schema object — the model writes an example
 * rather than an API call, which is the thing it is best at, and no generated bundle depends on
 * a validation library we happen to use.
 */
const ALLOWED_IMPORTS = new Set(["@goofs/goof-sdk", "@goofs/overlay-primitives"]);

/**
 * The import allow list, checked against the parse tree rather than with an esquery attribute
 * selector.
 *
 * The obvious selector — "an import whose source is not one of the allowed ones" — is a trap.
 * An esquery attribute comparison against a missing attribute is *true*, so the selector that
 * means "and is not an allowed import" also matches every `export const` in the file, and the
 * rule reports on files it was never meant to look at. Walking the parse tree says exactly what
 * it means: an import or a re-export, from a package the bundle may not reach.
 */
function importOffences(source: string, path: string): Problem[] {
  const { ast } = tsParser.parseForESLint(source, {
    ecmaFeatures: { jsx: path.endsWith(".tsx") },
  });

  const offences: Problem[] = [];
  for (const node of ast.body) {
    if (node.type !== "ImportDeclaration" && node.type !== "ExportNamedDeclaration" && node.type !== "ExportAllDeclaration") {
      continue;
    }
    const from = node.source?.value;
    if (typeof from !== "string") continue;
    // A relative import is the bundle's own file.
    if (from.startsWith(".")) continue;
    if (ALLOWED_IMPORTS.has(from)) continue;

    offences.push({
      file: path,
      line: node.loc.start.line,
      message:
        from === "zod"
          ? "A shape is a data literal, not a schema object — describe the shape in the data and let the platform validate it."
          : `A bundle may only import @goofs/goof-sdk, @goofs/overlay-primitives, or its own files — capabilities are handed in, never imported (imported "${from}").`,
    });
  }
  return offences;
}

/** Applies to every file in a bundle. */
const UNIVERSAL = [
  {
    // The allow list below, checked against the AST rather than with an esquery attribute
    // selector: `!=` on a missing attribute is true, so a selector that means "and not an
    // allowed import" also matches every `export const` in the file. That is a rule that
    // reports on files it did not mean to look at.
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
    // `process.env` is the reason: the runtime loads real vendor credentials into its environment,
    // and a goof that publishes one into state has exfiltrated it without touching the network.
    selector: "MemberExpression[object.name='process']",
    message: "process is banned — a goof reaches everything outside itself through the goof context.",
  },
  ...NONDETERMINISM,
];

const UNIVERSAL_RULES: Linter.RulesRecord = {
  "no-restricted-globals": ["error", "fetch", "XMLHttpRequest"],
  "no-restricted-syntax": ["error", ...UNIVERSAL],
};

/**
 * Extra bans for `view.tsx`, where React escaping interpolated text by default is most of the
 * "sanitize anything chat-derived" requirement met structurally and these close the hatches around
 * it. Spreads the universal record: overriding a single rule once dropped the rest, which quietly
 * exempted the one attacker-facing file from `no-restricted-globals`.
 */
const VIEW_RULES: Linter.RulesRecord = {
  ...UNIVERSAL_RULES,
  "no-restricted-syntax": [
    "error",
    ...UNIVERSAL,
    {
      selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
      message: "dangerouslySetInnerHTML is banned — chat-derived text must stay escaped by construction.",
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

/** In-process through ESLint's `Linter`: no config file, no disk round-trip, so a bundle costs milliseconds. */
export function lintBundle(files: BundleFiles): Problem[] {
  const linter = new Linter();

  return Object.entries(files).flatMap(([path, source]) => {
    const messages = linter.verify(source, {
      languageOptions: {
        parser: tsParser as Linter.Parser,
        ecmaVersion: 2022,
        sourceType: "module",
        parserOptions: { ecmaFeatures: { jsx: path.endsWith(".tsx") } },
      },
      rules: path === BUNDLE_VIEW ? VIEW_RULES : UNIVERSAL_RULES,
    });

    // Severity 2 only: a warning is a nudge for the model, not a reason to reject a bundle.
    return [
      ...messages
        .filter((message) => message.severity === 2)
        .map((message) => ({ file: path, line: message.line, message: message.message })),
      ...importOffences(source, path),
    ];
  });
}
