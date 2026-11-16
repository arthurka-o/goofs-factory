import type { GoofContext } from '@goofs/goof-sdk';
import { controls } from './controls';
import { initialState } from './state';
import type { State } from './state';

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  goof.controls.on('summonBoss', async () => {
    await goof.state.publish({
      bossHp: initialState.bossHp,
      defeatedBy: null,
      fighters: [],
    });
  });

  goof.chat.onMessage(async (msg) => {
    const state = goof.state.get();

    if (state.defeatedBy !== null) {
      return;
    }

    const text = msg.text.trim();

    if (text === '!join') {
      const alreadyIn = state.fighters.some((fighter) => fighter.displayName === msg.displayName);
      if (alreadyIn) {
        return;
      }
      await goof.state.publish({
        fighters: [...state.fighters, { displayName: msg.displayName, damage: 0 }],
      });
      return;
    }

    if (text === '!leave') {
      const fighters = state.fighters.filter((fighter) => fighter.displayName !== msg.displayName);
      if (fighters.length === state.fighters.length) {
        return;
      }
      await goof.state.publish({ fighters });
      return;
    }

    const fighter = state.fighters.find((candidate) => candidate.displayName === msg.displayName);
    if (!fighter) {
      return;
    }

    const bossHp = Math.max(0, state.bossHp - 1);
    const fighters = state.fighters.map((candidate) =>
      candidate.displayName === msg.displayName
        ? { ...candidate, damage: candidate.damage + 1 }
        : candidate
    );

    const patch: Partial<State> = { bossHp, fighters };
    if (bossHp === 0) {
      patch.defeatedBy = msg.displayName;
    }

    await goof.state.publish(patch);
  });
}