import { test } from "node:test";
import assert from "node:assert/strict";
import { PROVENANCE_MARKERS, createLookup, deriveSurface, type SurfaceSlots } from "../src/surface";

const SLOTS: (keyof SurfaceSlots)[] = [
  "surface",
  "sdk_index",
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
    const { surface, testing_surface, sdk_index } = deriveSurface(platforms);
    for (const marker of PROVENANCE_MARKERS) {
      assert.ok(!surface.includes(marker), `${marker} is in the surface`);
      assert.ok(!testing_surface.includes(marker), `${marker} is in the testing surface`);
      assert.ok(!sdk_index.includes(marker), `${marker} is in the index`);
    }
  }
});

test("a primitive's usage example travels with its declaration", () => {
  const { surface } = deriveSurface([]);
  assert.ok(surface.includes('@example <Anchor at="top-center">'));
  assert.ok(surface.includes('<SpeakingAvatar speaker="narrator"'));
});

test("lookup answers from the same declarations the surface prints", () => {
  const { surface } = deriveSurface(["twitch"]);
  const lookup = createLookup(["twitch"]);
  for (const name of ["GoofContext", "ControlDescriptor", "TwitchContext", "Stage"]) {
    const answer = lookup([name]);
    assert.ok(answer.length > 0, `lookup(${name}) said nothing`);
    assert.ok(surface.includes(answer), `lookup(${name}) is not text the surface contains`);
  }
});

test("a name that is not there gets a note naming what is closest", () => {
  const lookup = createLookup([]);
  const answer = lookup(["GoofContxt", "chat.onMessage"]);
  assert.match(answer, /No declaration named GoofContxt\. Closest: .*GoofContext/);
  assert.match(answer, /No declaration named chat\.onMessage\./);
  assert.match(lookup(["TwitchContext"]), /No declaration named TwitchContext/);
});
