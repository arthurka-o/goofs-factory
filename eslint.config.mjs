/** Ignore patterns are relative to the repository root: each package's `lint` script runs `eslint .` in its own directory and finds this config by walking up. */
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import goofsRules from "@goofs/eslint-rules";

/** `.worktrees` holds a second copy of the repository per unit; linting it would report every file twice. */
const IGNORES = [
  "node_modules",
  "**/node_modules",
  "**/dist",
  "**/.next",
  "**/.next-harness",
  "**/.turbo",
  "data",
  "**/data",
  ".worktrees",
  ".fleet",
  ".agent-tmp",
  // The runtime's own scratch trees, written by the generation path.
  "apps/runtime/generated",
  "apps/runtime/.codegen-tmp",
  "apps/runtime/.goof-cache",
  // Next.js writes this on every build and tells you not to edit it.
  "apps/web/next-env.d.ts",
];

export default tseslint.config(
  {
    ignores: IGNORES,
  },
  // The base config has no `files` key, so it applies to every linted file, TypeScript included.
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      // Node everywhere: the runtime, the scripts and the tests all run under it, and Next.js
      // server code does too.
      globals: { ...globals.node },
    },
  },
  {
    files: [
      "apps/web/**/*.{ts,tsx}",
      "packages/overlay-primitives/**/*.{ts,tsx}",
      "goofs/**/*.{ts,tsx}",
    ],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    rules: {
      /**
       * `_`-prefixed names mean deliberately unused and the rule ignores them.
       * Without the convention the only fix is deleting a parameter the interface still declares.
       */
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
      /**
       * `ignoreReadBeforeAssign` covers `apps/runtime/src/chat/twitch.ts`: a `let` assigned after handlers close over it.
       * Folding it into the declaration causes a ReferenceError.
       */
      "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
    },
  },
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx,mts,cts}"],
    plugins: { "@goofs": goofsRules },
    rules: {
      "@goofs/no-long-comments": ["error", { maxLines: 2, maxChars: 200 }],
    },
  },
);
