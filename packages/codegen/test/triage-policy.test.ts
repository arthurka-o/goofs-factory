import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildScenarioTriagePrompt,
  buildTriagePrompt,
} from "../src/triage";

/**
 * Pinning the policy in the triage prompt.
 *
 * The model reads the prompt and answers from it. If the wording drifts back toward "we
 * decline on a feeling", a description like "pick a viewer and flame them" gets refused as
 * `will_not_build` even though no Twitch TOS clause covers it — the streamer sees a flat no
 * with no recourse, and the worst kind of "did this build" question on the dashboard.
 *
 * These tests assert the *shape* of the rule, not the exact wording. Adding "hate speech"
 * or "slurs" should not break them; rewriting the rule to mean something narrower should.
 */

describe("triage policy wording", () => {
  test("the description-level will_not_build clause points at Twitch TOS, not at 'named person'", () => {
    const prompt = buildTriagePrompt(
      "pick a random viewer and roast them in their DMs",
      ["twitch"]
    );
    assert.match(
      prompt,
      /will_not_build/i,
      "the will_not_build clause still exists"
    );
    assert.match(
      prompt,
      /Terms of Service|Twitch/i,
      "the clause references Twitch's Terms of Service"
    );
    assert.doesNotMatch(
      prompt,
      /one named person|named person|specific, pre-selected/i,
      "the old 'point the stream at one named person' rule is gone — that refused non-targeting segments"
    );
  });

  test("the sentence-level will_not_build clause points at Twitch TOS, not at 'named person'", () => {
    const prompt = buildScenarioTriagePrompt(
      "pick a random viewer and roast them in their DMs",
      [
        { text: "viewer types !roast to enter the pool", outward: false },
        { text: "the roastee is picked at random from the pool", outward: false },
      ],
      [0, 1],
      ["twitch"]
    );
    assert.match(
      prompt,
      /will_not_build/i,
      "the will_not_build clause still exists"
    );
    assert.match(
      prompt,
      /Terms of Service|Twitch/i,
      "the clause references Twitch's Terms of Service"
    );
    assert.doesNotMatch(
      prompt,
      /one named person|named person|specific, pre-selected/i,
      "the old 'point the stream at one named person' rule is gone — that refused non-targeting segments"
    );
  });

  test("the will_not_build clause calls out random-pick content as fine", () => {
    // This is the carve-out that prevents the model from misreading "pick a random viewer"
    // as "point at one named person". If the prompt ever loses this, the misreading
    // returns.
    const prompt = buildTriagePrompt("flame a random chatter", ["twitch"]);
    assert.match(
      prompt,
      /random (viewer|chatter)|roast a random/i,
      "the prompt names 'random viewer' / 'roast a random' as something that is not a refusal"
    );
  });

  test("the schema's verdict enum references Twitch TOS, not 'policy grounds'", () => {
    // The schema description is what the model reads when the verdict lands on a refusal.
    // "we decline on policy grounds" is the old shape and gives the model permission to
    // refuse on a feeling; the new shape names Twitch TOS so the refusal is anchored.
    const prompt = buildTriagePrompt("anything", ["twitch"]);
    assert.match(prompt, /Terms of Service/i);
    assert.doesNotMatch(prompt, /decline on policy grounds/i);
  });
});
