/**
 * Description in, validated bundle out.
 *
 * The pipeline the [Implementation Plan](../../../docs/Implementation%20Plan.md) calls M6,
 * minus the two halves that belong to whoever is storing the result: compilation, which
 * imports code into a running process, and storage itself. What is here needs no database,
 * no cache directory and no credentials — the whole loop runs against a scripted provider,
 * which is what lets the thing that generates code be tested for free on every commit.
 */
export * from "./rules";
export * from "./surface";
export * from "./typecheck";
export * from "./validate";
export * from "./prompt";
export * from "./retry";
export * from "./triage";
export * from "./scenarios";
export * from "./tests";
export * from "./generate";
export * from "./revise";
export * from "./changelog";
export * from "./pipeline";
export * from "./tools";
export * from "./agent";
