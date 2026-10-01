import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

/**
 * The whole loop: add one to the counter, whether the add came from the streamer's
 * button or a viewer's `!die`. `!die` is matched as the *whole* message so a viewer
 * typing "I almost !died" or "!diehard" is not silently counted, and so a viewer
 * typing "!" alone is not matched either. The platform's content filter has already
 * run by the time a handler sees the message.
 *
 * Same viewer twice in a row is two messages, two handler calls, two increments —
 * the counter is a sum, not a set of who-died-when, and the approved sentence
 * "the same viewer typing !die twice in a row adds two" is exactly what
 * `state.publish({ deathsToday: prev + 1 })` is.
 *
 * `reset` and `addDeath` are read inside their handlers — the go of the press is
 * the change itself, not a side effect of a control value the panel owns.
 */
export default function start(goof: GoofContext<State, "twitch">) {
  goof.controls.declare(controls);

  goof.controls.on("addDeath", () => {
    void goof.state.publish({ deathsToday: goof.state.get().deathsToday + 1 });
  });

  goof.controls.on("reset", () => {
    void goof.state.publish({ deathsToday: 0 });
  });

  goof.chat.onMessage((msg) => {
    if (msg.text.trim() !== "!die") return;
    void goof.state.publish({ deathsToday: goof.state.get().deathsToday + 1 });
  });
}