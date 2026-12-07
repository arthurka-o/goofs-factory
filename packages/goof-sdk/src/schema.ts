/** This package must stay free of runtime dependencies: browser view code imports it too. */

export type ScalarSpec = "string" | "number" | "boolean";

/** An enum spec needs at least one pipe; without one a misspelled scalar like "strng" is accepted as a literal value. */
export type EnumSpec = `${string}|${string}`;

/** A repeated value: `"string[]"`, `"smug|bored[]"`. */
export type ListSpec = `${ScalarSpec}[]` | `${EnumSpec}[]`;

/**
 * Only scalars, enums and their lists can be optional; the `?` goes last.
 * Nested objects and object lists are always required; omitting one usually means a prompt bug.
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
