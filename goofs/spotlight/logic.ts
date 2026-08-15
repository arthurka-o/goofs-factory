import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

export default function start(goof: GoofContext<State>) {
  const pool = goof.pool.create("!play");

  goof.controls.declare(controls);

  goof.controls.on("reroll", () => {
    const viewer = goof.pool.pickRandom(pool);
    if (!viewer) {
      goof.log("info", "Nobody has typed !play yet — nothing to reroll into.");
      return;
    }
    void goof.state.publish({
      selected: { userId: viewer.userId, displayName: viewer.displayName },
      lastSpoken: null,
    });
    void goof.chat.send(`${viewer.displayName} is on the spotlight! Say something.`);
  });

  goof.controls.on("clear", () => {
    void goof.state.publish({ selected: null, lastSpoken: null });
  });

  goof.controls.on("viewerImage", (value) => {
    void goof.state.publish({ imageUrl: typeof value === "string" ? value : null });
  });

  goof.chat.onMessage(async (msg) => {
    const selected = goof.state.get().selected;
    if (!selected || msg.userId !== selected.userId) return;

    const voiceId = goof.controls.value("voiceId");
    await goof.tts.speak(msg.text, {
      as: "spotlight",
      voiceId: typeof voiceId === "string" && voiceId.length > 0 ? voiceId : undefined,
    });
    await goof.state.publish({ lastSpoken: msg.text });
  });
}
