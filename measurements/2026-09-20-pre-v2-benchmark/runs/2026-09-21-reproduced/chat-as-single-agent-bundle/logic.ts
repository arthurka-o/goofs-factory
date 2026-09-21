import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

/**
 * Chat shoutout lottery.
 *
 * Walks the chat message stream, batches them up, and every `batchSize` messages picks one
 * at random to read on stream. The counter visible to viewers is the running tally of the
 * current batch; it resets to zero on each pick.
 *
 * The batch itself is closure state, not published. What survives a restart is the
 * `count` (so a streamer who boots mid-show resumes counting from where they were), the
 * full pick history, and any pick currently being spoken. A partial batch of <`batchSize`
 * messages is gone with the closure — and that's right, because chat that arrived before
 * the restart has nothing to do with chat that arrives after.
 *
 * The pick fires *and* the handler returns immediately; TTS is fired-and-forgotten with a
 * follow-up that clears the on-screen pick when the line finishes. That keeps the chat
 * handler fast — it would be wrong for a slow TTS line to delay the counter ticking on
 * new messages.
 */
export default function start(goof: GoofContext<State>) {
  let batch: { displayName: string; text: string }[] = [];
  /** Bumped on every pick so an in-flight speech's resolution only clears its own pick. */
  let pickGeneration = 0;

  goof.controls.declare(controls);

  goof.controls.on("batchSize", () => {
    // Threshold changed; the partial batch and its count are no longer meaningful at the
    // old cadence. The history of past picks is independent of the threshold and stays.
    batch = [];
    void goof.state.publish({ count: 0 });
  });

  goof.controls.on("clear", () => {
    batch = [];
    pickGeneration++;
    // The platform derives a per-key reset from the state shape, so this publishes the
    // declared defaults for any keys omitted — `currentPick: null` and `picks: []` come
    // back automatically. We still publish `count: 0` explicitly to be defensive.
    void goof.state.publish({ count: 0 });
  });

  goof.chat.onMessage((msg) => {
    batch.push({ displayName: msg.displayName, text: msg.text });

    const threshold = Math.max(1, Math.floor(Number(goof.controls.value("batchSize")) || 10));
    const nextCount = batch.length;

    if (nextCount < threshold) {
      void goof.state.publish({ count: nextCount });
      return;
    }

    // Threshold hit — pick one message at random from this exact batch. Each message is
    // an independent candidate, so a chatter who sent three messages in a row has all
    // three in the running. Pinned with `goof.random` so the draw is reproducible under
    // a test's seeded sequence.
    const index = Math.floor(goof.random() * batch.length);
    const drawn = batch[index];
    batch = [];
    const generation = ++pickGeneration;

    const entry = { displayName: drawn.displayName, text: drawn.text, at: goof.now() };

    void goof.state.publish({
      count: 0,
      currentPick: { displayName: entry.displayName, text: entry.text },
      picks: [...goof.state.get().picks, entry],
    });

    // Fire the TTS without awaiting so the chat handler returns and the counter can
    // resume ticking. When the speech resolves, clear the on-screen pick — but only if
    // this pick is still the latest one. A newer pick that arrived mid-speech owns the
    // overlay now and we must not stomp it.
    void goof.tts
      .speak(drawn.text, { as: "lottery", voice: "lottery", await: true })
      .then(() => {
        if (pickGeneration === generation) {
          void goof.state.publish({ currentPick: null });
        }
      });
  });
}