import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "panel-composition",
  initialState: {
    players: [
      { id: "a1", name: "Ada", score: 2, locked: false },
      { id: "b2", name: "Grace", score: 7, locked: false },
      { id: "c3", name: "Lin", score: 1, locked: true },
      { id: "d4", name: "Offscreen", score: 0, locked: false },
    ],
    winner: "", picked: false, clip: "", bingo_free: false, bingo_chat: false,
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type !== "control") continue;
      const state = { ...ctx.state };
      if (event.id === "pick") {
        const player = state.players.find(p => p.id === event.value && !p.locked);
        if (!player) continue;
        state.winner = player.id;
        state.picked = true;
      }
      if (event.id === "clear") { state.winner = ""; state.picked = false; }
      if (event.id === "reverse") state.players = [...state.players].reverse();
      if (event.id === "mark_a") state.bingo_free = event.value === true;
      if (event.id === "mark_b" || event.id === "pad_2") state.bingo_chat = ctx.controls.mark_b === true;
      if (event.id === "pad_1" || event.id === "pad_2") state.clip = event.id;
      await ctx.setState(state);
    }
  },
});
