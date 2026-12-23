import { defineGoof } from "@goofs/goof-sdk";
import type { GoofContext, GoofEvent, JsonObject, JsonValue, TwitchEvent } from "@goofs/goof-sdk";

import { fromPayload, kindOf, pointsFor } from "./events";
import { EVENT_LIMIT, SEEN_LIMIT, SUPPORTER_LIMIT, hydrate } from "./state";
import type { GoalEvent, State } from "./state";

const TWITCH_PREFIX = "twitch.";
const MIN_GOAL = 1;
const MAX_GOAL = 1000;
const GOAL_STEP = 1;

function clamp(value: number, low: number, high: number): number {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

function pushBounded(list: readonly string[], value: string, limit: number): string[] {
  const next = list.slice();
  const trimmed = value.slice(0, 64);
  if (next.indexOf(trimmed) < 0) next.push(trimmed);
  while (next.length > limit) next.shift();
  return next;
}

function pushEvent(list: readonly GoalEvent[], event: GoalEvent): GoalEvent[] {
  const next = list.slice();
  next.push(event);
  while (next.length > EVENT_LIMIT) next.shift();
  return next;
}

function percentOf(progress: number, goal: number): number {
  if (goal <= 0) return 0;
  return Math.min(100, Math.round((progress / goal) * 100));
}

/** Applies one event and folds every cleared goal into milestones and the celebration counter. */
function applyEvent(state: State, event: GoalEvent): void {
  if (state.seen.indexOf(event.id) >= 0) return;
  state.seen = pushBounded(state.seen, event.id, SEEN_LIMIT);
  state.events = pushEvent(state.events, event);
  state.total = Math.min(999999, state.total + event.points);
  state.progress = Math.min(1000, state.progress + event.points);
  if (event.user.length > 0) state.supporters = pushBounded(state.supporters, event.user, SUPPORTER_LIMIT);
  state.last = (event.user + " " + event.kind).slice(0, 200);
  while (state.progress >= state.goal) {
    state.progress -= state.goal;
    state.milestones = Math.min(9999, state.milestones + 1);
    state.celebration = Math.min(9999, state.celebration + 1);
  }
  state.percent = percentOf(state.progress, state.goal);
}

function fromTwitchEvent(event: TwitchEvent): GoalEvent | undefined {
  const kind = kindOf(event.kind);
  if (kind === "") return undefined;
  const amount = typeof event.amount === "number" && Number.isFinite(event.amount) ? event.amount : 0;
  const clamped = Math.max(0, Math.min(1000000, Math.trunc(amount)));
  const user = (event.userName ?? "").slice(0, 64);
  return {
    id: event.id.slice(0, 64),
    kind,
    user,
    amount: clamped,
    points: Math.min(pointsFor(kind, clamped), 100000),
    atMs: Math.max(0, Math.min(4102444800000, Math.trunc(event.atMs))),
  };
}

function applyControl(state: State, id: string, value: JsonValue): boolean {
  const name = id.startsWith("action.") ? id.slice(7) : id;
  if (name === "reset") {
    state.goal = 10;
    state.progress = 0;
    state.percent = 0;
    state.milestones = 0;
    state.celebration = 0;
    state.total = 0;
    state.supporters = [];
    state.events = [];
    state.seen = [];
    state.last = "";
    return true;
  }
  if (name === "goal") {
    const next = Number(value);
    if (!Number.isFinite(next)) return false;
    state.goal = clamp(Math.trunc(next), MIN_GOAL, MAX_GOAL);
    state.percent = percentOf(state.progress, state.goal);
    return true;
  }
  if (name === "goal_up") {
    state.goal = clamp(state.goal + GOAL_STEP, MIN_GOAL, MAX_GOAL);
    state.percent = percentOf(state.progress, state.goal);
    return true;
  }
  if (name === "goal_down") {
    state.goal = clamp(state.goal - GOAL_STEP, MIN_GOAL, MAX_GOAL);
    state.percent = percentOf(state.progress, state.goal);
    return true;
  }
  return false;
}

async function handle(ctx: GoofContext<State, JsonObject>, state: State, event: GoofEvent): Promise<boolean> {
  if (event.type === "custom") {
    if (!event.name.startsWith(TWITCH_PREFIX)) return false;
    const suffix = event.name.slice(TWITCH_PREFIX.length);
    const payload = event.payload ?? null;
    const user =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? String((payload as Record<string, JsonValue>)["userName"] ?? "")
        : "";
    const fallbackId = event.name + ":" + String(event.atMs) + ":" + user;
    const goalEvent = fromPayload(payload, fallbackId, kindOf(suffix), event.atMs);
    if (!goalEvent) return false;
    const milestonesBefore = state.milestones;
    applyEvent(state, goalEvent);
    if (state.milestones > milestonesBefore) {
      await ctx.audio.play({ cue: "celebration", volume: 0.8 });
    }
    return true;
  }
  if (event.type === "control") {
    return applyControl(state, event.id, event.value);
  }
  if (event.type === "tick" || event.type === "timer") {
    const events = await ctx.twitch.events.read();
    let changed = false;
    let celebrated = false;
    for (const twitchEvent of events) {
      const goalEvent = fromTwitchEvent(twitchEvent);
      if (!goalEvent) continue;
      const milestonesBefore = state.milestones;
      applyEvent(state, goalEvent);
      if (state.milestones > milestonesBefore) celebrated = true;
      changed = true;
    }
    if (celebrated) await ctx.audio.play({ cue: "celebration", volume: 0.8 });
    return changed;
  }
  return false;
}

export default defineGoof<State, JsonObject>({
  name: "sub-goal-tracker",
  initialState: {
    goal: 10,
    progress: 0,
    percent: 0,
    milestones: 0,
    celebration: 0,
    total: 0,
    supporters: [],
    events: [],
    seen: [],
    last: "",
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      const state = hydrate(ctx.state);
      if (await handle(ctx, state, event)) await ctx.setState({ ...state });
    }
  },
});
