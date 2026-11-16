import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  goof.controls.on("reset", () => {
    void goof.state.publish({ count: 0 });
  });

  goof.chat.onMessage(async (msg) => {
    if (msg.text !== "!hype") return;
    const next = goof.state.get().count + 1;
    await goof.state.publish({ count: next });
  });
}