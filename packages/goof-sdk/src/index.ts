/**
 * The goof <-> platform contract, and nothing else.
 *
 * Hard rule for this package: it describes what *any* goof can do. If a type in here names
 * a concept from one specific goof, it is in the wrong package — that mistake is what the
 * first build made, and what this rebuild exists to prevent.
 */
export * from "./chat";
export * from "./twitch";
export * from "./viewer";
export * from "./controls";
export * from "./schema";
export * from "./context";
export * from "./capabilities";
export * from "./bundle";
export * from "./testing";
