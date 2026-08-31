import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State, Fighter } from "./state";

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  goof.controls.on("summon", () => {
    void goof.state.publish({
      bossHp: 150,
      fighters: [],
      defeatedBy: null,
    });
  });

  goof.chat.onMessage(async (msg) => {
    const state = goof.state.get();
    const text = msg.text.trim();

    if (text === "!join") {
      if (state.fighters.some((f) => f.userId === msg.userId)) return;
      const newFighter: Fighter = {
        userId: msg.userId,
        displayName: msg.displayName,
        damage: 0,
      };
      const newFighters = [...state.fighters, newFighter];
      await goof.state.publish({ fighters: newFighters });
      return;
    }

    if (text === "!leave") {
      const newFighters = state.fighters.filter((f) => f.userId !== msg.userId);
      if (newFighters.length !== state.fighters.length) {
        await goof.state.publish({ fighters: newFighters });
      }
      return;
    }

    if (state.defeatedBy === null && state.bossHp > 0) {
      const fighter = state.fighters.find((f) => f.userId === msg.userId);
      if (fighter) {
        const newHp = Math.max(0, state.bossHp - 1);
        let defeatedBy: string | null = state.defeatedBy;
        if (newHp === 0) {
          defeatedBy = msg.displayName;
        }
        const newFighters = state.fighters.map((f) =>
          f.userId === msg.userId ? { ...f, damage: f.damage + 1 } : f
        );
        await goof.state.publish({
          bossHp: newHp,
          fighters: newFighters,
          defeatedBy,
        });
      }
    }
  });
}