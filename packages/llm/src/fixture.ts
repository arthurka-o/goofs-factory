import { z } from "zod";
import type { GenerateObjectOptions, LlmProvider, LlmUsage } from "./types";

/**
 * Scripted model output for any prompt, with no credentials and no metered spend — the
 * counterpart of `@goofs/tts`'s fixture, and what makes a rehearsal runnable on a fresh checkout.
 *
 * Deterministic per prompt, so a rehearsal can be repeated: "it broke when chat said something
 * weird" is only actionable if the weird thing comes back. It is emphatically not a simulator: it
 * does not read the prompt, and its strings come from a fixed bank. Use it to prove the wiring
 * runs; use a real vendor to judge anything about quality.
 */
export function createFixtureProvider(): LlmProvider {
  return {
    name: "fixture",
    real: false,
    model: "fixture",

    async generateText(opts) {
      const text = pick(LINES, seedOf(opts.prompt));
      return { text, usage: estimateUsage(opts.system, opts.prompt, text) };
    },

    async generateObject<T>(opts: GenerateObjectOptions<T>) {
      // Driven off `z.toJSONSchema` rather than zod's internals: `_def` shapes are private and
      // have already moved once between zod majors. Unrepresentable pieces become `{}` instead of
      // throwing — a fixture that refuses to run is worse than one the caller then rejects.
      const shape = z.toJSONSchema(opts.schema as z.ZodType, { unrepresentable: "any" }) as JsonSchema;
      const parsed = opts.schema.safeParse(fill(shape, seedOf(opts.prompt)));
      // Parsed rather than returned raw, so a shape the fixture cannot satisfy fails here, loudly,
      // rather than three layers up in code that had every right to trust the contract.
      if (!parsed.success) {
        throw new Error(
          `[llm fixture] could not build a value matching the requested schema: ${parsed.error.message}`
        );
      }
      return {
        object: parsed.data,
        usage: estimateUsage(opts.system, opts.prompt, JSON.stringify(parsed.data)),
      };
    },
  };
}

/* ---------------------------------------------------------------------------------------- */

/** Chat-shaped, because the first caller is dry-mode's auto-chatter and lorem ipsum would not look like a stream. */
const LINES = [
  "let's gooo",
  "wait what just happened",
  "no shot that worked",
  "chat is this real",
  "I've been here since the start btw",
  "PogChamp",
  "someone clip that",
  "this is peak content",
  "F",
  "actually insane",
  "hi mods",
  "first time catching you live!",
];

const WORDS = ["goblin", "pixel", "banana", "wizard", "toaster", "midnight", "cactus", "velvet"];

interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
}

/** One value satisfying a JSON Schema. Optional properties are filled too: they are the fields a caller forgets to handle. */
function fill(schema: JsonSchema, seed: number, depth = 0): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return pick(schema.enum, seed);
  const branches = schema.anyOf ?? schema.oneOf;
  if (branches?.length) return fill(pick(branches, seed), seed + 1, depth + 1);
  if (schema.allOf?.length) {
    return Object.assign({}, ...schema.allOf.map((branch, i) => fill(branch, seed + i, depth + 1)));
  }

  const min = schema.minimum ?? schema.exclusiveMinimum;
  const max = schema.maximum ?? schema.exclusiveMaximum;
  switch (Array.isArray(schema.type) ? schema.type[0] : schema.type) {
    case "string": {
      // Padded rather than picked again: no bank can be guaranteed to hold a line of a given length.
      const line = pick(LINES, seed).slice(0, schema.maxLength ?? Infinity);
      return line.padEnd(schema.minLength ?? 0, "…");
    }
    case "number":
    case "integer": {
      // A fraction strictly inside the range clears both ends whether or not they are open, and is
      // the one case whole steps cannot serve: `gt(0)` with `lt(1)` has no integer between them.
      if (schema.type === "number" && min !== undefined && max !== undefined) {
        return min + (max - min) * (((seed % 100) + 1) / 101);
      }
      let lower = min === undefined ? 0 : schema.minimum === undefined ? min + 1 : min;
      let upper = max === undefined ? undefined : schema.maximum === undefined ? max - 1 : max;
      if (schema.type === "integer") {
        lower = Math.ceil(lower);
        upper = upper === undefined ? undefined : Math.floor(upper);
      }
      // An upper below the lower is an unsatisfiable schema, and the `safeParse` above says so.
      const spread = upper === undefined ? 100 : Math.floor(upper - lower) + 1;
      return spread <= 0 ? lower : lower + (seed % spread);
    }
    case "boolean":
      return seed % 2 === 0;
    case "null":
      return null;
    case "array": {
      // Depth-capped, because a self-referential schema would otherwise recurse forever. The cap
      // wins over `minItems`: failing `safeParse` beats a stack overflow.
      const wanted = Math.max(schema.minItems ?? 0, 2);
      const count = depth > 4 ? 0 : Math.min(wanted, schema.maxItems ?? wanted);
      const items = schema.items ?? { type: "string" };
      return Array.from({ length: count }, (_, i) => fill(items, seed + i, depth + 1));
    }
    default: {
      // An unconstrained object, or a type zod could not represent: a string is the useful guess.
      if (!schema.properties) return schema.type === "object" ? {} : pick(WORDS, seed);
      return Object.fromEntries(
        Object.entries(schema.properties).map(([key, value], i) => [key, fill(value, seed + i, depth + 1)])
      );
    }
  }
}

/** FNV-1a. Small, dependency-free, and stable across processes — which is the whole point. */
function seedOf(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function pick<T>(items: readonly T[], seed: number): T {
  return items[seed % items.length];
}

/**
 * Estimated, and labelled as such by `provider: "fixture"` on every row. Zeroes would be the
 * literal answer but would leave the metering path unexercised except against a paid vendor —
 * the one place a bug in it is expensive.
 */
function estimateUsage(system: string | undefined, prompt: string, output: string): LlmUsage {
  const tokens = (text: string) => Math.ceil(text.length / 4);
  return {
    provider: "fixture",
    model: "fixture",
    inputTokens: tokens(system ?? "") + tokens(prompt),
    outputTokens: tokens(output),
  };
}
