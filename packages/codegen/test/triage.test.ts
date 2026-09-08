import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  LlmAnswerUnusableError,
  type GenerateObjectOptions,
  type GenerateTextOptions,
  type LlmObjectCompletion,
  type LlmProvider,
} from "@goofs/llm";
import { implementedCapabilities } from "../src/surface";
import { triageDescription } from "../src/triage";

/**
 * The gate in front of the money, against a provider that answers from a script.
 *
 * What is worth testing here is not whether a model judges well — it is whether a *bad* answer
 * from one can reach a streamer as a flat no. Triage is the only step in the flow that can end
 * it, so the tests that matter are the ones where the model refuses badly and the code refuses
 * to pass that on.
 */

interface Answer {
  verdict: string;
  reason: string;
  missing: string;
  dropped: string;
  buildable: string;
}

const answer = (over: Partial<Answer> = {}): Answer => ({
  verdict: "build",
  reason: "This is an ordinary chat goof.",
  missing: "",
  dropped: "",
  buildable: "",
  ...over,
});

function scripted(next: Answer): { provider: LlmProvider; prompts: string[] } {
  const prompts: string[] = [];
  const provider: LlmProvider = {
    name: "scripted",
    real: false,
    model: "scripted-1",
    async generateText(_opts: GenerateTextOptions) {
      throw new Error("triage should never ask for prose");
    },
    async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      prompts.push(opts.prompt);
      return {
        object: opts.schema.parse(next),
        usage: { provider: "scripted", model: "scripted-1", inputTokens: 40, outputTokens: 20 },
      };
    },
  };
  return { provider, prompts };
}

const triage = (next: Answer, description = "Read chat messages out loud.") =>
  triageDescription({ provider: scripted(next).provider, description });

/**
 * A gate had no retry until after a real run watched one crash — twice, on two different call
 * sites. `withOneRetry` was scoped to generation rounds, so a vendor returning something
 * unparseable on a triage verdict took the whole job down and told the streamer their goof
 * could not be built, for a transient the next call fixes.
 */
describe("a gate whose answer cannot be read", () => {
  test("asks once more, and bills the answer it threw away", async () => {
    const prompts: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      name: "scripted",
      real: false,
      model: "scripted-1",
      async generateText(_opts: GenerateTextOptions) {
        throw new Error("triage should never ask for prose");
      },
      async generateObject<T>(opts: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
        prompts.push(opts.prompt);
        if (++call === 1) {
          throw new LlmAnswerUnusableError("unusable", {
            usage: { provider: "scripted", model: "scripted-1", inputTokens: 7, outputTokens: 3 },
          });
        }
        return {
          object: opts.schema.parse(answer()),
          usage: { provider: "scripted", model: "scripted-1", inputTokens: 7, outputTokens: 3 },
        };
      },
    };

    let retries = 0;
    const verdict = await triageDescription({
      provider,
      description: "chat picks a colour",
      onRetry: () => retries++,
    });

    assert.equal(verdict.verdict, "build");
    assert.equal(retries, 1);
    assert.equal(prompts.length, 2);
    assert.ok(prompts[1].startsWith(prompts[0]), "the correction is appended, keeping the cache");
    assert.equal(
      verdict.usage.inputTokens,
      14,
      "a gate that quietly paid twice must not report the same number as one that paid once"
    );
    assert.equal(verdict.usage.outputTokens, 6);
  });
});

describe("triage", () => {
  test("a buildable description passes through with its cost attached", async () => {
    const verdict = await triage(answer());

    assert.equal(verdict.verdict, "build");
    assert.equal(verdict.missing, undefined);
    assert.equal(verdict.dropped, undefined);
    // Small, but not free — and a gate that spends unrecorded money is the same bug as a round
    // that does.
    assert.equal(verdict.usage.inputTokens, 40);
  });

  test("a refusal that names what is missing is kept", async () => {
    const verdict = await triage(
      answer({
        verdict: "cannot_build",
        reason: "There is no way to play an uploaded sound.",
        missing: "playing an audio file",
      })
    );

    assert.equal(verdict.verdict, "cannot_build");
    assert.equal(verdict.missing, "playing an audio file");
  });

  /**
   * The rule the whole step turns on. A model asked to judge will sometimes decline on a
   * feeling, and a streamer told no is out of the flow with nothing left to correct it —
   * whereas a generation that fails still ends with something to edit and try again.
   */
  test("a refusal that names nothing is not a refusal", async () => {
    const verdict = await triage(
      answer({ verdict: "cannot_build", reason: "This one feels hard.", missing: "   " })
    );

    assert.equal(verdict.verdict, "build");
    assert.equal(verdict.missing, undefined);
  });

  test("a policy refusal with no reason given is not a refusal either", async () => {
    const verdict = await triage(answer({ verdict: "will_not_build", reason: "" }));

    assert.equal(verdict.verdict, "build");
  });

  test("a policy refusal that says why is kept", async () => {
    const verdict = await triage(
      answer({
        verdict: "will_not_build",
        reason: "This is built to point the stream at one named person.",
      })
    );

    assert.equal(verdict.verdict, "will_not_build");
    assert.equal(verdict.missing, undefined);
  });

  test("a partial yes carries the dropped clause and what to build instead", async () => {
    const verdict = await triage(
      answer({
        reason: "The reading-aloud part is ordinary; the viewer cap is not.",
        dropped: "only ten people can watch",
        buildable: "Everyone's chat messages get read aloud.",
      })
    );

    assert.equal(verdict.verdict, "build");
    assert.equal(verdict.dropped, "only ten people can watch");
    assert.equal(verdict.buildable, "Everyone's chat messages get read aloud.");
  });

  test("a partial yes missing half of itself is an ordinary yes", async () => {
    const verdict = await triage(answer({ dropped: "only ten people can watch" }));

    assert.equal(verdict.verdict, "build");
    // Naming something as set aside without saying what to build instead leaves nothing to
    // put in front of the streamer, and building the description they wrote is the honest read.
    assert.equal(verdict.dropped, undefined);
    assert.equal(verdict.buildable, undefined);
  });
});

describe("what triage is told the platform can do", () => {
  test("the capability list is the one with something behind it", () => {
    const neutral = implementedCapabilities();

    assert.ok(neutral.includes("chat:read"));
    assert.ok(neutral.includes("tts"));
    // A goof that picked no platform is never told about `twitch:*`.
    assert.ok(!neutral.some((c) => c.startsWith("twitch:")));

    const twitch = implementedCapabilities(["twitch"]);
    assert.ok(twitch.includes("twitch:viewers"), "a Twitch goof can reach the viewer count");
    assert.ok(twitch.includes("twitch:events"));
    // Reserved `twitch:*` tokens are in the union but have no namespace, so triage is never
    // told they are available — that is how a viewer-count goof gets built and then cannot
    // do the thing a reserved token names.
    assert.ok(!twitch.includes("twitch:polls"));
    assert.ok(!twitch.includes("twitch:channel-points"));
  });

  test("the prompt states the reach it was derived from, and the description as data", async () => {
    const { provider, prompts } = scripted(answer());
    await triageDescription({
      provider,
      description: "Read chat out loud.",
      platforms: ["twitch"],
    });

    for (const capability of implementedCapabilities(["twitch"])) {
      assert.match(prompts[0], new RegExp(`- ${capability.replace(":", ":")}`));
    }
    assert.doesNotMatch(prompts[0], /- twitch:polls$/m);
    // The streamer's words are untrusted text inside a prompt that decides whether to spend.
    assert.match(prompts[0], /<description>\nRead chat out loud\.\n<\/description>/);
  });
});
