import { Linter } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { BUNDLE_VIEW } from "@goofs/goof-sdk";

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

/** Applies to every file in a bundle. */
const UNIVERSAL_RULES: Linter.RulesRecord = {
  "no-restricted-globals": ["error", "fetch", "XMLHttpRequest"],
  "no-restricted-syntax": [
    "error",
    {
      selector: "ImportExpression",
      message: "Dynamic import() is banned — only static imports from the goof SDK are allowed.",
    },
    {
      selector:
        "ImportDeclaration[source.value=/^(node:)?(http|https|fs|child_process|net|dns)$/]",
      message:
        "Direct network/filesystem/process access is banned — use the goof context instead.",
    },
    {
      selector: "CallExpression[callee.name='require']",
      message: "require() is banned — only static imports from the goof SDK are allowed.",
    },
  ],
};

/**
 * Additional bans for `view.tsx`. React escapes interpolated text by default, which is most of
 * the "sanitize anything chat-derived" requirement met structurally — these close the escape
 * hatches around it.
 */
const VIEW_RULES: Linter.RulesRecord = {
  "no-restricted-syntax": [
    "error",
    ...(UNIVERSAL_RULES["no-restricted-syntax"] as unknown[]).slice(1),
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

  const messages = linter.verify(source, {
    languageOptions: {
      parser: tsParser as Linter.Parser,
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: path.endsWith(".tsx") } },
    },
    rules: path === BUNDLE_VIEW ? VIEW_RULES : UNIVERSAL_RULES,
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
 * Still to add in M6, and deliberately not half-built here: bans on raw color and dimension
 * literals in `view.tsx` (token references only), which need custom rules rather than core
 * ESLint selectors, plus the cross-file coherence checks — every declared control has a
 * handler and vice versa, every field the view reads exists on `State`.
 */
