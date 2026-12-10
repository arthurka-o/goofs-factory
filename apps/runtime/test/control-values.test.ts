import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ControlDescriptor } from "@goofs/goof-sdk";
import { pruneControlValues } from "../src/goof/control-values";

const text = (id: string): ControlDescriptor => ({ id, kind: "text", label: id });

describe("stale control values are dropped when the code stops declaring them", () => {
  test("a control the new version does not declare loses its value", () => {
    const { values, dropped } = pruneControlValues(
      { keep: "still here", gone: "left over" },
      [text("keep"), text("gone")],
      [text("keep")]
    );

    assert.deepEqual(values, { keep: "still here" });
    assert.deepEqual(dropped, ["gone"]);
  });

  /** Valued controls declared only at runtime are never dropped: the platform cannot tell a runtime-invented id from a stale one, so it only acts where two declarations disagree. */
  test("a value from no declaration at all is left alone", () => {
    const { values, dropped } = pruneControlValues(
      { "persona:3": "Tony", declared: "x" },
      [text("declared")],
      [text("declared")]
    );

    assert.deepEqual(values, { "persona:3": "Tony", declared: "x" });
    assert.deepEqual(dropped, []);
  });

  test("nothing is rewritten when no control was removed", () => {
    const before = { a: "1" };
    const { values, dropped } = pruneControlValues(before, [text("a")], [text("a"), text("b")]);

    assert.equal(values, before, "an untouched row should not be rewritten at all");
    assert.deepEqual(dropped, []);
  });
});
