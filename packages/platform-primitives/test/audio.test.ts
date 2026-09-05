import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ClipDirector, type DispatchedClip } from "../src/audio";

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

function director(awaitTimeoutMs = 10_000) {
  const delivered: DispatchedClip[] = [];
  const clips = new ClipDirector({
    deliver: (clip) => delivered.push(clip),
    awaitTimeoutMs,
  });
  return { clips, delivered };
}

/**
 * The same completion contract `speech.test.ts` establishes for `tts.speak`, applied to
 * `goof.audio.play`. Unlike speech there is no queue or channel budget to also exercise here —
 * a clip is never dropped or superseded by the director itself, only by the overlay's own
 * per-control channel — so what is asserted is narrower: dispatch is immediate, an awaiting
 * caller is released by the end signal or the timeout backstop, and a loop is released only by
 * an explicit stop or a superseding clip, never on its own.
 */
describe("clip completion is reported by the overlay, not assumed", () => {
  test("a plain play resolves on dispatch; an awaiting one waits for the end signal", async () => {
    const { clips, delivered } = director();

    const plain = clips.play({ controlId: "fanfare", url: "http://test/fanfare.mp3" });
    assert.equal(await settledWithin(plain, 50), true, "a plain play resolves on dispatch");

    const awaited = clips.play(
      { controlId: "fanfare", url: "http://test/fanfare.mp3" },
      { await: true }
    );
    await tick();
    assert.equal(
      await settledWithin(awaited, 50),
      false,
      "an awaiting play is still pending while the clip plays"
    );

    const clip = delivered[delivered.length - 1];
    assert.ok(clip, "the clip was delivered with an id to report against");
    clips.audioEnded(clip.id);
    assert.equal(await settledWithin(awaited, 50), true, "the end signal releases the caller");

    clips.dispose();
  });

  test("an end signal that never arrives falls back to the timeout", async () => {
    // No overlay open, OBS closed, the page reloading mid-clip: the signal simply never comes,
    // and a goof must keep going anyway.
    const { clips } = director(20);

    const awaited = clips.play(
      { controlId: "fanfare", url: "http://test/fanfare.mp3" },
      { await: true }
    );
    assert.equal(await settledWithin(awaited, 500), true, "the fallback released the caller");

    clips.dispose();
  });

  test("stopping a looping clip releases whoever was waiting on it", async () => {
    // A loop never ends on its own — that is the whole point of the flag — so nothing but an
    // explicit signal correlated to its id may resolve it. This stands in for what the overlay
    // does: `goof.audio.stop` tears down the channel, which fires the same `onEnded` a natural
    // finish would.
    const { clips, delivered } = director();

    const awaited = clips.play(
      { controlId: "bed", url: "http://test/bed.mp3", loop: true },
      { await: true }
    );
    await tick();
    assert.equal(await settledWithin(awaited, 50), false, "a loop does not end on its own");

    const clip = delivered[delivered.length - 1];
    assert.ok(clip);
    clips.audioEnded(clip.id);
    assert.equal(await settledWithin(awaited, 50), true, "the stop's end signal releases it");

    clips.dispose();
  });

  test("disposal releases every waiting caller", async () => {
    // A goof parked inside its own turn loop would otherwise keep the instance's cleanup from
    // ever running.
    const { clips, delivered } = director();

    const awaited = clips.play(
      { controlId: "fanfare", url: "http://test/fanfare.mp3" },
      { await: true }
    );
    await tick();
    assert.equal(delivered.length, 1, "the clip was dispatched before disposal");
    assert.equal(await settledWithin(awaited, 50), false);

    clips.dispose();
    assert.equal(await settledWithin(awaited, 50), true, "dispose settles it");
  });

  test("an unknown id is ignored rather than throwing", () => {
    const { clips } = director();
    assert.doesNotThrow(() => clips.audioEnded("no-such-id"));
    clips.dispose();
  });

  test("every dispatch carries an id, even across repeats on the same control", async () => {
    const { clips, delivered } = director();
    await clips.play({ controlId: "fanfare", url: "http://test/fanfare.mp3" });
    await clips.play({ controlId: "fanfare", url: "http://test/fanfare.mp3" });

    const ids = new Set(delivered.map((item) => item.id));
    assert.equal(delivered.length, 2);
    assert.equal(ids.size, 2, "ids are per dispatch, so two plays never share one");
    clips.dispose();
  });
});
