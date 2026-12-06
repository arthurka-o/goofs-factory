/**
 * The one lint config for the whole workspace.
 *
 * Flat config (ESLint 9+), so there is one file and one rule set rather than a base file plus
 * an `.eslintrc` per package that can drift. Every package's `lint` script runs `eslint .`
 * from its own directory and finds this file by walking up, which is why the patterns below are
 * written relative to the repository root.
 *
 * `typescript-eslint`'s **recommended** set, deliberately *without* type-aware linting: the
 * type-aware rules need a `project`/`projectService` per file, which means every package would
 * have to hand ESLint its `tsconfig`, and `tsc --noEmit` already runs over every package in
 * `pn typecheck`. Two tools that both need the type checker is one tool too many.
 */
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * Build, cache and generated trees.
 *
 * These are the directories a build writes and a lint has no business reading: `dist` and
 * `.next` are compiled output, `.turbo` is the task cache, `data` is the local database, and
 * the three dot-dirs at the top are this repository's own scratch space — `.agent-tmp` holds
 * the pnpm store and per-unit scripts, `.worktrees` holds a *second copy of the whole
 * repository* per unit, and `.fleet` holds the job's briefs. Linting a copy of the repo inside
 * the repo would report every file twice.
 */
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
  // The base ESLint rule set. It has no `files` of its own, so it applies to every file the
  // config lints, TypeScript included; `typescript-eslint`'s `eslint-recommended` pass below
  // then turns off the core rules that a type checker already covers (`no-undef`,
  // `no-unused-vars`) for TypeScript files only.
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
    // The browser half: the web app, the overlay primitives the overlays are built from, and
    // the contract goofs' view code. React itself is imported, so only the host globals are
    // needed here.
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
       * An underscore prefix means "deliberately unused", and this codebase uses it on
       * purpose: a function parameter the signature requires but the body does not need
       * (`resolveChatFilter(_instanceId)`), an Express `next` the error handler does not
       * call, and a destructuring that exists to *omit* a key
       * (`const { "logic.test.ts": _tests, ...untested } = bundle`). Without the patterns the
       * rule would report all of those, and the fix would be to delete a parameter the
       * interface still declares.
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
       * `ignoreReadBeforeAssign` for the one shape this codebase writes on purpose: a
       * `let` declared *before* the handlers that close over it and assigned once the
       * handlers are registered (`apps/runtime/src/chat/twitch.ts`). The declaration has to
       * come first — that is the point of it — so the rule's default advice to fold the
       * assignment into the declaration would move the declaration *below* the handlers and
       * reintroduce the ReferenceError the comment there warns about.
       */
      "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
    },
  },
);
