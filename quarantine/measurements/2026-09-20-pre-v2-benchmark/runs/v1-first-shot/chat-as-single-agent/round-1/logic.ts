import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

/**
 * Module-level bookkeeping that the overlay does not need to render: the running message
 * count and the chatters seen since the last play. The count survives a restart because
 * `controls.value("messageCount")` is restored at startup; the chatters map is rebuilt as
 * messages arrive, which is fine — a fresh restart begins a fresh slate of chatters.
 */
const chatters = new Map<string, { userId: string; displayName: string; text: string }>();
let messageCount = 0;

export default function start(goof: GoofContext<State, "twitch">) {
  goof.controls.declare(controls);

  const restored = goof.controls.value("messageCount");
  messageCount = typeof restored === "number" ? restored : 0;
  goof.controls.set("messageCount", messageCount);

  goof.controls.on("clearCount", () => {
    chatters.clear();
    messageCount = 0;
    goof.controls.set("messageCount", 0);
  });

  goof.chat.onMessage(async (msg) => {
    chatters.set(msg.userId, {
      userId: msg.userId,
      displayName: msg.displayName,
      text: msg.text,
    });

    messageCount += 1;
    goof.controls.set("messageCount", messageCount);

    if (messageCount >= 10 && chatters.size > 0) {
      // Sort alphabetically so the pick is deterministic given `goof.random()`'s pinned
      // value and independent of the order messages happened to arrive in.
      const list = [...chatters.values()].sort((a, b) =>
        a.displayName.localeCompare(b.displayName),
      );
      const idx = Math.floor(goof.random() * list.length);
      const picked = list[idx];

      await goof.tts.speak(picked.text, { as: "spotlight" });
      await goof.state.publish({
        selected: { userId: picked.userId, displayName: picked.displayName },
      });

      // Reset for the next 10-message window. The previous pick is not excluded — every
      // pick is independent, so the same chatter can be picked twice in a row.
      messageCount = 0;
      chatters.clear();
      goof.controls.set("messageCount", 0);
    }
  });
}