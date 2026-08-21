import { z } from "zod";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmCompletion,
  LlmObjectCompletion,
  LlmProvider,
  LlmUsage,
} from "./types";

/**
 * Scripted model output, returned for any prompt, with no credentials and no metered spend.
 *
 * The exact counterpart of `@goofs/tts`'s `fixture` provider, and it exists for the same
 * reason: without it, every caller has to carry its own `isLlmConfigured()` branch and its own
 * canned fallback, which is a fallback path nobody tests and a vendor check leaking into code
 * that should not know vendors exist. One stand-in behind the provider interface deletes all
 * of them.
 *
 * It is what makes rehearsal runnable on a fresh checkout. Dry-mode's whole promise is that a
 * goof cannot tell it is being rehearsed, and a rehearsal that needs an API key to generate a
 * chat line is one most people will never run.
 *
 * **Deterministic, deliberately.** The same prompt returns the same output for the life of the
 * process, because a rehearsal you cannot repeat is a poor debugging tool — "it broke when
 * chat said something weird" is only actionable if the weird thing comes back. Determinism is
 * seeded from the prompt rather than a counter so it survives restarts and does not depend on
 * call order.
 *
 * It is emphatically **not** a simulator. It does not read the prompt, does not follow
 * instructions in it, and its strings are drawn from a fixed bank. Use it to prove the wiring
 * runs; use a real vendor to judge anything about quality.
 */
export function createFixtureProvider(): LlmProvider {
  return {
    name: "fixture",
    real: false,
    model: "fixture",

    async generateText(opts: GenerateTextOptions): Promise<LlmCompletion> {
      const text = pick(LINES, seedOf(opts.prompt));
      return { text, usage: estimateUsage(opts.system, opts.prompt, text) };
    },

    async generateObject<T>(
      opts: GenerateObjectOptions<T>
    ): Promise<LlmObjectCompletion<T>> {
      const seed = seedOf(opts.prompt);
      const shape = z.toJSONSchema(opts.schema as z.ZodType, {
        // The schema is ours to satisfy, not to publish. Unrepresentable pieces become
        // `{}` rather than throwing, and `fill` treats those as strings — a fixture that
        // refuses to run is worse than one that returns something the caller then rejects.
        unrepresentable: "any",
      });
      const object = fill(shape as JsonSchema, seed, 0) as T;

      // Parsed rather than returned raw: if the fixture cannot satisfy the caller's schema,
      // that must fail here, loudly, in a test — not three layers up as a confusing shape
      // error in code that had every right to trust the contract.
      const parsed = opts.schema.safeParse(object);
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

/**
 * Short, chat-shaped lines, because the first caller is dry-mode's auto-chatter and a bank of
 * lorem ipsum would make a rehearsal look nothing like a stream. Anything else calling this
 * gets chat-shaped text too, which is the honest signal that a fixture is answering.
 */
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

const WORDS = [
  "goblin",
  "pixel",
  "banana",
  "wizard",
  "toaster",
  "midnight",
  "cactus",
  "velvet",
];

interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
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

/**
 * Builds one value satisfying a JSON Schema.
 *
 * Driven off `z.toJSONSchema` rather than zod's internals on purpose: `_def` shapes are
 * private and have already been reorganised once between zod majors, and this file existing
 * to make tests reliable would be self-defeating if a dependency bump broke it silently.
 *
 * Optional properties are filled too. A fixture that returns the bare minimum would make
 * every optional field permanently untested, and those are exactly the fields a caller
 * forgets to handle.
 */
function fill(schema: JsonSchema, seed: number, depth: number): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum && schema.enum.length > 0) return pick(schema.enum, seed);

  const branches = schema.anyOf ?? schema.oneOf;
  if (branches && branches.length > 0) return fill(pick(branches, seed), seed + 1, depth + 1);
  if (schema.allOf && schema.allOf.length > 0) {
    return Object.assign({}, ...schema.allOf.map((s, i) => fill(s, seed + i, depth + 1)));
  }

  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;

  switch (type) {
    case "string": {
      const line = pick(LINES, seed);
      const capped = schema.maxLength === undefined ? line : line.slice(0, schema.maxLength);
      // Padded rather than picked-again: no bank of canned lines can be guaranteed to contain
      // one of a given length, and a fixture that sometimes satisfies a schema is worse than
      // one that always does.
      return capped.length < (schema.minLength ?? 0)
        ? capped.padEnd(schema.minLength!, "…")
        : capped;
    }
    case "number":
    case "integer": {
      const integral = type === "integer";
      const rawMin = schema.minimum ?? schema.exclusiveMinimum;
      const rawMax = schema.maximum ?? schema.exclusiveMaximum;
      const minOpen = schema.minimum === undefined && schema.exclusiveMinimum !== undefined;
      const maxOpen = schema.maximum === undefined && schema.exclusiveMaximum !== undefined;

      // A fraction strictly inside the range clears both ends whether or not they are open,
      // and it is the one case stepping by whole numbers cannot serve: `gt(0)` with `lt(1)`
      // leaves no integer between the bounds at all.
      if (!integral && rawMin !== undefined && rawMax !== undefined) {
        return rawMin + (rawMax - rawMin) * (((seed % 100) + 1) / 101);
      }

      let lower = rawMin === undefined ? 0 : minOpen ? rawMin + 1 : rawMin;
      let upper = rawMax === undefined ? undefined : maxOpen ? rawMax - 1 : rawMax;
      if (integral) {
        lower = Math.ceil(lower);
        if (upper !== undefined) upper = Math.floor(upper);
      }
      // Spread across the whole permitted range rather than always returning the lower bound,
      // so a caller that only ever sees the minimum does not mistake it for a real value. An
      // upper below the lower is an unsatisfiable schema; `safeParse` above is what says so.
      const spread = upper === undefined ? 100 : Math.floor(upper - lower) + 1;
      return spread <= 0 ? lower : lower + (seed % spread);
    }
    case "boolean":
      return seed % 2 === 0;
    case "null":
      return null;
    case "array": {
      // Depth-capped, because a self-referential schema would otherwise recurse forever and
      // a stack overflow inside a test fixture is a miserable thing to debug.
      // Two items by default — one would leave "handles more than a single element" untested —
      // but never more than the schema allows. The depth cap wins over `minItems`, because a
      // self-referential schema with a non-zero minimum cannot be built at any depth, and
      // failing `safeParse` beats recursing until the stack goes.
      const minItems = schema.minItems ?? 0;
      const wanted = Math.max(minItems, 2);
      const count = depth > 4 ? 0 : Math.min(wanted, schema.maxItems ?? wanted);
      const items = schema.items ?? { type: "string" };
      return Array.from({ length: count }, (_, i) => fill(items, seed + i, depth + 1));
    }
    case "object":
    default: {
      if (!schema.properties) {
        // An unconstrained object, or a type zod could not represent. A string is the most
        // useful guess: it satisfies `z.any()` and `z.unknown()`, which is what these are.
        return type === "object" ? {} : pick(WORDS, seed);
      }
      const out: Record<string, unknown> = {};
      let i = 0;
      for (const [key, value] of Object.entries(schema.properties)) {
        out[key] = fill(value, seed + i++, depth + 1);
      }
      return out;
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
 * Estimated, and labelled as such by `provider: "fixture"` on every row it produces.
 *
 * Zeroes would have been the more literal answer — the call cost nothing — but they would
 * also mean the metering path is never exercised except against a paid vendor, which is the
 * one place a bug in it is expensive. Rough counts keep that path live for free. Nothing
 * prices a row yet, and when something does, the provider name is on it.
 */
function estimateUsage(
  system: string | undefined,
  prompt: string,
  output: string
): LlmUsage {
  const tokens = (text: string) => Math.ceil(text.length / 4);
  return {
    provider: "fixture",
    model: "fixture",
    inputTokens: tokens(system ?? "") + tokens(prompt),
    outputTokens: tokens(output),
  };
}
