import { isJsonObject, type JsonValue } from "@goofs/goof-sdk";

export type ChaosCommand =
  | { kind: "chaos"; user: string; delta: number }
  | { kind: "calm"; user: string }
  | { kind: "hype"; user: string }
  | { kind: "unknown"; name: string };

export const CALM_DELTA = 10;
export const HYPE_DELTA = 10;
export const MAX_DELTA = 50;

function clampDelta(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value > MAX_DELTA) return MAX_DELTA;
  if (value < -MAX_DELTA) return -MAX_DELTA;
  return Math.trunc(value);
}

/** Reads the command the host command parser delivered. */
export function fromCommandEvent(payload: JsonValue): ChaosCommand {
  if (!isJsonObject(payload)) return { kind: "unknown", name: "" };
  const name = typeof payload["name"] === "string" ? payload["name"].toLowerCase() : "";
  const user = typeof payload["user"] === "string" ? payload["user"] : "";
  const args = isJsonObject(payload["args"]) ? payload["args"] : {};
  if (name === "chaos") {
    const amount = args["amount"];
    const delta = typeof amount === "number" ? clampDelta(amount) : 0;
    return { kind: "chaos", user, delta };
  }
  if (name === "calm") return { kind: "calm", user };
  if (name === "hype") return { kind: "hype", user };
  return { kind: "unknown", name };
}

/** Reads a chat line the host did not parse, so the goof still works without a command set. */
export function fromChat(author: string, body: string): ChaosCommand {
  const words: string[] = [];
  for (const part of body.split("\n").join(" ").split("\t").join(" ").split(" ")) {
    if (part.length > 0) words.push(part);
  }
  if (words.length === 0) return { kind: "unknown", name: "" };
  let name = words[0].toLowerCase();
  if (name.startsWith("!") || name.startsWith("/")) name = name.slice(1);
  if (name === "chaos") {
    const amount = words[1];
    const delta = amount === undefined ? 1 : clampDelta(Number(amount));
    return { kind: "chaos", user: author, delta };
  }
  if (name === "calm") return { kind: "calm", user: author };
  if (name === "hype") return { kind: "hype", user: author };
  return { kind: "unknown", name };
}
