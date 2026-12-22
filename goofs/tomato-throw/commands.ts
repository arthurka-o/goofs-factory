import { isJsonObject, type JsonObject, type JsonValue } from "@goofs/goof-sdk";
import { chat } from "./controls";

const COMMAND = chat.command.slice(1).toLowerCase();

export type TomatoCommand =
  | { kind: "throw"; user: string }
  | { kind: "unknown"; name: string };

export type Redemption = {
  user: string;
  reward: string;
};

function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function commandName(raw: string): string {
  let name = raw.toLowerCase();
  if (name.startsWith("!") || name.startsWith("/")) name = name.slice(1);
  return name;
}

/** Reads the command the host command parser delivered. */
export function fromCommandEvent(payload: JsonValue): TomatoCommand {
  if (!isJsonObject(payload)) return { kind: "unknown", name: "" };
  const name = commandName(textOf(payload["name"]));
  if (name !== COMMAND) return { kind: "unknown", name };
  return { kind: "throw", user: textOf(payload["user"]).slice(0, 64) };
}

/** Reads a chat line the host did not parse, so the goof still works without a command set. */
export function fromChat(author: string, body: string): TomatoCommand {
  const words: string[] = [];
  for (const part of body.split("\n").join(" ").split("\t").join(" ").split(" ")) {
    if (part.length > 0) words.push(part);
  }
  if (words.length === 0) return { kind: "unknown", name: "" };
  const first = words[0] as string;
  if (!first.startsWith("!") && !first.startsWith("/")) return { kind: "unknown", name: "" };
  const name = commandName(first);
  if (name !== COMMAND) return { kind: "unknown", name };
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

/** Reads a channel points redemption payload from either the host event or a raw EventSub object. */
export function fromRedemption(payload: JsonValue): Redemption | undefined {
  if (!isJsonObject(payload)) return undefined;
  const reward = rewardTitle(payload).trim();
  if (reward.length === 0) return undefined;
  return { user: userName(payload).slice(0, 64), reward };
}
