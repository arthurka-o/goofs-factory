import { test } from "node:test";
import assert from "node:assert/strict";
import { registerIntegrations, PROVENANCE_MARKERS, deriveSurface, type SurfaceSlots } from "../src/surface";
// Reached by path rather than as `@goofs/twitch`: the harness must not depend on an integration
// package, so its own test reaches across instead. The assertion is against the real ABI.
import { TWITCH_ABI } from "../../integrations/twitch/src/abi";

registerIntegrations([TWITCH_ABI]);

const SLOTS: (keyof SurfaceSlots)[] = [
  "surface",
  "testing_surface",
  "capabilities",
  "controls",
  "platforms",
];

test("every slot is text a prompt can use, and the same bytes on the next call", () => {
  for (const platforms of [[], ["twitch"]] as const) {
    const first = deriveSurface(platforms);
    const second = deriveSurface(platforms);
    for (const slot of SLOTS) {
      assert.ok(first[slot].length > 0, `${slot} is empty for [${platforms.join(",")}]`);
      assert.equal(second[slot], first[slot], `${slot} changed between two calls`);
    }
  }
});

test("a goof that picked no platform is not shown Twitch's declarations", () => {
  const neutral = deriveSurface([]);
  const twitch = deriveSurface(["twitch"]);
  for (const declaration of ["interface TwitchContext {", "interface TwitchEvents {", "onRaid("]) {
    assert.ok(twitch.surface.includes(declaration), `${declaration} is missing from the Twitch surface`);
    assert.ok(!neutral.surface.includes(declaration), `${declaration} leaked into the neutral surface`);
  }
  assert.ok(!neutral.capabilities.includes("twitch:"), "a neutral goof was offered Twitch reach");
  assert.ok(twitch.capabilities.split("\n").includes("- twitch:viewers"));
});

test("what the slots list is read out of the declarations", () => {
  const { capabilities, controls } = deriveSurface([]);
  assert.ok(capabilities.split("\n").includes("- chat:send"));
  assert.ok(controls.split("\n").includes("- audio"));
});

test("no provenance marker reaches a prompt", () => {
  for (const platforms of [[], ["twitch"]] as const) {
    const { surface, testing_surface } = deriveSurface(platforms);
    for (const marker of PROVENANCE_MARKERS) {
      assert.ok(!surface.includes(marker), `${marker} is in the surface`);
      assert.ok(!testing_surface.includes(marker), `${marker} is in the testing surface`);
    }
  }
});

test("a primitive's usage example travels with its declaration", () => {
  const { surface } = deriveSurface([]);
  assert.ok(surface.includes('@example <Anchor at="top-center">'));
  assert.ok(surface.includes('<SpeakingAvatar speaker="narrator"'));
});

test("a platform named twice is one platform", () => {
  const once = deriveSurface(["twitch"]);
  const twice = deriveSurface(["twitch", "twitch"]);
  // The same memo key, so the second call returns the surface that was already built rather
  // than a second one under the key "twitch,twitch".
  assert.equal(twice, once, "a repeated platform built a second surface");
  for (const slot of SLOTS) {
    assert.equal(twice[slot], once[slot], `${slot} differs for a repeated platform`);
  }
});
