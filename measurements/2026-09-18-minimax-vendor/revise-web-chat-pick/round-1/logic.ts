import type { GoofContext } from "@goofs/goof-sdk";
import type { State } from "./state";
import { controls } from "./controls";

interface QueuedMessage {
  text: string;
  chatter: string;
}

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  let batch: QueuedMessage[] = [];

  goof.chat.onMessage((msg) => {
    batch.push({ text: msg.text, chatter: msg.displayName });

    if (batch.length === 10) {
      const index = Math.floor(goof.random() * batch.length);
      const pick = batch[index];
      batch = [];

      void goof.state.publish({
        selected: { text: pick.text, chatter: pick.chatter },
        messagesCounted: 0,
      });

      // Speaker alias "message" is for the overlay widget; voice alias "chatter"
      // lets the streamer bind a TTS voice to this goof's reads.
      void goof.tts.speak(pick.text, { as: "message", voice: "chatter" });
    } else {
      void goof.state.publish({
        messagesCounted: batch.length,
      });
    }
  });
}