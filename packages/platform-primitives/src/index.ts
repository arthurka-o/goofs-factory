/**
 * Our implementations behind `GoofContext`. Same hard rule as `@goofs/types`: nothing in
 * here may name a concept from one specific goof. Every export is something *any* goof
 * could use, or something no goof can see at all.
 *
 * A primitive should be high-level, not a thin `fetch` wrapper: the test is whether every
 * caller has to finish the job by hand. If it does, the primitive stopped one step short, and
 * each generated goof will finish it differently in code nothing can check.
 *
 * The barrel is deliberately narrow: the runtime gets the context builder, the usage shape it
 * reports and the test driver — nothing else. The registries behind the context are the
 * context's own business, and re-exporting them would only make a second way in.
 */
export { createGoofContext, type GoofRuntimeHandle, type MeteredUsage } from "./context";
export * from "./testing";
