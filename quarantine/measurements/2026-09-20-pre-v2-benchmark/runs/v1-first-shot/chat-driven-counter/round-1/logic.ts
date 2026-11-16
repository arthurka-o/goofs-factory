import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  goof.controls.on("addDeath", () => {
    void goof.state.publish({ deaths: goof.state.get().deaths + 1 });
  });

  goof.chat.onMessage((msg) => {
    if (msg.text !== "!die") return;
    void goof.state.publish({ deaths: goof.state.get().deaths + 1 });
  });
}