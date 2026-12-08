import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultStep, parseStep } from "../src/app/control/[instanceId]/StepNav";

test("a step in the URL wins when it is one of the three", () => {
  assert.equal(parseStep("ready"), "ready");
  assert.equal(parseStep("rehearse"), "rehearse");
  assert.equal(parseStep("live"), "live");
});

test("anything else in the URL is ignored", () => {
  assert.equal(parseStep(undefined), null);
  assert.equal(parseStep(""), null);
  assert.equal(parseStep("setup"), null);
});

test("a goof that is not running opens on Ready", () => {
  assert.equal(defaultStep(false, "live"), "ready");
  assert.equal(defaultStep(false, "test"), "ready");
});

test("a running goof opens where it is running", () => {
  assert.equal(defaultStep(true, "live"), "live");
  assert.equal(defaultStep(true, "test"), "rehearse");
});
