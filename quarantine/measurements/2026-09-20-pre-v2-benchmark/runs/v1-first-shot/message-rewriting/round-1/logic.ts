import type { GoofContext } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function start(goof: GoofContext<State, "twitch">): void {
  goof.chat.onMessage(async (msg) => {
    const rewrite = await goof.llm.complete(
      `You are a salty pirate captain addressing your crew. Rewrite the following Twitch chat message in your voice. Keep it short, lively, and stay true to the viewer's meaning. Output only the rewritten text, no quotes, no commentary.\n\nViewer: ${msg.displayName}\nMessage: ${msg.text}`
    );
    const current = goof.state.get();
    const entry = {
      original: msg.text,
      rewrite,
      displayName: msg.displayName,
    };
    await goof.state.publish({
      entries: [...current.entries, entry],
    });
    await goof.tts.speak(rewrite, { as: "pirate" });
  });
}