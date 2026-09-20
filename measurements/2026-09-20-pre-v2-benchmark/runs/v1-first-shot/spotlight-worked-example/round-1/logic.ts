import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

export default function start(goof: GoofContext<State>) {
  const pool = goof.pool.create("!play");
  goof.controls.declare(controls);

  goof.controls.on("reroll", () => {
    const viewer = goof.pool.pickRandom(pool);
    if (!viewer) {
      goof.log("info", "Nobody has typed !play yet — nothing to pick.");
      return;
    }
    void goof.state.publish({
      selected: { userId: viewer.userId, displayName: viewer.displayName },
    });
  });

  goof.chat.onMessage((msg) => {
    const selected = goof.state.get().selected;
    if (!selected || msg.userId !== selected.userId) return;
    void goof.tts.speak(msg.text, { as: "spotlight" });
  });
}