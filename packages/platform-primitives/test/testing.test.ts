import assert from "node:assert/strict";
import { test } from "node:test";
import type { GoofCapability, GoofStart, GoofTestCase, PlatformId } from "@goofs/goof-sdk";
import { runGoofTests } from "../src/testing";

/**
 * The bundle test run itself, driven by the smallest goofs that show each property. The run
 * builds the real context, so what a case sees here is what the platform would see.
 */

type Case = GoofTestCase<unknown, PlatformId>;
type Step = Parameters<Case["run"]>[0];

function run(
  start: GoofStart<unknown, PlatformId>,
  cases: Case[],
  capabilities?: readonly GoofCapability[]
) {
  return runGoofTests({ start, initialState: {}, cases, capabilities });
}

test("a bundle's own run raises the capability warning its declaration earns", async () => {
  const start: GoofStart<unknown, PlatformId> = (goof) => {
    goof.chat.onMessage(() => {});
  };
  const warns = (step: Step) =>
    step.logs().some((entry) => entry.message.includes("without declaring"));

  const undeclared = await run(
    start,
    [{ name: "reads chat", run: (step) => step.assert(warns(step), "undeclared, so it must warn") }],
    []
  );
  assert.equal(undeclared[0].passed, true, undeclared[0].error);

  const declared = await run(
    start,
    [{ name: "reads chat", run: (step) => step.assert(!warns(step), "declared, so it must not") }],
    ["chat:read"]
  );
  assert.equal(declared[0].passed, true, declared[0].error);
});

test("a case that fails still runs the goof's cleanup", async () => {
  let cleaned = 0;
  const results = await run(
    () => () => {
      cleaned += 1;
    },
    [{ name: "fails", run: (step) => step.assert(false, "deliberately") }]
  );

  assert.equal(results[0].passed, false);
  assert.equal(cleaned, 1, "a failing goof still has to release what it opened");
});

test("a second line from one speaker waits for the channel, and the newest line wins", async () => {
  const start: GoofStart<unknown, PlatformId> = (goof) => {
    goof.controls.on("go", () => {
      for (const line of ["one", "two", "three"]) void goof.tts.speak(line, { as: "host" });
    });
  };
  const spoken = (step: Step) => step.spoken().map((line) => line.text);

  const results = await run(start, [
    {
      name: "three lines at once",
      async run(step) {
        await step.press("go");
        step.assertEqual(spoken(step), ["one"], "the channel is busy while the first line plays");
        await step.advance(60_000);
        step.assertEqual(spoken(step), ["one", "three"], "the newest line is spoken, the middle one dropped");
      },
    },
  ]);

  assert.equal(results[0].passed, true, results[0].error);
});

test("a pinned answer the goof could never have received fails the case", async () => {
  const start: GoofStart<unknown, PlatformId> = (goof) => {
    goof.controls.on("ask", () => goof.llm.generateObject("what happens?", { line: "string" }));
    goof.controls.on("askText", () => goof.llm.complete("say something"));
  };

  const results = await run(start, [
    {
      name: "text pinned for an object call",
      async run(step) {
        step.llm(["prose"]);
        await step.press("ask");
      },
    },
    {
      name: "an object that does not fit the declared shape",
      async run(step) {
        step.llm([{ line: 42 }]);
        await step.press("ask");
      },
    },
    {
      name: "an object pinned for a text call",
      async run(step) {
        step.llm([{ line: "prose" }]);
        await step.press("askText");
      },
    },
    {
      name: "a pin that fits is answered",
      async run(step) {
        step.llm([{ line: "a line" }]);
        await step.press("ask");
      },
    },
  ]);

  assert.deepEqual(
    results.map((result) => result.passed),
    [false, false, false, true],
    results.map((result) => result.error).join(" | ")
  );
});
