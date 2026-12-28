import { defineGoof } from "@goofs/goof-sdk";
import type { GoofContext, JsonObject } from "@goofs/goof-sdk";

import { hydrate } from "./state";
import type { State } from "./state";

const COUNTDOWN_START = 3;
const COUNTDOWN_STEP_MS = 100;
const CHAIN_FIRST_MS = 5000;
const CHAIN_SECOND_MS = 7000;
const CHAIN_THIRD_MS = 3000;

function rejectInvalid(ctx: GoofContext<State, JsonObject>, state: State): void {
  const attempts = [
    () => ctx.clock.schedule("bad id!", 100),
    () => ctx.clock.schedule("bad-delay", 0),
    () => ctx.clock.schedule("bad-delay", 86_400_001),
  ];
  for (const attempt of attempts) {
    try {
      attempt();
    } catch {
      state.invalidRejected += 1;
    }
  }
}

function handleChat(ctx: GoofContext<State, JsonObject>, state: State, body: string): void {
  state.chatCount += 1;
  state.command = body.slice(0, 64);
  switch (state.command) {
    case "bad-state":
    case "full-budget":
      ctx.clock.schedule(state.command, 60000);
      break;
    case "once":
      ctx.clock.schedule("once", 120);
      break;
    case "countdown":
      state.remaining = COUNTDOWN_START;
      ctx.clock.schedule("countdown", COUNTDOWN_STEP_MS);
      break;
    case "replace":
      ctx.clock.schedule("replace", 400);
      ctx.clock.schedule("replace", 150);
      break;
    case "cancel":
      ctx.clock.schedule("cancelme", 200);
      ctx.clock.cancel("cancelme");
      break;
    case "chain":
      ctx.clock.schedule("chain-1", CHAIN_FIRST_MS);
      break;
    case "stale":
      ctx.clock.schedule("stale", 1000);
      break;
    case "fresh":
      ctx.clock.schedule("fresh", 120);
      break;
    case "obs":
      ctx.clock.schedule("obs-probe", 80);
      break;
    case "invalid":
      rejectInvalid(ctx, state);
      break;
  }
}

async function handleTimer(ctx: GoofContext<State, JsonObject>, state: State, id: string, atMs: number): Promise<void> {
  state.lastTimerId = id.slice(0, 64);
  state.lastTimerAt = atMs;
  switch (id) {
    case "bad-state":
      state.chatCount = -1;
      break;
    case "full-budget":
      // The final setState below is the 64th write of the timer's tick.
      for (let i = 0; i < 63; i++) await ctx.setState({ lastTimerAt: i });
      break;
    case "countdown":
      state.countdownFired += 1;
      state.remaining = Math.max(0, state.remaining - 1);
      if (state.remaining > 0) ctx.clock.schedule("countdown", COUNTDOWN_STEP_MS);
      break;
    case "once":
      state.oneShotFired += 1;
      break;
    case "replace":
      state.replaceFired += 1;
      break;
    case "cancelme":
      state.cancelFired += 1;
      break;
    case "chain-1":
      state.chainFired += 1;
      ctx.clock.schedule("chain-2", CHAIN_SECOND_MS);
      break;
    case "chain-2":
      state.chainFired += 1;
      ctx.clock.schedule("chain-3", CHAIN_THIRD_MS);
      break;
    case "chain-3":
      state.chainFired += 1;
      break;
    case "stale":
      state.staleFired += 1;
      break;
    case "fresh":
      state.freshFired += 1;
      break;
    case "obs-probe": {
      const snapshot = await ctx.obs.state.read();
      state.obsScene = String(snapshot.scene ?? "").slice(0, 64);
      break;
    }
  }
}

export default defineGoof<State>({
  name: "host-timers",
  initialState: {
    chatCount: 0,
    command: "",
    remaining: 0,
    countdownFired: 0,
    oneShotFired: 0,
    replaceFired: 0,
    cancelFired: 0,
    chainFired: 0,
    staleFired: 0,
    freshFired: 0,
    invalidRejected: 0,
    lastTimerId: "",
    lastTimerAt: 0,
    obsScene: "",
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      const state = hydrate(ctx.state);
      if (event.type === "chat") {
        handleChat(ctx, state, event.message.body.trim());
      } else if (event.type === "timer") {
        await handleTimer(ctx, state, event.id, event.atMs);
      } else {
        continue;
      }
      await ctx.setState({ ...state });
    }
  },
});
