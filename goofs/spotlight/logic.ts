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
    // A short sting to mark the new pick. The goof names its own control; the platform plays
    // whatever clip the streamer assigned to it, or nothing if they have not assigned one yet.
    void goof.audio.play("fanfare");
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

    // `voice` is an alias the goof invents for a role, not a vendor's voice id — the
    // streamer binds it to a real voice on their instance.
    await goof.tts.speak(msg.text, { as: "spotlight", voice: "spotlight" });
    await goof.state.publish({ lastSpoken: msg.text });
  });
}
