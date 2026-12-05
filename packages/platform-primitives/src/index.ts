/**
 * Our implementations behind `GoofContext`. Same hard rule as `@goofs/types`: nothing in
 * here may name a concept from one specific goof. Every export is something *any* goof
 * could use, or something no goof can see at all.
 *
 * The barrel is deliberately narrow: the runtime gets the context builder, the voice bindings
 * it has to normalise, the usage shape it reports and the test driver — nothing else. The
 * registries behind the context are the context's own business, and re-exporting them would
 * only make a second way in.
 */
export { createGoofContext, type GoofRuntimeHandle, type MeteredUsage } from "./context";
export { normalizeVoiceBindings } from "./tts";
export * from "./testing";
