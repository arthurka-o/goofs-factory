# Local workspace

Use the approved name, control IDs and frozen scenario fields exactly. Read the starter files you need together, then write related files in one turn. Keep the scenario assignments, goofApi, identity and file paths. Treat generated files as host output.

- Export `type State` and `const stateContract = {id, schema}` from state.ts. Use a static JSON Schema with required properties, `additionalProperties: false` on each object and bounded arrays for lists. Use a single type; for a nullable number write `{type:"number",nullable:true}`.
- Export a literal `controls` array from controls.ts. Buttons use `{ id: "plus", label: "Plus", kind: "button" }`. Include slider bounds and step, select options and valid defaults for settings.
- In logic.ts import `defineGoof` from `@goofs/goof-sdk` and `State` as a type from `./state`. Export default `defineGoof<State>({name, initialState, async run(ctx) { ... }})`. Start with a literal object, including every state field. In a persistent loop await `ctx.nextEvent()`, return immediately on null and handle the approved input. Await `ctx.setState(patch)` before reading the updated state.
- Keep everything in the runner. Use static imports inside this goof or from the SDK, plain objects, arrays and the provided context. The sandbox rejects dynamic code, regular expressions, direct network, Node or browser APIs, built-in timers, Map, Set, Date, Intl and Math.random.
- Wire every panel action to its declared control. Check repeated presses and reset, showing the actual state on the panel.

Run validate_goof on the completed source. Fix the specific failure before checking again. Once it passes, call finish with a short explanation in the streamer's language and any limitations. The host checks independently before installation.
