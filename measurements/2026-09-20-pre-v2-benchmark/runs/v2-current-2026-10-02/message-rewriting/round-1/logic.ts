import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { Entry, State } from "./state";

/**
 * One chat message in flight. Held in module memory rather than published state because it is
 * a queue pointer, not something the view renders — and writing transient queue state into the
 * published overlay would publish on every dispatch.
 */
let queueTail: Promise<void> = Promise.resolve();

export default function start(goof: GoofContext<State, "twitch">) {
  goof.controls.declare(controls);

  // The voice the streamer picked persists on the control; we read it inside the handler
  // because the next line should use the latest setting and reacting at change time would fire
  // nothing — the streamer changing voice does not produce audio on its own.
  const voice = () => {
    const v = goof.controls.value("voice");
    return typeof v === "string" && v.length > 0 ? v : "pirate";
  };

  // Clear is a group action — grouped so it lands on the desk next to the rest of the controls.
  goof.controls.on("clear", () => {
    void goof.state.publish({ entries: [] });
  });

  goof.chat.onMessage(async (msg) => {
    // Ask the model for the pirate rewrite. Pinned in tests so the assertion names the exact
    // line; in live play this is where the voice comes from.
    const pirate = await goof.llm.complete(
      `Rewrite the following chat message in the voice of a theatrical pirate, keeping the meaning. Reply with only the rewritten line.\n\nViewer: ${msg.text}`
    );

    const entry: Entry = {
      original: msg.text,
      pirate,
      displayName: msg.displayName,
    };

    // Append to the overlay first so the chat message is visible even if every TTS channel is
    // busy and the line is dropped. `state.publish` replaces the array, so publish the whole
    // new list — appending to the previous value rather than to `initialState`.
    const next = [...goof.state.get().entries, entry];
    await goof.state.publish({ entries: next });

    // Chain the speak onto the queue tail so messages arriving while the previous line is
    // still playing wait for it. The tail itself never errors — the platform drops a line
    // rather than queueing forever, and that is the right behaviour here.
    queueTail = queueTail.then(async () => {
      // `await: true` so the next chain only starts once this line has actually finished
      // playing — the streamer approved the queueing behaviour, which is the shape `await`
      // exists for. The platform resolves this on completion one way or another, so a stuck
      // line does not hang the chain.
      await goof.tts.speak(entry.pirate, { as: "pirate", voice: voice(), await: true });
    });
    await queueTail;
  });
}