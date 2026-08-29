import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  goof.controls.on("reset", () => {
    void goof.state.publish({ counts: { a: 0, b: 0 }, votes: {} });
  });

  goof.chat.onMessage(async (msg) => {
    const text = msg.text.trim();
    const option = text === "!a" ? "a" : text === "!b" ? "b" : null;
    if (!option) return;

    const current = goof.state.get();
    const previous = current.votes[msg.userId];

    if (previous === option) return;

    const counts = { ...current.counts };
    if (previous) {
      counts[previous] = Math.max(0, counts[previous] - 1);
    }
    counts[option] += 1;

    await goof.state.publish({
      counts,
      votes: { ...current.votes, [msg.userId]: option },
    });
  });
}