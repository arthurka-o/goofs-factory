import { test } from "node:test";
import assert from "node:assert/strict";
import { lintBundle } from "../src/lint";
import { deriveSurface, registerDrivers } from "../src/surface";
// Reached by path, as `surface.test.ts` does: the harness must not depend on a driver package.
import { TWITCH_DRIVER_INFO } from "../../integrations/twitch/src/driver";

registerDrivers([TWITCH_DRIVER_INFO]);

/**
 * The prompt surface is every declaration the SDK barrel reaches, so driver machinery exported
 * from the barrel is inlined into every generation prompt and importable by every bundle.
 */
const DRIVER_MACHINERY = [
  "DriverInfo",
  "DriverHooks",
  "TwitchDriver",
  "publicActing",
  "interface Driver<",
];

test("the driver vocabulary is not in the prompt surface", () => {
  for (const picked of [[], ["twitch"]] as const) {
    const { surface, testing_surface } = deriveSurface(picked);
    for (const name of DRIVER_MACHINERY) {
      assert.ok(!surface.includes(name), `${name} is in the surface for [${picked.join(",")}]`);
      assert.ok(
        !testing_surface.includes(name),
        `${name} is in the testing surface for [${picked.join(",")}]`
      );
    }
  }
});

test("a bundle cannot import the driver module", () => {
  const messages = lintBundle({
    "logic.ts": `import type { DriverInfo } from "@goofs/goof-sdk/driver";`,
  })
    .map((problem) => problem.message)
    .join(" | ");
  assert.match(messages, /never imported/);
  assert.match(messages, /@goofs\/goof-sdk\/driver/);
});
