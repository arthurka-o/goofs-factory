import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { InferObject, ObjectSpec } from "@goofs/goof-sdk";
import { SchemaSpecError, describeSpec, objectToZod } from "../src/schema";

/** Parses `value` against the schema built from `spec`, or reports why it didn't. */
function check(spec: ObjectSpec, value: unknown) {
  return objectToZod(spec).safeParse(value);
}

describe("a goof's shape descriptor becomes a schema", () => {
  test("scalars accept their own type and refuse the others", () => {
    const spec = { name: "string", age: "number", alive: "boolean" } as const;

    assert.equal(check(spec, { name: "Noodle", age: 4, alive: true }).success, true);
    assert.equal(check(spec, { name: "Noodle", age: "four", alive: true }).success, false);
    assert.equal(check(spec, { name: "Noodle", alive: true }).success, false);
  });

  test("an enum accepts only what it lists", () => {
    const spec = { mood: "smug|panicked|bored" } as const;

    assert.equal(check(spec, { mood: "panicked" }).success, true);
    assert.equal(check(spec, { mood: "furious" }).success, false);
  });

  test("a list is a list of whatever it names, including enums", () => {
    const spec = { targets: "string[]", moods: "smug|bored[]" } as const;

    assert.equal(check(spec, { targets: ["a", "b"], moods: ["smug"] }).success, true);
    assert.equal(check(spec, { targets: [], moods: [] }).success, true);
    assert.equal(check(spec, { targets: [1], moods: ["smug"] }).success, false);
    assert.equal(check(spec, { targets: ["a"], moods: ["furious"] }).success, false);
  });

  test("an optional field may be absent, and is still checked when present", () => {
    const spec = { line: "string", note: "string?", tags: "string[]?" } as const;

    assert.equal(check(spec, { line: "hi" }).success, true);
    assert.equal(check(spec, { line: "hi", note: "aside", tags: ["a"] }).success, true);
    assert.equal(check(spec, { line: "hi", note: 7 }).success, false);
  });

  test("objects nest, and lists of objects are written as one example element", () => {
    const spec = {
      scene: { place: "string", threat: "number" },
      panels: [{ speaker: "string", line: "string" }],
    } as const;

    assert.equal(
      check(spec, {
        scene: { place: "a cave", threat: 3 },
        panels: [{ speaker: "Noodle", line: "hi" }],
      }).success,
      true
    );
    assert.equal(
      check(spec, { scene: { place: "a cave" }, panels: [] }).success,
      false,
      "a missing nested field is still a missing field"
    );
  });

  /**
   * The case that makes a pipe mandatory. A single-alternative enum is indistinguishable from
   * a misspelled scalar, and guessing "enum" would build a schema that only ever accepts the
   * literal text `"strng"` — a goof that fails on every call, for a reason nothing reports.
   */
  test("a misspelled type is refused rather than read as a one-value enum", () => {
    assert.throws(() => objectToZod({ oops: "strng" } as unknown as ObjectSpec), SchemaSpecError);
    assert.throws(() => objectToZod({ oops: "a|" } as unknown as ObjectSpec), SchemaSpecError);
    assert.throws(() => objectToZod({} as ObjectSpec), SchemaSpecError);
  });

  test("the error names the field, including inside a nested object", () => {
    assert.throws(
      () => objectToZod({ scene: { threat: "nmbr" } } as unknown as ObjectSpec),
      /scene\.threat/
    );
  });

  test("the shape put in the prompt is generated from the same descriptor", () => {
    // Not a formatting assertion — the point is that one descriptor feeds both the prompt and
    // the validation, which is exactly what the hand-rolled version could not guarantee.
    const spec = { line: "string", hpDelta: "number" } as const;
    const described = describeSpec(spec);

    assert.ok(described.includes("line"));
    assert.ok(described.includes("hpDelta"));
    assert.deepEqual(JSON.parse(described), spec);
  });
});

/**
 * Type-level assertions, in a function nothing calls.
 *
 * `pnpm typecheck` covers this directory, so a broken inference fails the build. It is never
 * invoked because the value is a cast rather than a real object — the assertions are about
 * what the compiler believes, and running them would only dereference `undefined`.
 *
 * These carry as much weight as the parsing tests above. A descriptor that inferred `unknown`
 * would move the hand-written validation rather than remove it, and would leave M6's
 * `tsc --noEmit` unable to relate what the model was asked for to what the logic does with it.
 */
type Turn = InferObject<{
  readonly line: "string";
  readonly hpDelta: "number";
  readonly alive: "boolean";
  readonly mood: "smug|panicked|bored";
  readonly targets: "string[]";
  readonly note: "string?";
  readonly scene: { readonly place: "string" };
  readonly panels: readonly [{ readonly speaker: "string" }];
}>;

function inferenceHolds(turn: Turn): void {
  const line: string = turn.line;
  const hpDelta: number = turn.hpDelta;
  const alive: boolean = turn.alive;
  const mood: "smug" | "panicked" | "bored" = turn.mood;
  const targets: string[] = turn.targets;
  const note: string | undefined = turn.note;
  const place: string = turn.scene.place;
  const speaker: string | undefined = turn.panels[0]?.speaker;

  // @ts-expect-error a line is a string, not a number
  const wrongScalar: number = turn.line;
  // @ts-expect-error an optional field may be absent
  const wrongOptional: string = turn.note;
  // @ts-expect-error "furious" was never one of the alternatives
  const wrongEnum: "furious" = turn.mood;
  // @ts-expect-error nothing declared this field
  const missing = turn.nope;

  void [line, hpDelta, alive, mood, targets, note, place, speaker];
  void [wrongScalar, wrongOptional, wrongEnum, missing];
}

void inferenceHolds;

describe("the inferred type describes what actually comes back", () => {
  /**
   * The two halves meeting: a value parsed by the schema built from a descriptor is assignable
   * to the type inferred from that same descriptor. If the converter and the inference ever
   * disagree about a case, this is where it shows.
   */
  test("a parsed value satisfies the inferred type", () => {
    const spec = {
      line: "string",
      hpDelta: "number",
      mood: "smug|bored",
      note: "string?",
      panels: [{ speaker: "string" }],
    } as const;

    const parsed = objectToZod(spec).parse({
      line: "I roll to disbelieve.",
      hpDelta: -3,
      mood: "smug",
      panels: [{ speaker: "Noodle" }],
    }) as InferObject<typeof spec>;

    assert.equal(parsed.line, "I roll to disbelieve.");
    assert.equal(parsed.hpDelta, -3);
    assert.equal(parsed.mood, "smug");
    assert.equal(parsed.note, undefined);
    assert.equal(parsed.panels[0]?.speaker, "Noodle");
  });
});
