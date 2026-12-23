import { defineGoof, isJsonObject } from "@goofs/goof-sdk";
import type { GoofContext, GoofEvent, JsonObject, JsonValue } from "@goofs/goof-sdk";

import { chat, cheer, count as parameter, reward } from "./controls";
import { fromChat, fromCommandEvent, fromCheer, fromRedemption, normalizeCommand } from "./commands";
import type { Redemption } from "./commands";
import {
  COOLDOWN_VIEWERS,
  MAX_CHEER_BITS,
  MAX_COOLDOWN,
  MAX_HITS,
  MAX_REWARDS,
  MAX_SEQ,
  MAX_TIME,
  MIN_COOLDOWN,
  RECENT_LIMIT,
  SEEN_LIMIT,
  SOUND_CHOICES,
  TOMATO_CHOICES,
  hydrate,
} from "./state";
import type { CooldownRecord, State, ThrowRecord, ThrowSource } from "./state";

const REMOTE_REDEMPTION = "twitch.channel_points_custom_reward_redemption.add";
const CHEER_EVENTS = ["twitch.cheer", "twitch.channel.cheer"];
const SOUND_VOLUME = 0.8;

type Roles = { badges: readonly string[]; isMod: boolean; isSubscriber: boolean };

type ChatConfig = {
  enabled: boolean;
  command: string;
  audience: string;
  cooldown: number;
  globalCooldown: number;
};

function numberControl(
  controls: Readonly<JsonObject>,
  id: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = controls[id];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function boolControl(controls: Readonly<JsonObject>, id: string, fallback: boolean): boolean {
  const value = controls[id];
  return typeof value === "boolean" ? value : fallback;
}

function chatConfig(controls: Readonly<JsonObject>): ChatConfig {
  return {
    enabled: boolControl(controls, chat.id + "_enabled", true),
    command: normalizeCommand(controls[chat.id + "_command"]) || chat.command,
    audience: String(controls[chat.id + "_audience"] ?? chat.audience),
    cooldown: numberControl(controls, chat.id + "_cooldown", chat.cooldown, MIN_COOLDOWN, MAX_COOLDOWN),
    globalCooldown: numberControl(
      controls,
      controls[chat.id + "_global_cooldown"] === undefined
        ? chat.id + "_globalCooldown"
        : chat.id + "_global_cooldown",
      chat.globalCooldown,
      MIN_COOLDOWN,
      MAX_COOLDOWN,
    ),
  };
}

function throwCount(controls: Readonly<JsonObject>, source: ThrowSource): number {
  if (source === "manual") return parameter.default;
  const fallback = source === "reward" ? reward.values.count : parameter.default;
  const bindingId = source === "chat" ? chat.id : source === "cheer" ? cheer.id : reward.id;
  const value = controls[bindingId + "_" + parameter.id];
  if (typeof value === "number" && Number.isInteger(value) && value >= parameter.min && value <= parameter.max) {
    return value;
  }
  return fallback;
}

function cleanTime(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_TIME, Math.trunc(value)));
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

function badgesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const badges: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) badges.push(item.slice(0, 32));
    if (badges.length >= 16) break;
  }
  return badges;
}

function hasBadge(badges: readonly string[], names: readonly string[]): boolean {
  for (const badge of badges) {
    const base = badge.includes("/") ? badge.slice(0, badge.indexOf("/")) : badge;
    if (names.includes(base)) return true;
  }
  return false;
}

function allowed(audience: string, roles: Roles): boolean {
  if (audience === "Everyone") return true;
  const groups = audience.split(" or ");
  return (groups.includes("Moderators") && (roles.isMod || hasBadge(roles.badges, ["moderator", "broadcaster"])))
    || (groups.includes("Subscribers") && (roles.isSubscriber || hasBadge(roles.badges, ["subscriber", "founder"])))
    || (groups.includes("VIPs") && hasBadge(roles.badges, ["vip"]));
}

function commandRoles(payload: JsonValue | undefined): Roles {
  if (!isJsonObject(payload)) return { badges: [], isMod: false, isSubscriber: false };
  return {
    badges: badgesOf(payload["badges"]),
    isMod: payload["isMod"] === true || payload["is_mod"] === true,
    isSubscriber: payload["isSubscriber"] === true || payload["is_subscriber"] === true,
  };
}

function consumeSeen(state: State, key: string): boolean {
  if (key.length === 0) return false;
  const clipped = key.slice(0, 64);
  if (state.seen.indexOf(clipped) >= 0) return true;
  const next = state.seen.slice();
  next.push(clipped);
  while (next.length > SEEN_LIMIT) next.shift();
  state.seen = next;
  return false;
}

function pairKey(author: string, atMs: number): string {
  return "chat:" + String(atMs) + ":" + viewerKey(author);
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

async function applyViewerChat(
  ctx: GoofContext<State, JsonObject>,
  state: State,
  author: string,
  atMs: number,
  roles: Roles,
  config: ChatConfig,
): Promise<boolean> {
  if (!config.enabled || !allowed(config.audience, roles)) {
    ctx.emit({ name: "trigger.ignored", payload: config.enabled ? "audience" : "disabled" });
    return false;
  }
  const now = cleanTime(atMs);
  const windowMs = config.cooldown * 1000;
  const globalMs = config.globalCooldown * 1000;
  pruneCooldowns(state, now, windowMs);
  const viewer = viewerKey(author);
  const globalBlocked = globalMs > 0 && state.lastChatMs >= 0 && now - state.lastChatMs < globalMs;
  if (cooldownActive(state, viewer, now, windowMs) || globalBlocked) {
    ctx.emit({ name: "trigger.ignored", payload: globalBlocked ? "global_cooldown" : "cooldown" });
    state.blocked = Math.min(MAX_HITS, state.blocked + 1);
    return true;
  }
  markCooldown(state, viewer, now, windowMs);
  state.lastChatMs = now;
  await landTomatoes(ctx, state, author, "chat", now);
  return true;
}

function matchesReward(controls: Readonly<JsonObject>, redemption: Redemption): boolean {
  const pinnedValue = controls[reward.id + "_reward_id"];
  const pinned = typeof pinnedValue === "string" ? pinnedValue.trim() : "";
  if (pinned.length > 0) return redemption.rewardId === pinned;
  const titleValue = controls[reward.id + "_reward_title"];
  const title = typeof titleValue === "string" && titleValue.trim().length > 0 ? titleValue : reward.reward;
  return redemption.reward.trim().toLowerCase() === title.trim().toLowerCase();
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
    const config = chatConfig(ctx.controls);
    const command = fromChat(event.message.author, event.message.body, config.command);
    if (command.kind === "unknown") return false;
    const author = authorOf(command.user, "viewer");
    const now = cleanTime(event.atMs);
    const messageId = event.message.id;
    if (messageId.length > 0 && consumeSeen(state, "msg:" + messageId)) return false;
    consumeSeen(state, pairKey(author, now));
    const tier = event.message.subscriptionTier;
    const roles: Roles = {
      badges: badgesOf(event.message.badges),
      isMod: event.message.isMod === true,
      isSubscriber: event.message.isSubscriber === true || tier === 1 || tier === 2 || tier === 3,
    };
    return applyViewerChat(ctx, state, author, event.atMs, roles, config);
  }
  if (event.type === "custom") {
    if (event.name === "command") {
      const config = chatConfig(ctx.controls);
      const command = fromCommandEvent(event.payload ?? null, config.command);
      if (command.kind === "unknown") return false;
      const author = authorOf(command.user, "viewer");
      if (consumeSeen(state, pairKey(author, cleanTime(event.atMs)))) return false;
      return applyViewerChat(ctx, state, author, event.atMs, commandRoles(event.payload), config);
    }
    if (event.name === "twitch.redemption" || event.name === REMOTE_REDEMPTION) {
      const redemption = fromRedemption(event.payload ?? null);
      if (!redemption || !matchesReward(ctx.controls, redemption)) {
        ctx.emit({ name: "trigger.ignored", payload: "reward" });
        return false;
      }
      if (redemption.id.length > 0 && consumeSeen(state, "redemption:" + redemption.id)) return false;
      const author = authorOf(redemption.user, "anonymous");
      state.rewards = Math.min(MAX_REWARDS, state.rewards + 1);
      await landTomatoes(ctx, state, author, "reward", event.atMs);
      return true;
    }
    if (CHEER_EVENTS.includes(event.name)) {
      if (!boolControl(ctx.controls, cheer.id + "_enabled", cheer.enabled)) {
        ctx.emit({ name: "trigger.ignored", payload: "disabled" });
        return false;
      }
      const parsed = fromCheer(event.payload ?? null);
      if (!parsed) return false;
      if (parsed.id.length > 0 && consumeSeen(state, "cheer:" + parsed.id)) return false;
      const threshold = numberControl(ctx.controls, cheer.id + "_bits", cheer.cheer, 1, MAX_CHEER_BITS);
      if (parsed.bits < threshold) {
        ctx.emit({ name: "trigger.ignored", payload: "threshold" });
        return false;
      }
      const author = authorOf(parsed.user, "anonymous");
      await landTomatoes(ctx, state, author, "cheer", event.atMs);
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
    lastChatMs: -1,
    lastAuthor: "",
    lastSource: "",
    lastCount: 0,
    lastAtMs: 0,
    recent: [],
    cooldowns: [],
    seen: [],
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
