import assert from "node:assert/strict";
import { test } from "node:test";
import { IMPLEMENTED_CAPABILITIES } from "@goofs/goof-sdk";
import { abiCapabilityTokens } from "@goofs/goof-sdk/abi";
import { TWITCH_ABI } from "../src/abi";

test("every capability the ABI offers is one a bundle may declare", () => {
  for (const token of abiCapabilityTokens(TWITCH_ABI)) {
    assert.ok(
      (IMPLEMENTED_CAPABILITIES as readonly string[]).includes(token),
      `${token} is advertised in the generation prompt, and a bundle declaring it would be rejected`
    );
  }
});
