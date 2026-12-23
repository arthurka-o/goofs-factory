import { defineGoof } from "@goofs/goof-sdk";
import type { GoofContext, GoofEvent, JsonObject, JsonValue } from "@goofs/goof-sdk";

import { CALM_DELTA, HYPE_DELTA, fromChat, fromCommandEvent, type ChaosCommand } from "./commands";
import { HIGHLIGHT_DELTA, HISTORY_LIMIT, METER_MAX, TREND_LIMIT, hydrate } from "./state";
import type { ChaosEntry, State } from "./state";

const MIN_THRESHOLD = 5;
const MAX_THRESHOLD = 100;
const THRESHOLD_STEP = 5;

function clampDelta(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(clamp(value, -50, 50));
}

function clamp(value: number, low: number, high: number): number {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

function pushSample(trend: readonly number[], value: number): number[] {
  const next = trend.slice();
  next.push(value);
  while (next.length > TREND_LIMIT) next.shift();
  return next;
}

function pushEntry(history: readonly ChaosEntry[], entry: ChaosEntry): ChaosEntry[] {
  const next = history.slice();
  next.push(entry);
  while (next.length > HISTORY_LIMIT) next.shift();
  return next;
}

function applyCommand(state: State, command: ChaosCommand, body: string, atMs: number): boolean {
  let delta = 0;
  if (command.kind === "chaos") delta = command.delta;
  else if (command.kind === "hype") delta = HYPE_DELTA;
  else if (command.kind === "calm") delta = -CALM_DELTA;
  else return false;
  const before = state.meter;
  const meter = clamp(state.meter + delta, 0, METER_MAX);
  state.meter = meter;
  state.total = Math.min(999999, state.total + Math.abs(delta));
  state.commands = Math.min(999999, state.commands + 1);
  if (meter > state.peak) state.peak = meter;
  if (before < state.threshold && meter >= state.threshold) state.alerts = Math.min(9999, state.alerts + 1);
  state.trend = pushSample(state.trend, Math.round(meter));
  state.history = pushEntry(state.history, {
    id: ("c" + state.commands).slice(0, 64),
    author: command.user.slice(0, 64),
    body: body.slice(0, 200),
    delta: clampDelta(delta),
    atMs: Math.max(0, Math.min(4102444800000, Math.trunc(atMs))),
    highlight: Math.abs(delta) >= HIGHLIGHT_DELTA,
  });
  state.last = body.slice(0, 200);
  return true;
}

function applyControl(state: State, id: string, value: JsonValue): boolean {
  const name = id.startsWith("action.") ? id.slice(7) : id;
  if (name === "reset") {
    state.meter = 0;
    state.peak = 0;
    state.alerts = 0;
    state.total = 0;
    state.commands = 0;
    state.trend = [];
    state.history = [];
    state.last = "";
    return true;
  }
  if (name === "threshold") {
    const next = Number(value);
    if (Number.isFinite(next)) state.threshold = clamp(next, MIN_THRESHOLD, MAX_THRESHOLD);
    return true;
  }
  if (name === "threshold_up") {
    state.threshold = clamp(state.threshold + THRESHOLD_STEP, MIN_THRESHOLD, MAX_THRESHOLD);
    return true;
  }
  if (name === "threshold_down") {
    state.threshold = clamp(state.threshold - THRESHOLD_STEP, MIN_THRESHOLD, MAX_THRESHOLD);
    return true;
  }
  return false;
}

function handle(state: State, event: GoofEvent): boolean {
  if (event.type === "chat") {
    return applyCommand(state, fromChat(event.message.author, event.message.body), event.message.body, event.atMs);
  }
  if (event.type === "custom") {
    if (event.name === "command") {
      const raw = event.payload;
      const body = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? String((raw as Record<string, JsonValue>)["raw"] ?? "") : "";
      return applyCommand(state, fromCommandEvent(raw ?? null), body, event.atMs);
    }
    return false;
  }
  if (event.type === "control") {
    return applyControl(state, event.id, event.value);
  }
  if (event.type === "tick" || event.type === "timer") {
    state.trend = pushSample(state.trend, Math.round(state.meter));
    return true;
  }
  return false;
}

export default defineGoof<State, JsonObject>({
  name: "chat-chaos-meter",
  initialState: {
    meter: 0,
    threshold: 60,
    peak: 0,
    alerts: 0,
    total: 0,
    commands: 0,
    trend: [],
    history: [],
    last: "",
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      const state = hydrate(ctx.state);
      if (handle(state, event)) await ctx.setState({ ...state });
    }
  },
});
