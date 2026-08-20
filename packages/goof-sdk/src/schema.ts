/**
 * The shape a goof asks a model for, written the way an example is written.
 *
 * `goof.llm.complete` returns a string, which is the wrong return type for most of what the
 * [Goof Catalog](../../../docs/Goof%20Catalog.md) actually wants from a model: the D&D cast
 * needs a line *and* a damage number, because the number drives durable state. With only a
 * string, a bundle has to prompt for JSON in prose, `JSON.parse` in a `try`, hand-check every
 * field, and invent a fallback — and it has to do that once per call site, stating the same
 * shape three times (in the prompt string, in the cast, in the `typeof` checks) with nothing
 * relating the three. A repair round that edits one and not the others still compiles, still
 * lints, and silently ignores the field forever.
 *
 * So the shape is declared once, as data.
 *
 * ```ts
 * const turn = await goof.llm.generateObject("What does Noodle do?", {
 *   line: "string",
 *   hpDelta: "number",
 *   mood: "smug|panicked|bored",
 *   targets: "string[]",
 *   note: "string?",
 * });
 * turn.hpDelta;  // number
 * turn.mood;     // "smug" | "panicked" | "bored"
 * turn.note;     // string | undefined
 * ```
 *
 * **Why a descriptor and not a Zod schema.** The provider interface underneath takes one, and
 * handing that to goofs would put a third-party library's vocabulary inside the goof contract
 * — the same rule `@goofs/llm` and `@goofs/tts` are under one axis over — and would mean every
 * generated bundle imports zod and the model has to write it correctly. A descriptor is a data
 * literal, which is the thing a model is best at producing, and it keeps this package free of
 * dependencies, which it must stay: view code in a browser imports it too.
 *
 * The cost is expressiveness, and the bet is that it does not matter here. Walking the
 * catalog's model-driven goofs, what they need is scalars, enums, lists, nesting and
 * optionality. Nothing needed a refinement, a union of object shapes, or a recursive type.
 * When something does, this grows a case rather than being replaced.
 */

export type ScalarSpec = "string" | "number" | "boolean";

/**
 * One of a fixed set of strings, written as alternatives: `"fight|flee|negotiate"`.
 *
 * A pipe is required. Without one there is no way to tell an intended single-value enum from a
 * misspelled scalar, and `"strng"` silently becoming a schema that only accepts the literal
 * text `"strng"` is a worse outcome than a compile error.
 */
export type EnumSpec = `${string}|${string}`;

/** A repeated value: `"string[]"`, `"smug|bored[]"`. */
export type ListSpec = `${ScalarSpec}[]` | `${EnumSpec}[]`;

/**
 * A field the model may omit, marked last: `"string?"`, `"string[]?"`.
 *
 * Only scalars, enums and their lists can be optional. Nested objects and object lists are
 * always required — an omitted structure is nearly always a prompt problem rather than a
 * legitimate absence, and allowing it would mostly hide the failure.
 */
export type OptionalSpec = `${ScalarSpec | EnumSpec | ListSpec}?`;

export type FieldSpec =
  | ScalarSpec
  | EnumSpec
  | ListSpec
  | OptionalSpec
  /** A nested object. */
  | ObjectSpec
  /** A list of objects, written as one example element: `[{ speaker: "string" }]`. */
  | readonly [ObjectSpec];

export interface ObjectSpec {
  readonly [field: string]: FieldSpec;
}

/* --------------------------------------------------------------------------------------- */
/* Inference                                                                                 */
/* --------------------------------------------------------------------------------------- */

/**
 * The point of all of this: `generateObject` returns a value typed from the descriptor, so
 * M6's `tsc --noEmit` over a bundle relates what the model was asked for to what the logic
 * does with it and what the view renders. A descriptor that inferred `unknown` would move the
 * hand-written validation rather than removing it.
 */

type Split<S extends string> = S extends `${infer Head}|${infer Rest}` ? Head | Split<Rest> : S;

type Scalar<S> = S extends "string"
  ? string
  : S extends "number"
    ? number
    : S extends "boolean"
      ? boolean
      : never;

/** A spec with its modifiers already stripped: a scalar if it names one, otherwise an enum. */
type Base<S extends string> = [Scalar<S>] extends [never] ? Split<S> : Scalar<S>;

type StripOptional<S> = S extends `${infer Inner}?` ? Inner : S;

type InferField<S> = S extends string
  ? S extends `${infer Inner}[]`
    ? Base<Inner>[]
    : Base<S>
  : S extends readonly [infer Element]
    ? Element extends ObjectSpec
      ? InferObject<Element>[]
      : never
    : S extends ObjectSpec
      ? InferObject<S>
      : never;

type OptionalKeys<S> = {
  [K in keyof S]: S[K] extends `${string}?` ? K : never;
}[keyof S];

/** Flattens the required/optional intersection, so a goof's hover shows one object. */
type Flatten<T> = { [K in keyof T]: T[K] } & {};

export type InferObject<S> = Flatten<
  { [K in Exclude<keyof S, OptionalKeys<S>>]: InferField<StripOptional<S[K]>> } & {
    [K in OptionalKeys<S>]?: InferField<StripOptional<S[K]>>;
  }
>;
