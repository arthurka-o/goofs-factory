import { defineGoof } from "@goofs/goof-sdk";
import type { GoofContext, GoofEvent, JsonObject, JsonValue } from "@goofs/goof-sdk";

import { chat, count as parameter, reward } from "./controls";
import { fromChat, fromCommandEvent, fromRedemption } from "./commands";
import {
  COOLDOWN_VIEWERS,
  DEFAULT_COOLDOWN,
  MAX_COOLDOWN,
  MAX_HITS,
  MAX_REWARDS,
  MAX_SEQ,
  MAX_TIME,
  MIN_COOLDOWN,
  RECENT_LIMIT,
  SOUND_CHOICES,
  TOMATO_CHOICES,
  hydrate,
} from "./state";
import type { CooldownRecord, State, ThrowRecord, ThrowSource } from "./state";

const REMOTE_REDEMPTION = "twitch.channel_points_custom_reward_redemption.add";
const SOUND_VOLUME = 0.8;

function throwCount(controls: Readonly<JsonObject>, source: ThrowSource): number {
  if (source === "manual") return parameter.default;
  const binding = source === "chat" ? chat : reward;
  const value = controls[binding.id + "_" + parameter.id];
  if (typeof value === "number" && Number.isInteger(value) && value >= parameter.min && value <= parameter.max) return value;
  return "values" in binding ? binding.values.count : parameter.default;
}

function cleanTime(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_TIME, Math.trunc(value)));
}

function clampCooldown(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_COOLDOWN;
  return Math.max(MIN_COOLDOWN, Math.min(MAX_COOLDOWN, Math.round(value)));
}

function choiceOf(value: JsonValue | undefined, choices: readonly string[]): string {
  return typeof value === "string" && choices.includes(value) ? value : "";
}

function authorOf(value: string, fallback: string): string {
  const trimmed = value.trim().slice(0, 64);
  return trimmed.length > 0 ? trimmed : fallback;
}

function viewerKey(author: string): string {
  return author.toLowerCase().slice(0, 64);
}

function pruneCooldowns(state: State, now: number, windowMs: number): void {
  if (windowMs <= 0) {
    state.cooldowns = [];
    return;
  }
  const kept: CooldownRecord[] = [];
  for (const entry of state.cooldowns) {
    if (now - entry.lastMs < windowMs) kept.push(entry);
  }
  state.cooldowns = kept;
}

function cooldownActive(state: State, viewer: string, now: number, windowMs: number): boolean {
  if (windowMs <= 0) return false;
  for (const entry of state.cooldowns) {
    if (entry.viewer === viewer && now - entry.lastMs < windowMs) return true;
  }
  return false;
}

function markCooldown(state: State, viewer: string, now: number, windowMs: number): void {
  const kept: CooldownRecord[] = [];
  for (const entry of state.cooldowns) {
    if (entry.viewer !== viewer) kept.push(entry);
  }
  if (windowMs > 0) kept.push({ viewer, lastMs: now });
  while (kept.length > COOLDOWN_VIEWERS) kept.shift();
  state.cooldowns = kept;
}

function recordThrow(state: State, author: string, source: ThrowSource, count: number, atMs: number): void {
  const now = cleanTime(atMs);
  state.splats = Math.min(MAX_HITS, state.splats + count);
  state.hits = Math.min(MAX_HITS, state.hits + count);
  state.throws = Math.min(MAX_HITS, state.throws + 1);
  state.seq = Math.min(MAX_SEQ, state.seq + 1);
  state.cleared = false;
  state.lastAuthor = author;
  state.lastSource = source;
  state.lastCount = count;
  state.lastAtMs = now;
  const record: ThrowRecord = {
    id: ("t" + String(state.seq)).slice(0, 64),
    author,
    source,
    count,
    atMs: now,
  };
  const recent = state.recent.slice();
  recent.push(record);
  while (recent.length > RECENT_LIMIT) recent.shift();
  state.recent = recent;
}

async function landTomatoes(
  ctx: GoofContext<State, JsonObject>,
  state: State,
  author: string,
  source: ThrowSource,
  atMs: number,
): Promise<void> {
  recordThrow(state, author, source, throwCount(ctx.controls, source), atMs);
  if (choiceOf(state.sound, SOUND_CHOICES).length > 0) {
    await ctx.audio.play({ cue: state.sound, volume: SOUND_VOLUME });
  }
}

async function applyViewerThrow(
  ctx: GoofContext<State, JsonObject>,
  state: State,
  user: string,
  atMs: number,
): Promise<boolean> {
  const author = authorOf(user, "viewer");
  const now = cleanTime(atMs);
  const windowMs = clampCooldown(state.cooldown) * 1000;
  pruneCooldowns(state, now, windowMs);
  const viewer = viewerKey(author);
  if (cooldownActive(state, viewer, now, windowMs)) {
    state.blocked = Math.min(MAX_HITS, state.blocked + 1);
    return true;
  }
  markCooldown(state, viewer, now, windowMs);
  await landTomatoes(ctx, state, author, "chat", now);
  return true;
}

function isBarrage(title: string): boolean {
  return title.trim().toLowerCase() === reward.reward.toLowerCase();
}

async function applyControl(
  ctx: GoofContext<State, JsonObject>,
  state: State,
  id: string,
  value: JsonValue,
  atMs: number,
): Promise<boolean> {
  const name = id.startsWith("action.") ? id.slice(7) : id;
  if (name === "throw") {
    await landTomatoes(ctx, state, "streamer", "manual", atMs);
    return true;
  }
  if (name === "clear") {
    state.splats = 0;
    state.cleared = true;
    state.seq = Math.min(MAX_SEQ, state.seq + 1);
    return true;
  }
  if (name === "cooldown") {
    const next = Number(value);
    if (!Number.isFinite(next)) return false;
    state.cooldown = clampCooldown(next);
    return true;
  }
  if (name === "tomato") {
    const next = choiceOf(value, TOMATO_CHOICES);
    if (next.length === 0) return false;
    state.tomato = next;
    return true;
  }
  if (name === "sound") {
    const next = choiceOf(value, SOUND_CHOICES);
    if (next.length === 0) return false;
    state.sound = next;
    return true;
  }
  return false;
}

async function handle(
  ctx: GoofContext<State, JsonObject>,
  state: State,
  event: GoofEvent,
): Promise<boolean> {
  if (event.type === "chat") {
    const command = fromChat(event.message.author, event.message.body);
    if (command.kind === "unknown") return false;
    return applyViewerThrow(ctx, state, command.user, event.atMs);
  }
  if (event.type === "custom") {
    if (event.name === "command") {
      const command = fromCommandEvent(event.payload ?? null);
      if (command.kind === "unknown") return false;
      return applyViewerThrow(ctx, state, command.user, event.atMs);
    }
    if (event.name === "twitch.redemption" || event.name === REMOTE_REDEMPTION) {
      const redemption = fromRedemption(event.payload ?? null);
      if (!redemption || !isBarrage(redemption.reward)) return false;
      const author = authorOf(redemption.user, "anonymous");
      state.rewards = Math.min(MAX_REWARDS, state.rewards + 1);
      await landTomatoes(ctx, state, author, "reward", event.atMs);
      return true;
    }
    return false;
  }
  if (event.type === "control") {
    return applyControl(ctx, state, event.id, event.value, event.atMs);
  }
  return false;
}

function applyRuntimeControls(controls: Readonly<JsonObject>, state: State): boolean {
  let changed = false;
  const tomato = choiceOf(controls["tomato"], TOMATO_CHOICES);
  if (tomato.length > 0 && tomato !== state.tomato) {
    state.tomato = tomato;
    changed = true;
  }
  const sound = choiceOf(controls["sound"], SOUND_CHOICES);
  if (sound.length > 0 && sound !== state.sound) {
    state.sound = sound;
    changed = true;
  }
  const cooldown = controls["cooldown"];
  if (typeof cooldown === "number" && Number.isFinite(cooldown)) {
    const next = clampCooldown(cooldown);
    if (next !== state.cooldown) {
      state.cooldown = next;
      changed = true;
    }
  }
  return changed;
}

export default defineGoof<State, JsonObject>({
  name: "tomato-throw",
  concurrency: 1,
  initialState: {
    hits: 0,
    splats: 0,
    throws: 0,
    blocked: 0,
    rewards: 0,
    cleared: false,
    seq: 0,
    tomato: "red",
    sound: "splat",
    cooldown: 5,
    lastAuthor: "",
    lastSource: "",
    lastCount: 0,
    lastAtMs: 0,
    recent: [],
    cooldowns: [],
  },
  async run(ctx) {
    const initial = hydrate(ctx.state);
    if (applyRuntimeControls(ctx.controls, initial)) await ctx.setState({ ...initial });
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      const state = hydrate(ctx.state);
      if (await handle(ctx, state, event)) await ctx.setState({ ...state });
    }
  },
});
