import { test } from "node:test";
import assert from "node:assert/strict";
import { lintBundle } from "../src/lint";
import { deriveSurface, registerIntegrations } from "../src/surface";
// Reached by path, as `surface.test.ts` does: the harness must not depend on an integration package.
import { TWITCH_ABI } from "../../integrations/twitch/src/abi";

registerIntegrations([TWITCH_ABI]);

/**
 * The prompt surface is every declaration the SDK barrel reaches, so platform machinery exported
 * from the barrel is inlined into every generation prompt and importable by every bundle.
 */
const PLATFORM_MACHINERY = [
  "IntegrationAbi",
  "AbiFunction",
  "AbiKind",
  "abiCapabilityTokens",
  "interface Integration {",
];

test("the ABI vocabulary is not in the prompt surface", () => {
  for (const platforms of [[], ["twitch"]] as const) {
    const { surface, testing_surface } = deriveSurface(platforms);
    for (const name of PLATFORM_MACHINERY) {
      assert.ok(!surface.includes(name), `${name} is in the surface for [${platforms.join(",")}]`);
      assert.ok(
        !testing_surface.includes(name),
        `${name} is in the testing surface for [${platforms.join(",")}]`
      );
    }
  }
});

test("a bundle cannot import the ABI module", () => {
  const messages = lintBundle({
    "logic.ts": `import { abiCapabilityTokens } from "@goofs/goof-sdk/abi";`,
  })
    .map((problem) => problem.message)
    .join(" | ");
  assert.match(messages, /capabilities are handed in, never imported/);
});
