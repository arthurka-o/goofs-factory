# Harness (Node sidecar)

The sidecar is control-only: it reads goof sources, typechecks, lints, bundles and lowers panels.
It never executes generated logic, never runs generated tests, and never touches the network.

## Prompts

`prompts/` holds the authoring prompts the desktop sends to the model: `manifest.md`,
`state-controls.md`, `logic.md`, `view.md`, `panel.md`. Each one states the authoring contract
the checks above enforce.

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

The esbuild service is a child process of the sidecar. The parent points it at the shipped binary
with `ESBUILD_BINARY_PATH` and kills the process tree when the job ends.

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

The sidecar resolves `@goofs/goof-sdk`, `@goofs/overlay-primitives`, `react` and
`react-dom/client` from the goof directory, then from the workspace root, then from the
`packages/*` workspace sources. The parent may override a resolution per request through
`params.options.paths` or the environment (`GOOFS_SDK_PATH`, `GOOFS_PRIMITIVES_PATH`,
`GOOFS_REACT_PATH`, `GOOFS_REACT_DOM_PATH`, `GOOFS_WORKSPACE_ROOT`).
