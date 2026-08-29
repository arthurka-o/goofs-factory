import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  const votes = { ...goof.state.get().votes };
  const voters: State["voters"] = { ...goof.state.get().voters };

  goof.chat.onMessage(async (msg) => {
    const text = msg.text.trim();
    if (text !== "!a" && text !== "!b") return;

    const next = text === "!a" ? "a" : "b";
    const previous = voters[msg.userId];

    if (previous === next) return;

    if (previous) {
      votes[previous] = Math.max(0, votes[previous] - 1);
    }
    votes[next] += 1;
    voters[msg.userId] = next;

    await goof.state.publish({ votes: { ...votes }, voters: { ...voters } });
  });

  goof.controls.on("reset", async () => {
    votes.a = 0;
    votes.b = 0;
    for (const key of Object.keys(voters)) {
      delete voters[key];
    }

    await goof.state.publish({ votes: { a: 0, b: 0 }, voters: {} });
  });
}