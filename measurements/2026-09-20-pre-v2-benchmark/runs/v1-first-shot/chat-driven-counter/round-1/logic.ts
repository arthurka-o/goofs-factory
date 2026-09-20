import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

export default function start(goof: GoofContext<State, "twitch">) {
  goof.controls.declare(controls);

  const addDeath = () => {
    void goof.state.publish({ count: goof.state.get().count + 1 });
  };

  goof.controls.on("addDeath", () => {
    addDeath();
  });

  goof.chat.onMessage((msg) => {
    if (msg.text === "!die") {
      addDeath();
    }
  });
}