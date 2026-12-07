/** Generated code reaches the outside world only through the capabilities handed to it in `GoofContext`; any API that opens a second door is banned. */
import { Linter } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { BUNDLE_VIEW } from "@goofs/goof-sdk";
import type { BundleFiles, Problem } from "./ports";

/** Use `goof.random()` and `goof.now()` instead of `Math.random` and `Date.now`; a view must stay pure because a re-render can happen at any time. */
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

/** A bundle may import only `@goofs/goof-sdk` and `@goofs/overlay-primitives`; any other import grants capabilities it was never handed. */
const ALLOWED_IMPORTS = new Set(["@goofs/goof-sdk", "@goofs/overlay-primitives"]);

/** An esquery selector cannot express the allow list: `!=` against a missing attribute is true, so a "not allowed import" selector also matches every `export const`. */
function importOffences(source: string, path: string): Problem[] {
  const { ast } = tsParser.parseForESLint(source, {
    ecmaFeatures: { jsx: path.endsWith(".tsx") },
  });

  const offences: Problem[] = [];
  for (const node of ast.body) {
    if (
      node.type !== "ImportDeclaration" &&
      node.type !== "ExportNamedDeclaration" &&
      node.type !== "ExportAllDeclaration"
    ) {
      continue;
    }
    const from = node.source?.value;
    if (typeof from !== "string") continue;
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

/** `VIEW_RULES` must spread `UNIVERSAL_RULES`: overriding a single rule drops the rest, exempting view.tsx from the universal bans. */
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
