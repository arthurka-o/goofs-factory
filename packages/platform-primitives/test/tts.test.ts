import assert from "node:assert/strict";
import { test } from "node:test";
import type { SynthesisResult, TtsProvider, TtsRegistry } from "@goofs/tts";
import { SpeechDirector, type Speech } from "../src/tts";

const provider: TtsProvider = {
  name: "fake",
  audible: false,
  defaultVoiceId: "default",
  synthesize: async () => ({ audio: new Uint8Array([1]), contentType: "audio/wav" }),
};

/**
 * One vendor is enough here: this file tests the queue and the drop policy, not routing.
 * Completion signalling — what settles an awaiting caller — is `speech.test.ts`.
 */
function registryOf(p: TtsProvider): TtsRegistry {
  return { default: p, available: [p], get: () => p };
}

const HOLD_MS = 500;

function director(overrides: Partial<ConstructorParameters<typeof SpeechDirector>[0]> = {}) {
  const delivered: Speech[] = [];
  const instance = new SpeechDirector({
    registry: registryOf(provider),
    resolveVoice: () => undefined,
    deliver: (speech) => delivered.push(speech),
    storeAudio: async (_result: SynthesisResult) => "http://test/audio.wav",
    estimateDurationMs: () => HOLD_MS,
    ...overrides,
  });
  return { instance, delivered };
}

/**
 * The regression this file exists for. speak() used to await the channel hold, so it resolved
 * when the line notionally *finished* rather than when it was dispatched — blocking the goof's
 * handler for seconds and contradicting the SDK contract.
 */
test("speak() resolves on dispatch, not after the estimated playback", async () => {
  const { instance, delivered } = director();

  const started = Date.now();
  await instance.speak("a line long enough to hold the channel for a while");
  const elapsed = Date.now() - started;

  assert.equal(delivered.length, 1, "the speech should already have been delivered");
  assert.ok(
    elapsed < HOLD_MS / 2,
    `speak() should resolve on dispatch, but took ${elapsed}ms of a ${HOLD_MS}ms hold`
  );

  instance.dispose();
});

test("the channel stays occupied for the hold, so a second speaker is queued not dropped", async () => {
  const { instance, delivered } = director({ channels: 1 });

  await instance.speak("first", { as: "alice" });
  await instance.speak("second", { as: "bob" });

  // Only one channel, and alice still holds it: bob is pending rather than delivered.
  assert.deepEqual(
    delivered.map((s) => s.speaker),
    ["alice"]
  );

  await new Promise((resolve) => setTimeout(resolve, HOLD_MS + 100));

  assert.deepEqual(
    delivered.map((s) => s.speaker),
    ["alice", "bob"],
    "bob should have been drained once alice's hold elapsed"
  );

  instance.dispose();
});

test("a failed synthesis frees the channel exactly once", async () => {
  const errors: unknown[] = [];
  const { instance, delivered } = director({
    registry: registryOf({
      ...provider,
      synthesize: async () => {
        throw new Error("provider down");
      },
    }),
    channels: 1,
    onError: (err) => errors.push(err),
  });

  await instance.speak("first", { as: "alice" });
  assert.equal(errors.length, 1);
  assert.equal(delivered.length, 0);

  // If the failure path had skipped the release, the single channel would still read as busy
  // and this second call would be queued instead of attempted.
  await instance.speak("second", { as: "bob" });
  assert.equal(errors.length, 2, "the channel was still available for a second attempt");

  instance.dispose();
});
