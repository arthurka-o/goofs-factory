import { z } from "zod";
import type { FieldSpec, ObjectSpec } from "@goofs/goof-sdk";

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
  // A one-option descriptor like "strng" must be rejected, not turned into a literal-only schema
  // that accepts only that text and fails at runtime on every call with no diagnostic.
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

/** Naming the shape in the prompt measurably improves output quality, at a cost of a few dozen tokens. */
export function describeSpec(spec: ObjectSpec): string {
  return JSON.stringify(spec, null, 2);
}
