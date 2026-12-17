# Harness (Node sidecar)

The sidecar is control-only: it reads goof sources, typechecks, lints, bundles and lowers panels.
It never executes generated logic, never runs generated tests, and never touches the network.

## Prompts

`prompts/` holds the authoring prompts the desktop sends to the model: `manifest.md`,
`state-controls.md`, `logic.md`, `view.md`, `panel.md`. `view.md` and `panel.md` are
generated from `packages/protocol/src/metadata.ts` by `pnpm generate`.

## Entry point

`dist/sidecar.mjs` is built from `src/sidecar.ts` by `scripts/build.mjs` and speaks
newline-delimited JSON-RPC on stdin/stdout. `typescript` and `esbuild` stay external because the
desktop ships them as read-only resources next to the bundle.

Wire shapes (one JSON object per line, stdout carries nothing else):

    request   { "id": <string|number>, "method": <name>, "params": { ... } }
    progress  { "id": <string|number>, "stage": <string>, "message": <string>, "percent": <number> }
    cancel    { "id": <string|number> }
    result    { "id": <string|number>, "ok": true, "value": { ... } }
    error     { "id": <string|number>, "ok": false, "error": { "tag", "message", "path?", "expected?", "retryable", "logRef?" } }

Methods: `ping`, `validateGoof`, `bundleLogic`, `bundleView`, `compilePanel`, `typecheck`,
`lint`, `generateDraft`. A malformed line is answered with `"id": null`. Closing stdin drains
the in-flight requests and exits.

The sidecar imports the bundled `esbuild` package and platform binary from the staged resources;
`scripts/stage-resources.mjs` ships them next to `dist/sidecar.mjs` and `typescript`.

## Goof layout

`goof.json` names the files; every path is relative to the goof directory.

    goof.json      manifest: id, name, version, permissions, integrations, entry points
    state.ts       export const stateContract = { id, schema }
    controls.ts    export const controls = [{ id, kind, ... }]
    logic.ts       export default defineGoof({ name, initialState, async run(ctx) {} })
    view.tsx       export default function View({ state }) {}
    panel.tsx      export default function Panel() { return <ui.screen>...</ui.screen> }
    logic.test.ts  export const scenarios = [{ id, title, events }]

## Panel authoring

The panel is lowered statically, so the tree must be a literal JSX tree of `ui.*` elements.
`ui.screen`, `ui.row`, `ui.column`, `ui.stack`, `ui.card`, `ui.text`, `ui.stat`,
`ui.button`, `ui.toggle`, `ui.slider`, `ui.select`, `ui.input`, `ui.badge`, `ui.divider`,
`ui.spacer`, `ui.scroll`, `ui.tabs`, `ui.list`.

A prop is a literal, `bind="state.x"` or `action="action.id"`; the compiler turns those into
`{ "$bind": "state.x" }` and `{ "$action": "action.id" }`. Conditions, spreads and computed props
are rejected.

## Module resolution

The desktop passes explicit path overrides for `@goofs/goof-sdk`, `@goofs/overlay-primitives`,
`react`, `react-dom/client` and types through `params.options.paths`; `resolve.ts` also reads
the `GOOFS_*` environment overrides for direct runs and falls back to the goof directory and workspace root.
