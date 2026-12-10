import { test } from "node:test";
import assert from "node:assert/strict";
import type { PickedId } from "@goofs/goof-sdk";
import { deriveSurface, registerDrivers } from "../src/surface";
import { TWITCH_DRIVER_INFO } from "../../integrations/twitch/src/driver";

// This file registers nothing at module scope: the empty-registry case is the point of it.
// `registerDrivers` drops the memoized slots, so each test's registration is honoured.

test("a surface cannot be derived before anything is registered", () => {
  registerDrivers([]);
  assert.throws(() => deriveSurface([]), /No driver is registered, so no surface can be derived/);
});

test("a driver no registry knows is refused, naming what is", () => {
  registerDrivers([TWITCH_DRIVER_INFO]);
  assert.throws(
    () => deriveSurface(["youtube" as PickedId]),
    /No driver is registered for youtube\. Registered: twitch\./
  );
});

test("a driver naming a declaration no contract package emits is refused", () => {
  registerDrivers([{ ...TWITCH_DRIVER_INFO, declarations: ["twitch.tsx"] }]);
  assert.throws(() => deriveSurface([]), /names the declaration "twitch\.tsx"/);
});
