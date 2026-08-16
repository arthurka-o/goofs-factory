/**
 * The generate -> validate -> repair -> compile -> store pipeline lands in M6.
 *
 * What exists so far is the static-ban half of validation, which is the piece with a
 * security argument behind it rather than a correctness one.
 */
export * from "./rules";
