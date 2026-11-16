import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

/**
 * How many chat messages make a batch. The tests are written against this exact number,
 * and the streamer-approved sentences say "every 10", so it is a constant rather than
 * something the panel exposes — a control for it would be a way to make this goof be a
 * different goof, which is what `define` is for.
 */
const BATCH_SIZE = 10;
/** Voice alias for the line being read out — the streamer binds it to a real voice. */
const SPEAKER = "narrator";

export default function start(goof: GoofContext<State, "twitch">) {
  goof.controls.declare(controls);

  goof.controls.on("reset", () => {
    void goof.state.publish({
      count: 0,
      lastSpoken: null,
      picks: [],
      batch: [],
    });
  });

  goof.chat.onMessage((msg) => {
    const current = goof.state.get();

    // The next batch starts with this message. If a pick had just cleared `batch`, we
    // begin again from one; otherwise we are on message N+1 of the in-progress batch.
    const batch = [...current.batch, { displayName: msg.displayName, text: msg.text }];
    const count = current.count + 1;

    if (count < BATCH_SIZE) {
      // Under the threshold: just publish the running count and the updated batch.
      // No pick, no speech, no history append.
      void goof.state.publish({ count, batch });
      return;
    }

    // `goof.random()` is the platform's seeded RNG, so the tests can pin which message
    // in the batch gets picked. Drawing from the *batch* (not chat history) is what the
    // approved sentences say: "one is picked randomly from that batch".
    const index = Math.floor(goof.random() * batch.length);
    const chosen = batch[index];

    const pick: State["lastSpoken"] = {
      displayName: chosen.displayName,
      text: chosen.text,
      speaker: SPEAKER,
    };

    // Speak first, then publish — `speak` resolves on dispatch, not on playback, but the
    // overlay already has the pick by the time the audio starts, so the name and the
    // line are on screen in the same frame the voice begins.
    void goof.tts.speak(chosen.text, { as: SPEAKER, voice: SPEAKER });
    void goof.state.publish({
      count: 0,
      lastSpoken: pick,
      picks: [...current.picks, pick],
      batch: [],
    });
  });
}