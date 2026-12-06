import { test } from "node:test";
import assert from "node:assert/strict";
import type { PlatformId } from "@goofs/goof-sdk";
import { deriveSurface, registerIntegrations } from "../src/surface";
import { TWITCH_ABI } from "../../integrations/twitch/src/abi";

// This file registers nothing at module scope: the empty-registry case is the point of it.
// `registerIntegrations` drops the memoized slots, so each test's registration is honoured.

test("a surface cannot be derived before anything is registered", () => {
  registerIntegrations([]);
  assert.throws(() => deriveSurface([]), /No integration is registered, so no surface can be derived/);
});

test("a platform no integration is registered for is refused, naming what is", () => {
  registerIntegrations([TWITCH_ABI]);
  assert.throws(
    () => deriveSurface(["youtube" as PlatformId]),
    /No integration is registered for youtube\. Registered: twitch\./
  );
});

test("an ABI naming a declaration no contract package emits is refused", () => {
  registerIntegrations([{ ...TWITCH_ABI, declarations: ["twitch.tsx"] }]);
  assert.throws(() => deriveSurface([]), /names the declaration "twitch\.tsx"/);
});
