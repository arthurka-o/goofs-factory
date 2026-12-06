import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ControlDescriptor } from "@goofs/goof-sdk";
import { asDescriptors, pruneControlValues } from "../src/goof/control-values";

const text = (id: string): ControlDescriptor => ({ id, kind: "text", label: id });

/**
 * Persisting a valued control's value is the point — a streamer's board or threshold has to
 * survive a restart and the gap between two streams. These cover the other half: what happens
 * when the control itself goes away, and what must survive anyway.
 */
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

  /**
   * The exclusion that matters. A goof may declare valued controls at runtime that appear in no
   * manifest — a field per persona, a threshold per team — and those are the values a streamer
   * would be most annoyed to lose. The platform cannot tell a runtime-invented id from a stale
   * one, so it only acts on what two manifests disagree about.
   */
  test("a value from no manifest at all is left alone", () => {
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

  test("a manifest that predates the current shape reads as empty rather than throwing", () => {
    assert.deepEqual(asDescriptors(null), []);
    assert.deepEqual(asDescriptors({ not: "an array" }), []);
    assert.equal(asDescriptors([text("a")]).length, 1);
  });
});
