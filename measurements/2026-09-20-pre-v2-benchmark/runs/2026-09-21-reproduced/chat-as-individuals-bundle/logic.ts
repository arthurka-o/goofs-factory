import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

/**
 * Read `!fight` from chat, build the roster in state (so it survives a restart), and on
 * the round button ask the AI to narrate a winner in the announcer voice.
 *
 * The roster is in `state.roster`, not in a `pool`. A `pool` is right for cases where
 * every round draws from every viewer who has opted in — and here it looks similar at
 * first glance — but the streamer specifically asked for the roster to come back after a
 * stream restart, which `state` does and a `pool` does not.
 */
export default function start(goof: GoofContext<State, "twitch">) {
  goof.controls.declare(controls);

  /**
   * Chat handler. `chat.onMessage` is filtered upstream by the platform, so a handler
   * does not re-filter — the sentence the streamer approved does not say anything about
   * who gets to join, so this goof lets everyone who types the command in.
   */
  goof.chat.onMessage((msg) => {
    if (msg.text.trim() !== "!fight") return;

    const { roster } = goof.state.get();
    // Typing `!fight` twice does not stack a viewer on the roster — the second message is
    // a no-op for the same `userId`. We compare on `userId`, which is the stable identity
    // Twitch gives a viewer, because display names can change and would let the same
    // person join twice under a renamed identity.
    if (roster.some((f) => f.userId === msg.userId)) return;

    void goof.state.publish({
      roster: [...roster, { userId: msg.userId, displayName: msg.displayName }],
    });
  });

  goof.controls.on("round", async () => {
    const { roster } = goof.state.get();

    if (roster.length === 0) {
      // Empty roster is the ordinary state of a brawl nobody has opted into yet, not an
      // error. The streamer should be told why nothing happened, not given a stack trace.
      goof.log("info", "Nobody has typed !fight yet — running a round would narrate a fight with no one in it.");
      return;
    }

    /**
     * Pick a winner with the platform's RNG so the tests can pin the draw. `Math.random`
     * here would make the test deterministic only by accident.
     */
    const index = Math.floor(goof.random() * roster.length);
    const winner = roster[index];

    /**
     * Ask the model for a short boxing-announcer narration that names the winner. The
     * shape is declared as data — `{ narration: "string" }` — so the platform hands the
     * model a typed spec, returns typed data, and retries once on a miss. Prompting for
     * JSON in prose and parsing it ourselves is the path this replaced.
     */
    const rosterList = roster.map((f) => f.displayName).join(", ");
    const { narration } = await goof.llm.generateObject(
      `You are a booming boxing announcer. One of these fighters just won a chaotic brawl: ${rosterList}. ` +
        `The winner is ${winner.displayName}. Deliver a single short, punchy sentence (about 15-25 words) naming them as the winner in classic boxing-announcer style.`,
      { narration: "string" },
      { system: "You are Michael Buffer meets Mario Kart's Lakitu — theatrical, hyperbolic, and under 25 words." }
    );

    // Speak first, then update the overlay — the spoken line is dispatched as soon as the
    // call resolves, regardless of what the overlay looks like, so the order does not gate
    // anything audible.
    await goof.tts.speak(narration, { as: "announcer", voice: "announcer" });

    void goof.state.publish({ winner });
  });
}