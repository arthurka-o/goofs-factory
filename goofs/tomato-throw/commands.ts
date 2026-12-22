import { isJsonObject, type JsonObject, type JsonValue } from "@goofs/goof-sdk";
import { chat } from "./controls";

export const DEFAULT_COMMAND = chat.command;
export const MAX_COMMAND_LENGTH = 32;

export type TomatoCommand =
  | { kind: "throw"; user: string }
  | { kind: "unknown"; name: string };

export type Redemption = {
  id: string;
  user: string;
  reward: string;
  rewardId: string;
};

export type Cheer = {
  id: string;
  user: string;
  bits: number;
};

function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}

/** Returns a valid !command or an empty string. */
export function normalizeCommand(value: unknown): string {
  if (typeof value !== "string" || value.length < 2 || value.length > MAX_COMMAND_LENGTH + 1) return "";
  if (value.charAt(0) !== "!") return "";
  for (let i = 1; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    const digit = code >= 48 && code <= 57;
    if (!letter && !digit && code !== 95) return "";
  }
  return value;
}

function expectedName(command: string): string {
  const valid = normalizeCommand(command);
  return valid.length > 0 ? valid.slice(1).toLowerCase() : DEFAULT_COMMAND.slice(1).toLowerCase();
}

function commandName(raw: string): string {
  let name = raw.toLowerCase();
  if (name.startsWith("!") || name.startsWith("/")) name = name.slice(1);
  return name;
}

function firstWord(text: string): string {
  for (const part of text.split("\n").join(" ").split("\t").join(" ").split(" ")) {
    if (part.length > 0) return part;
  }
  return "";
}

/** Reads the command the host command parser delivered. */
export function fromCommandEvent(payload: JsonValue, command: string = DEFAULT_COMMAND): TomatoCommand {
  if (!isJsonObject(payload)) return { kind: "unknown", name: "" };
  const declared = textOf(payload["name"]);
  const rawName = declared.length > 0 ? declared : firstWord(textOf(payload["raw"]));
  const name = commandName(rawName);
  if (name !== expectedName(command)) return { kind: "unknown", name };
  const user = textOf(payload["user"]) || textOf(payload["userName"]) || textOf(payload["author"]);
  return { kind: "throw", user: user.slice(0, 64) };
}

/** Reads a chat line the host did not parse, so the goof still works without a command set. */
export function fromChat(author: string, body: string, command: string = DEFAULT_COMMAND): TomatoCommand {
  const first = firstWord(body);
  if (!first.startsWith("!") && !first.startsWith("/")) return { kind: "unknown", name: "" };
  const name = commandName(first);
  if (name !== expectedName(command)) return { kind: "unknown", name };
  return { kind: "throw", user: author.slice(0, 64) };
}

function rewardTitle(payload: JsonObject): string {
  const direct = payload["reward"];
  if (typeof direct === "string" && direct.length > 0) return direct;
  if (isJsonObject(direct)) {
    const title = textOf(direct["title"]);
    if (title.length > 0) return title;
  }
  const title = textOf(payload["title"]);
  if (title.length > 0) return title;
  const event = payload["event"];
  if (isJsonObject(event)) return rewardTitle(event);
  return "";
}

function userName(payload: JsonObject): string {
  for (const key of ["userName", "user", "user_name", "login"]) {
    const value = textOf(payload[key]);
    if (value.length > 0) return value;
  }
  const event = payload["event"];
  if (isJsonObject(event)) return userName(event);
  return "";
}

function eventId(payload: JsonObject): string {
  const direct = textOf(payload["id"]);
  if (direct.length > 0) return direct.slice(0, 64);
  const event = payload["event"];
  if (isJsonObject(event)) return eventId(event);
  return "";
}

function rewardId(payload: JsonObject): string {
  const direct = textOf(payload["rewardId"]);
  if (direct.length > 0) return direct;
  const reward = payload["reward"];
  if (isJsonObject(reward)) {
    const id = textOf(reward["id"]);
    if (id.length > 0) return id;
  }
  const event = payload["event"];
  if (isJsonObject(event)) return rewardId(event);
  return "";
}

function numberOf(payload: JsonObject, keys: readonly string[]): number {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  const event = payload["event"];
  if (isJsonObject(event)) return numberOf(event, keys);
  return 0;
}

/** Reads a channel points redemption payload from either the host event or a raw EventSub object. */
export function fromRedemption(payload: JsonValue): Redemption | undefined {
  if (!isJsonObject(payload)) return undefined;
  const reward = rewardTitle(payload).trim();
  const rewardIdValue = rewardId(payload);
  if (reward.length === 0 && rewardIdValue.length === 0) return undefined;
  return { id: eventId(payload), user: userName(payload).slice(0, 64), reward, rewardId: rewardIdValue };
}

/** Reads a cheer payload from either the host event or a raw EventSub object. */
export function fromCheer(payload: JsonValue): Cheer | undefined {
  if (!isJsonObject(payload)) return undefined;
  const raw = numberOf(payload, ["bits", "amount"]);
  if (!Number.isFinite(raw)) return undefined;
  const bits = Math.max(0, Math.min(1000000, Math.trunc(raw)));
  return { id: eventId(payload), user: userName(payload).slice(0, 64), bits };
}
