import { z } from "zod";
import type { FieldSpec, ObjectSpec } from "@goofs/goof-sdk";

/**
 * Turns a goof's shape descriptor into what the provider interface underneath wants.
 *
 * This conversion is the whole reason `ObjectSpec` can be a plain data literal. The provider
 * takes a Zod schema, and handing *that* to goofs would put a library's vocabulary inside the
 * goof contract and make every generated bundle import it — so the vocabulary stops here,
 * exactly as a TTS vendor's does in `@goofs/tts`. A goof says `"smug|panicked"`; what a model
 * is actually asked for is our business.
 *
 * Deliberately in `platform-primitives` rather than in `@goofs/llm`: the descriptor is part of
 * the goof contract, and `@goofs/llm` is a provider abstraction that knows nothing about goofs
 * and should keep not knowing.
 */

/** Thrown for a descriptor no amount of prompting could satisfy. */
export class SchemaSpecError extends Error {}

const SCALARS: Record<string, () => z.ZodType> = {
  string: () => z.string(),
  number: () => z.number(),
  boolean: () => z.boolean(),
};

function scalarOrEnum(spec: string, path: string): z.ZodType {
  const scalar = SCALARS[spec];
  if (scalar) return scalar();

  const options = spec.split("|");
  // A pipe is what distinguishes an enum from a typo. Without this, `"strng"` becomes a
  // schema accepting only the literal text "strng" — a goof that fails at runtime on every
  // call, for a reason nothing reports.
  if (options.length < 2) {
    throw new SchemaSpecError(
      `${path}: "${spec}" is not a field type. Expected "string", "number", "boolean", ` +
        `a list like "string[]", an enum like "a|b", a nested object, or [{ ... }].`
    );
  }
  if (options.some((option) => option.length === 0)) {
    throw new SchemaSpecError(`${path}: "${spec}" has an empty alternative`);
  }
  return z.enum(options as [string, ...string[]]);
}

function fieldToZod(spec: FieldSpec, path: string): z.ZodType {
  if (typeof spec === "string") {
    // Stripped in the order they are written: `"a|b[]?"` is an optional list of enums.
    let rest: string = spec;
    let optional = false;
    let list = false;
    if (rest.endsWith("?")) {
      optional = true;
      rest = rest.slice(0, -1);
    }
    if (rest.endsWith("[]")) {
      list = true;
      rest = rest.slice(0, -2);
    }

    let schema = scalarOrEnum(rest, path);
    if (list) schema = z.array(schema);
    if (optional) schema = schema.optional();
    return schema;
  }

  if (Array.isArray(spec)) {
    const [element] = spec as readonly [ObjectSpec];
    if (element === undefined || typeof element !== "object" || Array.isArray(element)) {
      throw new SchemaSpecError(
        `${path}: a list of objects is written as one example element, like [{ name: "string" }]`
      );
    }
    return z.array(objectToZod(element, path));
  }

  return objectToZod(spec as ObjectSpec, path);
}

/** `path` is carried only so an error names the field, which is what makes it actionable. */
export function objectToZod(spec: ObjectSpec, path = ""): z.ZodObject {
  const entries = Object.entries(spec);
  if (entries.length === 0) {
    throw new SchemaSpecError(`${path || "shape"}: an object shape must declare at least one field`);
  }

  const shape: Record<string, z.ZodType> = {};
  for (const [field, fieldSpec] of entries) {
    shape[field] = fieldToZod(fieldSpec, path ? `${path}.${field}` : field);
  }
  return z.object(shape);
}

/**
 * The shape restated for the model, in the prompt.
 *
 * Structured-output APIs already constrain generation from the schema, so this is belt and
 * braces — but a field named `hpDelta` typed `number` tells a model nothing about sign or
 * scale, and naming the shape in the prompt measurably improves what comes back. It costs a
 * few dozen tokens and is generated from the same descriptor the validation uses, so the two
 * cannot drift, which was the defect in the hand-rolled version this replaces.
 */
export function describeSpec(spec: ObjectSpec): string {
  return JSON.stringify(spec, null, 2);
}
