import { isJsonObject, type JsonValue } from "@goofs/goof-sdk";

import type { UnitKind } from "./state";
import { ARENA_SIZE } from "./units";

export type Command =
  | { kind: "join"; user: string; unit: UnitKind; x: number; y: number }
  | { kind: "leave"; user: string }
  | { kind: "unknown"; name: string };

const UNIT_KINDS: readonly string[] = ["rock", "paper", "scissors"];

export function isUnitKind(value: string): value is UnitKind {
  return UNIT_KINDS.indexOf(value) >= 0;
}

/** A cell outside the arena means the unit spawns wherever the seeded host puts it. */
function cell(value: JsonValue | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return -1;
  if (value < 0) return -1;
  return Math.min(Math.trunc(value), ARENA_SIZE);
}

function cellToken(token: string | undefined): number {
  if (token === undefined || token.length === 0) return -1;
  return cell(Number(token));
}

function argument(args: Record<string, JsonValue>, names: readonly string[]): JsonValue | undefined {
  for (const name of names) {
    if (args[name] !== undefined) return args[name];
  }
  return undefined;
}

/** Reads the command the host command parser delivered. */
export function fromCommandEvent(payload: JsonValue): Command {
  if (!isJsonObject(payload)) return { kind: "unknown", name: "" };
  const name = typeof payload["name"] === "string" ? payload["name"].toLowerCase() : "";
  const user = typeof payload["user"] === "string" ? payload["user"].slice(0, 64) : "";
  const args = isJsonObject(payload["args"]) ? payload["args"] : {};
  if (name === "join") {
    const rawKind = argument(args, ["kind", "class", "unit"]);
    const kind = typeof rawKind === "string" ? rawKind.toLowerCase() : "";
    if (!isUnitKind(kind)) return { kind: "unknown", name };
    return { kind: "join", user, unit: kind, x: cell(args["x"]), y: cell(args["y"]) };
  }
  if (name === "leave") return { kind: "leave", user };
  return { kind: "unknown", name };
}

/** Reads a chat line the host did not parse, so the goof still works without a command set. */
export function fromChat(author: string, body: string): Command {
  const words: string[] = [];
  for (const part of body.split("\n").join(" ").split("\t").join(" ").split(" ")) {
    if (part.length > 0) words.push(part);
  }
  if (words.length === 0) return { kind: "unknown", name: "" };
  let name = words[0].toLowerCase();
  if (name.startsWith("!") || name.startsWith("/")) name = name.slice(1);
  const user = author.slice(0, 64);
  if (isUnitKind(name) && words.length >= 2) {
    return {
      kind: "join",
      user,
      unit: name,
      x: cellToken(words[1]),
      y: cellToken(words[2]),
    };
  }
  if (name === "join") {
    const kind = (words[1] ?? "").toLowerCase();
    if (!isUnitKind(kind)) return { kind: "unknown", name };
    return { kind: "join", user, unit: kind, x: cellToken(words[2]), y: cellToken(words[3]) };
  }
  if (name === "leave") return { kind: "leave", user };
  return { kind: "unknown", name };
}
