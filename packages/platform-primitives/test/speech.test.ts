import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SynthesisRequest, SynthesisResult, TtsProvider, TtsRegistry } from "@goofs/tts";
import { SpeechDirector, type Speech } from "../src/tts";

const provider: TtsProvider = {
  name: "test",
  audible: false,
  defaultVoiceId: "test-voice",
  async synthesize(_request: SynthesisRequest): Promise<SynthesisResult> {
    return { audio: Buffer.from("audio"), contentType: "audio/mpeg" };
  },
};

const registry: TtsRegistry = {
  default: provider,
  available: [provider],
  get: () => provider,
};

/** Collects what was delivered, so a test can report the end of a specific line. */
function director(options: { channels?: number; awaitGraceMs?: number } = {}) {
  const delivered: Speech[] = [];
  const speech = new SpeechDirector({
    channels: options.channels ?? 5,
    registry,
    resolveVoice: () => undefined,
    deliver: (item) => delivered.push(item),
    storeAudio: async () => "http://test/audio.mp3",
    // Long enough that nothing below can pass by falling through the estimate.
    estimateDurationMs: () => 10_000,
    awaitGraceMs: options.awaitGraceMs ?? 10_000,
  });
  return { speech, delivered };
}

/** Resolves to true if the promise settles within `ms`, false if it is still pending. */
function settledWithin(promise: Promise<void>, ms: number): Promise<boolean> {
  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms).unref()),
  ]);
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/**
 * The sequencing contract, which the pre-M6 dry-run found missing: a goof walking a cast
 * through a script needs the next line to start when the last one ends, and only the overlay
 * knows when that is.
 *
 * Split from `tts.test.ts`, which covers the same director's queue and drop policy. The two
 * read the same object through different questions — "who is holding a channel" there, "who
 * is still waiting on a promise" here — and the fixtures they need barely overlap.
 *
 * Every test here is about a *completion* signal rather than a success one. A script walker
 * that hangs is worse than one that speaks over itself, so the promise has to settle on the
 * unhappy paths too — which is most of what is asserted below.
 */
describe("speech completion is reported by the overlay, not estimated", () => {
  test("an awaiting caller waits for the end signal, and a plain caller does not", async () => {
    const { speech, delivered } = director();

    const plain = speech.speak("dispatched only", { as: "a" });
    assert.equal(await settledWithin(plain, 50), true, "a plain speak resolves on dispatch");

    const awaited = speech.speak("played out", { as: "b", await: true });
    await tick();
    assert.equal(
      await settledWithin(awaited, 50),
      false,
      "an awaiting speak is still pending while the line plays"
    );

    const line = delivered.find((item) => item.text === "played out");
    assert.ok(line, "the line was delivered with an id to report against");
    speech.speechEnded(line.id);
    assert.equal(await settledWithin(awaited, 50), true, "the end signal releases the caller");

    speech.dispose();
  });

  test("an end signal that never arrives falls back to the estimate", async () => {
    // No overlay open, OBS closed, the page reloading mid-line: the signal simply never comes,
    // and a goof must keep going anyway.
    const speech = new SpeechDirector({
      registry,
      resolveVoice: () => undefined,
      deliver: () => {},
      storeAudio: async () => "http://test/audio.mp3",
      estimateDurationMs: () => 20,
      awaitGraceMs: 0,
    });

    const awaited = speech.speak("nobody is listening", { as: "a", await: true });
    assert.equal(await settledWithin(awaited, 500), true, "the fallback released the caller");

    speech.dispose();
  });

  test("a superseded line releases whoever was waiting on it", async () => {
    // One channel, so the second line is queued and the third displaces it. Newest-first means
    // the displaced line is never going to be spoken — leaving its caller parked forever would
    // strand a cast on a line nobody will ever hear.
    const { speech } = director({ channels: 1 });

    const first = speech.speak("occupies the channel", { as: "a" });
    await settledWithin(first, 50);

    const displaced = speech.speak("queued", { as: "b", await: true });
    await tick();
    assert.equal(await settledWithin(displaced, 50), false, "still queued, so still pending");

    speech.speak("replaces it", { as: "b" });
    assert.equal(
      await settledWithin(displaced, 50),
      true,
      "being dropped from the queue is an ending like any other"
    );

    speech.dispose();
  });

  test("disposal releases every waiting caller", async () => {
    // A goof parked inside its own turn loop would otherwise keep the instance's cleanup from
    // ever running.
    const { speech, delivered } = director();

    const awaited = speech.speak("interrupted by a stop", { as: "a", await: true });
    await tick();
    assert.equal(delivered.length, 1, "the line was dispatched before the stop");
    assert.equal(await settledWithin(awaited, 50), false);

    speech.dispose();
    assert.equal(await settledWithin(awaited, 50), true, "dispose settles it");
  });

  test("a vendor failure ends the line rather than stranding the cast", async () => {
    const failing: TtsProvider = {
      ...provider,
      synthesize: async () => {
        throw new Error("vendor is down");
      },
    };
    const errors: unknown[] = [];
    const speech = new SpeechDirector({
      registry: { default: failing, available: [failing], get: () => failing },
      resolveVoice: () => undefined,
      deliver: () => {},
      storeAudio: async () => "http://test/audio.mp3",
      onError: (err) => errors.push(err),
    });

    const awaited = speech.speak("never synthesized", { as: "a", await: true });
    assert.equal(await settledWithin(awaited, 200), true, "a failed line is still a finished one");
    assert.equal(errors.length, 1, "and the failure was still reported");

    speech.dispose();
  });

  test("every delivered line carries an id to report against", async () => {
    const { speech, delivered } = director();
    await speech.speak("one", { as: "a" });
    await speech.speak("two", { as: "b" });
    await tick();

    const ids = new Set(delivered.map((item) => item.id));
    assert.equal(delivered.length, 2);
    assert.equal(ids.size, 2, "ids are per dispatch, so two lines never share one");
    speech.dispose();
  });
});
